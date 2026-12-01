// Builds the in-memory SQLite `calls` table from public/data/calls.json and describes it for the model.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DatabaseSync, constants as C } from 'node:sqlite'

export const CALLS_PATH = fileURLToPath(new URL('../public/data/calls.json', import.meta.url))

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const FLAG_COLUMNS = {
  'Repeat contact': 'flag_repeat_contact',
  'Asked for a human': 'flag_asked_for_human',
  'Sentiment dropped': 'flag_sentiment_dropped',
  'Needs review': 'flag_needs_review',
}
// Same definitions as the dashboard (src/lib/metrics.ts).
const CONTAINED = new Set(['Resolved', 'Retained'])
const POSITIVE_END = 0.3
const NEGATIVE = -0.05

/** Column name, SQL type and meaning. Allowed values are filled in from the data at startup. */
const COLUMNS = [
  ['id', 'TEXT', 'Call id (12 hex chars). Primary key.'],
  ['start_ts', 'TEXT', "Call start, ISO 8601 UTC, e.g. '2023-09-01T08:11:43Z'."],
  ['call_date', 'TEXT', "Call date (UTC), 'YYYY-MM-DD'."],
  ['week', 'TEXT', "Monday that starts the call's week (UTC), 'YYYY-MM-DD'. Use for week-by-week trends."],
  ['month', 'TEXT', "'YYYY-MM'."],
  ['hour', 'INTEGER', 'Hour of day the call started, 0-23 (UTC).'],
  ['weekday', 'TEXT', "Day name: 'Mon','Tue','Wed','Thu','Fri','Sat','Sun'. Sort by weekday_num."],
  ['weekday_num', 'INTEGER', '1 = Monday ... 7 = Sunday.'],
  ['duration_sec', 'INTEGER', 'Call length in seconds (handle time).'],
  ['duration_min', 'REAL', 'Call length in minutes.'],
  ['turns', 'INTEGER', 'Number of conversation turns (caller + agent).'],
  ['topic', 'TEXT', 'Why the customer called (one topic per call).'],
  ['outcome', 'TEXT', 'How the call ended.'],
  ['contained', 'INTEGER', "1 if the AI agent finished the job without a human (outcome 'Resolved' or 'Retained'), else 0. AVG(contained) = containment rate."],
  ['escalated', 'INTEGER', "1 if outcome = 'Escalated' (handed to a human team, technician or store), else 0. AVG(escalated) = escalation rate."],
  ['sentiment', 'TEXT', 'Overall caller sentiment label for the call.'],
  ['sent_avg', 'REAL', 'Average caller sentiment score over the call, -1 (very negative) to +1 (very positive).'],
  ['sent_start', 'REAL', "Caller sentiment score over the caller's first two turns, -1..+1."],
  ['sent_end', 'REAL', "Caller sentiment score over the caller's last two turns, -1..+1."],
  ['upset', 'INTEGER', "1 if the caller was upset/frustrated (sentiment = 'negative' or sent_start <= -0.05), else 0. Matches the dashboard's 'Upset at start' metric. Use for frustrated / angry / unhappy callers."],
  ['positive_end', 'INTEGER', '1 if the caller ended positive (sent_end >= 0.3), else 0.'],
  ['agent_share', 'REAL', 'Share of words spoken by the AI agent, 0..1.'],
  ['agent_name', 'TEXT', 'Name the AI agent used on the call (synthetic; thousands of distinct values, so not useful for grouping). May be NULL.'],
  ['caller_name', 'TEXT', 'Caller first name if given (synthetic). May be NULL.'],
  ['reason', 'TEXT', "The caller's opening statement, free text. Search with LIKE '%word%' (case-insensitive for ASCII)."],
  ['flags', 'TEXT', "Comma-separated review flags, '' if none."],
  ['flag_count', 'INTEGER', 'Number of flags on the call.'],
  ['flagged', 'INTEGER', '1 if the call has any flag, else 0.'],
  ['flag_repeat_contact', 'INTEGER', "1 if flagged 'Repeat contact' (caller said they had called before about this)."],
  ['flag_asked_for_human', 'INTEGER', "1 if flagged 'Asked for a human' (caller asked for a person)."],
  ['flag_sentiment_dropped', 'INTEGER', "1 if flagged 'Sentiment dropped' (caller got noticeably more negative during the call)."],
  ['flag_needs_review', 'INTEGER', "1 if flagged 'Needs review' (worth a QA listen)."],
]

