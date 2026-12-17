const PREVIEW = Object.freeze({ evaluations: 33000, conversations: 66000, responses: 157264, models: 20 });
const TABLE_SAMPLE_LIMIT = 1000;

const elements = Object.fromEntries([
  'connect-button', 'notice-connect', 'refresh-button', 'disconnect-button', 'connect-dialog',
  'connect-form', 'close-dialog', 'cancel-connect', 'project-url', 'project-schema', 'anon-key', 'dialog-error',
  'submit-connect', 'live-status', 'connection-notice',
  'last-updated', 'sample-window', 'vote-bars', 'vote-footnote', 'moderation-rate',
  'moderation-count', 'toxicity-rate', 'toxicity-count', 'toxicity-average', 'quality-footnote',
  'model-bars', 'language-bars', 'activity-chart', 'activity-summary', 'safety-overlap', 'safety-summary',
  'toxicity-chart', 'toxicity-summary', 'sample-readout', 'recent-count', 'recent-body',
  'stat-evaluations', 'stat-conversations', 'stat-responses', 'stat-models',
].map((id) => [id, document.getElementById(id)]));

let activeConnection = null;
let refreshTimer = null;
let isLoading = false;

const numberFormat = new Intl.NumberFormat('en-US');
const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function setStatus(kind, label) {
  const pill = elements['live-status'];
  pill.className = `status-pill ${kind}`;
  pill.innerHTML = `<span class="status-dot"></span><span>${escapeHtml(label)}</span>`;
}

function showNotice(kind, title, message, actionText = 'Set up connection') {
  const notice = elements['connection-notice'];
  notice.hidden = false;
  notice.className = `connection-notice ${kind}`;
  notice.innerHTML = `
    <span class="notice-mark" aria-hidden="true">${kind === 'error' ? '!' : 'i'}</span>
    <div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span></div>
    <button id="notice-connect" class="notice-action" type="button">${escapeHtml(actionText)} <span aria-hidden="true">→</span></button>`;
  document.getElementById('notice-connect').addEventListener('click', openConnectDialog);
}

function openConnectDialog() {
  elements['dialog-error'].hidden = true;
  elements['dialog-error'].textContent = '';
  elements['connect-dialog'].showModal();
  window.setTimeout(() => elements['anon-key'].focus(), 20);
}

function closeConnectDialog() {
  elements['connect-dialog'].close();
}

function setButtonBusy(busy) {
  elements['submit-connect'].disabled = busy;
  elements['submit-connect'].textContent = busy ? 'Connecting…' : 'Connect & load';
  elements['refresh-button'].disabled = busy;
}

function normalizedUrl(value) {
  const parsed = new URL(value.trim());
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new Error('Use an https:// Supabase project URL.');
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Enter the project URL only, without a path or query string.');
  }
  return parsed.origin;
}

function jwtRole(key) {
  const parts = key.split('.');
  if (parts.length !== 3) return '';
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '='));
    return JSON.parse(decoded).role ?? '';
  } catch {
    return '';
  }
}

async function queryRows(connection, table, select, { order, limit = TABLE_SAMPLE_LIMIT } = {}) {
  const endpoint = new URL(`/rest/v1/${table}`, connection.url);
  endpoint.searchParams.set('select', select);
  if (order) endpoint.searchParams.set('order', order);
  endpoint.searchParams.set('limit', String(limit));

  const headers = {
    apikey: connection.key,
    Accept: 'application/json',
    'Accept-Profile': connection.schema,
    Prefer: 'count=exact',
  };
  // Legacy anon keys are JWTs and supply the Postgres role in Authorization.
  // New sb_publishable keys are not JWTs and belong only in apikey.
  if (connection.legacyAnonToken) headers.Authorization = `Bearer ${connection.legacyAnonToken}`;

  const response = await fetch(endpoint, {
    method: 'GET',
    headers,
    cache: 'no-store',
  });

  if (!response.ok) {
    let detail = `Request to ${table} failed (${response.status}).`;
    try {
      const body = await response.json();
      if (body.message) detail = `${table}: ${body.message}`;
    } catch { /* keep the concise HTTP error */ }
    throw new Error(detail);
  }

  const contentRange = response.headers.get('content-range') ?? '';
  const countMatch = contentRange.match(/\/(\d+)$/);
  if (!countMatch) throw new Error(`Supabase did not return an exact row count for ${table}. Check the project's API and read policy.`);
  return { rows: await response.json(), count: Number(countMatch[1]) };
}

