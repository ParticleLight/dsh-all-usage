import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { localeHelperSource } from './support/locale-helpers.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function pad2')
const end = source.indexOf('    function UsageDonutChart')
assert.notEqual(start, -1, 'client date helpers must exist')
assert.notEqual(end, -1, 'client range helper boundary must exist')

const context = {}
vm.runInNewContext(localeHelperSource(source) + '\n' + source.slice(start, end) + '\nglobalThis.__rangeHelpers = { isCalendarDate, normalizeCustomRange, customRangeIssue, availableDateBounds, startOfCalendarMonth, createRequestGate, rangeFilenamePart, rangeAgg, resolveRangeBounds, makeUsageScope, usageScopeKey, buildTrendRows, buildTrendHourlyRows, trustedHourlyRows, buildTrendSeries, trendRowLabel, trendRowIsRange, trendRowLabelRange, trendStrideLabel, buildTrendGeometry, buildTrendBars, smoothTrendPath, aggregateModelRows, streaks, buildDonutSegments, donutArcLinePath, buildCalendarModel, heatmapWeeksOf, normalizeHeatmapSpan, versionSummaryOf, modelDisplayLabel, pricingTemporalShift, pricingTemporalShiftRules, pricingTemporalDraftOfPlan, pricingTemporalPlanFromDraft, pricingDateTextToUtc, pricingUtcToDateText, heatCellLabel, humanDate, levelOf, heatmapTokenValues, heatmapTokensOf }', context)
const { isCalendarDate, normalizeCustomRange, customRangeIssue, availableDateBounds, startOfCalendarMonth, createRequestGate, rangeFilenamePart, rangeAgg, resolveRangeBounds, makeUsageScope, usageScopeKey, buildTrendRows, buildTrendHourlyRows, trustedHourlyRows, buildTrendSeries, trendRowLabel, trendRowIsRange, trendRowLabelRange, trendStrideLabel, buildTrendGeometry, buildTrendBars, smoothTrendPath, aggregateModelRows, streaks, buildDonutSegments, donutArcLinePath, buildCalendarModel, heatmapWeeksOf, normalizeHeatmapSpan, versionSummaryOf, modelDisplayLabel, pricingTemporalShift, pricingTemporalShiftRules, pricingTemporalDraftOfPlan, pricingTemporalPlanFromDraft, pricingDateTextToUtc, pricingUtcToDateText, heatCellLabel, humanDate, levelOf, heatmapTokenValues, heatmapTokensOf } = context.__rangeHelpers

// humanDate names the machine's time zone, and the machine that runs the suite is
// whatever TZ the shell hands it, so the expected suffix is derived from the same
// clock instead of assuming UTC.
function zoneOf(dateText) {
  const part = new Intl.DateTimeFormat('en-US', { timeZoneName: 'longOffset' })
    .formatToParts(new Date(dateText + 'T00:00:00'))
    .find((entry) => entry.type === 'timeZoneName')
  // The panel prints a zero offset as plain "UTC" (see calendarOffsetLabel), while
  // longOffset spells the same zone "GMT" on some hosts and "GMT+00:00" on others.
  const offset = part.value.replace('GMT', '')
  return offset === '' || offset === '+00:00' || offset === '-00:00' ? 'UTC' : 'UTC' + offset
}

function day(date, turns, input, workspaceId = 'ws-main', model = 'deepseek/deepseek-chat') {
  return {
    date,
    turns,
    tokens: { input, output: input * 2, cacheRead: input * 3, cacheWrite: input * 4, reasoning: input * 5 },
    perWorkspace: [{ workspaceId, turns }],
    byWorkspace: [{ workspaceId, input, output: input * 2, cacheRead: input * 3, cacheWrite: input * 4, reasoning: input * 5 }],
    byModel: [{ model, calls: turns, input, output: input * 2, cacheRead: input * 3, cacheWrite: input * 4, reasoning: input * 5 }],
  }
}

test('builds one stable Sunday-aligned 53-week calendar', () => {
  const calendar = buildCalendarModel('2026-05-12', true, 'en')
  assert.equal(calendar.cells.length, 53 * 7)
  assert.equal(new Set(calendar.cells.map((cell) => cell.date)).size, 53 * 7)
  assert.equal(calendar.cells.at(-1).date, '2026-05-16')
  assert.equal(new Date(calendar.cells[0].date + 'T00:00:00Z').getUTCDay(), 0)
  for (let index = 1; index < calendar.cells.length; index += 1) {
    const previous = Date.parse(calendar.cells[index - 1].date + 'T00:00:00Z')
    const current = Date.parse(calendar.cells[index].date + 'T00:00:00Z')
    assert.equal(current - previous, 24 * 60 * 60 * 1000)
  }
  assert.ok(calendar.cells.some((cell) => cell.date === '2026-05-12'))
  assert.equal(calendar.weekdays[1], 'Mon')
  assert.ok(calendar.months.every((month) => typeof month.text === 'string' && month.text !== ''))
})

test('validates custom calendar ranges and retained-history bounds', () => {
  assert.equal(isCalendarDate('2024-02-29', true), true)
  assert.equal(isCalendarDate('2026-02-29', true), false)
  assert.equal(isCalendarDate('2026-2-09', false), false)
  assert.equal(normalizeCustomRange({ start: '2026-05-10', end: '2026-05-09' }, true), null)
  assert.equal(customRangeIssue({ start: '2026-05-10', end: '2026-05-09' }, '2025-08-13', '2026-08-19', true), 'order')
  assert.equal(customRangeIssue({ start: '2025-08-12', end: '2026-08-19' }, '2025-08-13', '2026-08-19', true), 'bounds')
  assert.equal(customRangeIssue({ start: '2025-08-13', end: '2026-08-19' }, '2025-08-13', '2026-08-19', true), '')
  assert.equal(rangeFilenamePart('custom', { start: '2026-05-01', end: '2026-05-31' }, true), 'custom-2026-05-01-to-2026-05-31')
})

test('uses the earliest available daily row as the custom range minimum', () => {
  const bounds = availableDateBounds([day('2024-01-02', 1, 10), day('2026-08-20', 1, 20)], '2026-08-20')
  assert.equal(bounds.min, '2024-01-02')
  assert.equal(bounds.max, '2026-08-20')
  assert.equal(customRangeIssue({ start: '2024-01-02', end: '2024-01-02' }, bounds.min, bounds.max, true), '')
})

test('counts distinct sessions across a custom range', () => {
  const first = day('2026-05-01', 1, 10)
  first.sessionIds = ['s1', 's2']
  const second = day('2026-05-02', 1, 10)
  second.sessionIds = ['s2', 's3']
  const aggregate = rangeAgg({ byDay: [first, second], byDayUtc: [] }, 'custom', false, { start: '2026-05-01', end: '2026-05-02' })
  assert.equal(aggregate.totals.sessions, 3)
})

test('request gate drops stale responses', () => {
  const gate = createRequestGate()
  const first = gate.next()
  assert.equal(gate.isCurrent(first), true)
  const second = gate.next()
  assert.equal(gate.isCurrent(first), false)
  assert.equal(gate.isCurrent(second), true)
})

test('aggregates custom ranges inclusively across summary, workspace, and model rows', () => {
  const stats = {
    byDay: [
      day('2026-05-01', 1, 10),
      day('2026-05-02', 2, 20),
      day('2026-05-03', 3, 30),
      day('2026-05-04', 4, 40),
    ],
    byDayUtc: [],
  }
  const aggregate = rangeAgg(stats, 'custom', false, { start: '2026-05-02', end: '2026-05-03' })
  assert.equal(aggregate.totals.turns, 5)
  assert.equal(aggregate.totals.calls, 5)
  assert.equal(aggregate.totals.input, 50)
  assert.equal(aggregate.totals.cacheRead, 150)
  assert.equal(aggregate.perWs.length, 1)
  assert.equal(aggregate.perWs[0].turns, 5)
  assert.equal(aggregate.perWs[0].input, 50)
  assert.equal(aggregate.perModel.length, 1)
  assert.equal(aggregate.perModel[0].calls, 5)
  assert.equal(aggregate.perModel[0].reasoning, 250)
})



