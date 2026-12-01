import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useData } from '../lib/context'
import { fmtInt } from '../lib/format'
import { TipBox } from '../components/ui'

/* ---------------- API shapes (see server/ask.js) ---------------- */

type Cell = string | number | null
interface ResultTable {
  columns: string[]
  rows: Cell[][]
  truncated: boolean
}
interface ChartSpec {
  type: 'bar' | 'line'
  x: string
  y: string
  title: string
}
interface AskResult {
  answer: string
  sql: string | null
  table: ResultTable | null
  chart: ChartSpec | null
  meta: { model: string; queries: number; ms: number }
}
interface AskFailure {
  message: string
  code: string
}
interface Entry {
  id: number
  question: string
  startedAt: number
  status: 'loading' | 'done' | 'error'
  result?: AskResult
  error?: AskFailure
}

const EXAMPLES = [
  'Which topics have the highest escalation rate?',
  'How did containment change week by week?',
  'Show me frustrated callers by hour of day',
  'Do upset callers get escalated more often?',
  'What is the average handle time for each outcome?',
  'Which weekday has the most callers asking for a human?',
]

const NOT_RUNNING: AskFailure = {
  code: 'offline',
  message: 'The Ask service isn’t running. Start it with npm run dev:all (or npm run server).',
}
const CLIENT_TIMEOUT_MS = 130_000

async function postAsk(question: string, history: { question: string; answer: string; sql: string | null }[], signal: AbortSignal) {
  let res: Response
  try {
    res = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question, history }),
      signal,
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw NOT_RUNNING
  }
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Non-JSON (e.g. the dev proxy's error page when the API is down, or a static host with no API).
    throw NOT_RUNNING
  }
  if (!res.ok) {
    const b = body as { error?: string; code?: string } | null
    throw { message: b?.error ?? `Request failed (${res.status}).`, code: b?.code ?? 'error' } satisfies AskFailure
  }
  return body as AskResult
}

/* ---------------- Formatting helpers ---------------- */

const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const fullDateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const numFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const pctFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** "escalation_rate_pct" -> "Escalation rate (%)" */
function prettyColumn(name: string) {
  const units: [RegExp, string][] = [
    [/_pct$/, ' (%)'],
    [/_min$/, ' (min)'],
    [/_sec$/, ' (sec)'],
  ]
  let unit = ''
  let base = name
  for (const [re, label] of units) {
    if (re.test(base)) {
      base = base.replace(re, '')
      unit = label
      break
    }
  }
  const words = base.replace(/_/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1) + unit
}