async function loadLiveDashboard() {
  if (!activeConnection || isLoading) return;
  isLoading = true;
  setButtonBusy(true);
  setStatus('loading', 'Refreshing data');
  elements['recent-body'].innerHTML = '<tr><td colspan="6" class="table-empty">Loading recent evaluations…</td></tr>';

  try {
    const [evaluations, conversations, responses, models] = await Promise.all([
      queryRows(activeConnection, 'evaluations', 'evaluation_id,winner,moderation_flagged,toxicity_flagged,toxicity_max_score,created_at', { order: 'created_at.desc' }),
      queryRows(activeConnection, 'conversations', 'conversation_id,language,turn_count,created_at', { order: 'created_at.desc' }),
      queryRows(activeConnection, 'responses', 'response_id,model_id,conversation_id,created_at', { order: 'created_at.desc' }),
      queryRows(activeConnection, 'models', 'model_id,model_name', { order: 'model_name.asc', limit: 500 }),
    ]);

    const result = { evaluations, conversations, responses, models };
    renderLiveData(result);
    setStatus('live', 'Live · Supabase');
    elements['connection-notice'].hidden = true;
    elements['last-updated'].textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    elements['sample-window'].textContent = 'Live · latest 1,000 records per sample';
    elements['disconnect-button'].hidden = false;
  } catch (error) {
    setStatus('error', 'Query failed');
    const missingTable = error.message.match(/Could not find the table '([^']+)' in the schema cache/i);
    const invalidSchema = error.message.match(/Invalid schema:\s*([^\s.]+)/i);
    const deniedSchema = error.message.match(/permission denied for schema\s+([^\s.]+)/i);
    const guidance = missingTable
      ? `The publishable key reached PostgREST, but ${missingTable[1]} is not visible in the selected API schema. Check Project Settings → Data API → Exposed schemas and enter the schema containing the six core tables above. If the tables were just created, refresh PostgREST's schema cache with NOTIFY pgrst, 'reload schema'.`
      : invalidSchema
        ? `Supabase does not expose the ${invalidSchema[1]} schema to the Data API yet. Add ${invalidSchema[1]} under Project Settings → Data API → Exposed schemas, then retry. The anon role will also need SELECT grants and an RLS policy.`
        : deniedSchema
          ? `Supabase recognizes ${deniedSchema[1]}, but the anon role cannot use that schema. A database admin must grant schema USAGE and read-only SELECT access with suitable RLS policies. This makes permitted rows readable to callers using the public key, so only allow it for data intended for public access.`
      : 'Confirm the table names, API schema exposure and SELECT permissions for the anon role.';
    showNotice('error', 'Could not read the project tables.', `${error.message} ${guidance}`);
    elements['recent-body'].innerHTML = '<tr><td colspan="6" class="table-empty">No live rows loaded. Update the connection and try again.</td></tr>';
  } finally {
    isLoading = false;
    setButtonBusy(false);
  }
}

function formatCount(value) {
  return numberFormat.format(Number(value) || 0);
}

function renderMetric(id, value) {
  elements[id].textContent = formatCount(value);
}