test('groups model view by normalized model ID instead of provider labels', () => {
  const rows = [
    { provider: 'opencode-go', model: 'opencode-go / deepseek-v4-flash', calls: 47, input: 1, output: 2, cacheRead: 3, cacheWrite: 0, reasoning: 0 },
    { provider: 'siliconflow', model: 'siliconflow / deepseek-ai/DeepSeek-V4-Flash', calls: 15, input: 4, output: 5, cacheRead: 6, cacheWrite: 0, reasoning: 0 },
    { provider: 'deepseek-official', actualModel: 'deepseek-v4-flash', model: 'deepseek-official / deepseek-v4-flash', calls: 12, input: 7, output: 8, cacheRead: 9, cacheWrite: 0, reasoning: 0 },
  ]
  const grouped = aggregateModelRows(rows, 'model', '未知供应商', '未知模型')
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].model, 'deepseek-v4-flash')
  assert.equal(aggregateModelRows([{ provider: 'p', actualModel: 'm / alpha', model: 'p / m / alpha', calls: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }], 'model', 'Unknown provider', 'Unknown model')[0].model, 'm / alpha')
  assert.equal(grouped[0].provider, 'opencode-go')
  assert.equal(grouped[0].calls, 74)
})

test('offers a seven-day range next to the existing presets', () => {
  const now = new Date()
  const keyFor = (offset) => {
    const date = new Date(now)
    date.setDate(date.getDate() + offset)
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
  }
  const stats = {
    byDay: [day(keyFor(0), 1, 10), day(keyFor(-6), 1, 20), day(keyFor(-7), 1, 40)],
    byDayUtc: [],
    totals: { turns: 3, calls: 3, sessions: 3, input: 70, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: {} },
    perWorkspace: [],
    perModel: [],
  }
  const bounds = resolveRangeBounds(stats, '7d', false, { start: '', end: '' })
  assert.equal(bounds.start, keyFor(-6))
  assert.equal(bounds.end, keyFor(0))
  // Seven calendar days inclusive: today and six days back, not seven.
  const scoped = rangeAgg(stats, '7d', false, { start: '', end: '' })
  assert.equal(scoped.totals.turns, 2)
  assert.equal(scoped.totals.input, 30)
  // The neighbouring presets keep their own windows.
  assert.equal(resolveRangeBounds(stats, '30d', false, { start: '', end: '' }).start, keyFor(-29))
  assert.equal(resolveRangeBounds(stats, '90d', false, { start: '', end: '' }).start, keyFor(-89))
  assert.match(source, /\['today', '7d', '30d', '90d', 'month', 'all', 'custom'\]/)
  assert.match(source, /range === '7d' \? tr\('近 7 天', 'Last 7 Days'\)/)
})

test('offers the current calendar month between the 90-day window and all time', () => {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const localKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  const utcKey = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())
  const localStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const localBefore = new Date(now.getFullYear(), now.getMonth(), 0)
  const utcStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const utcBefore = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0))

  // The window opens on the first of the calendar month, not on today minus a count.
  assert.equal(resolveRangeBounds({}, 'month', false, { start: '', end: '' }).start, localKey(localStart))
  assert.equal(resolveRangeBounds({}, 'month', true, { start: '', end: '' }).start, utcKey(utcStart))
  assert.equal(resolveRangeBounds({}, 'month', false, { start: '', end: '' }).end, localKey(now))
  assert.equal(resolveRangeBounds({}, 'month', true, { start: '', end: '' }).end, utcKey(now))

  // Rows on the first of the month and on today count; the last day of the previous
  // month does not, in either calendar.
  const localStats = {
    byDay: [day(localKey(localStart), 1, 10), day(localKey(now), 2, 20), day(localKey(localBefore), 4, 40)],
    byDayUtc: [],
  }
  const localScoped = rangeAgg(localStats, 'month', false, { start: '', end: '' })
  assert.equal(localScoped.totals.turns, 3)
  assert.equal(localScoped.totals.input, 30)
  const utcStats = {
    byDay: [],
    byDayUtc: [day(utcKey(utcStart), 1, 10), day(utcKey(now), 2, 20), day(utcKey(utcBefore), 4, 40)],
  }
  const utcScoped = rangeAgg(utcStats, 'month', true, { start: '', end: '' })
  assert.equal(utcScoped.totals.turns, 3)
  assert.equal(utcScoped.totals.input, 30)

  // The preset sits immediately before all time in the pill row, and both label chains
  // know it; the stored-state whitelist keeps it across reloads.
  assert.match(source, /\['today', '7d', '30d', '90d', 'month', 'all', 'custom'\]/)
  assert.match(source, /: range === 'month' \? tr\('当月', 'This Month'\) : tr\('全部', 'All Time'\)/)
  assert.equal((source.match(/'month' \? tr\('当月', 'This Month'\)/g) || []).length, 2)
  assert.match(source, /if \(\['today', '7d', '30d', '90d', 'month', 'all'\]\.includes\(value\.range\)\)/)
})

test('builds a shorter heatmap calendar for a shorter span', () => {
  const today = '2026-05-12'
  const thirty = buildCalendarModel(today, true, 'en', heatmapWeeksOf('30d'))
  assert.equal(thirty.cells.length, 5 * 7)
  assert.equal(new Date(thirty.cells[0].date + 'T00:00:00Z').getUTCDay(), 0)
  assert.equal(thirty.cells.at(-1).date, '2026-05-16')
  const ninety = buildCalendarModel(today, true, 'en', heatmapWeeksOf('90d'))
  assert.equal(ninety.cells.length, 13 * 7)
  assert.equal(ninety.cells.at(-1).date, '2026-05-16')
  assert.equal(buildCalendarModel(today, true, 'en', heatmapWeeksOf('12m')).cells.length, 53 * 7)
  // An unknown or out-of-range span falls back to the year view instead of
  // stretching the grid.
  assert.equal(heatmapWeeksOf('nope'), 53)
  assert.equal(heatmapWeeksOf(undefined), 53)
  assert.equal(normalizeHeatmapSpan('30d'), '30d')
  assert.equal(normalizeHeatmapSpan(null), '12m')
  assert.equal(buildCalendarModel(today, true, 'en', 999).cells.length, 53 * 7)
  assert.equal(buildCalendarModel(today, true, 'en', 0).cells.length, 53 * 7)
  // Month labels stay inside the strip whatever the span.
  for (const span of ['30d', '90d', '12m']) {
    const calendar = buildCalendarModel(today, true, 'en', heatmapWeeksOf(span))
    for (const month of calendar.months) {
      const left = Number(String(month.left).replace('%', ''))
      assert.ok(left >= 0 && left < 100, span + ' label at ' + month.left)
    }
  }
  // Each column is a week, so a shorter span is also a taller one: the grid must
  // follow the span rather than the fixed 53-column template.
  assert.match(source, /gridTemplateColumns: 'repeat\(\' \+ weeks \+ ', minmax\(10px, 1fr\)\)'/)
  assert.match(source, /HEATMAP_SPANS = \{ '30d': 5, '90d': 13, '12m': 53 \}/)
  assert.match(source, /className: 'uh-range uh-heatmap-spans'/)
})
test('places heatmap color legend and time spans on the title row', () => {
  const start = source.indexOf('    function UsageHeatmap(props) {')
  const end = source.indexOf('    const MemoUsageHeatmap = React.memo(UsageHeatmap)')
  assert.ok(start >= 0 && end > start, 'heatmap component boundary must exist')
  const heatmap = source.slice(start, end)
  const topbarStart = heatmap.indexOf("className: 'uh-hm-topbar'")
  const chipsStart = heatmap.indexOf("className: 'uh-hm-head'")
  const scrollStart = heatmap.indexOf("className: 'uh-hm-scroll'")
  assert.ok(topbarStart >= 0 && chipsStart > topbarStart && scrollStart > chipsStart, 'title row, workspace chips and calendar must be separate layers')
  const titleRow = heatmap.slice(topbarStart, chipsStart)
  assert.match(titleRow, /className: 'uh-section-title'/)
  assert.match(titleRow, /className: 'uh-hm-tools'/)
  assert.match(titleRow, /className: 'uh-legend'/)
  assert.match(titleRow, /className: 'uh-range uh-heatmap-spans'/)
  assert.ok(titleRow.indexOf('uh-section-title') < titleRow.indexOf('uh-hm-tools'), 'controls follow the title')
  assert.ok(titleRow.indexOf('uh-legend') < titleRow.indexOf('uh-heatmap-spans'), 'color legend precedes the time spans')
  const chipsRow = heatmap.slice(chipsStart, scrollStart)
  assert.match(chipsRow, /className: 'uh-chips'/)
  assert.doesNotMatch(chipsRow, /uh-hm-tools|uh-legend|uh-heatmap-spans/, 'calendar controls belong in the title row, not beneath the chips')
  assert.match(source, /\.uh-hm-topbar \{[^}]*display:flex[^}]*justify-content:space-between/)
  assert.match(source, /\.uh-hm-tools \{[^}]*justify-content:flex-end[^}]*margin-left:auto/)
})

