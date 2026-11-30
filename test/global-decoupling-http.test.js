// Real HTTP acceptance over apply(ctx), isolated storage and an ephemeral loopback port.
// The client helpers are extracted from source; the server handlers and pricing traversal are real.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import test from 'node:test'
import vm from 'node:vm'
import { apply } from '../lib/index.js'
import { localeHelperSource } from './support/locale-helpers.js'
import { createLedgerBackend } from './support/ledger-invariants.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const context = {}
vm.runInNewContext(localeHelperSource(source) + '\n' + source.slice(source.indexOf('    function pad2'), source.indexOf('    function UsageDonutChart')) + '\nglobalThis.helpers = { pricingTemporalDraftOfPlan, pricingTemporalDraftClone, pricingTemporalPlanFromDraft, pricingTemporalDraftReproject, pricingTemporalDraftSetDate, pricingTemporalDraftRates }', context)
const helpers = context.helpers
const plain = value => JSON.parse(JSON.stringify(value))
const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']
const VALUES = { input: 11, output: 2, cacheRead: 3, cacheWrite: 4, reasoning: 5 }
const UNITS = { input: 1000000n, output: 2000000n, cacheRead: 250000n, cacheWrite: 500000n }
const MODEL = 'deepseek-v4-flash'
const INSTANT_A = Date.parse('2026-08-16T16:30:00.123Z')
const INSTANT_B = Date.parse('2026-08-24T02:00:00.999Z')
function rates(factor) { return { input: String(factor), output: String(2 * factor), cacheRead: String(factor / 4), cacheWrite: String(factor / 2) } }
function expectedFee(factor) { return Object.keys(UNITS).reduce((sum, field) => sum + BigInt(VALUES[field]) * UNITS[field] * BigInt(factor), 0n) }
function money(text) { const [whole, fraction = ''] = String(text).split('.'); return BigInt(whole) * 1000000000000n + BigInt((fraction + '0'.repeat(12)).slice(0, 12)) }
function profile() {
  return { policies: [
    { policyId: 'gd-http-a', sourceUrl: 'https://example.test/a', timezone: 'UTC', effectiveFrom: Date.parse('2026-08-16T16:00:00.123Z'), effectiveUntil: Date.parse('2026-08-20T00:00:00.999Z'), defaultPlan: { id: 'gd-default-offpeak', rates: rates(7) }, holidays: ['2026-08-18'], holidaysSource: 'https://example.test/holidays', rules: [{ id: 'sunday-cross-display-midnight', weekdays: [0], windows: [{ startMinute: 900, endMinute: 1200 }], rates: rates(1) }] },
    { policyId: 'gd-http-b', sourceUrl: 'https://example.test/b', timezone: 'UTC', effectiveFrom: Date.parse('2026-08-20T00:00:00.999Z'), effectiveUntil: null, defaultPlan: null, holidays: [], holidaysSource: '', rules: [{ id: 'b-peak', weekdays: [1, 2, 3, 4, 5], windows: [{ startMinute: 60, endMinute: 240 }], rates: rates(3) }] },
  ] }
}
function pricing(temporalPricing) { return { catalogEntries: [{ providerId: 'deepseek', modelId: MODEL, inputTokenSemantics: 'fresh', ...rates(1), temporalPricing }], sync: { autoEnabled: false } } }
function events(time) { return [
  { seq: 0, time, type: 'request/context', data: { provider: 'deepseek', model: MODEL, turn: 1, step: 1 } },
  { seq: 1, time, type: 'assistant/message', data: { turn: 1, step: 1, message: { source: { provider: 'deepseek', model: MODEL } }, usage: Object.fromEntries(FIELDS.map(field => [field + 'Tokens', VALUES[field]])) } },
  { seq: 2, time, type: 'turn/end', data: { turn: 1 } },
] }
async function createApp(t, disk) {
  const routes = new Map(), units = new Map(), cleanups = []
  let failPricingSave = false
  const unitFor = name => {
    if (!units.has(name)) units.set(name, { global: name === 'all_usage_pricing' ? { pricing: { sync: { autoEnabled: false } } } : {}, records: {}, async loadAll() { return structuredClone({ global: this.global, tables: this.records }) }, async putRecord(table, key, value) { if (!this.records[table]) this.records[table] = {}; this.records[table][key] = structuredClone(value) }, async setGlobal(value) { if (name === 'all_usage_pricing' && failPricingSave) throw Object.assign(new Error('gd-http-injected-config-save'), { code: 'EIO' }); this.global = structuredClone(value) }, async close() {} })
    return units.get(name)
  }
  const server = createServer((req, res) => { const pathname = new URL(req.url, 'http://localhost').pathname; const handler = routes.get(pathname) ?? (pathname === '/api/all-usage' || pathname.startsWith('/api/all-usage/') ? routes.get('/api/all-usage') : undefined); if (!handler) { res.statusCode = 404; res.end(); return }; Promise.resolve().then(() => handler(req, res)).catch(error => { res.statusCode = 500; res.end(JSON.stringify({ message: error.message })) }) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    for (const cleanup of cleanups.slice().reverse()) await cleanup()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  t.after(close)
  const sessions = [{ header: { id: 'gd-http-a', cwd: 'G:/gd-http' } }, { header: { id: 'gd-http-b', cwd: 'G:/gd-http' } }]
  apply({
    sessionQuery: { async listSessions() { return sessions }, async readSession(sid) { return { events: events(sid.endsWith('-a') ? INSTANT_A : INSTANT_B) } } },
    workspaceRegistry: { list() { return [{ id: 'gd-http-workspace', title: 'GD HTTP', path: 'G:/gd-http' }] } },
    async timeout() { await new Promise(resolve => setImmediate(resolve)) }, on() {},
    effect(factory) { const cleanup = factory(); if (typeof cleanup === 'function') cleanups.push(cleanup); return cleanup },
    get(name) { if (name === 'storage') return { backend: { get: () => disk?.backend || ({ kv: { open: async descriptor => unitFor(descriptor.name) } }) } }; if (name === 'webServer') return { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }; if (name === 'sessionPersistence') return { listSnapshots: async () => [] }; if (name === 'settings') return { get: () => ({}) }; return undefined },
  })
  const request = async (path, body, token) => { const response = await fetch(url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-all-usage-request-token': token }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() } }
  for (let n = 0; n < 300; n += 1) { const response = await request('/api/all-usage/status'); if (response.body.scan.done) break; await new Promise(resolve => setImmediate(resolve)) }
  const initial = await request('/api/all-usage')
  assert.equal(initial.body.scan.done, true)
  assert.equal(initial.body.totals.input, 22)
  const raw = sid => { for (const unit of units.values()) if (unit.records.sessions?.[sid]) return structuredClone(unit.records.sessions[sid]); return undefined }
  return { request, token: initial.body.requestToken, close, raw, pricing: () => unitFor('all_usage_pricing').global.pricing, rejectSave(value) { failPricingSave = value } }
}
function createDiskBackend(root) {
  const ledger = createLedgerBackend(root)
  let rejectLedger = false, failureCount = 0
  const json = async path => {
    try { return JSON.parse(await readFile(path, 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return undefined; throw error }
  }
  const backend = { root, kv: { async open(descriptor) {
    if (descriptor.name.startsWith('all_usage_ledger')) {
      const unit = await ledger.backend.kv.open(descriptor)
      return { ...unit, async putRecord(table, key, value) {
        if (rejectLedger && key.startsWith('gd-http-')) {
          failureCount += 1
          throw Object.assign(new Error('gd-http-injected-ledger-put'), { code: 'EIO' })
        }
        return unit.putRecord(table, key, value)
      } }
    }
    const path = join(root, descriptor.name + '.json')
    return {
      async loadAll() { return await json(path) || { global: descriptor.name === 'all_usage_pricing' ? { pricing: { sync: { autoEnabled: false } } } : {}, tables: {} } },
      async setGlobal(value) { await mkdir(root, { recursive: true }); await writeFile(path, JSON.stringify({ global: value, tables: {} }), 'utf8') },
      async close() {},
    }
  } } }
  return {
    backend,
    rejectLedger(value) { rejectLedger = value },
    failures() { return failureCount },
    async pricing() { return (await json(join(root, 'all_usage_pricing.json')))?.global.pricing },
    async raw(sid) {
      // Read bytes independently of ledger normalization or its resident cache.
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('all_usage_ledger_')) continue
        const document = await json(join(root, entry.name, 'sessions', sid + '.json'))
        if (document !== undefined) return document.record
      }
      return undefined
    },
  }
}
function fact(raw) {
  return { sessionId: raw.sessionId, workspaceId: raw.workspaceId, sourceCwd: raw.sourceCwd, lastSeq: raw.lastSeq, lastRevision: raw.lastRevision, sourceRevision: raw.sourceRevision, turns: raw.turns, usage: raw.usage.map(item => { const { cost, ...rest } = item; return rest }), usageIdentities: raw.usageIdentities }
}
function assertStored(app, aFactor, bFactor) {
  for (const [sid, time, factor] of [['gd-http-a', INSTANT_A, aFactor], ['gd-http-b', INSTANT_B, bFactor]]) {
    const raw = app.raw(sid)
    assert.ok(raw, 'durable ledger exists before query')
    assert.equal(raw.usage.length, 1)
    const item = raw.usage[0]
    assert.equal(item.key, sid + ':step:1:1')
    assert.deepEqual(item.values, VALUES)
    assert.equal(item.time, time)
    assert.equal(item.cost.pricingAt, time)
    assert.equal(item.cost.pricingPolicyId, sid)
    assert.equal(item.cost.pricingTimeSource, 'request-context')
    assert.equal(item.cost.status, 'priced')
    assert.deepEqual(item.cost.rates, rates(factor))
    for (const field of Object.keys(UNITS)) assert.equal(money(item.cost.breakdown[field]), BigInt(VALUES[field]) * UNITS[field] * BigInt(factor))
    assert.equal(money(item.cost.total), expectedFee(factor))
  }
}
function sameStructure(actual, expected) {
  assert.equal(actual.policies.length, 2, 'lossless policy list')
  assert.deepEqual(actual.policies[0].defaultPlan, { id: 'gd-default-offpeak', rates: rates(7) }, 'saved non-default off-peak plan remains non-null and unchanged')
  for (let index = 0; index < 2; index += 1) {
    const policy = actual.policies[index], wanted = expected.policies[index]
    for (const key of ['policyId', 'sourceUrl', 'timezone', 'effectiveFrom', 'effectiveUntil', 'defaultPlan', 'holidays', 'holidaysSource']) assert.deepEqual(policy[key], wanted[key], 'policy invariant:' + index + ':' + key)
    assert.equal(policy.rules.length, wanted.rules.length, 'source rule fragments rejoin')
    for (let rule = 0; rule < policy.rules.length; rule += 1) { assert.equal(policy.rules[rule].id, wanted.rules[rule].id); assert.deepEqual(policy.rules[rule].weekdays, wanted.rules[rule].weekdays); assert.deepEqual(policy.rules[rule].windows, wanted.rules[rule].windows) }
  }
}

test('GD F2 rate-only locale switch is accepted, persisted and reestimated through real HTTP without changing facts', async (t) => {
  const app = await createApp(t), original = profile()
  const first = await app.request('/api/all-usage/pricing', { pricing: pricing(original), backfill: true, repriceTemporal: true }, app.token)
  assert.equal(first.status, 200); assert.equal(first.body.persisted, true); assert.equal(first.body.reestimated, true)
  assertStored(app, 1, 3)
  const before = ['gd-http-a', 'gd-http-b'].map(sid => fact(app.raw(sid)))
  const canonical = structuredClone(app.pricing().catalogEntries[0].temporalPricing)
  let draft = helpers.pricingTemporalDraftOfPlan(canonical, 480)
  draft = helpers.pricingTemporalDraftRates(draft, 0, rates(2))
  draft = helpers.pricingTemporalDraftReproject(draft, 0)
  const payload = plain(helpers.pricingTemporalPlanFromDraft(draft, 0))
  sameStructure(payload, canonical)
  const response = await app.request('/api/all-usage/pricing', { pricing: pricing(payload), repriceTemporal: true }, app.token)
  assert.equal(response.status, 200); assert.equal(response.body.applied, true); assert.equal(response.body.persisted, true); assert.equal(response.body.reestimated, true)
  sameStructure(app.pricing().catalogEntries[0].temporalPricing, canonical)
  assertStored(app, 2, 3)
  assert.deepEqual(['gd-http-a', 'gd-http-b'].map(sid => fact(app.raw(sid))), before, 'cost-only traversal preserves canonical facts')
  const query = await app.request('/api/all-usage/query?start=2026-08-16&end=2026-08-24&utc=1')
  assert.equal(query.status, 200); assert.equal(query.body.totals.input, 22); assert.equal(money(query.body.totals.cost.total), expectedFee(2) + expectedFee(3))
})

test('GD F2 config-save 503 remains applied versus durable after GET and retries the same client draft', async (t) => {
  const app = await createApp(t), original = profile()
  await app.request('/api/all-usage/pricing', { pricing: pricing(original), backfill: true, repriceTemporal: true }, app.token)
  const committed = structuredClone(app.pricing())
  let draft = helpers.pricingTemporalDraftOfPlan(committed.catalogEntries[0].temporalPricing, 0)
  draft = helpers.pricingTemporalDraftRates(draft, 0, rates(2))
  draft = helpers.pricingTemporalDraftReproject(draft, 480)
  const retained = plain(helpers.pricingTemporalDraftClone(draft))
  const payload = plain(helpers.pricingTemporalPlanFromDraft(draft, 480))
  app.rejectSave(true)
  const failed = await app.request('/api/all-usage/pricing', { pricing: pricing(payload), repriceTemporal: true }, app.token)
  assert.equal(failed.status, 503); assert.equal(failed.body.applied, true); assert.equal(failed.body.persisted, false); assert.equal(failed.body.reestimated, true); assert.equal(failed.body.messageCode, 'persistence-failed'); assert.equal(failed.body.stage, 'pricing')
  assert.deepEqual(app.pricing(), committed, 'failed config save leaves durable configuration unchanged')
  assertStored(app, 2, 3)
  const observed = await app.request('/api/all-usage/pricing')
  assert.equal(observed.status, 200)
  assert.deepEqual(plain(helpers.pricingTemporalDraftClone(draft)), retained, 'GET has no ownership of retained current edit')
  assert.equal(failed.body.messageCode, 'persistence-failed', 'GET cannot erase explicit failure receipt')
  app.rejectSave(false)
  const retried = await app.request('/api/all-usage/pricing', { pricing: pricing(payload), repriceTemporal: true }, app.token)
  assert.equal(retried.status, 200); assert.equal(retried.body.persisted, true); assert.equal(retried.body.reestimated, true)
  sameStructure(app.pricing().catalogEntries[0].temporalPricing, original)
  assertStored(app, 2, 3)
})

test('GD real JSON ledger EIO reports incomplete reestimate, preserves accepted cost, and same-value retry survives restart', async (t) => {
  const parent = fileURLToPath(new URL('../docs/memory/benchmarks/gd-20261128/oracle/', import.meta.url))
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(join(parent, 'http-json-'))
  const disk = createDiskBackend(root), ids = ['gd-http-a', 'gd-http-b']
  let app, reopened
  const diskRecords = async () => new Map(await Promise.all(ids.map(async sid => [sid, await disk.raw(sid)])))
  const checkDisk = async (a, b) => { const records = await diskRecords(); assertStored({ raw: sid => records.get(sid) }, a, b); return records }
  try {
    app = await createApp(t, disk)
    const initial = await app.request('/api/all-usage/pricing', { pricing: pricing(profile()), backfill: true, repriceTemporal: true }, app.token)
    assert.equal(initial.status, 200)
    const before = await checkDisk(1, 3)
    const configured = await disk.pricing()
    let draft = helpers.pricingTemporalDraftOfPlan(configured.catalogEntries[0].temporalPricing, 480)
    draft = helpers.pricingTemporalDraftRates(draft, 0, rates(2))
    draft = helpers.pricingTemporalDraftReproject(draft, 0)
    const edited = plain(helpers.pricingTemporalPlanFromDraft(draft, 0))
    const payload = { pricing: pricing(edited), repriceTemporal: true }
    disk.rejectLedger(true)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = await app.request('/api/all-usage/pricing', payload, app.token)
      assert.equal(failed.status, 503)
      assert.equal(failed.body.ok, false)
      assert.equal(failed.body.applied, true)
      assert.equal(failed.body.persisted, true, 'configuration file was saved independently')
      assert.equal(failed.body.reestimated, false, 'unpaid ledger debt keeps traversal incomplete')
      assert.equal(failed.body.messageCode, 'reestimate-incomplete')
      assert.equal(failed.body.stage, 'pricing')
      assert.deepEqual(await diskRecords(), before, 'raw record bytes remain at the old fee before any query')
      const saved = await disk.pricing()
      sameStructure(saved.catalogEntries[0].temporalPricing, configured.catalogEntries[0].temporalPricing)
      assert.deepEqual(saved.catalogEntries[0].temporalPricing.policies[0].rules[0].rates, rates(2))
      // Records reads select canonical/resident rows and do not invoke usage repair.
      const page = await app.request('/api/all-usage/records?start=2026-08-16&end=2026-08-24&utc=1&limit=10')
      assert.equal(page.status, 200)
      assert.equal(page.body.items.length, 2)
      for (const item of page.body.items) {
        assert.deepEqual(item.values, VALUES)
        assert.equal(money(item.cost.total), expectedFee(item.time === INSTANT_A ? 2 : 3))
      }
      const snapshot = await app.request('/api/all-usage')
      assert.equal(snapshot.body.totals.input, 22)
      assert.equal(money(snapshot.body.totals.cost.total), expectedFee(2) + expectedFee(3), 'accepted projection changes exactly once')
      assert.deepEqual(await diskRecords(), before, 'secondary reads cannot make a failed operation durable')
    }
    assert.ok(disk.failures() >= 3, 'actual underlying putRecord failure path ran repeatedly')
    disk.rejectLedger(false)
    const retried = await app.request('/api/all-usage/pricing', payload, app.token)
    assert.equal(retried.status, 200)
    assert.equal(retried.body.ok, true)
    assert.equal(retried.body.persisted, true)
    assert.equal(retried.body.reestimated, true)
    const after = await checkDisk(2, 3)
    for (const sid of ids) assert.deepEqual(fact(after.get(sid)), fact(before.get(sid)), 'cost retry preserves original source facts')
    await app.close()
    reopened = await createApp(t, createDiskBackend(root))
    await checkDisk(2, 3)
    const restored = await reopened.request('/api/all-usage/records?start=2026-08-16&end=2026-08-24&utc=1&limit=10')
    assert.equal(restored.status, 200)
    assert.equal(restored.body.items.length, 2)
    assert.equal(restored.body.items.reduce((sum, item) => sum + money(item.cost.total), 0n), expectedFee(2) + expectedFee(3))
    const query = await reopened.request('/api/all-usage/query?start=2026-08-16&end=2026-08-24&utc=1')
    assert.equal(query.status, 200)
    assert.equal(query.body.totals.input, 22)
    assert.equal(money(query.body.totals.cost.total), expectedFee(2) + expectedFee(3))
  } finally {
    disk.rejectLedger(false)
    await reopened?.close()
    await app?.close()
    await rm(root, { recursive: true, force: true })
  }
})
