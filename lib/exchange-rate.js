const EXCHANGE_RATE_URL = 'https://api.frankfurter.dev/v2/providers/ecb/rate/usd/cny'
const SUCCESS_TTL_MS = 60 * 60 * 1000
const FAILURE_TTL_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10 * 1000
const MAX_RESPONSE_BYTES = 64 * 1024
const SOURCE = 'ECB via Frankfurter'

function errorResult(messageCode) {
  return { status: 'error', base: 'USD', quote: 'CNY', rate: null, date: null, fetchedAt: 0, source: SOURCE, messageCode }
}
function rateError(code) {
  return Object.assign(new Error(code), { code })
}
function parsePayload(text) {
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) } catch (_) { throw rateError('response-invalid') }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.base !== 'USD' || data.quote !== 'CNY') throw rateError('response-invalid')
  if (typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) throw rateError('response-invalid')
  const date = new Date(data.date + 'T00:00:00.000Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== data.date) throw rateError('response-invalid')
  const raw = typeof data.rate === 'number' ? String(data.rate) : typeof data.rate === 'string' ? data.rate.trim() : ''
  const rate = Number(raw)
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(rate) || rate <= 0) throw rateError('response-invalid')
  return { base: 'USD', quote: 'CNY', rate: raw, date: data.date }
}
async function readPayload(response) {
  if (!response || response.ok !== true) throw rateError('http-' + String(response && response.status || 0))
  const length = response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : null
  if (length !== null && Number(length) > MAX_RESPONSE_BYTES) throw rateError('response-too-large')
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let size = 0
    let text = ''
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => {}); throw rateError('response-too-large') }
        text += decoder.decode(part.value, { stream: true })
      }
      return parsePayload(text + decoder.decode())
    } finally { reader.releaseLock() }
  }
  const text = await response.text()
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) throw rateError('response-too-large')
  return parsePayload(text)
}

export function createExchangeRate(host) {
  const state = host && host.state || {}
  let closed = false
  let cached = null
  let failure = null
  let inFlight = null
  let controller = null
  let timeout = null
  let cancel = null
  const disposed = () => closed || state.disposed === true
  const failureResult = (code) => cached === null ? errorResult(code) : { ...cached, status: 'stale', messageCode: code }

  async function request() {
    if (disposed()) return errorResult('disposed')
    controller = typeof AbortController === 'function' ? new AbortController() : null
    const activeController = controller
    const deadline = new Promise((_, reject) => {
      cancel = () => reject(rateError('disposed'))
      timeout = setTimeout(() => {
        if (activeController !== null) activeController.abort()
        reject(rateError('timeout'))
      }, REQUEST_TIMEOUT_MS)
    })
    try {
      const work = Promise.resolve().then(() => {
        if (disposed()) throw rateError('disposed')
        if (typeof fetch !== 'function') throw rateError('fetch-unavailable')
        return fetch(EXCHANGE_RATE_URL, { method: 'GET', headers: { accept: 'application/json' }, ...(activeController === null ? {} : { signal: activeController.signal }) })
      }).then(readPayload)
      const payload = await Promise.race([work, deadline])
      if (disposed()) return errorResult('disposed')
      cached = { status: 'ok', ...payload, fetchedAt: Date.now(), source: SOURCE }
      failure = null
      return { ...cached }
    } catch (error) {
      if (activeController !== null) activeController.abort()
      if (disposed()) return errorResult('disposed')
      const code = error && typeof error.code === 'string' && ['response-invalid', 'response-too-large', 'fetch-unavailable', 'timeout'].includes(error.code) ? error.code : error && typeof error.code === 'string' && /^http-\d+$/.test(error.code) ? error.code : 'exchange-rate-fetch-failed'
      failure = { at: Date.now(), code }
      return failureResult(code)
    } finally {
      if (timeout !== null) clearTimeout(timeout)
      timeout = null
      controller = null
      cancel = null
    }
  }
  function fetchExchangeRate(force = false) {
    if (disposed()) return Promise.resolve(errorResult('disposed'))
    if (inFlight !== null) return inFlight
    const now = Date.now()
    // Even force respects failed-request backoff; stale data stays labelled stale
    // until a later successful lookup, including when its old success is recent.
    if (failure !== null && now - failure.at < FAILURE_TTL_MS) return Promise.resolve(failureResult(failure.code))
    if (!force && failure === null && cached !== null && now - cached.fetchedAt < SUCCESS_TTL_MS) return Promise.resolve({ ...cached })
    inFlight = request().finally(() => { inFlight = null })
    return inFlight
  }
  function dispose() {
    closed = true
    if (timeout !== null) clearTimeout(timeout)
    timeout = null
    if (cancel !== null) cancel()
    if (controller !== null) controller.abort()
  }
  return { fetchExchangeRate, dispose }
}

export { EXCHANGE_RATE_URL, FAILURE_TTL_MS, MAX_RESPONSE_BYTES, REQUEST_TIMEOUT_MS, SUCCESS_TTL_MS }