test('shows the model without its vendor namespace but keeps the raw value', () => {
  assert.equal(modelDisplayLabel('deepseek-ai/DeepSeek-V4-Flash'), 'DeepSeek-V4-Flash')
  assert.equal(modelDisplayLabel('deepseek/deepseek-v4.1-flash'), 'deepseek-v4.1-flash')
  assert.equal(modelDisplayLabel('Qwen/Qwen3-32B'), 'Qwen3-32B')
  assert.equal(modelDisplayLabel('meta-llama/Llama-3.3-70B-Instruct'), 'Llama-3.3-70B-Instruct')
  // Bare ids stay exactly as the host reports them.
  assert.equal(modelDisplayLabel('deepseek-v4-flash'), 'deepseek-v4-flash')
  assert.equal(modelDisplayLabel('deepseek-v4-flash-free'), 'deepseek-v4-flash-free')
  assert.equal(modelDisplayLabel('o3-mini'), 'o3-mini')
  // Anything that is not a plain namespace slug is left alone.
  assert.equal(modelDisplayLabel('a b/c'), 'a b/c')
  assert.equal(modelDisplayLabel('vendor/'), 'vendor/')
  assert.equal(modelDisplayLabel('/leading'), '/leading')
  assert.equal(modelDisplayLabel(''), '')
  assert.equal(modelDisplayLabel(null), '')
})

test('summarizes the version chip without inventing a verdict', () => {
  const outdated = versionSummaryOf('1.1.17', { current: '1.1.17', latest: '1.1.18', status: 'outdated', checkedAt: 1234, sourceUrl: 'https://registry.npmjs.org/dsh-all-usage/latest' })
  assert.equal(outdated.current, '1.1.17')
  assert.equal(outdated.latest, '1.1.18')
  assert.equal(outdated.status, 'outdated')
  assert.equal(outdated.checkedAt, 1234)
  assert.equal(outdated.error, '')
  const current = versionSummaryOf('1.1.18', { current: '1.1.18', latest: '1.1.18', status: 'latest' })
  assert.equal(current.status, 'latest')
  // Nothing checked yet (or a failed check) must not claim either verdict, and the
  // chip falls back to the version this page was built from.
  const unknown = versionSummaryOf('1.1.18', null)
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.latest, null)
  assert.equal(unknown.current, '1.1.18')
  assert.equal(unknown.checkedAt, null)
  const failed = versionSummaryOf('1.1.18', { current: '1.1.18', latest: null, status: 'unknown', error: 'version-fetch-failed' })
  assert.equal(failed.status, 'unknown')
  assert.equal(failed.error, 'version-fetch-failed')
  // A host that reports a version wins over the page's build version.
  assert.equal(versionSummaryOf('1.1.18', { current: '1.1.17', latest: '1.1.18', status: 'outdated' }).current, '1.1.17')
  // An unparseable or missing status never becomes 'latest'.
  assert.equal(versionSummaryOf('1.1.18', { latest: '1.1.18', status: 'something' }).status, 'unknown')
  assert.equal(versionSummaryOf('1.1.18', { status: 'outdated' }).status, 'unknown')
  // The chip is clickable through to the repository, and only claims the newest
  // release when the host said so.
  assert.match(source, /const GITHUB_REPOSITORY_URL = 'https:\/\/github\.com\/ParticleLight\/dsh-all-usage'/)
  assert.match(source, /className: 'uh-version' \+ \(versionView\.status === 'outdated' \? ' uh-version-outdated' : ''\)/)
  assert.match(source, /tr\('已是最新', 'Up to date'\)/)
  assert.match(source, /tr\('最新 v', 'Latest v'\) \+ versionView\.latest/)
  assert.match(source, /getVersionCheck\(true\)/)
  // A host that predates the route says so instead of looking like a failed check.
  assert.match(source, /\(reason\.status === 401 \|\| reason\.status === 404\) \? 'endpoint' : 'failed'/)
  assert.match(source, /重启 DSH 后可用', '\\nThe host does not provide the version check yet/)
  // A restarted host runs a different version, so a verdict cached for the previous
  // one is dropped instead of being shown next to the new version number.
  assert.match(source, /nextHostVersion !== previousHostVersion\) refreshVersionRef\.current\(\)/)
  assert.match(source, /refreshVersionRef\.current = \(\) => load\(false\)/)
})

test('builds a stable scope and zero-fills daily trend rows', () => {
  const stats = { byDay: [day('2026-08-01', 1, 10), day('2026-08-03', 2, 20)], byDayUtc: [] }
  const bounds = resolveRangeBounds(stats, 'custom', false, { start: '2026-08-01', end: '2026-08-03' })
  const scope = makeUsageScope(stats, 'custom', false, { start: '2026-08-01', end: '2026-08-03' }, 'ws-main', 'deepseek', 'model-key')
  assert.equal(bounds.start, '2026-08-01')
  assert.equal(bounds.end, '2026-08-03')
  assert.equal(usageScopeKey(scope), JSON.stringify({ start: '2026-08-01', end: '2026-08-03', utc: false, workspaceId: 'ws-main', provider: 'deepseek', modelKey: 'model-key' }))
  const rows = buildTrendRows(stats.byDay, bounds, false)
  assert.equal(Array.from(rows, (row) => row.date).join('|'), '2026-08-01|2026-08-02|2026-08-03')
  assert.equal(rows[1].total, 0)
  assert.equal(rows[2].tokens.cacheRead, 60)
})

test('calculates streaks from complete history instead of selected range', () => {
  const now = new Date()
  const keyFor = (offset) => {
    const date = new Date(now)
    date.setDate(date.getDate() + offset)
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
  }
  const fullHistory = new Map([
    [keyFor(0), { turns: 1 }],
    [keyFor(-1), { turns: 1 }],
    [keyFor(-2), { turns: 1 }],
  ])
  const todayOnly = new Map([[keyFor(0), { turns: 1 }]])
  const todayResult = streaks(todayOnly, false)
  const fullResult = streaks(fullHistory, false)
  assert.equal(todayResult.streak, 1)
  assert.equal(todayResult.best, 1)
  assert.equal(fullResult.streak, 3)
  assert.equal(fullResult.best, 3)
})

