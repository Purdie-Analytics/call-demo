// "Ask your data": a Claude tool-use loop over the `calls` table.
// Claude explores with `run_sql`, then answers through a `final_answer` tool call, which is validated
// here. The result table is always produced by re-running the SQL server-side, never typed by the model.
import Anthropic from '@anthropic-ai/sdk'
import { runSql } from './sql-runner.js'

export const MODEL = process.env.ASK_MODEL || 'claude-opus-5-5'
// Low effort keeps live-demo latency down; this is a short analytical task, not long agentic work.
const EFFORT = process.env.ASK_EFFORT || 'low'
const SPEED = process.env.ASK_SPEED === 'fast' ? 'fast' : undefined
// Server-side refusal fallback is supported on these models (not on Haiku).
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'])
const USE_FALLBACKS = FALLBACK_MODELS.has(MODEL) && process.env.ASK_FALLBACKS !== '0'

const MAX_SQL_CALLS = 4 // run_sql calls per question
const MAX_TURNS = 7 // model round trips per question
const ROWS_FOR_MODEL = 60
const ROWS_FOR_UI = 200
const MAX_HISTORY = 6

export class AskError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const TOOLS = [
  {
    name: 'run_sql',
    description:
      'Run one read-only SQLite SELECT (or WITH ... SELECT) against the `calls` table and get the rows back as JSON. ' +
      `At most ${ROWS_FOR_MODEL} rows are returned, so aggregate (GROUP BY) rather than listing raw calls. ` +
      'Writes, PRAGMA and multiple statements are rejected. Queries time out after a few seconds.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'A single SQLite SELECT statement.' },
      },
      required: ['sql'],
      additionalProperties: false,
    },
  },
  {
    name: 'final_answer',
    description:
      'Deliver the answer to the user. Call this exactly once, as your last action, after you have the numbers. ' +
      'The server re-runs `sql` to build the result table shown under the answer.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        answer: {
          type: 'string',
          description:
            'Plain-English answer in 2-4 short sentences, plain text (no markdown, no bullet points). Lead with the direct answer and cite the key numbers.',
        },
        sql: {
          anyOf: [{ type: 'string' }, { type: 'null' }],
          description:
            'The single SELECT whose result best supports the answer (it becomes the table and chart data). Must be one you already ran successfully. null only if the question needs no data.',
        },
        chart: {
          anyOf: [
            {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['bar', 'line'] },
                x: { type: 'string', description: 'Result column for the x axis (category or time).' },
                y: { type: 'string', description: 'Numeric result column for the y axis.' },
                title: { type: 'string', description: 'Short chart title, e.g. "Escalation rate by topic".' },
              },
              required: ['type', 'x', 'y', 'title'],
              additionalProperties: false,
            },
            { type: 'null' },
          ],
          description:
            'A chart of the `sql` result, or null. Use "line" for trends over time (week, call_date, month, hour), "bar" to compare categories. ' +
            'Use null when the result is a single number, has fewer than 3 rows, or a chart would not add anything.',
        },
      },
      required: ['answer', 'sql', 'chart'],
      additionalProperties: false,
    },
  },
]

