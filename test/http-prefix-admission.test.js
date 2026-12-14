import assert from 'node:assert/strict'
import test from 'node:test'
import { registerRoutes } from '../lib/http.js'

function makeResponse() {
  let body = ''
  const headers = {}
  const res = {
    statusCode: 200,
    writeHead(status, extra = {}) {
      this.statusCode = status
      for (const [name, value] of Object.entries(extra)) headers[String(name).toLowerCase()] = value
    },
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value
    },
    end(value = '') {
      body += String(value)
    },
  }
  return { res, headers, body: () => body }
}

function makeRequest(method, url, { remoteAddress = '127.0.0.1', headers = {} } = {}) {
  return {
    method,
    url,
    headers,
    socket: { remoteAddress },
    on() { return this },
  }
}

function createHost({ connection, waterfall } = {}) {
  const registered = []
  const calls = []
  const ctx = {
    effect(factory) {
      const cleanup = factory()
      return typeof cleanup === 'function' ? cleanup : undefined
    },
    get(name) {
      if (name === 'connection' && connection !== undefined) return connection
      return undefined
    },
  }
  if (waterfall !== undefined) ctx.waterfall = waterfall
  else ctx.waterfall = async (event, req, res, next) => { calls.push('waterfall'); return next() }
  const host = {
    ctx,
    state: {
      requestToken: 'TEST-TOKEN',
      pricingReady: Promise.resolve(),
      ledgerReady: Promise.resolve(),
      scan: { started: true },
      aliases: {},
    },
    webServer: {
      register(route) {
        registered.push(route)
        return () => { registered.splice(registered.indexOf(route), 1) }
      },
    },
    aggregation: {
      queryScopeFromRequest: () => ({ ok: true, scope: {} }),
      queryUsageScope: () => ({ ok: true }),
      querySessionUsage: (sid) => { calls.push('session:' + sid); return { sid, totals: { calls: 1 }, perModel: [] } },
      queryRecords: async () => ({ records: [] }),
      snapshot: () => { calls.push('snapshot'); return { ok: true, requestToken: 'TEST-TOKEN' } },
      statusSnapshot: () => ({ ok: true }),
    },
    pricing: {
      pricingModelSearch: () => [],
      pricingSnapshot: () => ({ ok: true }),
      updatePricingState: async () => { calls.push('pricing-write'); return { ok: true, persisted: true, reapplied: true } },
      syncPricing: async () => ({ ok: true, persisted: true }),
      loadHolidayCalendar: async () => ({ ok: true }),
    },
    sessionSync: { runBaseline: async () => {} },
    balance: { fetchBalance: async () => ({ ok: true }) },
    aliases: { setAlias: async () => ({ ok: true }) },
    ledger: { drainLedgerWrites: async () => {}, archiveLedger: async () => ({ ok: true }) },
    versionCheck: { read: async () => ({ ok: true }) },
  }
  const dispose = registerRoutes(host)
  assert.equal(registered.length, 1)
  const route = registered[0]
  return { route, handler: route.handler, calls, registered, ctx, state: host.state, dispose }
}

test('registers exactly one prefix route and no exact route', () => {
  const app = createHost()
  assert.equal(app.route.kind, 'prefix')
  assert.equal(app.route.path, '/api/all-usage')
  assert.equal(app.registered.some((route) => route.kind === 'exact'), false)
})

test('session usage reads one decoded sid through the existing prefix admission', async () => {
  const app = createHost()
  const url = '/api/all-usage/session?sid=session%3A1%2B2'
  const denied = makeResponse()
  await app.handler(makeRequest('GET', url, { remoteAddress: '192.0.2.10' }), denied.res)
  assert.equal(denied.res.statusCode, 403)
  assert.deepEqual(app.calls, [])
  const response = makeResponse()
  await app.handler(makeRequest('GET', url, { headers: { host: '127.0.0.1:3080' } }), response.res)
  assert.equal(response.res.statusCode, 200)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.deepEqual(JSON.parse(response.body()), { sid: 'session:1+2', totals: { calls: 1 }, perModel: [] })
  assert.deepEqual(app.calls, ['waterfall', 'session:session:1+2'])
})

test('session usage rejects ambiguous or invalid ids and non-GET methods before lookup', async () => {
  const app = createHost()
  const path = '/api/all-usage/session'
  const local = { headers: { host: '127.0.0.1:3080' } }
  for (const query of ['', '?sid=', '?sid=%20', '?sid=a%00b', '?sid=a&sid=b', '?sid=' + 'x'.repeat(257)]) {
    const response = makeResponse()
    await app.handler(makeRequest('GET', path + query, local), response.res)
    assert.equal(response.res.statusCode, 400, query)
    assert.deepEqual(JSON.parse(response.body()), { ok: false, message: 'invalid-sid' })
  }
  const response = makeResponse()
  await app.handler(makeRequest('POST', path + '?sid=a', local), response.res)
  assert.equal(response.res.statusCode, 405)
  assert.ok(app.calls.every(call => call === 'waterfall'))
})

test('unknown paths under the prefix stay 404 without reaching admission', async () => {
  const app = createHost({
    connection: { requestRejection() { throw new Error('must not admit an unknown path') } },
  })
  const response = makeResponse()
  await app.handler(makeRequest('GET', '/api/all-usage/not-a-route', { headers: { host: '127.0.0.1:3080' } }), response.res)
  assert.equal(response.res.statusCode, 404)
  assert.equal(response.body(), '')
  assert.equal(app.calls.includes('waterfall'), false)
})