/** Table/tooltip value: percentages to one decimal, ISO dates as "Sep 4, 2023", hours as "08:00". */
function fmtValue(v: Cell, column: string) {
  if (v === null) return '–'
  if (typeof v === 'number') {
    if (column.endsWith('_pct')) return `${pctFmt.format(v)}%`
    if (column === 'hour' && Number.isInteger(v) && v >= 0 && v < 24) return `${String(v).padStart(2, '0')}:00`
    return numFmt.format(v)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return fullDateFmt.format(new Date(`${v}T00:00:00Z`))
  return v
}

/** Axis/tooltip label for an x value: dates read as "Sep 4", months as "Sep 2023", hours as "08:00". */
function fmtX(v: Cell, column: string) {
  if (v === null) return '–'
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return dayFmt.format(new Date(`${v}T00:00:00Z`))
    if (/^\d{4}-\d{2}$/.test(v)) return monthFmt.format(new Date(`${v}-01T00:00:00Z`))
    return v
  }
  if (/hour/.test(column) && Number.isInteger(v) && v >= 0 && v < 24) return `${String(v).padStart(2, '0')}:00`
  return numFmt.format(v)
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/* ---------------- Chart ---------------- */

const AXIS = { fontSize: 11.5, fill: 'var(--muted)' }

function AnswerChart({ spec, table }: { spec: ChartSpec; table: ResultTable }) {
  const xi = table.columns.indexOf(spec.x)
  const yi = table.columns.indexOf(spec.y)
  const data = table.rows.map((r) => ({ label: fmtX(r[xi], spec.x), y: typeof r[yi] === 'number' ? r[yi] : null }))
  const yName = prettyColumn(spec.y)
  const isPct = spec.y.endsWith('_pct')
  const tickY = (v: number) => (isPct ? `${numFmt.format(v)}%` : numFmt.format(v))
  const tooltip = (
    <Tooltip
      cursor={spec.type === 'line' ? { stroke: 'var(--axis)' } : { fill: 'var(--hover)' }}
      content={({ active, payload }) => {
        const d = payload?.[0]?.payload as { label: string; y: number | null } | undefined
        if (!active || !d) return null
        return <TipBox title={d.label} rows={[[yName, d.y === null ? '–' : fmtValue(d.y, spec.y)]]} />
      }}
    />
  )

  // Categories with long names (topics, outcomes) read best as horizontal bars.
  const categorical = table.rows.every((r) => typeof r[xi] === 'string' && !/^\d{4}-\d{2}/.test(r[xi] as string))
  const longest = Math.max(...data.map((d) => String(d.label).length))
  if (spec.type === 'bar' && categorical && (longest > 5 || data.length > 8) && data.length <= 30) {
    const labelWidth = Math.min(180, Math.max(56, Math.min(longest, 26) * 6.5 + 8))
    return (
      <ResponsiveContainer width="100%" height={data.length * 30 + 36}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, left: 0, bottom: 0 }} barCategoryGap={4}>
          <CartesianGrid horizontal={false} stroke="var(--grid)" />
          <XAxis type="number" tick={AXIS} tickLine={false} axisLine={false} tickFormatter={tickY} />
          <YAxis
            type="category"
            dataKey="label"
            tick={AXIS}
            tickLine={false}
            axisLine={{ stroke: 'var(--axis)' }}
            width={labelWidth}
            interval={0}
            tickFormatter={(v: string) => truncate(v, 26)}
          />
          {tooltip}
          <Bar dataKey="y" fill="var(--series)" radius={[0, 4, 4, 0]} maxBarSize={22} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    )
  }

  const common = {
    data,
    margin: { top: 8, right: 12, left: -8, bottom: 0 },
  }
  const xAxis = (
    <XAxis
      dataKey="label"
      tick={AXIS}
      tickLine={false}
      axisLine={{ stroke: 'var(--axis)' }}
      minTickGap={12}
      interval="preserveStartEnd"
      tickFormatter={(v: string) => truncate(String(v), 14)}
    />
  )
  const yAxis = (
    <YAxis
      tick={AXIS}
      tickLine={false}
      axisLine={false}
      width={52}
      tickFormatter={tickY}
      domain={spec.type === 'line' ? ['auto', 'auto'] : [0, 'auto']}
    />
  )
  return (
    <ResponsiveContainer width="100%" height={260}>
      {spec.type === 'line' ? (
        <LineChart {...common}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          {xAxis}
          {yAxis}
          {tooltip}
          <Line
            type="monotone"
            dataKey="y"
            stroke="var(--series)"
            strokeWidth={2}
            dot={data.length <= 24 ? { r: 3, stroke: 'var(--surface)', strokeWidth: 2, fill: 'var(--series)' } : false}
            activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2, fill: 'var(--series)' }}
            connectNulls
            isAnimationActive={false}
          />
        </LineChart>
      ) : (
        <BarChart {...common} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          {xAxis}
          {yAxis}
          {tooltip}
          <Bar dataKey="y" fill="var(--series)" radius={[4, 4, 0, 0]} maxBarSize={32} isAnimationActive={false} />
        </BarChart>
      )}
    </ResponsiveContainer>
  )
}

/* ---------------- Answer pieces ---------------- */

const PREVIEW_ROWS = 10