function systemPrompt(schema) {
  return `You are the "Ask your data" analyst inside Call Insights, a dashboard by Purdie Analytics. Business users ask questions in plain English about the calls their AI voice agent handled, and you answer from the data.

How to work:
1. Use run_sql to compute what you need. One well-aimed aggregate query is usually enough; use at most ${MAX_SQL_CALLS} queries in total.
2. Then call final_answer exactly once. Do not answer in plain text; the user only sees what you put in final_answer.

Database (SQLite):
${schema}

Data notes:
- Calls run from 2023-09-01 to 2023-12-30 and only between 08:00 and 17:59 UTC, so hour is 8-17. The first week (starting 2023-08-28) and the last week (starting 2023-12-25) are partial weeks; mention this if it affects a weekly trend.
- Topic, outcome, sentiment and flags are heuristic labels derived from synthetic transcripts. They are fine for spotting patterns but are not ground truth; don't over-claim precision.
- "Containment" = AVG(contained); "escalation rate" = AVG(escalated); "frustrated / upset callers" = upset = 1; "handle time" = duration.

Writing SQL:
- Express rates as percentages with one decimal, in a column ending in _pct, e.g. ROUND(100.0 * AVG(escalated), 1) AS escalation_rate_pct.
- Use readable snake_case aliases (calls, avg_handle_time_min, ...). Round averages (ROUND(x, 1) or ROUND(x, 2)).
- Include the call count next to rates so small groups are visible. Order results meaningfully (time ascending for trends; largest first for rankings; weekday by weekday_num).
- Text values must match the allowed values exactly (e.g. topic = 'Billing & payments').

Writing the answer:
- 2-4 short sentences of plain text for a business reader. Lead with the direct answer, then the supporting numbers. No markdown, no SQL in the answer text, no hedging boilerplate.
- If a group is small (under ~100 calls), say so. If the question can't be answered from this table (e.g. revenue, customer age), say what the data can show instead and set sql to the closest useful query, or null.
- If the question is unrelated to the call data, politely say you can only answer questions about these calls, with sql and chart null.
- Follow-up questions may refer to earlier questions in the conversation; resolve "that" / "those" from context.`
}

/** Turn validated history entries into alternating user/assistant messages. */
function historyMessages(history) {
  const msgs = []
  for (const h of history.slice(-MAX_HISTORY)) {
    msgs.push({ role: 'user', content: h.question })
    msgs.push({ role: 'assistant', content: h.sql ? `${h.answer}\n\n(SQL used: ${h.sql})` : h.answer })
  }
  return msgs
}

