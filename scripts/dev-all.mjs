// Runs the Ask API (server/index.js) and the Vite dev server together. Ctrl+C stops both.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const procs = [
  ['api', process.execPath, ['server/index.js']],
  ['web', process.execPath, ['node_modules/vite/bin/vite.js']],
].map(([name, cmd, args]) => {
  const p = spawn(cmd, args, { cwd: root, stdio: 'inherit', env: process.env })
  p.on('exit', (code, signal) => {
    if (stopping) return
    console.error(`[dev:all] ${name} exited (${signal ?? code}); stopping the other process.`)
    stop(code ?? 1)
  })
  return p
})

let stopping = false
function stop(code = 0) {
  stopping = true
  for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM')
  setTimeout(() => process.exit(code), 500).unref()
}
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