const ENUM_COLUMNS = ['topic', 'outcome', 'sentiment']

export function loadCalls() {
  return JSON.parse(readFileSync(CALLS_PATH, 'utf8'))
}

function toRow(c) {
  const d = new Date(c.start)
  const dow = d.getUTCDay()
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((dow + 6) % 7)))
  const flags = Array.isArray(c.flags) ? c.flags : []
  const row = {
    id: c.id,
    start_ts: c.start,
    call_date: d.toISOString().slice(0, 10),
    week: monday.toISOString().slice(0, 10),
    month: d.toISOString().slice(0, 7),
    hour: d.getUTCHours(),
    weekday: WEEKDAYS[dow],
    weekday_num: dow === 0 ? 7 : dow,
    duration_sec: c.dur,
    duration_min: Math.round((c.dur / 60) * 100) / 100,
    turns: c.turns,
    topic: c.topic,
    outcome: c.outcome,
    contained: CONTAINED.has(c.outcome) ? 1 : 0,
    escalated: c.outcome === 'Escalated' ? 1 : 0,
    sentiment: c.sent,
    sent_avg: c.sAvg,
    sent_start: c.sStart,
    sent_end: c.sEnd,
    upset: c.sent === 'negative' || c.sStart <= NEGATIVE ? 1 : 0,
    positive_end: c.sEnd >= POSITIVE_END ? 1 : 0,
    agent_share: c.agentShare,
    agent_name: c.agent ?? null,
    caller_name: c.customer ?? null,
    reason: c.reason ?? '',
    flags: flags.join(', '),
    flag_count: flags.length,
    flagged: flags.length ? 1 : 0,
  }
  for (const [label, col] of Object.entries(FLAG_COLUMNS)) row[col] = flags.includes(label) ? 1 : 0
  return row
}

/** Load the calls into a fresh in-memory database, then lock it down to read-only SELECTs. */
export function buildDatabase(data = loadCalls()) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE calls (${COLUMNS.map(([n, t]) => `${n} ${t}${n === 'id' ? ' PRIMARY KEY' : ''}`).join(', ')})`)
  const names = COLUMNS.map(([n]) => n)
  const insert = db.prepare(`INSERT INTO calls (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
  db.exec('BEGIN')
  for (const c of data.calls) {
    const row = toRow(c)
    insert.run(...names.map((n) => row[n]))
  }
  db.exec('COMMIT')
  for (const col of ['call_date', 'week', 'topic', 'outcome', 'hour']) db.exec(`CREATE INDEX idx_${col} ON calls(${col})`)

  // From here on the connection only ever reads: anything other than SELECT / reading columns /
  // calling functions / recursive CTEs is refused at prepare time (no writes, PRAGMA, ATTACH, ...).
  db.enableDefensive(true)
  const allowed = new Set([C.SQLITE_SELECT, C.SQLITE_READ, C.SQLITE_FUNCTION, C.SQLITE_RECURSIVE])
  db.setAuthorizer((action) => (allowed.has(action) ? C.SQLITE_OK : C.SQLITE_DENY))
  return db
}

/** Schema text for the system prompt: columns, meanings and the allowed values seen in the data. */
export function describeSchema(db, meta) {
  const values = {}
  for (const col of ENUM_COLUMNS) {
    values[col] = db
      .prepare(`SELECT ${col} AS v, COUNT(*) AS n FROM calls GROUP BY ${col} ORDER BY n DESC`)
      .all()
      .map((r) => `'${r.v}' (${r.n})`)
      .join(', ')
  }
  const range = db
    .prepare('SELECT COUNT(*) AS n, MIN(call_date) AS lo, MAX(call_date) AS hi, MIN(week) AS wlo, MAX(week) AS whi FROM calls')
    .get()
  const lines = COLUMNS.map(([n, t, desc]) => {
    const allowed = values[n] ? ` Values (with call counts): ${values[n]}.` : ''
    return `- ${n} ${t}: ${desc}${allowed}`
  })
  return [
    `Table \`calls\`: one row per call handled by ${meta.company}'s AI voice agent (${range.n} calls, ${range.lo} to ${range.hi}; weeks ${range.wlo} to ${range.whi}). All times are UTC.`,
    ...lines,
    `Flag labels in \`flags\`: ${Object.keys(FLAG_COLUMNS).map((f) => `'${f}'`).join(', ')}.`,
  ].join('\n')
}
