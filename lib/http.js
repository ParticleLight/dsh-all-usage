import { timingSafeEqual } from 'node:crypto'
import { findModelIcon } from './icons.js'

// local and require a browser-originated capability for state-changing reads/writes.
function requestHeader(req, name) {
const headers = req && req.headers
if (headers === null || headers === undefined || typeof headers !== 'object') return undefined
const value = headers[name.toLowerCase()]
if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined
return typeof value === 'string' ? value : undefined
}

function isLoopbackIpv4(address) {
const parts = address.split('.')
return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function ipv6Words(address) {
let value = address.toLowerCase()
if (value.includes('.')) {
  const separator = value.lastIndexOf(':')
  if (separator < 0) return null
  const ipv4 = value.slice(separator + 1)
  if (!isLoopbackIpv4(ipv4) && !ipv4.split('.').every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return null
  const parts = ipv4.split('.').map(Number)
  value = value.slice(0, separator + 1) + (((parts[0] << 8) | parts[1]).toString(16)) + ':' + (((parts[2] << 8) | parts[3]).toString(16))
}
const halves = value.split('::')
if (halves.length > 2) return null
const left = halves[0] === '' ? [] : halves[0].split(':')
const right = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : []
if (halves.length === 1 && left.length !== 8) return null
const zeroCount = halves.length === 2 ? 8 - left.length - right.length : 0
if (zeroCount < (halves.length === 2 ? 1 : 0)) return null
const groups = left.concat(Array.from({ length: zeroCount }, () => '0'), right)
if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
return groups.map((group) => Number.parseInt(group, 16))
}

function isLoopbackAddress(address) {
if (typeof address !== 'string') return false
const value = address.trim().toLowerCase()
if (isLoopbackIpv4(value)) return true
const words = ipv6Words(value)
if (words === null) return false
if (words.slice(0, 7).every((word) => word === 0) && words[7] === 1) return true
if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
  const ipv4 = [(words[6] >> 8) & 255, words[6] & 255, (words[7] >> 8) & 255, words[7] & 255].join('.')
  return isLoopbackIpv4(ipv4)
}
return false
}

function isLoopbackHostname(hostname) {
if (typeof hostname !== 'string') return false
const value = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
if (value === 'localhost') return true
return isLoopbackAddress(value)
}

// The DSH desktop shell serves the UI from its own scheme and forwards every
// request through Electron, which strips Origin (along with Cookie and
// Sec-Fetch-*) before the host sees it. A write therefore cannot present an
// Origin at all, and requiring one made every save from the desktop client fail
// with 403. What actually authorizes a write is the per-apply capability: it is
// unguessable and unreadable cross-origin (the read endpoints send no CORS
// headers), and a browser cannot attach it to a form POST. An Origin that is
// present must still be a trusted one, and the Host must still be loopback so a
// rebound DNS name cannot reach the API.
function isTrustedLocalOrigin(origin, hostUrl) {
  if (origin === 'dsh-app://app' || origin.startsWith('dsh-app://')) return true
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch (err) {
    return false
  }
  return originUrl.protocol === 'http:' && originUrl.host === hostUrl.host
}

function isTrustedLocalApiRequest(req, requireOrigin) {
const remoteAddress = req && req.socket && req.socket.remoteAddress
if (!isLoopbackAddress(remoteAddress)) return false
const host = requestHeader(req, 'host')
if (host === undefined) return false
let hostUrl
try {
  hostUrl = new URL('http://' + host)
} catch (err) {
  return false
}
if (!isLoopbackHostname(hostUrl.hostname)) return false
if (requestHeader(req, 'sec-fetch-site') === 'cross-site') return false
const origin = requestHeader(req, 'origin')
if (origin === undefined || origin === '') return requireOrigin !== true
return isTrustedLocalOrigin(origin, hostUrl)
}

function hasWriteToken(req, expected) {
const actual = requestHeader(req, 'x-all-usage-request-token')
if (typeof actual !== 'string' || typeof expected !== 'string') return false
const actualBytes = Buffer.from(actual)
const expectedBytes = Buffer.from(expected)
return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes)
}

function sendJson(res, code, value) {
res.statusCode = code
res.setHeader('content-type', 'application/json; charset=utf-8')
res.setHeader('cache-control', 'no-store')
res.end(JSON.stringify(value))
}

