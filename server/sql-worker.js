// Child process that owns the SQLite database. Queries run synchronously here, so the parent can
// enforce a hard timeout by killing this process (see sql-runner.js).
import { buildDatabase } from './db.js'
import { cleanSelect, withLimit } from './sql-guard.js'

const db = buildDatabase()
const MAX_CELL = 300

function cell(v) {
  if (typeof v === 'bigint') return Number(v)
  if (v instanceof Uint8Array) return '[binary]'
  if (typeof v === 'string' && v.length > MAX_CELL) return `${v.slice(0, MAX_CELL)}…`
  if (typeof v === 'number' && !Number.isInteger(v)) return Math.round(v * 10000) / 10000
  return v
}

process.on('message', (msg) => {
  const { id, sql, maxRows } = msg
  try {
    const clean = cleanSelect(sql)
    const stmt = db.prepare(withLimit(clean, maxRows + 1))
    stmt.setReturnArrays(true)
    const columns = stmt.columns().map((c) => c.name)
    const all = stmt.all()
    const truncated = all.length > maxRows
    const rows = (truncated ? all.slice(0, maxRows) : all).map((r) => r.map(cell))
    process.send({ id, ok: true, sql: clean, columns, rows, truncated })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    process.send({ id, ok: false, error: message === 'not authorized' ? 'Only read-only SELECT queries are allowed' : message })
  }
})

process.send({ ready: true })
