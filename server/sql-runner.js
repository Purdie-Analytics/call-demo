// Runs read-only SQL in a child process with a hard timeout. A runaway query (e.g. a big cross join)
// can't be interrupted inside SQLite from JavaScript, so on timeout the child is killed and restarted.
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const WORKER = fileURLToPath(new URL('./sql-worker.js', import.meta.url))
export const QUERY_TIMEOUT_MS = Number(process.env.ASK_SQL_TIMEOUT_MS) || 4000

let child = null
let ready = null
let seq = 0
const pending = new Map()

function start() {
  const proc = fork(WORKER, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  child = proc
  ready = new Promise((resolve, reject) => {
    proc.once('message', (m) => (m?.ready ? resolve() : reject(new Error('SQL worker failed to start'))))
    proc.once('exit', () => reject(new Error('SQL worker exited during startup')))
  })
  ready.catch(() => {})
  proc.on('message', (m) => {
    const p = m && pending.get(m.id)
    if (!p) return
    pending.delete(m.id)
    clearTimeout(p.timer)
    p.resolve(m)
  })
  proc.on('exit', () => {
    if (child === proc) child = null
    for (const [id, p] of pending) {
      if (p.proc !== proc) continue
      pending.delete(id)
      clearTimeout(p.timer)
      p.resolve({ ok: false, error: 'The query was interrupted. Please try again.' })
    }
  })
}

/** Start the worker eagerly so the first question doesn't pay for loading the data. */
export async function warmUp() {
  if (!child) start()
  await ready
}

/**
 * Execute one SELECT. Resolves to {ok: true, sql, columns, rows, truncated} or {ok: false, error};
 * it never rejects, so callers can hand errors straight back to Claude.
 */
export async function runSql(sql, { maxRows = 200 } = {}) {
  if (!child) start()
  try {
    await ready
  } catch (e) {
    child?.kill('SIGKILL')
    child = null
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  const proc = child
  const id = ++seq
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve({
        ok: false,
        error: `Query timed out after ${QUERY_TIMEOUT_MS / 1000}s. Simplify it (avoid self-joins and cross joins).`,
      })
      // Kill the stuck worker; the next query starts a fresh one. Other queries queued behind
      // this one in the same worker are resolved by the exit handler.
      proc.kill('SIGKILL')
      if (child === proc) child = null
    }, QUERY_TIMEOUT_MS)
    pending.set(id, { resolve, timer, proc })
    proc.send({ id, sql, maxRows })
  })
}

export function stopSqlWorker() {
  child?.kill()
  child = null
}
