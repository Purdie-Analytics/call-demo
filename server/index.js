// API for the "Ask your data" page. Run with `npm run server` (port 8787).
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import Anthropic from '@anthropic-ai/sdk'
import { buildDatabase, describeSchema, loadCalls } from './db.js'
import { stopSqlWorker, warmUp } from './sql-runner.js'

// Load .env.local from the project root before reading any settings (existing env vars win).
const ENV_FILE = fileURLToPath(new URL('../.env.local', import.meta.url))
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE)

const { AskError, MODEL, ask, makeClient, validateRequest } = await import('./ask.js')

const PORT = Number(process.env.PORT) || 8787
const MAX_BODY = 64 * 1024
const REQUEST_DEADLINE_MS = 120_000
const MISSING_KEY = 'Add ANTHROPIC_API_KEY to .env.local to enable this demo'

const apiKey = () => process.env.ANTHROPIC_API_KEY?.trim() || ''

// Build the schema description once (it includes the allowed values seen in the data).
const data = loadCalls()
const schemaDb = buildDatabase(data)
const SCHEMA = describeSchema(schemaDb, data.meta)
schemaDb.close()
await warmUp()

let client = null
let clientKey = ''
function getClient() {
  const key = apiKey()
  if (!client || key !== clientKey) {
    client = makeClient(key)
    clientKey = key
  }
  return client
}

function send(res, status, body) {
  const json = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(json)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new AskError(413, 'bad_request', 'Request is too large.'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(new AskError(400, 'bad_request', 'Request body must be valid JSON.'))
      }
    })
    req.on('error', reject)
  })
}

/** Map SDK errors to messages a client-facing UI can show. Most specific first. */
function apiErrorResponse(e) {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return [503, 'bad_key', 'The ANTHROPIC_API_KEY in .env.local was rejected. Check the key and restart the server.']
  }
  if (e instanceof Anthropic.NotFoundError) {
    return [503, 'bad_model', `The model "${MODEL}" isn't available to this API key. Set ASK_MODEL in .env.local.`]
  }
  if (e instanceof Anthropic.RateLimitError) {
    return [429, 'rate_limited', 'Too many questions at once. Please wait a few seconds and try again.']
  }
  if (e instanceof Anthropic.APIUserAbortError) {
    return [504, 'timeout', 'That took too long. Please try again or ask a simpler question.']
  }
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return [504, 'timeout', 'Claude took too long to respond. Please try again.']
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return [502, 'upstream', "Couldn't reach the Claude API. Check the internet connection and try again."]
  }
  if (e instanceof Anthropic.BadRequestError) {
    return [502, 'upstream', 'Claude rejected the request. Check the server log for details.']
  }
  if (e instanceof Anthropic.APIError) {
    return [502, 'upstream', 'Claude is temporarily unavailable. Please try again in a moment.']
  }
  return null
}

async function handleAsk(req, res) {
  const t0 = Date.now()
  let body
  try {
    body = await readJson(req)
  } catch (e) {
    return send(res, e.status ?? 400, { error: e.message, code: 'bad_request' })
  }

  if (!apiKey()) return send(res, 503, { error: MISSING_KEY, code: 'missing_key' })

  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), REQUEST_DEADLINE_MS)
  // Stop spending tokens if the browser goes away.
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })

  try {
    const input = validateRequest(body)
    const result = await ask(input, { client: getClient(), schema: SCHEMA, signal: controller.signal })
    const { usage, ...meta } = result.meta
    console.log(
      `[ask] 200 ${(meta.ms / 1000).toFixed(1)}s queries=${meta.queries} in=${usage.input} out=${usage.output} cached=${usage.cacheRead} chart=${result.chart?.type ?? '-'} q="${input.question.slice(0, 80)}"`,
    )
    send(res, 200, { ...result, meta })
  } catch (e) {
    let status = 500
    let code = 'internal'
    let message = 'Something went wrong while answering. Please try again.'
    if (e instanceof AskError) {
      ;[status, code, message] = [e.status, e.code, e.message]
    } else {
      const mapped = apiErrorResponse(e)
      if (mapped) [status, code, message] = mapped
    }
    // Log the SDK's message (never the key or headers) so the presenter can debug.
    const detail = e instanceof Anthropic.APIError ? ` api_status=${e.status ?? '-'} ${e.message}` : ` ${e?.message ?? e}`
    console.error(`[ask] ${status} ${code} after ${((Date.now() - t0) / 1000).toFixed(1)}s:${detail.slice(0, 300)}`)
    if (!res.writableEnded && !res.destroyed) send(res, status, { error: message, code })
  } finally {
    clearTimeout(deadline)
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (url.pathname === '/api/health' && req.method === 'GET') {
    return send(res, 200, {
      ok: true,
      ready: Boolean(apiKey()),
      model: MODEL,
      ...(apiKey() ? {} : { error: MISSING_KEY, code: 'missing_key' }),
    })
  }
  if (url.pathname === '/api/ask') {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      return send(res, 405, { error: 'Use POST.', code: 'bad_request' })
    }
    return void handleAsk(req, res)
  }
  send(res, 404, { error: 'Not found.', code: 'not_found' })
})

server.listen(PORT, () => {
  console.log(`[ask] API on http://localhost:${PORT} · model ${MODEL} · ${apiKey() ? 'API key loaded' : 'no ANTHROPIC_API_KEY (answers return 503)'}`)
})

function shutdown() {
  stopSqlWorker()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
