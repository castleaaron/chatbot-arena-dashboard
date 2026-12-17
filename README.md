# Chatbot Arena data dashboard

A small read-only dashboard for the Chatbot Arena Supabase project. It issues REST `GET` requests to `evaluations`, `conversations`, `responses`, and `models`.

Public site: https://castleaaron.github.io/chatbot-arena-dashboard/

## Run it

1. Install Node.js 18 or newer if it is not already installed.
2. From this folder, run `node server.mjs`.
3. Open `http://127.0.0.1:4173`.
4. Choose **Connect database**, enter the project anon/publishable key, and use the schema exposed by the project's Data API settings. The URL is prefilled and the schema defaults to `arena`.

The preview numbers (20 models, 33,000 evaluations, 66,000 conversations, 157,264 messages) are from the validation summary supplied with the project. They are labeled as preview data until a database connection succeeds.

## Access and key safety

- Use only the public anon/publishable key. The connect form rejects recognizable service-role and secret keys.
- The key stays in browser memory for the current tab session; it is not saved to disk or local storage. Disconnect or close the tab to clear it.
- The dashboard only sends read requests. The Supabase project must expose the selected schema and permit `SELECT` on the four queried tables for the anon role through its Row Level Security policies.
- For the supplied project, the API schema is `arena`. The `anon` role needs `USAGE` on that schema before it can query the dashboard tables.
- A public-key dashboard uses the `anon` role. Any `anon` `SELECT` policy makes matching rows readable to unauthenticated callers, so only add public-read policies when the dataset is intended to be public.
- If a table is not readable, the dashboard shows the Supabase error and does not fall back to fabricated analytics.
- If Supabase reports that a table is missing from the schema cache, check the schema name and exposed-schema settings. For newly created tables, refresh PostgREST with `NOTIFY pgrst, 'reload schema';` in the SQL Editor.
- The dashboard samples up to the most recent 1,000 rows for winner, moderation, toxicity, model-volume, language and recent-evaluation panels. The four headline row totals use exact PostgREST counts.

## Data shown

- Exact counts for models, evaluations, conversations and responses.
- Winner distribution in the recent evaluation sample.
- Evaluation-level moderation and toxicity flags, excluding unknown values from rates.
- Evaluation-field completeness, moderation/toxicity overlap, toxicity-score distribution, and a sample readout.
- Recent response volume by model and conversation language.
- The latest 12 evaluation records.

GitHub Pages serves the static dashboard from this repository. The local Node server is for development and binds to `127.0.0.1` only. No Supabase key is included in the repository; each visitor enters the project's public key in their own browser session.
