/** Canonical comparison key for Windows workspace paths. */
export function workspacePathKey(value) {
  if (typeof value !== 'string') return ''
  const normalized = value.trim().replaceAll('\\', '/').toLowerCase()
  return normalized.length > 3 ? normalized.replace(/\/+$/, '') : normalized
}

const TOKEN_FIELDS = Object.freeze({
  input: 'inputTokens',
  output: 'outputTokens',
  cacheRead: 'cacheReadTokens',
  cacheWrite: 'cacheWriteTokens',
  reasoning: 'reasoningTokens',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** DSH logs retain the original prefix, including any earlier fork markers. */
export function inheritedEventCountOf(session, events) {
  const count = session?.inheritedEventCount
  if (Number.isSafeInteger(count) && count >= 0 && count <= events.length) return count
  // Only a tagged marker denotes inheritance. Untagged resume markers are local.
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type === 'session/end-seed' && event.data?.inherited === true) return i
  }
  return 0
}

// A mid-turn fork appends a synthetic closer *after* the copied prefix.
export function isForkCloser(type, data) {
  return type === 'turn/end' && data?.reason?.kind === 'forked'
}

export function validEventTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8640000000000000
}

function tokenValue(source, field) {
  const value = source[TOKEN_FIELDS[field]] !== undefined ? source[TOKEN_FIELDS[field]] : source[field]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

export function normalizeUsageValues(usage) {
  if (!isRecord(usage)) return null
  return {
    input: tokenValue(usage, 'input'),
    output: tokenValue(usage, 'output'),
    cacheRead: tokenValue(usage, 'cacheRead'),
    cacheWrite: tokenValue(usage, 'cacheWrite'),
    reasoning: tokenValue(usage, 'reasoning'),
  }
}

function hasUsageValues(values) {
  return values !== null && values !== undefined && (values.input > 0 || values.output > 0 || values.cacheRead > 0 || values.cacheWrite > 0 || values.reasoning > 0)
}

function stepIndex(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

/** Extract the provider usage carried by one supported DSH event shape. */
export function extractUsageEvent(event) {
  if (!isRecord(event) || !isRecord(event.data) || !validEventTime(event.time)) return null
  const data = event.data
  let kind
  let usage
  if (event.type === 'assistant/chunk') {
    if (!isRecord(data.chunk) || data.chunk.type !== 'usage') return null
    kind = 'chunk'
    usage = data.chunk.usage
  } else if (event.type === 'assistant/message') {
    if (!Object.hasOwn(data, 'usage') || data.usage === undefined) return null
    kind = 'message'
    usage = data.usage
  } else {
    return null
  }
  const values = normalizeUsageValues(usage)
  if (!hasUsageValues(values)) return null
  const turn = stepIndex(data.turn)
  const step = stepIndex(data.step)
  if (turn === null || step === null) return null
  return { kind, data, usage, values, turn, step }
}

function stableJson(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value)
  if (value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(String(value))
  if (ancestors.has(value)) return '"[Circular]"'
  ancestors.add(value)
  let result
  if (Array.isArray(value)) {
    result = '[' + value.map((item) => stableJson(item, ancestors)).join(',') + ']'
  } else {
    result = '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key], ancestors)).join(',') + '}'
  }
  ancestors.delete(value)
  return result
}

function stableIdentity(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

/** Build a stable logical usage key across live, scan, and flush materializations. */
export function usageStepKey(sid, data, seq, fallback) {
  const safeSid = typeof sid === 'string' ? sid : String(sid === undefined || sid === null ? '' : sid)
  const turn = stepIndex(data && data.turn)
  const step = stepIndex(data && data.step)
  if (turn !== null && step !== null) return safeSid + ':step:' + turn + ':' + step
  const message = data && isRecord(data.message) ? data.message : null
  const logicalId = [
    data && data.usageId,
    data && data.sampleId,
    data && data.requestId,
    data && data.callId,
    data && data.stepId,
    data && data.messageId,
    message && message.id,
  ].map(stableIdentity).find((value) => value !== null)
  if (logicalId !== undefined) return safeSid + ':logical:' + logicalId
  if (Number.isSafeInteger(seq) && seq >= 0) return safeSid + ':event:' + seq
  const serialized = stableJson(isRecord(data) ? data : {})
  return safeSid + ':event:' + (serialized === undefined ? String(fallback === undefined ? '' : fallback) : serialized)
}

/**
 * A context stamp describes one request, and DSH can emit `request/context` once
 * per session rather than once per call: reading such a stamp back prices an
 * evening request inside the morning peak window. Anything older than this is not
 * the request being billed, so the usage event's own time is used instead.
 */
export const MAX_CONTEXT_AGE_MS = 30 * 60 * 1000

/** True when a context stamp is close enough to the event to belong to it. */
export function contextTimeIsFresh(candidate, eventTime) {
  return Number.isFinite(candidate) && validEventTime(eventTime) && candidate <= eventTime && eventTime - candidate <= MAX_CONTEXT_AGE_MS
}

/**
 * Recalculate the billing instant for a re-priced sample, preferring the recorded
 * request time. `trusted` is false when the caller proved the recorded stamp was
 * a stale session-level context rather than this request's own.
 */
export function billingInstantOf(item, oldCost, trusted = true) {
  const oldAt = oldCost != null && Number.isFinite(oldCost.pricingAt) ? oldCost.pricingAt : null
  const itemTime = item !== null && typeof item === 'object' ? item.time : undefined
  const itemAt = item !== null && typeof item === 'object' && Number.isFinite(item.pricingAt) ? item.pricingAt : null
  const at = trusted
    ? (itemAt !== null ? itemAt : oldAt !== null ? oldAt : validEventTime(itemTime) ? itemTime : null)
    : (validEventTime(itemTime) ? itemTime : oldAt)
  const oldSource = oldCost != null && (oldCost.pricingTimeSource === 'request-context' || oldCost.pricingTimeSource === 'usage-event') ? oldCost.pricingTimeSource : null
  const recordedSource = typeof item.pricingTimeSource === 'string' && (item.pricingTimeSource === 'request-context' || item.pricingTimeSource === 'usage-event') ? item.pricingTimeSource : (oldSource || 'usage-event')
  const source = trusted ? recordedSource : 'usage-event'
  return { at, source }
}

/** Bounded context archive shared by the live fold and the persisted ledger. */
const MAX_CONTEXT_TIMES = 512

/** Insert-or-refresh a context entry with real LRU eviction (delete + set). */
export function touchContextTimes(times, key, time) {
  if (typeof key !== 'string' || key === '') return
  if (times.has(key)) times.delete(key)
  times.set(key, time)
  while (times.size > MAX_CONTEXT_TIMES) times.delete(times.keys().next().value)
}

/** Stable per-(turn, step) key for the pricing-time context of a request. */
export function contextTimeKey(turn, step) {
  const safeTurn = Number.isSafeInteger(turn) && turn >= 0 ? turn : null
  const safeStep = Number.isSafeInteger(step) && step >= 0 ? step : null
  if (safeTurn !== null && safeStep !== null) return 'context:' + safeTurn + ':' + safeStep
  return 'context:__latest__'
}

/**
 * Pick the billing instant for a usage event: the request/context time that
 * matches the same turn/step wins (parallel requests stay per-step), otherwise
 * the usage event time itself is the auditable fallback.
 */
export function pickPricingTime(contextTimes, eventTime, turn, step) {
  if (contextTimes instanceof Map && validEventTime(eventTime)) {
    const exact = contextTimes.get(contextTimeKey(turn, step))
    if (Number.isFinite(exact) && exact <= eventTime) return { time: exact, source: 'request-context' }
    // The session-level fallback is only this request's context while it is recent;
    // an old one would price the call in a window it never ran in.
    const latest = contextTimes.get(contextTimeKey(null, null))
    if (contextTimeIsFresh(latest, eventTime)) return { time: latest, source: 'request-context' }
  }
  return { time: Number.isFinite(eventTime) && eventTime >= 0 ? eventTime : null, source: 'usage-event' }
}

/** Replace one logical sample; stale lower-seq replays are ignored. */
/** Event sequence contract: -1 (missing) or a non-negative safe integer. */
export function normalizeEventSeq(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : -1
}

export function upsertUsageSample(samples, sample) {
  if (!(samples instanceof Map) || !isRecord(sample) || typeof sample.key !== 'string' || sample.key === '') return { accepted: false, reason: 'invalid-sample', previous: undefined, next: undefined }
  const previous = samples.get(sample.key)
  const seq = normalizeEventSeq(sample.seq)
  const previousSeq = normalizeEventSeq(previous === undefined ? -1 : previous.seq)
  if (previous !== undefined && seq >= 0 && previousSeq > seq) return { accepted: false, reason: 'stale-sample', key: sample.key, previous, next: previous }
  const next = { ...sample, seq }
  samples.set(sample.key, next)
  return { accepted: true, replaced: previous !== undefined, key: sample.key, previous, next }
}

export { TOKEN_FIELDS }