function readBody(req, maxBytes) {
return new Promise((resolve) => {
  const chunks = []
  const declaredLength = Number(requestHeader(req, 'content-length'))
  let size = Number.isFinite(declaredLength) && declaredLength > maxBytes ? maxBytes + 1 : 0
  let tooLarge = size > maxBytes
  let settled = false
  const finish = (text, oversized) => {
    if (settled) return
    settled = true
    resolve({ text, tooLarge: oversized })
  }
  req.on('data', (chunk) => {
    if (tooLarge) return
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += value.length
    if (size > maxBytes) {
      tooLarge = true
      chunks.length = 0
      return
    }
    chunks.push(value)
  })
  req.on('end', () => finish(tooLarge ? '' : Buffer.concat(chunks).toString('utf8'), tooLarge))
  req.on('error', () => finish('', false))
})
}

// Config persistence and ledger re-estimation are separate acknowledgement stages.
function pricingWriteReceipt(result) {
  if (result.persisted === true && result.ok === true && result.reestimated === false) {
    return { ...result, ok: false, messageCode: 'reestimate-incomplete', stage: 'pricing' }
  }
  return result
}

export function registerRoutes(host) {
  const { ctx, webServer, state } = host
  const {
    queryScopeFromRequest,
    queryUsageScope,
    querySessionUsage,
    queryRecords,
    snapshot,
    statusSnapshot,
  } = host.aggregation
  const {
    pricingModelSearch,
    pricingSnapshot,
    updatePricingState,
    syncPricing,
    loadHolidayCalendar,
  } = host.pricing
  const { runBaseline } = host.sessionSync
  const { fetchBalance } = host.balance
  const { setAlias } = host.aliases
  const { drainLedgerWrites, archiveLedger } = host.ledger

  const routes = new Map()
  const route = (pathname, handler) => { routes.set(pathname, handler) }
  const rejectRequest = (res) => sendJson(res, 403, { ok: false, message: 'forbidden' })

  // ---------- HTTP data routes for the client half ----------
  // Every path below is dispatched from the one prefix route registered at the
  // end of this function. No exact route is registered: an exact route is
  // matched before the host's /api admission route, so it would bypass the
  // Host/Origin/Peer fence that protects remote access.
  route('/api/all-usage/query', (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    const parsed = queryScopeFromRequest(req)
    if (!parsed.ok) { sendJson(res, 400, { ok: false, message: parsed.message }); return }
    sendJson(res, 200, queryUsageScope(parsed.scope))
  })

  route('/api/all-usage/session', (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    const ids = new URL(req.url || '/', 'http://all-usage.local').searchParams.getAll('sid')
    const sid = ids[0]
    if (ids.length !== 1 || !sid || sid.length > 256 || /[\s\x00-\x1f\x7f]/u.test(sid)) {
      sendJson(res, 400, { ok: false, message: 'invalid-sid' })
      return
    }
    sendJson(res, 200, querySessionUsage(sid))
  })

  route('/api/all-usage/records', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    // queryRecords may read a session document back from the ledger, so this
    // handler is async end to end.
    const parsed = queryScopeFromRequest(req)
    if (!parsed.ok) { sendJson(res, 400, { ok: false, message: parsed.message }); return }
    let limit = 50
    let cursor
    try {
      const url = new URL(req.url || '/', 'http://all-usage.local')
      const rawLimit = url.searchParams.get('limit')
      if (rawLimit !== null && rawLimit !== '') limit = Number(rawLimit)
      cursor = url.searchParams.get('cursor') || undefined
    } catch (err) { sendJson(res, 400, { ok: false, message: 'bad-query' }); return }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) { sendJson(res, 400, { ok: false, message: 'invalid-limit' }); return }
    const result = await queryRecords(parsed.scope, cursor, limit)
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    if (result.error !== undefined) { sendJson(res, result.error === 'stale-cursor' ? 409 : 400, { ok: false, message: result.error }); return }
    sendJson(res, 200, result)
  })

  route('/api/all-usage/pricing/models', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    let query = ''
    let limit = 20
    try {
      const url = new URL(req.url || '/', 'http://all-usage.local')
      query = url.searchParams.get('q') || ''
      const rawLimit = url.searchParams.get('limit')
      if (rawLimit !== null && rawLimit !== '') limit = Number(rawLimit)
    } catch (err) { sendJson(res, 400, { ok: false, message: 'bad-query' }); return }
    if (query.length > 120 || !Number.isInteger(limit) || limit < 1 || limit > 50) { sendJson(res, 400, { ok: false, message: 'invalid-model-search' }); return }
    await state.pricingReady
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    sendJson(res, 200, { items: pricingModelSearch(query, limit) })
  })

  route('/api/all-usage/pricing', async (req, res) => {
    if (req.method === 'GET') {
      await state.pricingReady
      if (!requestIsCurrent(res)) { rejectStale(res); return }
      sendJson(res, 200, pricingSnapshot())
      return
    }
    if (req.method !== 'POST') { res.statusCode = 405; res.end(); return }
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    const body = await readBody(req, 256 * 1024)
    if (!requestCanWrite(res)) { rejectStale(res); return }
    if (body.tooLarge) { sendJson(res, 413, { ok: false, message: 'request-too-large' }); return }
    let args = null
    try { args = JSON.parse(body.text) } catch (err) { /* invalid json */ }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) { sendJson(res, 400, { ok: false, message: 'bad-pricing-request' }); return }
    // Wait for the persisted pricing state (and the ledger it backfills)
    // before mutating it: an early POST would otherwise be skipped because
    // pricingUnit is still null and then overwritten by the loaded state.
    await Promise.all([state.pricingReady, state.ledgerReady])
    if (!requestCanWrite(res)) { rejectStale(res); return }
    const result = await updatePricingState(args.pricing || args, args.backfill === true, args.repriceTemporal === true)
    await drainLedgerWrites()
    const receipt = pricingWriteReceipt(result)
    sendJson(res, receipt.persisted && receipt.ok ? 200 : 503, receipt)
  })

  route('/api/all-usage/pricing/sync', async (req, res) => {
    if (req.method !== 'POST') { res.statusCode = 405; res.end(); return }
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    // Backfill iterates the loaded ledger, so wait for it like the pricing
    // POST does; otherwise an early sync answers with an empty backfill.
    await Promise.all([state.pricingReady, state.ledgerReady])
    if (!requestCanWrite(res)) { rejectStale(res); return }
    const result = await syncPricing(true)
    const receipt = pricingWriteReceipt(result)
    sendJson(res, receipt.persisted === false || receipt.messageCode === 'reestimate-incomplete' ? 503 : receipt.ok ? 200 : 502, receipt)
  })

  route('/api/all-usage/pricing/holidays', async (req, res) => {
    if (req.method !== 'POST') { res.statusCode = 405; res.end(); return }
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    const body = await readBody(req, 8 * 1024)
    if (body.tooLarge) { sendJson(res, 413, { ok: false, message: 'request-too-large' }); return }
    let args = null
    try { args = JSON.parse(body.text) } catch (err) { /* invalid json */ }
    const year = args !== null && typeof args === 'object' && !Array.isArray(args) ? Number(args.year) : NaN
    if (!Number.isSafeInteger(year) || year < 2000 || year > 2100) { sendJson(res, 400, { ok: false, message: 'bad-holiday-request' }); return }
    // Fetch only: the client freezes the returned dates into a pricing policy.
    const result = await loadHolidayCalendar(year)
    if (!requestCanWrite(res)) { rejectStale(res); return }
    sendJson(res, result.ok ? 200 : 502, result)
  })

  route('/api/all-usage/archive', async (req, res) => {
    if (req.method !== 'POST') { res.statusCode = 405; res.end(); return }
    // The only route that deletes ledger documents, so it takes the same write
    // capability as the pricing writes and a body it does not otherwise need.
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    const body = await readBody(req, 8 * 1024)
    if (body.tooLarge) { sendJson(res, 413, { ok: false, message: 'request-too-large' }); return }
    let args = null
    try { args = JSON.parse(body.text) } catch (err) { /* invalid json */ }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) { sendJson(res, 400, { ok: false, message: 'invalid-json' }); return }
    const days = args.days === undefined ? 90 : Number(args.days)
    if (!Number.isInteger(days) || days < 1 || days > 3650) { sendJson(res, 400, { ok: false, message: 'invalid-days' }); return }
    // Only an explicit false writes: the panel's first request has to show the
    // plan, and a client that forgets the flag must not delete anything.
    const dryRun = args.dryRun !== false
    await state.ledgerReady
    if (!requestCanWrite(res)) { rejectStale(res); return }
    const result = await archiveLedger({ days, dryRun })
    // The body is the ledger's own answer, so the panel can show the plan (or
    // the reason there is none) without a second shape to keep in sync.
    const status = result.ok === true ? 200 : ({ busy: 409, 'no-root': 400, 'ledger-unavailable': 503 })[result.message] ?? 500
    sendJson(res, status, result)
  })

  route('/api/all-usage/status', (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    if (!state.scan.started) void runBaseline()
    sendJson(res, 200, statusSnapshot())
  })

  route('/api/all-usage/client-env', (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    // Diagnostics only: the client reports what the host exposes (user agent,
    // window-controls-overlay geometry, the strip it reserved). Truncated and
    // kept in memory for the life of the process.
    try {
      const url = new URL(req.url ?? '/', 'http://x')
      const read = (name, limit) => {
        const value = url.searchParams.get(name)
        return value === null ? null : value.slice(0, limit)
      }
      state.clientEnv = {
        reportedAt: Date.now(),
        ua: read('ua', 200),
        wco: read('wco', 40),
        inset: read('inset', 12),
        insetSource: read('src', 24),
        titlebar: read('tb', 24),
        viewport: read('vp', 24),
        modalRect: read('modal', 40),
        dialogRect: read('dlg', 40),
        headRect: read('head', 40),
        closeRect: read('close', 40),
      }
    } catch (err) { /* ignore a malformed diagnostic */ }
    sendJson(res, 200, { ok: true })
  })

  route('/api/all-usage', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    // The snapshot embeds the pricing summary; wait for the persisted
    // configuration so the first response is never a default empty state
    // that the client would keep as its pricing baseline.
    await Promise.all([state.ledgerReady, state.pricingReady])
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    if (!state.scan.started) void runBaseline()
    // The browser picks one timezone calendar for its whole session, so it
    // asks for that copy only: the other one was half of the payload.
    let utc = null
    try {
      const raw = new URL(req.url ?? '/', 'http://x').searchParams.get('utc')
      if (raw === '0' || raw === '1') utc = raw === '1'
    } catch (err) { /* default: both copies */ }
    sendJson(res, 200, snapshot(utc))
  })

  route('/api/all-usage/icon', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    let key = ''
    try {
      key = new URL(req.url ?? '/', 'http://x').searchParams.get('key') ?? ''
    } catch (err) { /* default */ }
    // Resolution is by manifest key only, so a crafted value can never name a
    // path. The body is immutable per release, hence the long cache.
    const icon = await findModelIcon(key)
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    if (icon === null) { sendJson(res, 404, { ok: false, message: 'icon-not-found' }); return }
    res.statusCode = 200
    res.setHeader('content-type', 'image/svg+xml; charset=utf-8')
    res.setHeader('cache-control', 'public, max-age=31536000, immutable')
    res.setHeader('etag', icon.etag)
    res.setHeader('content-length', String(icon.body.length))
    res.end(icon.body)
  })

  route('/api/all-usage/version', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    let force = false
    try {
      force = new URL(req.url ?? '/', 'http://x').searchParams.get('force') === '1'
    } catch (err) { /* default */ }
    // The host caches the answer, so a dashboard left open does not hammer the
    // registry; force=1 only comes from the refresh button.
    const version = await host.versionCheck.read(force)
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    sendJson(res, 200, version)
  })

  route('/api/all-usage/balance', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    // Browsers may omit Origin on same-origin GET; the process token remains required.
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    let force = false
    try {
      const url = new URL(req.url ?? '/', 'http://x')
      force = url.searchParams.get('force') === '1'
    } catch (err) { /* default */ }
    const balance = await fetchBalance(force)
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    sendJson(res, 200, balance)
  })

  route('/api/all-usage/exchange-rate', async (req, res) => {
    if (req.method !== 'GET') { res.statusCode = 405; res.end(); return }
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    let force = false
    try {
      force = new URL(req.url ?? '/', 'http://x').searchParams.get('force') === '1'
    } catch (err) { /* default */ }
    const exchangeRate = await host.exchangeRate.fetchExchangeRate(force)
    if (!requestIsCurrent(res)) { rejectStale(res); return }
    sendJson(res, 200, exchangeRate)
  })

  route('/api/all-usage/alias', async (req, res) => {
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.end()
      return
    }
    if (!hasWriteToken(req, state.requestToken)) { rejectRequest(res); return }
    const body = await readBody(req, 16 * 1024)
    if (!requestCanWrite(res)) { rejectStale(res); return }
    if (body.tooLarge) { sendJson(res, 413, { ok: false, message: 'request-too-large' }); return }
    let args = null
    try {
      args = JSON.parse(body.text)
    } catch (err) { /* invalid json */ }
    const validAliasRequest = args !== null && args !== undefined && typeof args === 'object' && !Array.isArray(args) && typeof args.workspaceId === 'string' && args.workspaceId.length > 0 && args.workspaceId.length <= 256 && typeof args.alias === 'string'
    const result = validAliasRequest
      ? await setAlias(args.workspaceId, args.alias)
      : { ok: false, message: 'bad-request', aliases: Object.assign({}, state.aliases) }
    sendJson(res, result.messageCode === 'persistence-failed' ? 503 : result.ok ? 200 : 400, result)
  })

  // One prefix route owns every path above. The host matches exact routes
  // before prefixes, so a single exact route here would reopen the bypass this
  // change closes. Unknown paths under the prefix are answered 404 by the
  // dispatcher, keeping the old exact-route surface.
  let disposeRoute = null
  if (webServer !== undefined) {
    const unregister = webServer.register({
      kind: 'prefix',
      path: '/api/all-usage',
      handler: (req, res) => dispatchUsageRequest(req, res),
    })
    if (typeof unregister === 'function') disposeRoute = unregister
  }

  // A request captures the aggregation generation it started in. A reset makes
  // that generation stale; a plugin unmount is caught by the route disposer and
  // by the write gate below. Reads that were already admitted may finish from
  // the built snapshot (the disposal test relies on that), but no new write may
  // start after disposal. A write that already reached its owning service still
  // runs to completion and reports its receipt, because the owner accepted it
  // before the lifecycle changed.
  const requestLifecycles = new WeakMap()
  function requestIsCurrent(res) {
    const lifecycle = requestLifecycles.get(res)
    if (lifecycle === undefined) return false
    return lifecycle.generation === state.aggregationGeneration
      && res.destroyed !== true
      && res.writableEnded !== true
  }
  function requestCanWrite(res) {
    return requestIsCurrent(res) && state.disposed !== true
  }
  function rejectStale(res) {
    if (res.destroyed === true || res.writableEnded === true) return
    res.statusCode = 503
    res.end()
  }

  async function dispatchUsageRequest(req, res) {
    let pathname
    try {
      pathname = new URL(req.url || '/', 'http://all-usage.local').pathname
    } catch (err) {
      res.statusCode = 400
      res.end()
      return
    }
    const handler = routes.get(pathname)
    if (handler === undefined) { res.statusCode = 404; res.end(); return }

    requestLifecycles.set(res, { generation: state.aggregationGeneration })
    if (!requestIsCurrent(res) || (state.disposed === true && req.method !== 'GET')) { rejectStale(res); return }

    // Desktop Electron strips Cookie/Origin, so the loopback guard must win
    // before any Host-provided browser admission. A remote request that fails
    // it is still given to the Host's own admission fence when that capability
    // exists; a Host without the capability keeps the old 403.
    if (!isTrustedLocalApiRequest(req, false)) {
      const connection = readConnection()
      if (connection === undefined) { rejectRequest(res); return }
      const rejection = connection.requestRejection.call(connection, req)
      if (rejection !== undefined) {
        res.writeHead(rejection)
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }
    }

    // The Host's /api bridge would normally run this waterfall and then its
    // fetch terminal. This prefix is longer than /api, so that bridge never
    // sees the request; run the waterfall here and keep the business handler
    // as its terminal so desktop locks and other vetoes still apply.
    const run = async () => {
      if (!requestIsCurrent(res) || (state.disposed === true && req.method !== 'GET')) { rejectStale(res); return }
      await handler(req, res)
    }
    if (typeof ctx.waterfall === 'function') {
      await ctx.waterfall('connection/request', req, res, run)
    } else {
      await run()
    }
  }

  return () => {
    if (disposeRoute !== null) disposeRoute()
  }

  function readConnection() {
    if (typeof ctx.get !== 'function') return undefined
    let connection
    try {
      connection = ctx.get('connection')
    } catch (err) {
      return undefined
    }
    if (connection === null || connection === undefined || typeof connection.requestRejection !== 'function') return undefined
    return connection
  }
}
