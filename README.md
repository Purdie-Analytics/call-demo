# Call Insights

**Live demo:** https://purdie-analytics.github.io/call-demo/ ("Ask your data" is hidden there because it needs the local API server, see below)

A dashboard where a business can review the calls its AI voice agent handled: headline metrics, trends, topic
breakdowns, and a searchable call log with a full transcript and analysis for every call.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build in dist/
```

## Pages

- **Overview**: calls handled, containment rate, escalation rate, average handle time and share of callers ending
  positive, each compared with the previous period. Below that: call volume, outcome mix, containment trend,
  caller sentiment at the start vs the end of calls, a topic table, and a weekday-by-hour heatmap. Clicking an
  outcome or a topic opens the matching calls.
- **Calls**: filter by date range, topic, outcome, sentiment or flagged calls. You can also search, sort, page
  through results and export to CSV.
- **Call detail**: the transcript with timestamps and per-turn caller sentiment, a sentiment-over-time chart
  (click a point to jump to that turn), the outcome, topic and flags. Use ← and → to step through the filtered list.

Filters are kept in the URL, so any view can be bookmarked or shared.

## Ask your data (AI demo)

The **Ask** page (`/ask`) lets you ask questions about the calls in plain English, for example "Which topics have the
highest escalation rate?". Claude turns the question into SQL and runs it against the call data. It then answers in
a few sentences, with a chart when one helps, the result table and the SQL it used.

It needs a small local API (`server/`) and an Anthropic API key:

```bash
echo 'ANTHROPIC_API_KEY=sk-ant-...' > .env.local   # git-ignored; never commit it
npm run dev:all                                     # API on :8787 + app on http://localhost:5173
```

`npm run server` starts only the API. Vite proxies `/api` to it. Without a key, the page shows "Add
ANTHROPIC_API_KEY to .env.local to enable this demo" and the rest of the app works as usual.

How it works: on startup the server loads `public/data/calls.json` into an in-memory SQLite table (`node:sqlite`,
no native dependencies), with extra columns such as `week`, `hour`, `contained` and `upset`. `POST /api/ask` runs a
Claude tool-use loop. Claude can call `run_sql` up to 4 times, then must answer through a `final_answer` tool. The
server checks that answer. It re-runs the final SQL itself, so the table always comes from the database and never
from text the model wrote. Queries run in a child process that only allows `SELECT`, adds a row limit and stops any
query after 4 seconds.

Optional settings in `.env.local`:

| Variable | Default | Purpose |
|---|---|---|
| `ASK_MODEL` | `claude-opus-5-5` | Claude model |
| `ASK_EFFORT` | `low` | Effort level (`low`, `medium`, `high`). Higher is slower but more careful |
| `ASK_SPEED` | (unset) | `fast` turns on fast mode for lower latency, at a higher price per token |
| `PORT` | `8787` | API port. If you change it, also change the proxy in `vite.config.ts` |

The static build (`npm run build`) does not include the API, so it leaves out the Ask page, its menu item and its card on
the hub. They always show in `npm run dev`. If you host the API next to the build, set `VITE_ENABLE_ASK=true` when building
to bring them back (`src/lib/features.ts`).

## Data

Source: [talkmap/telecom-conversation-corpus](https://huggingface.co/datasets/talkmap/telecom-conversation-corpus)
(MIT). These are synthetic customer-service calls for a fictional carrier, "Union Mobile", with per-turn
timestamps. This project uses the first ~9,000 conversations (Sep to Dec 2023).

The corpus has no labels, so `scripts/build_data.py` derives them from each transcript:

| Field | How it is derived |
|---|---|
| Duration, turns, AI talk share | Turn timestamps and word counts |
| Topic | Keyword scoring on the caller's first two turns |
| Sentiment (start / end / per turn) | [VADER](https://github.com/cjhutto/vaderSentiment) compound score on caller turns |
| Outcome | Phrase rules: escalation and hand-off, follow-up or ticket, unhappy ending, cancellation done or retained |
| Flags | Repeat contact, asked for a human, sentiment dropped, needs review |

These labels are heuristics. They are good enough for a demo but not ground truth. For production you would get
these fields from your voice-agent platform or classify calls with an LLM.

To rebuild the data:

```bash
python3 -m venv scripts/.venv && scripts/.venv/bin/pip install vaderSentiment
mkdir -p data/raw
# first ~30 MB of the corpus (~9k calls); drop the -r flag for all 200k
curl -L -r 0-30000000 -o data/raw/telecom_part.csv \
  https://huggingface.co/datasets/talkmap/telecom-conversation-corpus/resolve/main/telecom_200k.csv
scripts/.venv/bin/python scripts/build_data.py data/raw/telecom_part.csv public/data
```

The output goes to `public/data/calls.json`, which holds one summary row per call. Transcripts are written to
`public/data/transcripts/<first two id chars>.json`, sharded so the detail page loads only about 90 KB.

## Using your own calls

Write the same two JSON shapes (see `src/lib/types.ts`) from your call platform's export or API, and the UI works
unchanged. To serve live data, replace the two `fetch` calls in `src/lib/data.ts` with your API endpoints.