test('the desktop loopback fast path never calls the host admission fence', async () => {
  let rejected = 0
  const app = createHost({
    connection: { requestRejection() { rejected += 1; return 403 } },
  })
  const response = makeResponse()
  await app.handler(makeRequest('GET', '/api/all-usage', {
    remoteAddress: '127.0.0.1',
    headers: { host: '127.0.0.1:3080' },
  }), response.res)
  assert.equal(response.res.statusCode, 200)
  assert.equal(rejected, 0)
  assert.deepEqual(app.calls, ['waterfall', 'snapshot'])
})

test('a remote request uses the host rejection and never reaches the business handler', async () => {
  let rejected = 0
  const app = createHost({
    connection: { requestRejection(request) { rejected += 1; assert.equal(request.method, 'GET'); return 401 } },
  })
  const response = makeResponse()
  await app.handler(makeRequest('GET', '/api/all-usage', {
    remoteAddress: '192.0.2.10',
    headers: { host: '192.0.2.10:3080' },
  }), response.res)
  assert.equal(response.res.statusCode, 401)
  assert.equal(response.body(), 'unauthorized')
  assert.equal(rejected, 1)
  assert.equal(app.calls.includes('snapshot'), false)
  assert.equal(app.calls.includes('waterfall'), false)
})

test('a remote request admitted by the host runs the waterfall with the business terminal', async () => {
  const order = []
  const app = createHost({
    connection: { requestRejection() { order.push('rejection'); return undefined } },
    waterfall: async (event, req, res, next) => {
      order.push('waterfall:' + event)
      await next()
      order.push('waterfall-end')
    },
  })
  const response = makeResponse()
  await app.handler(makeRequest('GET', '/api/all-usage', {
    remoteAddress: '192.0.2.10',
    headers: { host: '192.0.2.10:3080' },
  }), response.res)
  assert.equal(response.res.statusCode, 200)
  assert.deepEqual(app.calls, ['snapshot'])
  assert.deepEqual(order, ['rejection', 'waterfall:connection/request', 'waterfall-end'])
})

test('an admission implementation that throws does not fall back to the old 403', async () => {
  const app = createHost({
    connection: { requestRejection() { throw new Error('admission-exploded') } },
  })
  const response = makeResponse()
  await assert.rejects(
    app.handler(makeRequest('GET', '/api/all-usage', {
      remoteAddress: '192.0.2.10',
      headers: { host: '192.0.2.10:3080' },
    }), response.res),
    /admission-exploded/,
  )
  assert.equal(app.calls.includes('snapshot'), false)
})

test('a host without requestRejection keeps the old 403 for remote requests', async () => {
  const app = createHost()
  const response = makeResponse()
  await app.handler(makeRequest('GET', '/api/all-usage', {
    remoteAddress: '192.0.2.10',
    headers: { host: '192.0.2.10:3080' },
  }), response.res)
  assert.equal(response.res.statusCode, 403)
  assert.deepEqual(JSON.parse(response.body()), { ok: false, message: 'forbidden' })
  assert.equal(app.calls.includes('snapshot'), false)
})

test('write capability remains a second gate after host admission', async () => {
  const app = createHost({
    connection: { requestRejection() { return undefined } },
  })
  const response = makeResponse()
  await app.handler(makeRequest('POST', '/api/all-usage/pricing', {
    remoteAddress: '192.0.2.10',
    headers: { host: '192.0.2.10:3080', 'content-type': 'application/json' },
  }), response.res)
  assert.equal(response.res.statusCode, 403)
  assert.deepEqual(JSON.parse(response.body()), { ok: false, message: 'forbidden' })
  assert.equal(app.calls.includes('pricing-write'), false)
})
test('returns an idempotent disposer that removes the prefix route', () => {
  const app = createHost()
  assert.equal(app.registered.length, 1)
  app.dispose()
  assert.equal(app.registered.length, 0)
  app.dispose()
  assert.equal(app.registered.length, 0)
})

test('a write that starts after disposal is rejected before the business handler', async () => {
  const app = createHost()
  app.state.disposed = true
  const response = makeResponse()
  await app.handler(makeRequest('POST', '/api/all-usage/pricing', {
    remoteAddress: '127.0.0.1',
    headers: { host: '127.0.0.1:3080' },
  }), response.res)
  assert.equal(response.res.statusCode, 503)
  assert.equal(response.body(), '')
  assert.equal(app.calls.includes('pricing-write'), false)
})

test('a generation reset while a read is waiting rejects the late response', async () => {
  const app = createHost()
  app.state.aggregationGeneration = 0
  let release
  app.state.pricingReady = new Promise((resolve) => { release = resolve })
  app.state.ledgerReady = Promise.resolve()
  const response = makeResponse()
  const pending = app.handler(makeRequest('GET', '/api/all-usage', {
    remoteAddress: '127.0.0.1',
    headers: { host: '127.0.0.1:3080' },
  }), response.res)
  await new Promise((resolve) => setImmediate(resolve))
  app.state.aggregationGeneration = 1
  release()
  await pending
  assert.equal(response.res.statusCode, 503)
  assert.equal(app.calls.includes('snapshot'), false)
})
