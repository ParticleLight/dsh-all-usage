// Real rc.5 prefix/Cookie gate. All credentials and business data are ephemeral.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const PREFIX = '/api/all-usage'
const VERSIONS = { cordis: '4.1.0', 'dsh-host-webserver': '0.2.2-rc.5', 'dsh-client-connection': '0.2.2-rc.5', 'dsh-credentials': '0.2.2-rc.5' }
const report = { node: process.version, repoRoot: REPO_ROOT, startedAt: new Date().toISOString(), checks: [], errors: [], cleanupComplete: false }
let root, server, webServer
const watchdog = setTimeout(() => {
  console.error('rc.5 prefix socket gate timed out before completion/cleanup')
  process.exit(1)
}, 45000)
watchdog.unref()

async function check(name, run) {
  try {
    await run()
    report.checks.push({ name, pass: true })
    console.log('ok ' + report.checks.length + ' - ' + name)
  } catch (error) {
    report.checks.push({ name, pass: false, error: error.message })
    throw error
  }
}

async function hashes(paths) {
  return Object.fromEntries(await Promise.all(paths.map(async (path) => [path, createHash('sha256').update(await readFile(path)).digest('hex')])))
}

function send(host, port, pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const transport = {}
    const req = request({ hostname: host, localAddress: host, port, path: pathname, method, headers, agent: false, signal: AbortSignal.timeout(5000) }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.once('error', fail)
      res.once('end', () => {
        try {
          assert.equal(transport.localAddress, host, 'request must originate on the selected nonloopback interface')
          assert.equal(transport.remoteAddress, host, 'request must target the local fixture, without DNS/proxy')
          done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') })
        } catch (error) { fail(error) }
      })
    })
    req.once('socket', (socket) => socket.once('connect', () => {
      transport.localAddress = socket.localAddress
      transport.remoteAddress = socket.remoteAddress
    }))
    req.once('error', fail)
    req.end(body)
  })
}