export function validateRequest(body) {
  if (!body || typeof body !== 'object') throw new AskError(400, 'bad_request', 'Expected a JSON body.')
  const question = typeof body.question === 'string' ? body.question.trim() : ''
  if (!question) throw new AskError(400, 'bad_request', 'Please type a question.')
  if (question.length > 500) throw new AskError(400, 'bad_request', 'Please keep questions under 500 characters.')
  const history = []
  if (body.history !== undefined) {
    if (!Array.isArray(body.history)) throw new AskError(400, 'bad_request', '`history` must be an array.')
    for (const h of body.history.slice(-MAX_HISTORY)) {
      if (!h || typeof h.question !== 'string' || typeof h.answer !== 'string') continue
      history.push({
        question: h.question.slice(0, 500),
        answer: h.answer.slice(0, 2000),
        sql: typeof h.sql === 'string' ? h.sql.slice(0, 4000) : null,
      })
    }
  }
  return { question, history }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

/** Keep a chart only if it points at real columns and the y column is numeric. */
function validateChart(chart, table) {
  if (!chart || typeof chart !== 'object' || !table) return null
  const { type, x, y } = chart
  if (type !== 'bar' && type !== 'line') return null
  const xi = table.columns.indexOf(x)
  const yi = table.columns.indexOf(y)
  if (xi < 0 || yi < 0 || xi === yi) return null
  if (table.rows.length < 2) return null
  if (!table.rows.every((r) => r[yi] === null || isNum(r[yi]))) return null
  if (!table.rows.some((r) => isNum(r[yi]))) return null
  const title = typeof chart.title === 'string' && chart.title.trim() ? chart.title.trim().slice(0, 120) : `${y} by ${x}`
  return { type, x, y, title }
}

function cleanAnswer(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim()
    .slice(0, 1500)
}

async function finalize(input, runs) {
  const answer = typeof input?.answer === 'string' ? cleanAnswer(input.answer) : ''
  if (!answer) throw new AskError(502, 'bad_answer', 'The model returned an empty answer. Please try again.')

  let sql = null
  let table = null
  if (typeof input.sql === 'string' && input.sql.trim()) {
    const r = await runSql(input.sql, { maxRows: ROWS_FOR_UI })
    if (r.ok) {
      sql = r.sql
      table = { columns: r.columns, rows: r.rows, truncated: r.truncated }
    }
  }
  // If the final SQL didn't run, fall back to the last query that did.
  if (!table && input.sql !== null) {
    const last = runs.findLast((r) => r.ok)
    if (last) {
      const r = await runSql(last.sql, { maxRows: ROWS_FOR_UI })
      if (r.ok) {
        sql = r.sql
        table = { columns: r.columns, rows: r.rows, truncated: r.truncated }
      }
    }
  }
  return { answer, sql, table, chart: validateChart(input.chart, table) }
}

function sqlToolResult(r) {
  if (!r.ok) return { content: `Error: ${r.error}`, is_error: true }
  return {
    content: JSON.stringify({
      columns: r.columns,
      rows: r.rows,
      ...(r.truncated ? { note: `Only the first ${ROWS_FOR_MODEL} rows are shown; aggregate further if you need all of them.` } : {}),
    }),
  }
}

/**
 * Answer one question. Returns {answer, sql, table, chart, meta}. Throws AskError for anything the UI
 * should show as an error; Anthropic SDK errors are mapped in index.js.
 */
export async function ask({ question, history }, { client, schema, signal }) {
  const t0 = Date.now()
  const messages = [...historyMessages(history), { role: 'user', content: question }]
  const runs = []
  const usage = { input: 0, output: 0, cacheRead: 0 }
  let nudged = false

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await client.beta.messages.create(
      {
        model: MODEL,
        max_tokens: 16000,
        system: systemPrompt(schema),
        tools: TOOLS,
        tool_choice: { type: 'auto' },
        messages,
        output_config: { effort: EFFORT },
        cache_control: { type: 'ephemeral' },
        ...(SPEED ? { speed: SPEED } : {}),
        ...(USE_FALLBACKS ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
      },
      { signal },
    )
    usage.input += res.usage?.input_tokens ?? 0
    usage.output += res.usage?.output_tokens ?? 0
    usage.cacheRead += res.usage?.cache_read_input_tokens ?? 0

    if (res.stop_reason === 'refusal') {
      throw new AskError(422, 'refused', "Claude declined to answer that question. Try rephrasing it as a question about the call data.")
    }
    // Keep the assistant turn exactly as returned (thinking blocks included) so the loop stays valid.
    messages.push({ role: 'assistant', content: res.content })
    const uses = res.content.filter((b) => b.type === 'tool_use')

    const final = uses.find((b) => b.name === 'final_answer')
    if (final) {
      const out = await finalize(final.input, runs)
      return { ...out, meta: { model: res.model ?? MODEL, queries: runs.length, ms: Date.now() - t0, usage } }
    }

    if (res.stop_reason === 'max_tokens') {
      throw new AskError(502, 'too_long', 'The answer got cut off. Please try a narrower question.')
    }

    if (!uses.length) {
      if (nudged) break
      nudged = true
      messages.push({ role: 'user', content: 'Please deliver your answer now by calling the final_answer tool.' })
      continue
    }

    const results = []
    for (const use of uses) {
      if (use.name !== 'run_sql') {
        results.push({ type: 'tool_result', tool_use_id: use.id, content: `Unknown tool ${use.name}`, is_error: true })
        continue
      }
      if (runs.length >= MAX_SQL_CALLS) {
        results.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: 'Query limit reached. Call final_answer now with what you have.',
          is_error: true,
        })
        continue
      }
      const r = await runSql(use.input?.sql, { maxRows: ROWS_FOR_MODEL })
      runs.push(r)
      results.push({ type: 'tool_result', tool_use_id: use.id, ...sqlToolResult(r) })
    }
    messages.push({ role: 'user', content: results })
  }

  throw new AskError(502, 'no_answer', "Claude couldn't settle on an answer for that one. Try rephrasing the question.")
}

export function makeClient(apiKey) {
  return new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 })
}
