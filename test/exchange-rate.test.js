import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { registerRoutes } from '../lib/http.js'

const source = await readFile(new URL('../lib/exchange-rate.js', import.meta.url), 'utf8')
const executable = source
  .replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '')
  .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, '')
const RATE_URL = 'https://api.frankfurter.dev/v2/providers/ecb/rate/usd/cny'
const HOUR = 3600000
const BACKOFF = 300000
const DEADLINE = 10000
const LIMIT = 65536
const ratePayload = (rate = 6.6544) => ({ date: '2026-11-27', base: 'USD', quote: 'CNY', rate })
const replyText = (text, length = null) => ({ ok: true, status: 200, headers: { get: () => length }, text: async () => text })
const reply = (rate = 6.6544) => replyText(JSON.stringify(ratePayload(rate)))

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
function runtime(fetchImpl = async () => reply()) {
  let now = 0
  let nextId = 0
  const timers = new Map()
  const calls = []
  class Clock extends Date { static now() { return now } }
  const context = {
    module: { exports: {} }, Date: Clock, Buffer, TextEncoder, TextDecoder, AbortController,
    fetch: fetchImpl === null ? undefined : (...args) => { calls.push(args); return fetchImpl(...args) },
    setTimeout(callback, delay) {
      const handle = { id: ++nextId, unref() { return this } }
      timers.set(handle, { callback, delay, at: now + delay })
      return handle
    },
    clearTimeout(handle) { timers.delete(handle) },
  }
  vm.runInNewContext(executable + '\nmodule.exports = { createExchangeRate }\n', context, { filename: 'exchange-rate.js' })
  const state = { disposed: false }
  const host = new Proxy({ state }, { get(target, key) { assert.equal(key, 'state'); return target[key] } })
  const api = context.module.exports.createExchangeRate(host)
  return {
    api, state, calls, timers,
    advance(ms) { now += ms },
    fireDeadline() {
      assert.equal(timers.size, 1, 'one pending deadline')
      const [handle, timer] = timers.entries().next().value
      assert.equal(timer.delay, DEADLINE)
      now = timer.at
      timers.delete(handle)
      timer.callback()
    },
  }
}
async function settles(promise) {
  const pending = Symbol('pending')
  const value = await Promise.race([promise, new Promise((done) => setImmediate(() => done(pending)))])
  assert.notEqual(value, pending, 'request must settle even when fetch/body ignores abort')
  return value
}