try {
  assert.ok(process.env.DSH_RUNTIME_ROOT?.trim(), 'DSH_RUNTIME_ROOT is required')
  const runtime = resolve(process.env.DSH_RUNTIME_ROOT)
  const candidates = Object.values(networkInterfaces()).flat().filter((item) => item && !item.internal && (item.family === 'IPv4' || item.family === 4) && isIP(item.address) === 4 && !item.address.startsWith('127.'))
  const host = process.env.DSH_TEST_HOST === undefined ? candidates[0]?.address : process.env.DSH_TEST_HOST.trim()
  assert.ok(host && candidates.some((item) => item.address === host), 'DSH_TEST_HOST must be a locally assigned non-internal IPv4; none was available')
  report.runtimeRoot = runtime
  report.host = host
  const entry = (name) => join(runtime, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')
  const paths = [fileURLToPath(import.meta.url), join(REPO_ROOT, 'lib', 'http.js'), ...Object.keys(VERSIONS).map(entry)]
  report.sourceHashesBefore = await hashes(paths)
  report.versions = {}
  for (const [name, version] of Object.entries(VERSIONS)) {
    const pkg = JSON.parse(await readFile(join(runtime, 'node_modules', '@deepseek-ai', name, 'package.json'), 'utf8'))
    assert.equal(pkg.version, version, 'unexpected runtime package version: ' + name)
    report.versions[name] = pkg.version
  }
  const [{ Context }, web, connectionModule, { CredentialProvider }, { registerRoutes }] = await Promise.all([
    import(pathToFileURL(entry('cordis')).href),
    import(pathToFileURL(entry('dsh-host-webserver')).href),
    import(pathToFileURL(entry('dsh-client-connection')).href),
    import(pathToFileURL(entry('dsh-credentials')).href),
    import(pathToFileURL(join(REPO_ROOT, 'lib', 'http.js')).href),
  ])
  class FixtureCredentials extends CredentialProvider {
    records = new Map()
    async modifyRecord(key, mutate) {
      assert.equal(key, 'client-connection/browser-session')
      const value = await mutate(this.records.get(key))
      if (value !== undefined) this.records.set(key, value)
      return this.records.get(key)
    }
  }
  root = new Context()
  await root.plugin(FixtureCredentials)
  await root.plugin(web.default ?? web.WebServer ?? web, { host, port: 0 })
  await root.plugin(connectionModule.default ?? connectionModule, { trustedHosts: [host] })
  webServer = root.get('webServer')
  const connection = root.get('connection')
  assert.equal(typeof connection?.requestRejection, 'function', 'real rc.5 admission is required')
  server = webServer.server
  const address = server.address()
  assert.equal(address.address, host)
  const port = address.port
  report.port = port
  const origin = 'http://' + host + ':' + port
  const base = { host: host + ':' + port, connection: 'close', accept: 'application/json' }
  const sameOrigin = { ...base, origin, 'sec-fetch-site': 'same-origin' }
  const token = randomUUID()
  const calls = { snapshot: 0, pricing: 0, drain: 0, waterfall: 0 }
  const registrations = []
  const unexpected = (name) => () => { throw new Error('unexpected fixture business call: ' + name) }
  root.on('connection/request', async (_req, _res, next) => { calls.waterfall += 1; return await next() })
  const fixture = {
    ctx: root,
    webServer: { register(route) { registrations.push({ kind: route.kind, path: route.path }); return webServer.register(route) } },
    state: { disposed: false, aggregationGeneration: 1, requestToken: token, ledgerReady: Promise.resolve(), pricingReady: Promise.resolve(), scan: { started: true } },
    aggregation: {
      snapshot: () => { calls.snapshot += 1; return { marker: 'rc5-prefix-fixture', requestToken: token } },
      statusSnapshot: unexpected('status'), queryScopeFromRequest: unexpected('query parse'), queryUsageScope: unexpected('query'), queryRecords: unexpected('records'),
    },
    pricing: {
      pricingModelSearch: unexpected('models'), pricingSnapshot: unexpected('pricing snapshot'), syncPricing: unexpected('sync'), loadHolidayCalendar: unexpected('holidays'),
      updatePricingState: async (pricing, backfill, repriceTemporal) => {
        assert.deepEqual(pricing, { autoEnabled: false })
        assert.equal(backfill, true)
        assert.equal(repriceTemporal, false)
        calls.pricing += 1
        return { ok: true, applied: true, persisted: true, reestimated: true }
      },
    },
    ledger: { drainLedgerWrites: async () => { calls.drain += 1 }, archiveLedger: unexpected('archive') },
    sessionSync: { runBaseline: unexpected('baseline') }, balance: { fetchBalance: unexpected('balance') }, aliases: { setAlias: unexpected('alias') },
  }
  root.effect(() => registerRoutes(fixture))
  root.effect(() => webServer.register({ kind: 'exact', path: '/', handler(req, res) {
    if (!connection.authorizeIndex(req, res)) return
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('temporary authenticated fixture index')
  } }))
  const sendRequest = (pathname, options) => send(host, port, pathname, options)
  await check('plugin exact=0 and prefix=1', () => {
    assert.deepEqual(registrations, [{ kind: 'prefix', path: PREFIX }])
    assert.equal([...webServer.exact.keys()].filter((key) => key === PREFIX || key.startsWith(PREFIX + '/')).length, 0)
    assert.equal([...webServer.prefixes.keys()].filter((key) => key === PREFIX || key.startsWith(PREFIX + '/')).length, 1)
  })
  await check('anonymous nonloopback GET has no Cookie/Origin, returns 401 and does not read snapshot', async () => {
    const response = await sendRequest(PREFIX, { headers: base })
    assert.equal(response.status, 401)
    assert.equal(calls.snapshot, 0)
    assert.equal(calls.pricing, 0)
    assert.equal(calls.waterfall, 0)
    assert.equal(response.text.includes(token), false)
  })
  let cookie
  await check('real authorizeIndex Cookie permits GET 200', async () => {
    const launch = new URL(connection.authenticatedUrl(origin + '/'))
    assert.equal(launch.origin, origin)
    assert.equal(launch.pathname, '/')
    const issued = await sendRequest(launch.pathname + launch.search, { headers: sameOrigin })
    assert.equal(issued.status, 303)
    assert.ok(issued.headers['set-cookie']?.[0])
    cookie = issued.headers['set-cookie'][0].split(';', 1)[0]
    const response = await sendRequest(PREFIX, { headers: { ...sameOrigin, cookie } })
    assert.equal(response.status, 200)
    const data = JSON.parse(response.text)
    assert.equal(data.marker, 'rc5-prefix-fixture')
    assert.equal(data.requestToken, token)
    assert.equal(calls.snapshot, 1)
    assert.equal(calls.waterfall, 1)
  })
  await check('forged Cookie returns 401 without a snapshot or write', async () => {
    const forged = cookie.slice(0, cookie.indexOf('=')) + '=invalid-fixture-cookie'
    const response = await sendRequest(PREFIX, { headers: { ...sameOrigin, cookie: forged } })
    assert.equal(response.status, 401)
    assert.equal(calls.snapshot, 1)
    assert.equal(calls.pricing, 0)
    assert.equal(calls.waterfall, 1)
  })
  const body = JSON.stringify({ pricing: { autoEnabled: false }, backfill: true, repriceTemporal: false })
  await check('Cookie without plugin token POST is 403 with writes=0', async () => {
    const response = await sendRequest(PREFIX + '/pricing', { method: 'POST', headers: { ...sameOrigin, cookie }, body })
    assert.equal(response.status, 403)
    assert.equal(calls.pricing, 0)
    assert.equal(calls.drain, 0)
  })
  await check('Cookie plus plugin token POST is 200 with writes=1 and drain=1', async () => {
    const response = await sendRequest(PREFIX + '/pricing', { method: 'POST', headers: { ...sameOrigin, cookie, 'x-all-usage-request-token': token }, body })
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.text).persisted, true)
    assert.equal(calls.pricing, 1)
    assert.equal(calls.drain, 1)
    assert.equal(calls.waterfall, 3)
  })
  await check('unknown plugin prefix is 404 empty; anonymous host /api remains 401', async () => {
    const unknown = await sendRequest(PREFIX + '/rc5-socket-unknown', { headers: { ...sameOrigin, cookie } })
    assert.equal(unknown.status, 404)
    assert.equal(unknown.text, '')
    const api = await sendRequest('/api/rc5-socket-unknown', { headers: base })
    assert.equal(api.status, 401)
    assert.equal(calls.snapshot, 1)
    assert.equal(calls.pricing, 1)
  })
  report.businessCalls = calls
  report.sourceHashesAfter = await hashes(paths)
  assert.deepEqual(report.sourceHashesAfter, report.sourceHashesBefore, 'gate inputs changed during execution')
} catch (error) {
  report.errors.push(error.stack ?? String(error))
} finally {
  if (root) {
    try {
      await check('cleanup closes the real server and unregisters the plugin prefix', async () => {
        await root.fiber.dispose()
        assert.equal(server?.listening, false)
        assert.equal(webServer.prefixes.has(PREFIX), false)
        report.cleanupComplete = true
      })
    } catch (error) { report.errors.push(error.stack ?? String(error)) }
  }
  clearTimeout(watchdog)
  report.finishedAt = new Date().toISOString()
  report.pass = report.checks.length === 8 && report.checks.every((item) => item.pass) && report.errors.length === 0 && report.cleanupComplete
  console.log(JSON.stringify(report, null, 2))
  console.log('rc.5 prefix socket: ' + report.checks.filter((item) => item.pass).length + '/8 ' + (report.pass ? 'PASS' : 'FAIL'))
  if (!report.pass) process.exitCode = 1
}