function ResultTableView({ table }: { table: ResultTable }) {
  const [all, setAll] = useState(false)
  const rows = all ? table.rows : table.rows.slice(0, PREVIEW_ROWS)
  const numeric = table.columns.map((c, i) => c !== 'hour' && table.rows.some((r) => typeof r[i] === 'number'))
  return (
    <div className="ask-table">
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {table.columns.map((c, i) => (
                <th key={i} className={numeric[i] ? 'r' : ''}>
                  {prettyColumn(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((v, ci) => (
                  <td key={ci} className={numeric[ci] ? 'r num' : ''}>
                    {fmtValue(v, table.columns[ci])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ask-table-foot">
        <span>
          {fmtInt(table.rows.length)}
          {table.truncated ? '+' : ''} {table.rows.length === 1 ? 'row' : 'rows'}
          {table.truncated ? ' (first 200 shown)' : ''}
        </span>
        {table.rows.length > PREVIEW_ROWS && (
          <button className="btn ghost" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${fmtInt(table.rows.length)} rows`}
          </button>
        )}
      </div>
    </div>
  )
}

function SqlBlock({ sql }: { sql: string }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sql)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked; the SQL is still visible to select */
    }
  }
  return (
    <div className="ask-sql">
      <div className="ask-sql-bar">
        <button className="btn ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Chevron open={open} />
          {open ? 'Hide SQL' : 'Show SQL'}
        </button>
        {open && (
          <button className="btn ghost" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
      {open && (
        <pre>
          <code>{sql}</code>
        </pre>
      )}
    </div>
  )
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [])
  return <span className="num">{Math.max(0, Math.floor((now - since) / 1000))}s</span>
}

function AnswerCard({ entry, onRetry }: { entry: Entry; onRetry: () => void }) {
  if (entry.status === 'loading') {
    return (
      <div className="card ask-answer ask-loading" role="status" aria-live="polite">
        <span className="ask-dots" aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span>
          Querying the call data… <Elapsed since={entry.startedAt} />
        </span>
      </div>
    )
  }
  if (entry.status === 'error' && entry.error) {
    const setup = entry.error.code === 'missing_key' || entry.error.code === 'offline' || entry.error.code === 'bad_key'
    return (
      <div className={`card ask-answer ask-error${setup ? ' setup' : ''}`} role="alert">
        <div className="ask-error-text">
          <strong>{setup ? 'The AI demo isn’t set up yet' : 'Couldn’t answer that'}</strong>
          <p>{entry.error.message}</p>
        </div>
        <button className="btn" onClick={onRetry}>
          Try again
        </button>
      </div>
    )
  }
  const r = entry.result!
  return (
    <div className="card ask-answer">
      <p className="ask-text">{r.answer}</p>
      {r.chart && r.table && (
        <figure className="ask-chart">
          <figcaption>{r.chart.title}</figcaption>
          <AnswerChart spec={r.chart} table={r.table} />
        </figure>
      )}
      {r.table && r.table.rows.length > 0 && <ResultTableView table={r.table} />}
      {r.table && r.table.rows.length === 0 && <p className="ask-meta">The query returned no rows.</p>}
      <div className="ask-foot">
        {r.sql ? <SqlBlock sql={r.sql} /> : <span />}
        <span className="ask-meta">
          {r.meta.queries} {r.meta.queries === 1 ? 'query' : 'queries'} · {(r.meta.ms / 1000).toFixed(1)}s
        </span>
      </div>
    </div>
  )
}

/* ---------------- Page ---------------- */

export default function Ask() {
  const { meta } = useData()
  const [entries, setEntries] = useState<Entry[]>([])
  const [draft, setDraft] = useState('')
  const [health, setHealth] = useState<AskFailure | null>(null)
  const nextId = useRef(1)
  const inflight = useRef<AbortController | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const busy = entries.some((e) => e.status === 'loading')

  // Check up front whether the API is running and has a key, so the presenter sees it before asking.
  useEffect(() => {
    const ctrl = new AbortController()
    fetch('/api/health', { signal: ctrl.signal })
      .then((r) => r.json())
      .then((b: { ready?: boolean; error?: string; code?: string }) =>
        setHealth(b.ready ? null : { message: b.error ?? 'The AI demo is not configured.', code: b.code ?? 'missing_key' }),
      )
      .catch((e) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setHealth(NOT_RUNNING)
      })
    return () => ctrl.abort()
  }, [])

  useEffect(() => () => inflight.current?.abort(), [])

  const lastId = entries.at(-1)?.id
  useEffect(() => {
    if (lastId !== undefined) endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [lastId])

  const run = async (question: string, replaceId?: number) => {
    const q = question.trim()
    if (!q || busy) return
    const id = replaceId ?? nextId.current++
    const entry: Entry = { id, question: q, startedAt: Date.now(), status: 'loading' }
    // Earlier answered questions give Claude context for follow-ups ("break that down by month").
    const history = entries
      .filter((e) => e.status === 'done' && e.result && e.id !== replaceId)
      .slice(-6)
      .map((e) => ({ question: e.question, answer: e.result!.answer, sql: e.result!.sql }))
    setEntries((list) => (replaceId ? list.map((e) => (e.id === replaceId ? entry : e)) : [...list, entry]))
    if (!replaceId) setDraft('')

    const ctrl = new AbortController()
    inflight.current = ctrl
    const timer = setTimeout(() => ctrl.abort(), CLIENT_TIMEOUT_MS)
    try {
      const result = await postAsk(q, history, ctrl.signal)
      setEntries((list) => list.map((e) => (e.id === id ? { ...e, status: 'done', result } : e)))
      setHealth(null)
    } catch (e) {
      if (!inflight.current || inflight.current !== ctrl) return
      const error: AskFailure =
        e instanceof DOMException && e.name === 'AbortError'
          ? { code: 'timeout', message: 'That took too long. Please try again or ask a simpler question.' }
          : typeof e === 'object' && e && 'message' in e && 'code' in e
            ? (e as AskFailure)
            : { code: 'error', message: 'Something went wrong. Please try again.' }
      setEntries((list) => list.map((x) => (x.id === id ? { ...x, status: 'error', error } : x)))
      if (error.code === 'missing_key' || error.code === 'offline') setHealth(error)
    } finally {
      clearTimeout(timer)
      if (inflight.current === ctrl) inflight.current = null
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(draft)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void run(draft)
    }
  }
  const clear = () => {
    inflight.current?.abort()
    inflight.current = null
    setEntries([])
  }

  return (
    <div className="ask">
      <header className="page-head">
        <div>
          <h1>
            Ask your data <span className="ask-badge">AI demo</span>
          </h1>
          <p>
            Ask a question about {fmtInt(meta.count)} {meta.company} calls in plain English. Claude writes the SQL, runs it
            and explains the result.
          </p>
        </div>
        {entries.length > 0 && (
          <button className="btn ghost" onClick={clear}>
            Clear conversation
          </button>
        )}
      </header>

      {health && (
        <div className="ask-notice" role="status">
          <SparkIcon />
          <span>{health.message}</span>
        </div>
      )}

      {entries.length > 0 && (
        <ol className="ask-thread" aria-label="Questions and answers">
          {entries.map((e) => (
            <li key={e.id} className="ask-turn">
              <div className="ask-question">
                <span className="sr-only">Question: </span>
                {e.question}
              </div>
              <AnswerCard entry={e} onRetry={() => void run(e.question, e.id)} />
            </li>
          ))}
        </ol>
      )}
      <div ref={endRef} />

      <form className="card ask-composer" onSubmit={submit}>
        <label htmlFor="ask-input" className="sr-only">
          Your question
        </label>
        <textarea
          id="ask-input"
          className="ask-input"
          rows={2}
          maxLength={500}
          placeholder={entries.length ? 'Ask a follow-up…' : 'e.g. Which topics have the highest escalation rate?'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
        />
        <div className="ask-composer-bar">
          <span className="ask-hint">Enter to ask · Shift+Enter for a new line</span>
          <button className="btn ask-send" type="submit" disabled={busy || !draft.trim()}>
            {busy ? 'Working…' : 'Ask'}
            <SendIcon />
          </button>
        </div>
      </form>

      <section className="ask-examples" aria-label="Example questions">
        <h2>{entries.length ? 'Try another' : 'Try one of these'}</h2>
        <div className="ask-chips">
          {EXAMPLES.map((q) => (
            <button key={q} className="ask-chip" onClick={() => void run(q)} disabled={busy}>
              {q}
            </button>
          ))}
        </div>
      </section>

      <p className="note">
        Answers are generated by Claude from the call table on this page; the SQL behind every answer is one click away.
        Labels such as topic, outcome and sentiment are heuristics on synthetic data, so treat the numbers as a demo, not
        ground truth. All times are UTC.
      </p>
    </div>
  )
}

/* ---------------- Icons ---------------- */

function SendIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  )
}

function SparkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5" />
    </svg>
  )
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 120ms' }}
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  )
}