function trendSeries(from, to) {
  const rows = []
  const cursor = new Date(from + 'T00:00:00Z')
  const stop = new Date(to + 'T00:00:00Z')
  while (cursor.getTime() <= stop.getTime()) {
    rows.push(day(cursor.toISOString().slice(0, 10), 1, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return rows
}

test('summarises a long trend range into calendar buckets with a bounded point count', () => {
  const daily = buildTrendRows(trendSeries('2026-04-15', '2026-10-11'), { start: '2026-04-15', end: '2026-10-11' }, true)
  assert.equal(daily.length, 180)
  assert.equal(daily[0].bucket.days, 1)
  assert.equal(daily[0].bucket.granularity, 'day')

  // Just past the daily budget the stride is three days, so the chart does not
  // fall off a cliff from one point per day to one per week or month.
  const halfYear = buildTrendRows(trendSeries('2026-04-01', '2026-10-11'), { start: '2026-04-01', end: '2026-10-11' }, true)
  assert.equal(halfYear.length, 65)
  assert.equal(halfYear[0].bucket.start, '2026-04-01')
  assert.equal(halfYear[0].bucket.end, '2026-04-03')
  assert.equal(halfYear[1].bucket.end, '2026-04-06')
  assert.equal(halfYear.at(-1).bucket.days, 2)
  assert.equal(halfYear.reduce((sum, row) => sum + row.turns, 0), 194)

  const oneYear = buildTrendRows(trendSeries('2025-10-12', '2026-10-11'), { start: '2025-10-12', end: '2026-10-11' }, true)
  assert.equal(oneYear.length, 122)
  assert.equal(oneYear[0].bucket.days, 3)
  assert.equal(oneYear.at(-1).bucket.end, '2026-10-11')
  assert.equal(oneYear.reduce((sum, row) => sum + row.turns, 0), 365)

  const threeYears = buildTrendRows(trendSeries('2023-10-13', '2026-10-11'), { start: '2023-10-13', end: '2026-10-11' }, true)
  assert.equal(threeYears.length, 157)
  assert.ok(threeYears.length <= 180)
  assert.equal(threeYears.reduce((sum, row) => sum + row.turns, 0), 1095)
  // A week bucket is still Monday-aligned and exactly seven days of data.
  const fullWeek = threeYears.find((row) => row.bucket.days === 7)
  assert.equal(fullWeek.bucket.granularity, 'week')
  assert.equal(fullWeek.tokens.input, 70)
  assert.equal(fullWeek.total, 7 * (10 + 20 + 30 + 40))

  const fiveYears = buildTrendRows(trendSeries('2021-10-13', '2026-10-11'), { start: '2021-10-13', end: '2026-10-11' }, true)
  assert.ok(fiveYears.length <= 180)
  assert.equal(fiveYears.reduce((sum, row) => sum + row.turns, 0), 1825)

  // The last rung is the only one without a point budget: a very long history
  // costs about what a year of three-day points costs.
  const fortyYears = buildTrendRows(trendSeries('1986-10-13', '2026-10-11'), { start: '1986-10-13', end: '2026-10-11' }, true)
  assert.ok(fortyYears.length <= 200)
  assert.equal(fortyYears[0].bucket.start, '1986-10-13')
  assert.equal(fortyYears.at(-1).bucket.end, '2026-10-11')
  assert.equal(fortyYears.reduce((sum, row) => sum + row.turns, 0), 14609)
})

test('labels a summarised point with its stride and never pretends it is one day', () => {
  const threeDays = buildTrendRows(trendSeries('2025-10-12', '2026-10-11'), { start: '2025-10-12', end: '2026-10-11' }, true)
  assert.equal(trendStrideLabel(threeDays, 'zh'), '每 3 天汇总')
  assert.equal(trendStrideLabel(threeDays, 'en'), 'Every 3 days')
  const rows = buildTrendRows(trendSeries('2023-10-13', '2026-10-11'), { start: '2023-10-13', end: '2026-10-11' }, true)
  assert.equal(trendStrideLabel(rows, 'zh'), '按周汇总')
  assert.equal(trendStrideLabel(rows, 'en'), 'Weekly')
  assert.equal(trendRowIsRange(rows[0]), true)
  // The span is named with the same date style as a single day, weekday included.
  assert.equal(trendRowLabelRange(rows[0], 'en', true), 'Oct 13, 2023 (Fri, ' + zoneOf('2023-10-13') + ') – Oct 15, 2023 (Sun, ' + zoneOf('2023-10-15') + ')')
  assert.equal(trendRowLabelRange(rows[0], 'en', false), '10-13')
  const dailyRows = buildTrendRows(trendSeries('2026-10-01', '2026-10-03'), { start: '2026-10-01', end: '2026-10-03' }, true)
  assert.equal(trendRowIsRange(dailyRows[0]), false)
  assert.equal(trendRowLabel(dailyRows[0], 'en', true), 'Oct 1, 2026 (Thu, ' + zoneOf('2026-10-01') + ')')
})

test('normalizes hourly trend rows with unique time points', () => {
  const first = Date.UTC(2026, 7, 1, 0, 0, 0)
  const rows = buildTrendHourlyRows([
    { time: first + 60 * 60 * 1000, turns: 2, calls: 3, tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, reasoning: 50 } },
    { time: first, turns: 1, calls: 1, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, reasoning: 5 } },
  ], true)
  assert.deepEqual(Array.from(rows, (row) => row.time), [first, first + 60 * 60 * 1000])
  assert.deepEqual(Array.from(rows, (row) => row.date), ['2026-08-01', '2026-08-01'])
  assert.equal(rows[0].total, 10)
  assert.equal(rows[0].tokens.reasoning, 5, 'the raw reasoning field remains available')
  assert.equal(rows[1].tokens.cacheRead, 30)
})

test('builds donut segments with normalized percentages and remainder', () => {
  const donut = buildDonutSegments([
    { label: 'A', value: 70, color: '#0a84ff' },
    { label: 'B', value: 20, color: '#30d158' },
    { label: 'C', value: 10, color: '#bf5af2' },
    { label: 'D', value: 5, color: '#ff9f0a' },
  ], '其他', 2)
  assert.equal(donut.total, 105)
  assert.equal(donut.segments.length, 3)
  assert.equal(donut.segments[0].label, 'A')
  assert.equal(donut.segments[2].label, '其他 (2)')
  // The overflow bucket resolves the theme token; the old #b8c2cf only read on the dark sheet.
  assert.equal(donut.segments[2].color, 'var(--uh-series-other)')
  assert.equal(Math.round(donut.segments.reduce((sum, item) => sum + item.percentage, 0)), 100)
  assert.ok(donut.segments.every((item) => item.endAngle > item.startAngle))
  assert.match(donutArcLinePath(130, 130, 94, donut.segments[0].startAngle, donut.segments[0].endAngle), /A94 94/)
  assert.match(donutArcLinePath(130, 130, 77.5, donut.segments[0].startAngle, donut.segments[0].endAngle), /A77.5 77.5/)
  const single = buildDonutSegments([{ label: 'Only', value: 1 }], '其他')
  assert.equal(single.segments.length, 1)
  assert.match(donutArcLinePath(130, 130, 94, single.segments[0].startAngle, single.segments[0].endAngle), /A94 94 0 1 1/)
})

test('carries segment costs into the other bucket', () => {
  const cost = (total) => ({ currency: 'USD', input: total, output: '0', cacheRead: '0', cacheWrite: '0', baseTotal: total, total, pricedCalls: 1, unpricedCalls: 0, ambiguousCalls: 0, unsupportedCalls: 0 })
  const donut = buildDonutSegments([
    { label: 'A', value: 70, cost: cost('1') },
    { label: 'B', value: 20, cost: cost('2') },
    { label: 'C', value: 10, cost: cost('3') },
  ], '其他', 2)
  assert.equal(donut.segments[0].cost.total, '1')
  assert.equal(donut.segments[2].cost.total, '3')
  assert.equal(donut.segments[2].cost.pricedCalls, 1)
})

test('builds safe single-point and large-value trend geometry', () => {
  const rows = buildTrendRows([day('2026-08-01', 1, 1000000)], { start: '2026-08-01', end: '2026-08-01' }, false)
  const geometry = buildTrendGeometry(rows, ['total', 'input'], 900, 250)
  assert.equal(geometry.points.total.length, 1)
  assert.equal(geometry.points.total[0].x, 466)
  assert.ok(Number.isFinite(geometry.points.total[0].y))
  assert.ok(geometry.max > 1000000)
  const path = smoothTrendPath([{ x: 0, y: 10 }, { x: 10, y: 2 }, { x: 20, y: 8 }])
  assert.match(path, /C/)
})
test('draws one stacked bar per trend row on the line scale', () => {
  const rows = buildTrendRows([
    day('2026-08-01', 1, 100),
    day('2026-08-02', 2, 300),
    day('2026-08-03', 3, 200),
  ], { start: '2026-08-01', end: '2026-08-03' }, false)
  // The bar view draws on the same x for each row as the line view, but the bar
  // geometry insets the data domain by half a bar so the end bars stay inside the
  // plot instead of sitting on top of the y-axis labels.
  const geometry = buildTrendGeometry(rows, ['total'], 900, 250, 'bar')
  const bottom = geometry.height - geometry.padding.bottom
  const bars = buildTrendBars(rows, ['total', 'input', 'cacheRead', 'output'], 900, 250)
  assert.equal(bars.length, 3)
  rows.forEach((row, index) => {
    const bar = bars[index]
    const point = geometry.points.total[index]
    assert.ok(Math.abs(bar.x + bar.width / 2 - point.x) < 1e-6)
    assert.ok(bar.segments.length > 1)
    // segments stack without gaps and the top lands on the total value
    let cursor = bottom
    for (const segment of bar.segments) {
      assert.ok(Math.abs(segment.y + segment.height - cursor) < 1e-6)
      assert.ok(segment.height > 0)
      cursor = segment.y
    }
    assert.ok(Math.abs(cursor - point.y) < 1e-6)
    assert.equal(bar.segments.at(-1).key, 'total')
  })
  assert.ok(bars[1].segments.at(-1).height > bars[0].segments.at(-1).height)
})

test('stacks inclusive output and reasoning without exceeding the processed total', () => {
  const range = { start: '2026-08-01', end: '2026-08-01' }
  for (const [reasoning, subset] of [[12, 12], [32, 30]]) {
    const tokens = { input: 40, cacheRead: 20, cacheWrite: 10, output: 30, reasoning }
    const rows = buildTrendRows([{ date: range.start, tokens }], range, false)
    const all = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']
    const layout = buildTrendGeometry(rows, ['total'], 900, 250, 'bar')
    const bottom = layout.height - layout.padding.bottom
    const scale = (bottom - layout.padding.top) / layout.max
    const byKey = bar => Object.fromEntries(bar.segments.map(part => [part.key, part.height / scale]))
    const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`)
    for (const visible of [all, ['total', ...all]]) {
      const [bar] = buildTrendBars(rows, visible, 900, 250)
      const parts = byKey(bar)
      near(parts.output ?? 0, 30 - subset)
      near(parts.reasoning, subset)
      near(Object.values(parts).reduce((sum, value) => sum + value, 0), 100)
      near(bar.segments.at(-1).y, layout.points.total[0].y)
      assert.equal(buildTrendGeometry(rows, visible, 900, 250, 'bar').max, layout.max)
    }
    const [withoutReasoning] = buildTrendBars(rows, ['output'], 900, 250)
    near(byKey(withoutReasoning).output, 30)
    const [totalWithReasoning] = buildTrendBars(rows, ['total', 'reasoning'], 900, 250)
    near(byKey(totalWithReasoning).total, 100 - subset)
    assert.equal(buildTrendGeometry(rows, ['output', 'reasoning']).points.output[0].value, 30)
    assert.equal(rows[0].tokens.reasoning, reasoning)
  }
})

test('keeps the bar view safe for one row, no rows and hidden totals', () => {
  const single = buildTrendRows([day('2026-08-01', 1, 100)], { start: '2026-08-01', end: '2026-08-01' }, false)
  const singleBars = buildTrendBars(single, ['total'], 900, 250)
  assert.equal(singleBars.length, 1)
  assert.ok(Math.abs(singleBars[0].x + singleBars[0].width / 2 - 466) < 1e-6)
  assert.equal(singleBars[0].segments.map((segment) => segment.key).join('+'), 'total')

  assert.equal(buildTrendBars([], ['total'], 900, 250).length, 0)

  const partsOnly = buildTrendBars(single, ['input', 'cacheRead'], 900, 250)
  assert.equal(partsOnly[0].segments.map((segment) => segment.key).join('+'), 'input+cacheRead')
  const withTotal = buildTrendBars(single, ['total', 'input'], 900, 250)
  assert.equal(withTotal[0].segments.map((segment) => segment.key).join('+'), 'input+total')
})

function trendBarRows(count) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    const date = new Date(Date.UTC(2026, 7, 1 + index)).toISOString().slice(0, 10)
    rows.push({
      date,
      total: 100 + index * 40,
      tokens: { input: 40, output: 20, cacheRead: 30, cacheWrite: 5, reasoning: 5 },
    })
  }
  return rows
}

test('keeps every trend bar inside the plot and clear of the y-axis labels', () => {
  // Regression guard: the first bar used to be centred on the axis x, so its left
  // half (x = 33 at 900x250) covered the tick labels drawn at padding.left - 7.
  for (const count of [1, 2, 5, 15, 24]) {
    const rows = trendBarRows(count)
    const geometry = buildTrendGeometry(rows, ['total'], 900, 250, 'bar')
    const bars = buildTrendBars(rows, ['total', 'input'], 900, 250)
    assert.equal(bars.length, rows.length, 'one bar per row at ' + count)
    for (const bar of bars) {
      assert.ok(bar.width > 0 && bar.width <= 26, 'bar width ' + bar.width + ' at ' + count)
      assert.ok(bar.x >= geometry.padding.left - 1e-9, 'left edge ' + bar.x + ' at ' + count)
      assert.ok(bar.x + bar.width <= 900 - geometry.padding.right + 1e-9, 'right edge ' + (bar.x + bar.width) + ' at ' + count)
    }
    // With more than one row the end bars land exactly on the plot edges, which is
    // the whole point of insetting the domain by half a bar width.
    if (count > 1) {
      assert.ok(Math.abs(bars[0].x - geometry.padding.left) < 1e-9, 'first bar flush left at ' + count)
      assert.ok(Math.abs(bars.at(-1).x + bars.at(-1).width - (900 - geometry.padding.right)) < 1e-9, 'last bar flush right at ' + count)
    }
    // The tick labels are right-aligned at padding.left - 7; every bar has to leave
    // at least 6px between that edge and its own left edge.
    const tickRightEdge = geometry.padding.left - 7
    const leftMost = Math.min(...bars.map((bar) => bar.x))
    assert.ok(leftMost - tickRightEdge >= 6, 'tick gap ' + (leftMost - tickRightEdge) + ' at ' + count)
  }
  assert.match(source, /x: geometry\.padding\.left - 7/)
})

test('aligns bar centres with the bar-mode geometry and steps forward', () => {
  for (const count of [2, 5, 24]) {
    const rows = trendBarRows(count)
    const bars = buildTrendBars(rows, ['total', 'input'], 900, 250)
    const geometry = buildTrendGeometry(rows, ['total'], 900, 250, 'bar')
    assert.equal(geometry.barWidth, bars[0].width)
    const centres = bars.map((bar) => bar.x + bar.width / 2)
    centres.forEach((centre, index) => {
      // The bar is centred on the very same point the bar-mode geometry reports.
      assert.ok(Math.abs(centre - geometry.points.total[index].x) < 1e-9, 'centre ' + index + ' at ' + count)
    })
    for (let index = 1; index < centres.length; index += 1) {
      assert.ok(centres[index] > centres[index - 1], 'centres increase at ' + count)
      assert.ok(centres[index] - centres[index - 1] > 0)
      assert.ok(Math.abs((centres[index] - centres[index - 1]) - (centres[1] - centres[0])) < 1e-9, 'even spacing at ' + count)
    }
  }
  // The line view has no bar, so the geometry says so instead of inventing a width.
  assert.equal(buildTrendGeometry(trendBarRows(5), ['total'], 900, 250).barWidth, null)
  assert.equal(buildTrendGeometry(trendBarRows(5), ['total'], 900, 250, 'line').barWidth, null)
})

test('keeps the line geometry exactly as it was before the bar scale', () => {
  for (const count of [2, 5, 15, 24]) {
    const rows = trendBarRows(count)
    const line = buildTrendGeometry(rows, ['total'], 900, 250)
    const bar = buildTrendGeometry(rows, ['total'], 900, 250, 'bar')
    assert.equal(line.padding.left, 46)
    assert.equal(line.padding.right, 14)
    assert.equal(line.points.total[0].x, 46)
    assert.ok(Math.abs(line.points.total.at(-1).x - 886) < 1e-9)
    // Only the horizontal placement moves: the value scale is shared.
    assert.equal(line.max, bar.max)
    assert.deepEqual(line.points.total.map((point) => point.y), bar.points.total.map((point) => point.y))
    // Inset centres never reach the un-inset ones.
    assert.ok(bar.points.total[0].x > line.points.total[0].x)
    assert.ok(bar.points.total.at(-1).x < line.points.total.at(-1).x)
  }
  // One row still sits in the middle of the plot in either mode.
  const single = trendBarRows(1)
  assert.equal(buildTrendGeometry(single, ['total'], 900, 250).points.total[0].x, 466)
  assert.equal(buildTrendGeometry(single, ['total'], 900, 250, 'bar').points.total[0].x, 466)
})

test('renders a visible marker for a single-day trend series', () => {
  assert.match(source, /points.length !== 1/)
  assert.match(source, /key: 'single-point-' \+ key/)
})

test('animates smooth chart paths', () => {
  assert.match(source, /uh-trend-draw/)
  assert.match(source, /stroke-dasharray:var\(--uh-draw-length\)/)
  assert.match(source, /uh-trend-area/)
  assert.match(source, /uh-trend-gradient-/)
  assert.match(source, /uh-trend-cursor/)
  assert.match(source, /uh-trend-point/)
  assert.doesNotMatch(source, /uh-trend-point-in/)
  assert.match(source, /smoothTrendPath/)
  assert.match(source, /key: 'line-base-' \+ key/)
  assert.match(source, /key: 'line-draw-' \+ key/)
  assert.match(source, /uh-trend-line-draw/)
  assert.match(source, /stroke-dashoffset:var\(--uh-draw-length\)/)
})

test('uses structured identity instead of splitting display labels', () => {
  const rows = [
    { identityKey: 'a', provider: 'p/one', actualModel: 'm / alpha', model: 'p/one / m / alpha', calls: 1, input: 1, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    { identityKey: 'b', provider: 'p/two', actualModel: 'm / alpha', model: 'p/two / m / alpha', calls: 2, input: 2, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  ]
  const grouped = aggregateModelRows(rows, 'model', 'Unknown provider', 'Unknown model')
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].model, 'm / alpha')
  assert.equal(grouped[0].calls, 3)
})

test('grouped rows expose a resolved iconKey slot for the brand icon layer', () => {
  const rows = [{ provider: 'p', requestedModel: 'm', actualModel: 'm', model: 'p / m', calls: 1, input: 10, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }]
  // Without an embedded icon table (plain source checkout) every row resolves to
  // the neutral fallback, but the slot must exist for both views.
  assert.equal(aggregateModelRows(rows, 'provider', 'Unknown provider', 'Unknown model')[0].iconKey, null)
  assert.equal(aggregateModelRows(rows, 'model', 'Unknown provider', 'Unknown model')[0].iconKey, null)
})

test('donut segments carry the resolved brand and keep aggregates neutral', () => {
  const items = [
    { label: 'gpt-5.6-luna', value: 30, iconKey: 'openai' },
    { label: 'deepseek-v4-flash', value: 20, iconKey: 'deepseek' },
    { label: 'house-model', value: 10, iconKey: null },
    { label: 'extra-a', value: 5, iconKey: null },
    { label: 'extra-b', value: 4, iconKey: null },
    { label: 'extra-c', value: 3, iconKey: null },
  ]
  const donut = buildDonutSegments(items, 'Other')
  assert.equal(donut.segments[0].iconKey, 'openai')
  assert.equal(donut.segments[1].iconKey, 'deepseek')
  assert.equal(donut.segments[2].iconKey, null)
  assert.equal(donut.segments.find((segment) => segment.other === true).iconKey, null)
  // Series without an iconKey stay undefined so legacy callers render no icon.
  assert.equal(buildDonutSegments([{ label: 'ws-main', value: 5 }], 'Other').segments[0].iconKey, undefined)
})

test('custom range labels follow the machine calendar in every language', () => {
  const start = source.indexOf('      const rangeLabel =')
  const end = source.indexOf('      const rangeFilePart =', start)
  assert.ok(start >= 0 && end > start)
  for (const language of ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
    const context = { language, range: 'custom', activeCustomRange: { start: '2026-11-01', end: '2026-11-27' }, tr: (zh, en) => language === 'zh' ? zh : en }
    vm.runInNewContext(localeHelperSource(source) + '\n' + source.slice(start, end) + '\nglobalThis.label = rangeLabel', context)
    assert.equal(context.label, language === 'zh' ? '2026-11-01 至 2026-11-27' : '2026-11-01 to 2026-11-27')
  }
})

test('uses the explicitly selected calendar bucket for custom ranges', () => {
  const stats = {
    byDay: [day('2026-05-02', 2, 20)],
    byDayUtc: [day('2026-05-01', 7, 70)],
  }
  const range = { start: '2026-05-01', end: '2026-05-01' }
  assert.equal(rangeAgg(stats, 'custom', false, range).totals.turns, 0)
  assert.equal(rangeAgg(stats, 'custom', true, range).totals.turns, 7)
})

test('aggregates persisted decimal costs without floating point drift', () => {
  const first = day('2026-05-01', 1, 10)
  first.cost = { currency: 'USD', input: '0.1', output: '0.2', cacheRead: '0', cacheWrite: '0', baseTotal: '0.3', total: '0.3', pricedCalls: 1, unpricedCalls: 0, ambiguousCalls: 0, unsupportedCalls: 0 }
  const second = day('2026-05-02', 1, 10)
  second.cost = { currency: 'USD', input: '0.2', output: '0.4', cacheRead: '0', cacheWrite: '0', baseTotal: '0.6', total: '0.6', pricedCalls: 1, unpricedCalls: 0, ambiguousCalls: 0, unsupportedCalls: 0 }
  second.byWorkspace[0].cost = second.cost
  second.byModel[0].cost = second.cost
  const aggregate = rangeAgg({ byDay: [first, second], byDayUtc: [] }, 'custom', false, { start: '2026-05-01', end: '2026-05-02' })
  assert.equal(aggregate.totals.cost.input, '0.3')
  assert.equal(aggregate.totals.cost.total, '0.9')
  assert.equal(aggregate.totals.cost.pricedCalls, 2)
  assert.equal(aggregate.perWs[0].cost.total, '0.6')
  assert.equal(aggregate.perModel[0].cost.total, '0.6')
})

test('carries cost through zero-filled trend rows', () => {
  const priced = day('2026-08-01', 1, 10)
  priced.cost = { currency: 'USD', input: '1', output: '2', cacheRead: '0', cacheWrite: '0', baseTotal: '3', total: '3', pricedCalls: 1, unpricedCalls: 0, ambiguousCalls: 0, unsupportedCalls: 0 }
  const rows = buildTrendRows([priced], { start: '2026-08-01', end: '2026-08-02' }, false)
  assert.equal(rows[0].cost.total, '3')
  assert.equal(rows[1].cost.total, '0')
  assert.equal(rows[1].cost.pricedCalls, 0)
})

// Values from the VM realm carry that realm's prototypes, so compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value))

test('shifts peak windows into the reader zone and back', () => {
  // DeepSeek's published peak table is 09:00-12:00 and 14:00-18:00 Beijing time on
  // Monday to Friday; the plan stores that as two UTC windows.
  const plan = {
    policies: [{
      policyId: 'deepseek-peak',
      timezone: 'UTC',
      effectiveFrom: 0,
      effectiveUntil: null,
      defaultPlan: null,
      holidays: [],
      holidaysSource: '',
      rules: [{ id: 'peak', weekdays: [1, 2, 3, 4, 5], windows: [{ startMinute: 60, endMinute: 240 }, { startMinute: 360, endMinute: 600 }], rates: { input: '1.32', output: '3.96', cacheRead: '0.044', cacheWrite: '0' } }],
    }],
  }
  const shift = pricingTemporalShift('zh')
  assert.equal(shift, 480)
  assert.equal(pricingTemporalShift('en'), 0)
  const draft = plain(pricingTemporalDraftOfPlan(plan, shift))
  assert.deepEqual(draft.rules[0].windows, [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '18:00' }])
  assert.deepEqual(draft.rules[0].weekdays, [1, 2, 3, 4, 5])
  // Saving without edits must store exactly the plan it came from.
  assert.deepEqual(plain(pricingTemporalPlanFromDraft(draft, shift)), plain(plan))
  const utcDraft = plain(pricingTemporalDraftOfPlan(plan, pricingTemporalShift('en')))
  assert.deepEqual(utcDraft.rules[0].windows, [{ start: '01:00', end: '04:00' }, { start: '06:00', end: '10:00' }])
  assert.deepEqual(plain(pricingTemporalPlanFromDraft(utcDraft, 0)), plain(plan))
})

test('a peak window that crosses midnight moves to the next weekday', () => {
  const rules = [{ id: 'offpeak', weekdays: [1], windows: [{ startMinute: 990, endMinute: 1440 }], rates: {} }]
  // 16:30-24:00 UTC on Monday is 00:30-08:00 on Tuesday in Beijing time.
  assert.deepEqual(plain(pricingTemporalShiftRules(rules, 480)), [{ id: 'offpeak', weekdays: [2], windows: [{ startMinute: 30, endMinute: 480 }], rates: {} }])
  assert.deepEqual(plain(pricingTemporalShiftRules(pricingTemporalShiftRules(rules, 480), -480)), plain(rules))
  // A window that starts late and runs past midnight lands on the next day too.
  const late = [{ id: 'x', weekdays: [0], windows: [{ startMinute: 1380, endMinute: 1440 }], rates: {} }]
  assert.deepEqual(plain(pricingTemporalShiftRules(late, 480)), [{ id: 'x', weekdays: [1], windows: [{ startMinute: 420, endMinute: 480 }], rates: {} }])
  assert.deepEqual(plain(pricingTemporalShiftRules(pricingTemporalShiftRules(late, 480), -480)), plain(late))
})

test('reads and writes the effective-from boundary in the reader zone', () => {
  // English keeps the host's UTC midnight.
  assert.equal(pricingDateTextToUtc('2026-01-01', 0), Date.UTC(2026, 0, 1))
  assert.equal(pricingUtcToDateText(Date.UTC(2026, 0, 1), 0), '2026-01-01')
  // Chinese means 00:00 Beijing time, which is 16:00 UTC on the day before.
  assert.equal(pricingDateTextToUtc('2026-01-01', 480), Date.UTC(2025, 11, 31, 16))
  assert.equal(pricingUtcToDateText(Date.UTC(2026, 0, 1), 480), '2026-01-01')
  // Once stored in Beijing terms the pair is stable: saving again changes nothing.
  const stored = pricingDateTextToUtc('2026-01-01', 480)
  assert.equal(pricingDateTextToUtc(pricingUtcToDateText(stored, 480), 480), stored)
  assert.equal(pricingUtcToDateText(stored, 480), '2026-01-01')
  // An empty field still means "the whole history" in either zone.
  assert.equal(pricingDateTextToUtc('', 480), 0)
  assert.equal(pricingUtcToDateText(0, 480), '')
  // A plan anchored at Beijing midnight survives a save unchanged.
  const plan = {
    policies: [{
      policyId: 'p',
      timezone: 'UTC',
      effectiveFrom: stored,
      effectiveUntil: null,
      defaultPlan: null,
      holidays: [],
      holidaysSource: '',
      rules: [{ id: 'peak', weekdays: [1], windows: [{ startMinute: 60, endMinute: 240 }], rates: { input: '1', output: '1', cacheRead: '0', cacheWrite: '0' } }],
    }],
  }
  const draft = plain(pricingTemporalDraftOfPlan(plan, 480))
  assert.equal(draft.effectiveFromText, '2026-01-01')
  assert.deepEqual(plain(pricingTemporalPlanFromDraft(draft, 480)), plain(plan))
})

test('heatmap cells name themselves for assistive technology', () => {
  // The cell tooltip is mouse-only, so the accessible name has to carry the same
  // fact: the date and how many uses that day had.
  assert.equal(typeof heatCellLabel, 'function')
  const zhBusy = heatCellLabel('2026-08-17', 7, 'zh')
  assert.ok(zhBusy.indexOf(humanDate('2026-08-17', 'zh')) === 0, 'the label starts with the date: ' + zhBusy)
  assert.ok(zhBusy.indexOf('7 次使用') > 0, zhBusy)
  const zhEmpty = heatCellLabel('2026-08-18', 0, 'zh')
  assert.ok(zhEmpty.indexOf('无使用记录') > 0, zhEmpty)
  const enBusy = heatCellLabel('2026-08-17', 7, 'en')
  assert.ok(enBusy.indexOf('7 uses') > 0, enBusy)
  assert.ok(heatCellLabel('2026-08-18', 0, 'en').indexOf('no usage') > 0)
  // A missing count must not read as a count of NaN.
  assert.ok(heatCellLabel('2026-08-18', undefined, 'zh').indexOf('无使用记录') > 0)
})

test('heatmap levels start at the documented daily processed-token thresholds', () => {
  assert.equal(levelOf(0), 0)
  assert.equal(levelOf(-1), 0)
  assert.equal(levelOf(undefined), 0)
  assert.equal(levelOf(NaN), 0)
  assert.equal(levelOf(Infinity), 0)
  // Each threshold is inclusive; one token below stays in the previous level.
  assert.deepEqual([1, 24_999_999, 25_000_000, 49_999_999, 50_000_000, 74_999_999, 75_000_000, 100_000_000, 100_000_001].map(levelOf), [1, 1, 2, 2, 3, 3, 4, 4, 4])
})

test('heatmap shading uses total processed tokens for the selected scope, never turns or partial token kinds', () => {
  const values = { input: 100, output: 50_000_200, cacheRead: 3_000_000, cacheWrite: 40_000_000, reasoning: 50_000_000 }
  const row = {
    date: '2026-12-15', turns: 1, tokens: { ...values },
    byWorkspace: [
      { workspaceId: 'ws-a', input: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      { workspaceId: 'ws-b', ...values },
    ],
  }
  // Snapshot fallback: unfiltered rows use the day total; a workspace uses its own projection.
  assert.deepEqual(plain(heatmapTokenValues(row, null, false)), values)
  assert.equal(heatmapTokensOf(row, null, false), 93000300)
  assert.equal(heatmapTokensOf(row, 'ws-a', false), 100)
  assert.equal(heatmapTokensOf(row, 'ws-b', false), 93000300)
  assert.equal(heatmapTokensOf(row, 'ws-absent', false), 0)
  // Scoped query: its row tokens already describe the selected workspace or filters.
  const scoped = { date: row.date, turns: 9999, tokens: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 } }
  assert.equal(heatmapTokensOf(scoped, 'ws-a', true), 100)
  assert.equal(levelOf(heatmapTokensOf(scoped, 'ws-a', true)), 1)
  // Turns are not tokens, and reasoning is a subdivision of output.
  assert.equal(levelOf(heatmapTokensOf(row, null, false)), 4)
  assert.equal(levelOf(heatmapTokensOf({ ...row, turns: 9999 }, null, false)), 4)
  assert.equal(levelOf(heatmapTokensOf({ date: row.date, tokens: { output: 20_000_000, reasoning: 10_000_000 } }, null, false)), 1)
  assert.equal(levelOf(heatmapTokensOf({ date: row.date, tokens: { reasoning: 25_000_000 } }, null, false)), 0)
  assert.equal(levelOf(heatmapTokensOf({ date: row.date, turns: 100, tokens: { cacheWrite: 100000000 } }, null, false)), 4)
  assert.equal(heatmapTokensOf(undefined, null, false), 0)
  assert.deepEqual(plain(heatmapTokenValues({ tokens: { input: NaN, output: '10' } }, null, false)), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 })
})

test('heatmap cells and tooltip bind shading and displayed total to the same token scope', () => {
  const heatmap = source.slice(source.indexOf('    function UsageHeatmap(props)'), source.indexOf('    const MemoUsageHeatmap = React.memo(UsageHeatmap)'))
  const tooltip = source.slice(source.indexOf('    function UsageHeatmapTooltip(props)'), source.indexOf('    const MemoUsageHeatmapTooltip = React.memo(UsageHeatmapTooltip)'))
  assert.ok(heatmap.includes('dayTokens = heatmapTokensOf(day, selectedWorkspace, props.queryUsable === true)'))
  assert.ok(heatmap.includes('cellBg(levelOf(dayTokens))'))
  assert.ok(heatmap.includes('opacity: dim ? 0.22 : 1'))
  assert.ok(heatmap.includes('workspaceId: selectedWorkspace, queryScoped: props.queryUsable === true'))
  assert.ok(tooltip.includes('heatmapTokenValues(day, props.workspaceId, props.queryScoped === true)'))
  assert.ok(tooltip.includes('总处理 Token：{total}'))
  assert.ok(!heatmap.includes('levelOf(count)'))
  assert.ok(heatmap.includes('色阶按当天总处理 Token 数'))
})

test('keeps the hourly curve when the snapshot lags the response that carries it', () => {
  const tokens = (input) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 })
  const hourly = [
    { time: Date.UTC(2026, 10, 6, 16), date: '2026-11-06T16:00:00.000Z', tokens: tokens(40) },
    { time: Date.UTC(2026, 10, 6, 17), date: '2026-11-06T17:00:00.000Z', tokens: tokens(60) },
  ]
  const daily = [{ date: '2026-11-07', tokens: tokens(100) }]
  // The page's snapshot is only replaced on structural changes, so it still holds the day
  // as it looked earlier. The response's own day row is the number that goes with the hours.
  const staleStats = { byDay: [{ date: '2026-11-07', tokens: tokens(30) }] }
  assert.equal(trustedHourlyRows(hourly, daily, staleStats, '2026-11-07', false).length, 2)
  // A genuine disagreement between the two cubes still costs the shape. The tolerance has
  // an absolute floor of 200k tokens, so the mismatch has to be larger than that.
  assert.equal(trustedHourlyRows(hourly, [{ date: '2026-11-07', tokens: tokens(5000000) }], staleStats, '2026-11-07', false).length, 0)
  // A payload without its own day row still falls back to the snapshot row.
  assert.equal(trustedHourlyRows(hourly, null, { byDay: [{ date: '2026-11-07', tokens: tokens(100) }] }, '2026-11-07', false).length, 2)
})

test('draws the day row instead of a query result that is not current', () => {
  const tokens = (input) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 })
  const dayRow = { date: '2026-11-07', turns: 2, tokens: tokens(100) }
  const stats = { byDay: [dayRow] }
  const scope = { start: '2026-11-07', end: '2026-11-07', utc: false }
  const stale = {
    hourly: [
      { time: Date.UTC(2026, 10, 6, 16), date: '2026-11-06T16:00:00.000Z', tokens: tokens(40) },
      { time: Date.UTC(2026, 10, 6, 17), date: '2026-11-06T17:00:00.000Z', tokens: tokens(60) },
    ],
    daily: [dayRow],
  }
  const input = { stats, queryScope: scope, queryResult: stale, activeDayRows: stats.byDay, range: 'today', useUtc: false }
  // One point per series, all drawn in the middle: what a range switch used to show when
  // the answer for the new scope had already been dropped.
  const pending = buildTrendSeries({ ...input, queryReady: false })
  assert.equal(pending.length, 1)
  assert.equal(pending[0].date, '2026-11-07')
  // Once the answer belongs to the scope on screen the hours are drawn again.
  const ready = buildTrendSeries({ ...input, queryReady: true })
  assert.equal(ready.length, 2)
  assert.ok(ready.every((row) => Number.isFinite(row.time)))
  // A multi-day scope never borrows the hourly branch.
  const week = buildTrendSeries({ ...input, queryScope: { start: '2026-11-01', end: '2026-11-07', utc: false }, queryReady: true })
  assert.equal(week.length, 7)
  assert.ok(week.every((row) => !Number.isFinite(row.time)))
})

// The heatmap weekday column and the day grid are two CSS grids that must keep the
// same seven row heights: the labels used to sit on a fixed 10px pitch while the
// cells were sized by aspect-ratio, so 周一/周三/周五 drifted -12.3/-28.7/-45.11px.
// The styles live in the client's single CSS string, so these guards read the rule
// bodies out of the source text instead of pinning a whole-stylesheet snapshot.
function cssRuleBodies(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  const pattern = new RegExp('(?:^|[\\s;}])' + escaped + '\\s*\\{([^}]*)\\}', 'g')
  return Array.from(source.matchAll(pattern), (match) => match[1])
}

function cssDeclarations(bodies, property) {
  const pattern = new RegExp('(?:^|[;\\s])' + property + '\\s*:\\s*([^;}]+)', 'g')
  return bodies.flatMap((body) => Array.from(body.matchAll(pattern), (match) => match[1].trim()))
}

test('keeps the weekday labels on the same seven rows as the heatmap grid', () => {
  const weekdays = cssRuleBodies('.uh-wdays')
  assert.ok(weekdays.length > 0, '.uh-wdays rule is missing: the heatmap weekday column lost its styles')
  // The row template has to be fractional so the rows take the height the square day
  // cells give the grid; a fixed 10px track is exactly what decoupled the columns.
  const rowTemplates = cssDeclarations(weekdays, 'grid-template-rows')
  assert.ok(rowTemplates.length > 0, '.uh-wdays must declare grid-template-rows for its seven weekday rows')
  for (const template of rowTemplates) {
    assert.match(template, /^repeat\(\s*7\s*,[^;]*\b1fr\b[^;]*\)$/, '.uh-wdays rows must be fractional (repeat(7,minmax(10px,1fr)) or an equivalent 1fr expression) so they follow the grid rows, got: ' + template)
  }
  // Both columns describe the same seven weekdays, so neither may change the row count.
  const gridRows = cssDeclarations(cssRuleBodies('.uh-grid'), 'grid-template-rows')
  assert.ok(gridRows.length > 0, '.uh-grid must keep grid-template-rows for its seven weekday rows')
  for (const template of gridRows) {
    assert.match(template, /^repeat\(\s*7\s*,/, '.uh-grid must keep seven weekday rows so the .uh-wdays labels stay aligned with it, got: ' + template)
  }
  assert.ok(!/repeat\(\s*7\s*,\s*10px\s*\)/.test(source), 'a fixed repeat(7,10px) row template is back: the weekday labels will drift off the grid rows again')
})

test('stretches the weekday column to the height of the heatmap grid', () => {
  const bodies = cssRuleBodies('.uh-hm-body')
  assert.ok(bodies.length > 0, '.uh-hm-body rule is missing: the heatmap body lost its styles')
  const declared = cssDeclarations(bodies, 'align-items')
  assert.ok(declared.length > 0, '.uh-hm-body must set align-items:stretch so the weekday column is as tall as the day grid')
  for (const value of declared) {
    assert.equal(value.replace(/\s*!important$/, ''), 'stretch', '.uh-hm-body must stretch both columns (align-items:stretch) so the weekday rows can follow the grid rows, got: ' + value)
  }
})

test('keeps room around the heatmap grid so the today ring is never clipped', () => {
  // The ring is a 2px box-shadow painted outside the cell box. The grid spans the full
  // width of the scroll container, so a ring on today in the last column (always the
  // case in the 12-month span) lost its right edge to overflow-x:auto. The container
  // has to leave that 2px on every painted side.
  const bodies = cssRuleBodies('.uh-hm-scroll')
  assert.ok(bodies.length > 0, '.uh-hm-scroll rule is missing: the heatmap lost its scroll container')
  for (const side of ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']) {
    const values = cssDeclarations(bodies, side)
    assert.ok(values.length > 0, '.uh-hm-scroll must declare ' + side + ' so the today ring has room outside the grid')
    for (const value of values) {
      const px = Number(String(value).replace(/px$/, ''))
      assert.ok(Number.isFinite(px) && px >= 2, '.uh-hm-scroll ' + side + ' must leave at least 2px, the ring width, got: ' + value)
    }
  }
  assert.ok(source.includes('.uh-cell.uh-today { box-shadow:0 0 0 2px var(--uh-today); }'), 'today ring width and this guard must move together')
})

test('centres each weekday label in its row instead of pinning a line height', () => {
  const bodies = cssRuleBodies('.uh-wdays span')
  assert.ok(bodies.length > 0, '.uh-wdays span rule is missing: the weekday labels lost their styles')
  const base = bodies[0]
  assert.match(base, /display\s*:\s*flex/, '.uh-wdays span must be a flex box (display:flex) so the label can be centred inside its row, got: ' + base)
  assert.match(base, /align-items\s*:\s*center/, '.uh-wdays span must centre the label vertically (align-items:center) inside its row, got: ' + base)
  // A fixed line height ignored the grid's real row pitch, which is what made the
  // labels jump; any absolute length here re-introduces the drift.
  for (const body of bodies) {
    for (const value of cssDeclarations([body], 'line-height')) {
      assert.doesNotMatch(value, /[\d.]+(?:px|pt|rem|em)\b/, '.uh-wdays span must not pin its height with an absolute line-height, got: ' + value)
    }
  }
})