function renderBarList(container, entries, { accent = 'accent', emptyText = 'No rows in this sample.' } = {}) {
  if (!entries.length) {
    container.className = 'bar-list empty-bars';
    container.innerHTML = `<p class="placeholder-copy">${escapeHtml(emptyText)}</p>`;
    return;
  }
  const max = Math.max(1, ...entries.map((entry) => entry.value));
  container.className = 'bar-list';
  container.innerHTML = entries.map((entry) => {
    const width = Math.max(2, Math.round((entry.value / max) * 100));
    return `<div class="bar-row">
      <div class="bar-label" title="${escapeHtml(entry.label)}">${escapeHtml(entry.label)}</div>
      <div class="bar-track"><span class="bar-fill ${accent}" style="width:${width}%"></span></div>
      <strong class="bar-value">${formatCount(entry.value)}</strong>
    </div>`;
  }).join('');
}

function groupBy(rows, keyFn) {
  const counts = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

function flagSummary(rows, field) {
  const known = rows.filter((row) => row[field] === true || row[field] === false);
  const flagged = known.filter((row) => row[field] === true).length;
  return { flagged, known: known.length, rate: known.length ? flagged / known.length : null };
}

function renderFlag(id, countId, summary) {
  elements[id].textContent = summary.rate === null ? '—' : percentFormat.format(summary.rate);
  elements[countId].textContent = `${formatCount(summary.flagged)} of ${formatCount(summary.known)} known values`;
}

function renderActivity(rows) {
  const daily = new Map();
  for (const row of rows) {
    const date = row.created_at ? new Date(row.created_at) : null;
    if (!date || Number.isNaN(date.getTime())) continue;
    const key = date.toISOString().slice(0, 10);
    daily.set(key, (daily.get(key) ?? 0) + 1);
  }
  const entries = [...daily.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) {
    elements['activity-chart'].innerHTML = '<p class="placeholder-copy">No valid evaluation timestamps in this sample.</p>';
    elements['activity-summary'].textContent = 'Activity could not be grouped because timestamps were missing.';
    return;
  }
  const width = 520, height = 150, padX = 24, padY = 20;
  const max = Math.max(1, ...entries.map(([, value]) => value));
  const points = entries.map(([, value], index) => {
    const x = entries.length === 1 ? width / 2 : padX + (index / (entries.length - 1)) * (width - padX * 2);
    const y = height - padY - (value / max) * (height - padY * 2);
    return [x, y];
  });
  const polyline = points.map(([x, y]) => `${x},${y}`).join(' ');
  const peakIndex = entries.reduce((best, entry, index) => entry[1] > entries[best][1] ? index : best, 0);
  const [peakDate, peakCount] = entries[peakIndex];
  const first = new Date(`${entries[0][0]}T00:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const last = new Date(`${entries.at(-1)[0]}T00:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  elements['activity-chart'].innerHTML = `<svg class="activity-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily evaluation counts from ${escapeHtml(first)} to ${escapeHtml(last)}">
    <line x1="${padX}" y1="${height - padY}" x2="${width - padX}" y2="${height - padY}" class="chart-axis" />
    <line x1="${padX}" y1="${padY}" x2="${width - padX}" y2="${padY}" class="chart-gridline" />
    <polyline points="${polyline}" class="activity-line" />
    ${points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" class="activity-point" />`).join('')}
    <text x="${padX}" y="${height - 3}" class="chart-label">${escapeHtml(first)}</text>
    <text x="${width - padX}" y="${height - 3}" text-anchor="end" class="chart-label">${escapeHtml(last)}</text>
    <text x="${padX}" y="${padY - 5}" class="chart-label">${formatCount(max)} / day</text>
  </svg>`;
  elements['activity-summary'].textContent = `Peak: ${new Date(`${peakDate}T00:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${formatCount(peakCount)} evaluations · ${formatCount(entries.length)} dates represented.`;
}

function renderSafetyOverlap(rows) {
  const known = rows.filter((row) => typeof row.moderation_flagged === 'boolean' && typeof row.toxicity_flagged === 'boolean');
  const categories = [
    ['Both flagged', (row) => row.moderation_flagged && row.toxicity_flagged],
    ['Moderation only', (row) => row.moderation_flagged && !row.toxicity_flagged],
    ['Toxicity only', (row) => !row.moderation_flagged && row.toxicity_flagged],
    ['Neither flagged', (row) => !row.moderation_flagged && !row.toxicity_flagged],
  ];
  const values = categories.map(([label, predicate]) => ({ label, value: known.filter(predicate).length }));
  renderBarList(elements['safety-overlap'], values, { accent: 'soft-accent', emptyText: 'No evaluations have both flags populated.' });
  elements['safety-summary'].textContent = `${formatCount(known.length)} evaluations with both flags known; ${formatCount(rows.length - known.length)} excluded due to missing flag values.`;
  return { known, values };
}

function renderToxicityDistribution(rows) {
  const scores = rows.filter((row) => row.toxicity_max_score !== null && row.toxicity_max_score !== undefined && row.toxicity_max_score !== '').map((row) => Number(row.toxicity_max_score)).filter((score) => Number.isFinite(score) && score >= 0);
  if (!scores.length) {
    elements['toxicity-chart'].className = 'bar-list empty-bars';
    elements['toxicity-chart'].innerHTML = '<p class="placeholder-copy">No numeric maximum toxicity scores in this sample.</p>';
    elements['toxicity-summary'].textContent = 'No score distribution available.';
    return null;
  }
  const bands = [
    { label: '< 0.1', low: -Infinity, high: 0.1 },
    { label: '0.1–0.3', low: 0.1, high: 0.3 },
    { label: '0.3–0.5', low: 0.3, high: 0.5 },
    { label: '0.5–0.8', low: 0.5, high: 0.8 },
    { label: '≥ 0.8', low: 0.8, high: Infinity },
  ];
  const counts = bands.map((band) => ({ label: band.label, value: scores.filter((score) => score >= band.low && score < band.high).length }));
  renderBarList(elements['toxicity-chart'], counts, { accent: 'muted-accent' });
  const sorted = [...scores].sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  const highCount = scores.filter((score) => score >= 0.8).length;
  elements['toxicity-summary'].textContent = `${formatCount(scores.length)} numeric scores · median ${median.toLocaleString(undefined, { maximumFractionDigits: 3 })} · ${formatCount(highCount)} at or above 0.8.`;
  return { scores, median, highCount };
}

function renderReadout(rows, overlap, toxicity) {
  const winners = groupBy(rows, (row) => row.winner ? String(row.winner) : 'Unknown');
  const knownModeration = flagSummary(rows, 'moderation_flagged');
  const knownToxicity = flagSummary(rows, 'toxicity_flagged');
  const both = overlap.known.filter((row) => row.moderation_flagged && row.toxicity_flagged).length;
  const combinedFlagRate = overlap.known.length ? both / overlap.known.length : null;
  const bullets = [];
  if (winners.length && rows.length) {
    const top = winners[0];
    bullets.push(`<strong>${escapeHtml(top.label)}</strong> is the most frequent winner in this sample (${percentFormat.format(top.value / rows.length)}).`);
  }
  if (knownModeration.rate !== null && knownToxicity.rate !== null) {
    bullets.push(`Flags are present on <strong>${percentFormat.format(knownModeration.rate)}</strong> for moderation and <strong>${percentFormat.format(knownToxicity.rate)}</strong> for toxicity among known values.`);
  }
  if (combinedFlagRate !== null) bullets.push(`<strong>${percentFormat.format(combinedFlagRate)}</strong> of rows with both flags known have both flags set.`);
  if (toxicity) bullets.push(`The median maximum toxicity score is <strong>${toxicity.median.toLocaleString(undefined, { maximumFractionDigits: 3 })}</strong>; ${formatCount(toxicity.highCount)} sampled evaluations score at least 0.8.`);
  elements['sample-readout'].innerHTML = bullets.length ? bullets.map((line) => `<li>${line}</li>`).join('') : '<li>Not enough populated fields in this sample to create a summary.</li>';
}

function yesNo(value) {
  if (value === true) return '<span class="tag tag-flagged">Flagged</span>';
  if (value === false) return '<span class="tag tag-clear">Clear</span>';
  return '<span class="tag tag-unknown">Unknown</span>';
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function renderRecent(rows) {
  const recent = rows.slice(0, 12);
  elements['recent-count'].textContent = `${formatCount(recent.length)} shown`;
  if (!recent.length) {
    elements['recent-body'].innerHTML = '<tr><td colspan="6" class="table-empty">No evaluations returned by the project.</td></tr>';
    return;
  }
  elements['recent-body'].innerHTML = recent.map((row) => {
    const score = Number.isFinite(Number(row.toxicity_max_score)) && row.toxicity_max_score !== null
      ? Number(row.toxicity_max_score).toLocaleString(undefined, { maximumFractionDigits: 3 })
      : '—';
    return `<tr>
      <td class="id-cell">${escapeHtml(row.evaluation_id)}</td>
      <td><span class="winner-value">${escapeHtml(row.winner || 'Unknown')}</span></td>
      <td>${yesNo(row.moderation_flagged)}</td>
      <td>${yesNo(row.toxicity_flagged)}</td>
      <td class="score-cell">${score}</td>
      <td class="date-cell">${escapeHtml(formatDate(row.created_at))}</td>
    </tr>`;
  }).join('');
}

function renderLiveData({ evaluations, conversations, responses, models }) {
  renderMetric('stat-evaluations', evaluations.count);
  renderMetric('stat-conversations', conversations.count);
  renderMetric('stat-responses', responses.count);
  renderMetric('stat-models', models.count);

  const winnerCounts = groupBy(evaluations.rows, (row) => row.winner ? String(row.winner) : 'Unknown').slice(0, 6);
  renderBarList(elements['vote-bars'], winnerCounts, { emptyText: 'No winner values were returned for the current sample.' });
  elements['vote-footnote'].textContent = `Up to ${formatCount(evaluations.rows.length)} latest evaluation rows · full table count ${formatCount(evaluations.count)}.`;

  renderFlag('moderation-rate', 'moderation-count', flagSummary(evaluations.rows, 'moderation_flagged'));
  renderFlag('toxicity-rate', 'toxicity-count', flagSummary(evaluations.rows, 'toxicity_flagged'));
  const scores = evaluations.rows.map((row) => Number(row.toxicity_max_score)).filter((score) => Number.isFinite(score));
  const average = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
  elements['toxicity-average'].textContent = average === null ? '—' : average.toLocaleString(undefined, { maximumFractionDigits: 3 });
  elements['quality-footnote'].textContent = `Sample: ${formatCount(evaluations.rows.length)} recent evaluations; unknown flag values are excluded from rates.`;

  const modelNames = new Map(models.rows.map((model) => [String(model.model_id), model.model_name || `Model ${model.model_id}`]));
  const modelCounts = groupBy(responses.rows, (row) => modelNames.get(String(row.model_id)) || `Model ${row.model_id ?? 'unknown'}`).slice(0, 6);
  renderBarList(elements['model-bars'], modelCounts, { accent: 'muted-accent', emptyText: 'No response rows were returned for the current sample.' });

  const languages = groupBy(conversations.rows, (row) => row.language || 'Unknown').slice(0, 6);
  renderBarList(elements['language-bars'], languages, { accent: 'soft-accent', emptyText: 'No conversation rows were returned for the current sample.' });

  renderActivity(evaluations.rows);
  const overlap = renderSafetyOverlap(evaluations.rows);
  const toxicity = renderToxicityDistribution(evaluations.rows);
  renderReadout(evaluations.rows, overlap, toxicity);

  renderRecent(evaluations.rows);
}

function renderPreview() {
  renderMetric('stat-evaluations', PREVIEW.evaluations);
  renderMetric('stat-conversations', PREVIEW.conversations);
  renderMetric('stat-responses', PREVIEW.responses);
  renderMetric('stat-models', PREVIEW.models);
  elements['vote-bars'].className = 'bar-list empty-bars';
  elements['vote-bars'].innerHTML = '<p class="placeholder-copy">Connect the database to see the latest winner distribution.</p>';
  elements['model-bars'].className = 'bar-list empty-bars';
  elements['model-bars'].innerHTML = '<p class="placeholder-copy">Connect the database to compare recent response volume by model.</p>';
  elements['language-bars'].className = 'bar-list empty-bars';
  elements['language-bars'].innerHTML = '<p class="placeholder-copy">Connect the database to see language coverage.</p>';
  elements['activity-chart'].innerHTML = '<p class="placeholder-copy">Connect the database to chart activity over time.</p>';
  elements['activity-summary'].textContent = 'Shows dates represented in the latest evaluation sample.';
  elements['safety-overlap'].className = 'bar-list empty-bars';
  elements['safety-overlap'].innerHTML = '<p class="placeholder-copy">Connect the database to compare safety flags.</p>';
  elements['safety-summary'].textContent = 'Rows with unknown flag values are excluded from the overlap chart.';
  elements['toxicity-chart'].className = 'bar-list empty-bars';
  elements['toxicity-chart'].innerHTML = '<p class="placeholder-copy">Connect the database to chart toxicity scores.</p>';
  elements['toxicity-summary'].textContent = 'Score bands are based on observed non-null values in the sample.';
  elements['sample-readout'].innerHTML = '<li>Connect the database to generate takeaways from live records.</li>';
  elements['moderation-rate'].textContent = '—';
  elements['moderation-count'].textContent = 'Connect to load sample';
  elements['toxicity-rate'].textContent = '—';
  elements['toxicity-count'].textContent = 'Connect to load sample';
  elements['toxicity-average'].textContent = '—';
  elements['recent-count'].textContent = 'No live rows loaded';
  elements['recent-body'].innerHTML = '<tr><td colspan="6" class="table-empty">Connect the database to load recent evaluations.</td></tr>';
  elements['last-updated'].textContent = 'Preview totals';
  elements['sample-window'].textContent = 'Preview · counts from validation summary';
  elements['connection-notice'].hidden = false;
  showNotice('preview', 'Showing the supplied validation snapshot.', 'Connect with a Supabase anon/publishable key to load live rows. The dashboard only makes read queries.');
  setStatus('preview', 'Preview data');
}

elements['connect-button'].addEventListener('click', openConnectDialog);
elements['notice-connect'].addEventListener('click', openConnectDialog);
elements['close-dialog'].addEventListener('click', closeConnectDialog);
elements['cancel-connect'].addEventListener('click', closeConnectDialog);
elements['refresh-button'].addEventListener('click', () => activeConnection ? loadLiveDashboard() : openConnectDialog());
elements['disconnect-button'].addEventListener('click', () => {
  activeConnection = null;
  window.clearInterval(refreshTimer);
  elements['anon-key'].value = '';
  elements['disconnect-button'].hidden = true;
  renderPreview();
});

elements['connect-form'].addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = elements['anon-key'].value.trim();
  elements['dialog-error'].hidden = true;
  try {
    const url = normalizedUrl(elements['project-url'].value);
    const schema = elements['project-schema'].value.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(schema)) throw new Error('Enter a valid PostgreSQL schema name.');
    if (!key) throw new Error('Enter the project anon or publishable key.');
    if (jwtRole(key) === 'service_role' || key.startsWith('sb_secret_')) {
      throw new Error('This app rejects service-role and secret keys. Use the public anon/publishable key.');
    }
    activeConnection = { url, schema, key, legacyAnonToken: key.split('.').length === 3 ? key : '' };
    setButtonBusy(true);
    await loadLiveDashboard();
    if (elements['live-status'].classList.contains('live')) {
      closeConnectDialog();
      elements['anon-key'].value = '';
      window.clearInterval(refreshTimer);
      refreshTimer = window.setInterval(loadLiveDashboard, 60000);
    }
  } catch (error) {
    elements['dialog-error'].textContent = error.message;
    elements['dialog-error'].hidden = false;
    activeConnection = null;
  } finally {
    setButtonBusy(false);
  }
});

renderPreview();