test('fetches only the fixed public pair and returns a decimal string with provenance', async () => {
  const h = runtime()
  const value = await h.api.fetchExchangeRate()
  assert.equal(value.status, 'ok')
  assert.equal(value.base, 'USD')
  assert.equal(value.quote, 'CNY')
  assert.equal(value.rate, '6.6544')
  assert.equal(value.date, '2026-11-27')
  assert.equal(value.fetchedAt, 0)
  assert.equal(value.source, 'ECB via Frankfurter')
  assert.equal(h.calls.length, 1)
  const [url, options] = h.calls[0]
  assert.equal(url, RATE_URL)
  assert.equal(options.method || 'GET', 'GET')
  assert.deepEqual([...new Headers(options.headers).keys()], ['accept'])
  assert.equal(new Headers(options.headers).get('accept'), 'application/json')
  assert.equal(Object.hasOwn(options, 'body'), false)
  assert.equal(options.signal.aborted, false)
  assert.equal(h.timers.size, 0)
})
test('success caches for exactly an hour and manual refresh bypasses fresh success', async () => {
  let number = 0
  const h = runtime(async () => reply(6 + ++number / 10))
  assert.equal((await h.api.fetchExchangeRate()).rate, '6.1')
  h.advance(HOUR - 1)
  assert.equal((await h.api.fetchExchangeRate()).rate, '6.1')
  assert.equal(h.calls.length, 1)
  h.advance(1)
  assert.equal((await h.api.fetchExchangeRate()).rate, '6.2')
  assert.equal((await h.api.fetchExchangeRate(true)).rate, '6.3')
  assert.equal(h.calls.length, 3)
})
test('merges concurrent forced and ordinary requests, including a refresh of fresh cache', async () => {
  const gate = deferred()
  let number = 0
  const h = runtime(() => ++number === 1 ? reply() : gate.promise)
  await h.api.fetchExchangeRate()
  const first = h.api.fetchExchangeRate(true)
  const other = h.api.fetchExchangeRate()
  const forced = h.api.fetchExchangeRate(true)
  assert.equal(first, other)
  assert.equal(first, forced)
  await Promise.resolve()
  assert.equal(h.calls.length, 2)
  gate.resolve(reply(7.1))
  const values = await Promise.all([first, other, forced])
  assert.equal(values.every((value) => value.rate === '7.1'), true)
  assert.equal(h.timers.size, 0)
})
test('ordinary reads honor the five-minute failure cooldown while force retries immediately', async () => {
  let broken = true
  const h = runtime(async () => { if (broken) throw new Error('offline'); return reply() })
  const first = await h.api.fetchExchangeRate()
  assert.equal(first.status, 'error')
  assert.equal(first.rate, null)
  assert.equal(first.date, null)
  assert.equal((await h.api.fetchExchangeRate()).status, 'error')
  h.advance(BACKOFF - 1)
  await h.api.fetchExchangeRate()
  assert.equal(h.calls.length, 1, 'ordinary polling does not retry before five minutes')
  broken = false
  assert.equal((await h.api.fetchExchangeRate(true)).status, 'ok', 'explicit force bypasses failure cooldown')
  assert.equal(h.calls.length, 2)
})
test('failed refresh keeps stale data, force bypasses cooldown, and ordinary polling waits five minutes', async () => {
  let broken = false
  const h = runtime(async () => { if (broken) throw new Error('offline'); return reply(7.2) })
  const good = await h.api.fetchExchangeRate()
  h.advance(1)
  broken = true
  const stale = await h.api.fetchExchangeRate(true)
  assert.equal(stale.status, 'stale')
  for (const key of ['base', 'quote', 'rate', 'date', 'fetchedAt', 'source']) assert.equal(stale[key], good[key])
  assert.equal((await h.api.fetchExchangeRate()).status, 'stale')
  assert.equal(h.calls.length, 2)
  assert.equal((await h.api.fetchExchangeRate(true)).status, 'stale')
  assert.equal(h.calls.length, 3, 'explicit force retries during failure cooldown')
  h.advance(BACKOFF - 1)
  assert.equal((await h.api.fetchExchangeRate()).status, 'stale')
  assert.equal(h.calls.length, 3, 'ordinary polling waits five minutes from the latest failure')
  broken = false
  h.advance(1)
  assert.equal((await h.api.fetchExchangeRate()).status, 'ok')
  assert.equal(h.calls.length, 4)
})
test('rejects HTTP, malformed JSON, wrong pair, invalid date, and nonpositive/nonfinite rates', async () => {
  const invalid = [
    () => ({ ok: false, status: 503 }),
    () => replyText('not JSON'),
    () => replyText(JSON.stringify([])),
    () => replyText(JSON.stringify({ ...ratePayload(), base: 'CNY', quote: 'USD' })),
    () => replyText(JSON.stringify({ ...ratePayload(), date: '2026-02-30' })),
    ...[0, -1, null, '', 'NaN', 'Infinity', '0x10', '1e999'].map((rate) => () => reply(rate)),
  ]
  for (const fetcher of invalid) {
    const h = runtime(fetcher)
    const value = await h.api.fetchExchangeRate()
    assert.equal(value.status, 'error')
    assert.equal(value.rate, null)
    assert.equal(value.date, null)
    assert.equal(h.timers.size, 0)
  }
  const unsupported = runtime(null)
  assert.equal((await unsupported.api.fetchExchangeRate()).status, 'error')
  assert.equal(unsupported.timers.size, 0)
})
test('enforces declared and actual UTF-8 response byte limits on text fallback', async () => {
  let read = false
  const declared = runtime(() => ({ ...reply(), headers: { get: () => String(LIMIT + 1) }, text: async () => { read = true; return JSON.stringify(ratePayload()) } }))
  assert.equal((await declared.api.fetchExchangeRate()).status, 'error')
  assert.equal(read, false)
  for (const padding of ['x'.repeat(LIMIT), '界'.repeat(24000)]) {
    const h = runtime(() => replyText(JSON.stringify({ ...ratePayload(), padding })))
    assert.equal((await h.api.fetchExchangeRate()).status, 'error')
    assert.equal(h.timers.size, 0)
  }
  const exact = runtime(() => replyText(JSON.stringify(ratePayload()).padEnd(LIMIT, ' ')))
  assert.equal((await exact.api.fetchExchangeRate()).status, 'ok')
})
test('bounds streamed bodies before consuming the rest of an oversized response', async () => {
  const text = JSON.stringify({ ...ratePayload(), padding: 'x'.repeat(LIMIT + 5000) })
  const encoded = new TextEncoder().encode(text)
  const chunks = [encoded.slice(0, 32000), encoded.slice(32000, LIMIT + 1), encoded.slice(LIMIT + 1)]
  let reads = 0
  let cancelled = false
  const h = runtime(() => ({
    ok: true, status: 200, headers: { get: () => null },
    body: { getReader: () => ({
      read: async () => ++reads <= chunks.length ? { done: false, value: chunks[reads - 1] } : { done: true },
      cancel: async () => { cancelled = true }, releaseLock() {},
    }) },
    text: async () => { throw new Error('stream must be bounded directly') },
  }))
  assert.equal((await h.api.fetchExchangeRate()).status, 'error')
  assert.equal(reads, 2)
  assert.equal(cancelled || h.calls[0][1].signal.aborted, true)
  assert.equal(h.timers.size, 0)
})
for (const stage of ['fetch', 'body']) {
  test('deadline settles a stuck ' + stage + ' even when it ignores abort', async () => {
    const gate = deferred()
    const h = runtime(() => stage === 'fetch' ? gate.promise : { ...reply(), text: () => gate.promise })
    const pending = h.api.fetchExchangeRate()
    await new Promise((done) => setImmediate(done))
    h.fireDeadline()
    assert.equal((await settles(pending)).status, 'error')
    assert.equal(h.calls[0][1].signal.aborted, true)
    assert.equal(h.timers.size, 0)
    gate.resolve(stage === 'fetch' ? reply() : JSON.stringify(ratePayload()))
    await new Promise((done) => setImmediate(done))
    assert.equal((await h.api.fetchExchangeRate()).status, 'error', 'late completion must not publish success')
    assert.equal(h.calls.length, 1)
  })
}
test('dispose is idempotent, aborts/settles pending work and never starts another request', async () => {
  const gate = deferred()
  const h = runtime(() => gate.promise)
  const pending = h.api.fetchExchangeRate()
  await Promise.resolve()
  h.api.dispose()
  h.api.dispose()
  assert.equal(h.state.disposed, false, 'resource disposal does not mutate shared host state')
  assert.equal(h.calls[0][1].signal.aborted, true)
  assert.equal(h.timers.size, 0)
  assert.equal((await settles(pending)).status, 'error')
  gate.resolve(reply())
  await new Promise((done) => setImmediate(done))
  assert.equal((await h.api.fetchExchangeRate(true)).status, 'error')
  assert.equal(h.calls.length, 1)
  h.advance(BACKOFF + 1)
  assert.equal((await h.api.fetchExchangeRate(true)).status, 'error', 'closed stays closed after failure cooldown')
  assert.equal(h.calls.length, 1)
  const fresh = runtime()
  await fresh.api.fetchExchangeRate()
  fresh.api.dispose()
  assert.equal((await fresh.api.fetchExchangeRate()).status, 'error', 'closed does not expose fresh cached success')
  const before = runtime()
  before.state.disposed = true
  assert.equal((await before.api.fetchExchangeRate()).status, 'error')
  assert.equal(before.calls.length, 0)
})
function httpApp({ read = async () => ({ status: 'ok' }), connection, waterfall } = {}) {
  const registered = new Set()
  const calls = []
  const state = { requestToken: 'TOKEN', aggregationGeneration: 0, disposed: false, scan: { started: true }, aliases: {} }
  const host = {
    state,
    ctx: {
      get: (name) => name === 'connection' ? connection : undefined,
      waterfall: async (event, req, res, next) => { calls.push(event); return waterfall ? waterfall(req, res, next) : next() },
    },
    webServer: { register: (route) => { registered.add(route); return () => registered.delete(route) } },
    aggregation: {}, pricing: {}, sessionSync: {}, balance: {}, aliases: {}, ledger: {},
    exchangeRate: { fetchExchangeRate: (...args) => { calls.push(args); return read(...args) } },
  }
  const dispose = registerRoutes(host)
  assert.equal(registered.size, 1)
  const route = [...registered][0]
  const request = async ({ method = 'GET', url = '/api/all-usage/exchange-rate', token = 'TOKEN', origin, remote = '127.0.0.1', host: authority = '127.0.0.1:3080' } = {}) => {
    const headers = { host: authority }
    if (token !== null) headers['x-all-usage-request-token'] = token
    if (origin !== undefined) headers.origin = origin
    const req = { method, url, headers, socket: { remoteAddress: remote } }
    let body = ''
    const res = {
      statusCode: 200, destroyed: false, writableEnded: false,
      setHeader() {}, writeHead(status) { this.statusCode = status },
      end(value = '') { body += String(value); this.writableEnded = true },
    }
    await route.handler(req, res)
    return { status: res.statusCode, body }
  }
  return { route, registered, calls, state, dispose, request }
}
test('FX GET uses the single prefix, desktop token, and force flag without forwarding other parameters', async () => {
  const app = httpApp()
  assert.equal(app.route.kind, 'prefix')
  assert.equal(app.route.path, '/api/all-usage')
  assert.equal((await app.request({ url: '/api/all-usage/exchange-rate?force=1&amount=100&url=https://invalid.example' })).status, 200)
  assert.deepEqual(app.calls, ['connection/request', [true]])
  assert.equal((await app.request({ origin: 'http://127.0.0.1:3080' })).status, 200)
  assert.deepEqual(app.calls.slice(-2), ['connection/request', [false]])
  app.dispose()
  app.dispose()
  assert.equal(app.registered.size, 0)
})
test('FX route rejects missing/wrong token, foreign Origin, unauthenticated remote and non-GET', async () => {
  for (const [request, status] of [[{ token: null }, 403], [{ token: 'wrong' }, 403], [{ origin: 'https://evil.example' }, 403], [{ remote: '192.0.2.10', host: '192.0.2.10:3080' }, 403], [{ method: 'POST' }, 405]]) {
    const app = httpApp()
    assert.equal((await app.request(request)).status, status)
    assert.equal(app.calls.some(Array.isArray), false)
  }
})
test('FX route retains remote admission, waterfall veto and the token as a second gate', async () => {
  let admissions = 0
  const denied = httpApp({ connection: { requestRejection() { admissions += 1; return 401 } } })
  assert.equal((await denied.request({ remote: '192.0.2.10', host: '192.0.2.10:3080' })).status, 401)
  assert.equal(admissions, 1)
  assert.equal(denied.calls.length, 0)
  const accepted = httpApp({ connection: { requestRejection() { return undefined } } })
  assert.equal((await accepted.request({ remote: '192.0.2.10', host: '192.0.2.10:3080', token: null })).status, 403)
  assert.equal(accepted.calls.some(Array.isArray), false)
  const vetoed = httpApp({ waterfall: (_req, res) => { res.statusCode = 423; res.end() } })
  assert.equal((await vetoed.request()).status, 423)
  assert.equal(vetoed.calls.some(Array.isArray), false)
})
test('FX generation change rejects a late response instead of publishing its payload', async () => {
  const gate = deferred()
  const app = httpApp({ read: () => gate.promise })
  const pending = app.request()
  await new Promise((done) => setImmediate(done))
  app.state.aggregationGeneration += 1
  gate.resolve({ status: 'ok', rate: '6.6544' })
  const value = await pending
  assert.equal(value.status, 503)
  assert.equal(value.body, '')
})
