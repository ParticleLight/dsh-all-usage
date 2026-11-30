import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function createRequestGate')
const end = source.indexOf('    function rangeFilenamePart')
assert.notEqual(start, -1, 'refresh helper start must exist')
assert.notEqual(end, -1, 'refresh helper end must exist')

const context = {}
vm.runInNewContext(source.slice(start, end) + '\nglobalThis.__refreshHelpers = { createRequestGate, createLifecycleGate, snapshotVersion, queryVersion, statusRefreshKind, retryDelayFor }', context)
const { createRequestGate, createLifecycleGate, snapshotVersion, queryVersion, statusRefreshKind, retryDelayFor } = context.__refreshHelpers

const pricingStart = source.indexOf('    function pricingDraftOf')
const pricingEnd = source.indexOf('    function pricingModelKey')
assert.notEqual(pricingStart, -1, 'pricing helper start must exist')
assert.notEqual(pricingEnd, -1, 'pricing helper end must exist')
const pricingContext = {}
vm.runInNewContext(source.slice(pricingStart, pricingEnd) + '\nglobalThis.__pricingHelpers = { pricingDraftOf, pricingUsedModelsOf, pricingDraftAfterSync, validPricingRateDraft, pricingDraftValidationError, pricingRowKey, pricingRowBasis, pricingBasisKey, pricingOverrideIndex, pricingMappingIndex, pricingRowsOf, pricingDraftUpsertOverride, pricingDraftSetRate, pricingDraftWithoutOverride, pricingDraftSetMapping, pricingDraftWithoutMapping, pricingDraftSetMappingField, pricingTierDraftAdd, pricingTierDraftUpdate, pricingTierDraftRemove, pricingTimeTextToMinute, pricingMinuteToTimeText, pricingDateTextToUtc, pricingTemporalDraftOfPlan, pricingTemporalDraftDefault, pricingTemporalDraftClone, pricingTemporalDraftWithRule, pricingTemporalDraftWithoutRule, pricingTemporalDraftToggleWeekday, pricingTemporalDraftValidationError, pricingTemporalPlanFromDraft, pricingRatesEqual, pricingTiersEqual, pricingRowViewEqual, pricingRowPropsEqual, pricingHolidayDatesFromText, pricingHolidayTextMerge }', pricingContext)
const { pricingDraftOf, pricingUsedModelsOf, pricingDraftAfterSync, validPricingRateDraft, pricingDraftValidationError, pricingRowKey, pricingRowBasis, pricingBasisKey, pricingOverrideIndex, pricingMappingIndex, pricingRowsOf, pricingDraftUpsertOverride, pricingDraftSetRate, pricingDraftWithoutOverride, pricingDraftSetMapping, pricingDraftWithoutMapping, pricingDraftSetMappingField, pricingTierDraftAdd, pricingTierDraftUpdate, pricingTierDraftRemove, pricingTimeTextToMinute, pricingMinuteToTimeText, pricingDateTextToUtc, pricingTemporalDraftOfPlan, pricingTemporalDraftDefault, pricingTemporalDraftClone, pricingTemporalDraftWithRule, pricingTemporalDraftWithoutRule, pricingTemporalDraftToggleWeekday, pricingTemporalDraftValidationError, pricingTemporalPlanFromDraft, pricingRatesEqual, pricingTiersEqual, pricingRowViewEqual, pricingRowPropsEqual, pricingHolidayDatesFromText, pricingHolidayTextMerge } = pricingContext.__pricingHelpers

test('compares full snapshot and status by instance plus revision', () => {
  const snapshot = { instanceId: 'host-a', revision: 7, scan: { done: true } }
  assert.equal(snapshotVersion(snapshot), 'host-a:7')
  assert.equal(snapshotVersion({ instanceId: '', revision: 7 }), null)
  assert.equal(snapshotVersion({ instanceId: 'host-a', revision: '7' }), null)
  // One verdict call: 'full' pulls a snapshot, 'query' scopes one, 'none' keeps
  // the applied data.
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: true } }, snapshot), 'none')
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 8, scan: { done: true } }, snapshot), 'full')
  assert.equal(statusRefreshKind({ instanceId: 'host-b', revision: 7, scan: { done: true } }, snapshot), 'full')
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: false } }, snapshot), 'full')
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: true } }, null), 'full')
  assert.equal(statusRefreshKind({ scan: { done: true } }, snapshot), 'full')
})

test('classifies split revisions without promoting data changes to full snapshots', () => {
  const base = { instanceId: 'host-a', revision: 10, dataRevision: 4, metadataRevision: 2, scanRevision: 8, pricingRevision: 1, queryRevision: '4:1', scan: { done: true } }
  assert.equal(queryVersion(base), 'host-a:4:1')
  assert.equal(statusRefreshKind({ ...base, revision: 11, dataRevision: 5, queryRevision: '5:1' }, base), 'query')
  assert.equal(statusRefreshKind({ ...base, dataRevision: 5, queryRevision: '5:1' }, base), 'query')
  assert.equal(statusRefreshKind({ ...base, revision: 11, pricingRevision: 2, queryRevision: '4:2' }, base), 'full')
  assert.equal(statusRefreshKind({ ...base, revision: 11, pricingRevision: 2, queryRevision: '4:2' }, base), 'full')
  assert.equal(statusRefreshKind({ ...base, revision: 12, dataRevision: 5, pricingRevision: 2, queryRevision: '5:2' }, base), 'full')
  assert.notEqual(statusRefreshKind({ ...base, revision: 12, dataRevision: 5, pricingRevision: 2, queryRevision: '5:2' }, base), 'query')
  assert.equal(statusRefreshKind({ ...base, revision: 12, dataRevision: 5, pricingRevision: 2, queryRevision: '5:2' }, base), 'full')
  assert.notEqual(statusRefreshKind({ ...base, revision: 12, dataRevision: 5, pricingRevision: 2, queryRevision: '5:2' }, base), 'query')
  assert.equal(statusRefreshKind({ ...base, revision: 11, scanRevision: 9 }, base), 'status')
  assert.equal(statusRefreshKind({ ...base, revision: 11, metadataRevision: 3 }, base), 'full')
  assert.notEqual(statusRefreshKind({ ...base, revision: 11, dataRevision: 5, queryRevision: '5:1' }, base), 'full')
})

test('treats a rotated write capability as a full refresh', () => {
  const snapshot = { instanceId: 'host-a', revision: 7, scan: { done: true }, capabilityId: 'cap-a' }
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: true }, capabilityId: 'cap-a' }, snapshot), 'none')
  // The host mints a new capability every time it applies the plugin, and that can
  // leave the instance id and every revision untouched. The status payload carries
  // only its derived id, never the capability itself.
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: true }, capabilityId: 'cap-b' }, snapshot), 'full')
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: true }, capabilityId: 'cap-b' }, snapshot), 'full')
  // A host that predates the field must not look like a rotation.
  assert.equal(statusRefreshKind({ instanceId: 'host-a', revision: 7, scan: { done: true } }, { instanceId: 'host-a', revision: 7, scan: { done: true } }), 'none')
})

test('uses bounded exponential refresh retry delays', () => {
  assert.equal(retryDelayFor(1), 5000)
  assert.equal(retryDelayFor(2), 10000)
  assert.equal(retryDelayFor(3), 20000)
  assert.equal(retryDelayFor(4), 40000)
  assert.equal(retryDelayFor(99), 40000)
  assert.equal(retryDelayFor(0), 5000)
  assert.equal(retryDelayFor(undefined), 5000)
})

test('request gates discard stale refresh responses', () => {
  const gate = createRequestGate()
  const first = gate.next()
  const second = gate.next()
  assert.equal(gate.isCurrent(first), false)
  assert.equal(gate.isCurrent(second), true)
})

test('validates pricing drafts with the same decimal grammar as the host', () => {
  for (const value of ['0', '0.5', '1', '1.0', '1e24', '0.000001']) assert.equal(validPricingRateDraft(value), true, value)
  for (const value of ['', '.5', '1.', '-1', '1e25', '1e-25', '9'.repeat(41), 'NaN', 'Infinity']) assert.equal(validPricingRateDraft(value), false, value)
  assert.equal(pricingDraftValidationError({ mappings: [], overrides: [{ modelId: 'manual', input: '.5', output: '1', cacheRead: '0', cacheWrite: '0', tiers: [] }] }), 'override')
  assert.equal(pricingDraftValidationError({ mappings: [{ model: 'alias', catalogModelId: 'official', inputTokenSemantics: 'fresh', multiplier: '1.' }], overrides: [] }), 'mapping')
})

test('defaults unconfigured pricing sync to enabled every six hours', () => {
  for (const pricing of [undefined, null, {}, { config: null }, { config: {} }, { config: { sync: null } }, { config: { sync: {} } }]) {
    const draft = pricingDraftOf(pricing)
    assert.equal(draft.sync.autoEnabled, true)
    assert.equal(draft.sync.intervalMs, 21600000)
  }
})

test('preserves explicitly saved pricing sync choices and treats malformed values as off', () => {
  assert.equal(pricingDraftOf({ config: { sync: { autoEnabled: false } } }).sync.autoEnabled, false)
  assert.equal(pricingDraftOf({ config: { sync: { autoEnabled: true } } }).sync.autoEnabled, true)
  for (const autoEnabled of [null, 0, 1, 'true', 'false']) {
    assert.equal(pricingDraftOf({ config: { sync: { autoEnabled } } }).sync.autoEnabled, false, String(autoEnabled))
  }
})

test('hydrates shared tier schedules and preserves unsaved drafts after sync', () => {
  const schedule = [{ type: 'context', size: 200000, input: '4', output: '12', cacheRead: '0.4', cacheWrite: '6' }]
  const hydrated = pricingUsedModelsOf({ tierSchedules: [{ id: 'tier-0', tiers: schedule }], usedModels: [{ identityKey: 'route', tierScheduleId: 'tier-0', tierCount: 1 }] })
  assert.equal(hydrated[0].tiers[0].size, 200000)
  hydrated[0].tiers[0].size = 1
  assert.equal(schedule[0].size, 200000)

  const previous = {
    sync: { autoEnabled: false, intervalMs: 21600000 },
    mappings: [{ model: 'local', catalogModelId: 'official', inputTokenSemantics: 'total', multiplier: '1.5' }],
    overrides: [{ modelId: 'local', input: '2', output: '8', cacheRead: '0.2', cacheWrite: '3', tiered: true, tiers: schedule }],
  }
  const synced = pricingDraftAfterSync(previous, { config: { sync: { autoEnabled: true, intervalMs: 21600000 }, mappings: [], overrides: [] } })
  assert.equal(synced.sync.autoEnabled, true)
  assert.equal(synced.mappings[0].inputTokenSemantics, 'total')
  assert.equal(synced.overrides[0].tiers[0].size, 200000)
  synced.overrides[0].tiers[0].size = 2
  assert.equal(previous.overrides[0].tiers[0].size, 200000)
})

test('passes the injected timer service into the sidebar dashboard', () => {
  assert.match(source, /const timer = ctx\.get\('timer'\)/)
  assert.match(source, /timerCtx: timer/)
  assert.doesNotMatch(source, /timerCtx: ctx/)
})

test('opens the dashboard on the today range by default', () => {
  assert.ok(source.includes("const [range, setRange] = React.useState(() => usageUiState.range || 'today')"))
})

test('calculates streaks from the full daily history', () => {
  assert.ok(source.includes('for (const day of activeDayRows) result.set(day.date, day)'))
  assert.ok(source.includes('streaks(fullHistoryDayMap, useUtc)'))
})

test('uses the latest full refresh time as the normal health timestamp', () => {
  assert.match(source, /pickFormat\(language, '已更新 \{time\}', 'Updated \{time\}', \{ time: lastStatsText \}\)/)
  assert.doesNotMatch(source, /syncCompletedAt !== '' \? '已同步 '/)
})

test('uses scoped query and records endpoints with stale-cursor recovery', () => {
  assert.match(source, /fetch\('\/api\/all-usage\/query\?/)
  assert.match(source, /fetch\('\/api\/all-usage\/records\?/)
  assert.match(source, /reason && reason\.status === 409/)
  // The trend point rectangles are the keyboard-focusable day drilldown; a
  // summarised (multi-day) point is deliberately not a button, so the assertion
  // follows the focus target and the click wiring instead of one literal.
  assert.match(source, /'uh-trend-hit', tabIndex: aggregated \? -1 : 0, role: aggregated \? 'img' : 'button'/)
  assert.match(source, /props\.onPointClick\(trendRowDate\(row\)\)/)
  assert.match(source, /setAuditReload\(\(value\) => value \+ 1\)/)
  assert.ok(source.includes("const recordsVisible = detailView === 'logs'"))
  assert.ok(source.includes("}, [detailKey, detailView, liveQueryVersion, auditReload])"))
  assert.doesNotMatch(source, /setAuditRows\(\[\]\)/)
})

test('uses language-style custom menus for unified filters', () => {
  assert.match(source, /function UsageFilterMenu/)
  assert.match(source, /uh-language-menu' \+ ' uh-filter-menu|uh-language-menu uh-filter-menu/)
  assert.match(source, /role: 'listbox'/)
  assert.match(source, /role: 'option'/)
  assert.match(source, /uh-filter-options/)
  assert.ok(source.includes("className: 'uh-filter-workspace'"))
  assert.ok(source.includes("className: 'uh-filter-provider'"))
  assert.ok(source.includes("className: 'uh-filter-model'"))
  assert.ok(source.includes('.uh-filter-menu { flex:0 1 auto; min-width:0; }'))
  assert.ok(source.includes('const rangeWorkspaceOptions = workspaces.filter((workspace) => workspaceHasUsage(rangeWorkspaceTotals.get(workspace.id)))'))
  assert.ok(source.includes('rangeWorkspaceOptions.map((w) => ({ value: w.id, label: wsTitle(w.id) }))'))
  assert.ok(source.includes('if (wsFilter !== null && !rangeWorkspaceIds.has(wsFilter)) setWsFilter(null)'))
  assert.ok(source.includes('.uh-head { position:relative; z-index:20;'))
  const menuLayer = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) =>
    match[1].split(',').some((selector) => selector.trim() === '.uh-language-menu.uh-open'))
  assert.ok(menuLayer, 'the open language menu must keep its elevated layer')
  assert.ok(menuLayer[1].split(',').some((selector) => selector.trim() === '.uh-location-menu.uh-open'), 'both toolbar menus must share the raised layer')
  const menuLayers = [...menuLayer[2].matchAll(/(?:^|;)\s*z-index\s*:\s*([^;]*)(?=;|$)/g)].map((match) => match[1].trim())
  assert.deepEqual(menuLayers, ['30'], 'the shared open menu layer must stay at z-index 30 without a later override')
  // The sticky toolbar parks 16px below the scrollport top so it sits under the 22px
  // drag strip instead of covering its grabber (measured: toolbar y=78, sheet top y=40).
  assert.ok(source.includes('.uh-head { position:sticky; top:16px; z-index:20;'))
  // The desktop client keeps its own window buttons in a caption strip across the
  // top of the window and marks the document with `data-windows-titlebar`. The
  // sheet itself starts below that strip, so nothing the panel paints — backdrop,
  // grabber bar, close button — can hide the host's own close button.
  assert.ok(source.includes('function uhWindowControlsInset()'))
  assert.ok(source.includes("root.hasAttribute('data-windows-titlebar')"))
  assert.ok(source.includes("getPropertyValue('--dsh-windows-titlebar-height')"))
  assert.ok(source.includes('navigator.windowControlsOverlay'))
  assert.ok(source.includes('.uh-side-modal { position:fixed; inset:var(--uh-top-inset, 0px) 0 0 0;'))
  assert.ok(source.includes('max-height:calc(100vh - var(--uh-top-inset, 0px) - 56px);'))
  assert.ok(source.includes("style: captionInset > 0 ? { '--uh-top-inset': captionInset + 'px' } : undefined, onMouseDown"))
  assert.ok(source.includes('padding:12px 2px 34px;'))
  assert.ok(source.includes("className: 'uh-language-menu' + (languageMenuOpen ? ' uh-open' : '')"))
  assert.doesNotMatch(source, /uh-filter-select/)
})

test('keeps provider and model filters independent', () => {
  assert.ok(source.includes('const modelFilterValue = (row) =>'))
  assert.ok(source.includes('const rangeOnlyAgg = React.useMemo(() => rangeAgg(stats, range, useUtc, activeCustomRange)'))
  // The option value is the model name (not the raw route id), so the same model
  // served through two routes yields one entry; the label drops the namespace too.
  assert.ok(source.includes("if (structured !== null) return modelDisplayLabel(structured)"))
  assert.ok(source.includes("return modelDisplayLabel(separator > 0 && providerOptions.includes(legacyProvider) ? display.slice(separator + 3) : display)"))
  assert.ok(source.includes('const byModelKey = new Map()'))
  assert.ok(source.includes('if (!byModelKey.has(key)) byModelKey.set(key, value)'))
  assert.ok(source.includes('.map((value) => ({ value, label: modelDisplayLabel(value) }))'))
  // Icon resolution moved out of the render body: the menu list is memoised and
  // each option carries its resolved icon key.
  assert.ok(source.includes('const modelFilterOptions = React.useMemo(() =>'))
  assert.ok(source.includes("if (modelFilter !== null && !modelOptions.some((option) => option.value === modelFilter)) setModelFilter(null)"))
  assert.ok(source.includes('option.iconKey === undefined || option.iconKey === null'))
  assert.ok(source.includes('React.createElement(MemoModelIcon, { iconKey, size: 14 })'))
  assert.doesNotMatch(source, /selected.provider !== next.*setModelFilter(null)/)
})

test('memoizes expensive scope derivations and active detail panels', () => {
  assert.ok(source.includes('const agg = React.useMemo(() => queryUsable'))
  assert.ok(source.includes('const rows = React.useMemo(() =>'))
  assert.ok(source.includes('const modelRows = React.useMemo(() =>'))
  assert.ok(source.includes("detailView === 'model' ? React.createElement('div', { className: 'uh-panel uh-ios-list-panel' },"))
  assert.ok(source.includes("detailView === 'workspace' ? React.createElement('div', { className: 'uh-panel uh-ios-list-panel' },"))
})

test('selects hourly query data for single-day trend scopes', () => {
  assert.match(source, /Array\.isArray\(queryResult\.hourly\)/)
  assert.match(source, /scope !== null && scope\.start === scope\.end/)
  assert.match(source, /const hourlySource = scope !== null && scope\.start === scope\.end && queryReady/)
  // The hourly series is filtered through the day row of its own response before it is
  // drawn, so the assertion covers both the gate and the builder it feeds. The gate is
  // handed the calendar in use: a UTC snapshot carries byDayUtc and an empty byDay.
  assert.match(source, /trustedHourlyRows\(queryResult\.hourly, queryDaily, stats, scope\.start, utc\)/)
  // One declaration and one call: a half-finished edit once left a second, unguarded
  // ternary behind that read .hourly off a null query result and took the panel into
  // its error boundary. Syntax checks and the pattern above both stayed green.
  assert.equal((source.match(/trustedHourlyRows\(/g) || []).length, 2, 'the gate is declared once and called once')
  assert.equal((source.match(/const hourlyRows =/g) || []).length, 1, 'the trend block builds its rows once')
  assert.match(source, /buildTrendHourlyRows\(hourlySource, utc\)/)
  assert.match(source, /Hourly Token usage trend/)
  assert.match(source, /pointLabel\(row, true\)/)
})

test('recovers a query answer the host has already moved past', () => {
  // The page validates a query answer against the revision its last status poll saw. Usage
  // that lands in between used to make that answer get dropped for good: the range switch
  // then showed the previous result (today's trend fell back to one point per series, all
  // of them drawn in the middle of the chart) until a manual refresh.
  assert.match(source, /const ask = \(expectedVersion, attempt\) => \{/)
  assert.match(source, /ask\(actualVersion, attempt \+ 1\)/)
  assert.match(source, /if \(healed === 1\) refreshStatsRef\.current\(\)/)
  assert.match(source, /ask\(liveQueryVersion, 0\)/)
  // The stale verdict is still the last resort, after the retry budget is spent.
  const retryAt = source.indexOf('ask(actualVersion, attempt + 1)')
  const staleAt = source.indexOf("setQueryError('stale')", retryAt)
  assert.ok(retryAt > 0 && staleAt > retryAt, 'the retry comes before the stale verdict')
})
test('uses a centered spinner without idle chart controls while trend data loads', () => {
  assert.match(source, /uh-trend-stage uh-trend-loading/)
  assert.match(source, /uh-trend-spinner/)
  assert.ok(source.includes("'aria-label': tr('正在加载趋势', 'Loading trend')"))
  assert.ok(source.includes("chartReady ? React.createElement('div', { className: 'uh-trend-legend'"))
  assert.doesNotMatch(source, /正在加载趋势…/)
})

test('keeps the base path visible beneath a replayable draw overlay', () => {
  assert.ok(source.includes('.uh-trend-line { fill:none; stroke-width:2.2; vector-effect:non-scaling-stroke; stroke-linecap:round; stroke-linejoin:round; opacity:.22; }'))
  assert.ok(source.includes('.uh-trend-line-draw { fill:none; stroke-width:2.2;'))
  assert.ok(source.includes("const trendAnimationKey = queryUsable && queryResult ? queryKey + ':' + (queryVersion(queryResult) || 'query') : queryKey"))
  assert.ok(source.includes('key: trendAnimationKey'))
})

test('adds donut charts to model and workspace detail panels', () => {
  assert.match(source, /function UsageDonutChart/)
  assert.match(source, /function buildDonutSegments/)
  assert.match(source, /function donutArcLinePath/)
  assert.ok(source.includes("color: 'var(--uh-series-other)'"))
  assert.ok(source.includes('const modelDonutChart ='))
  assert.ok(source.includes('const workspaceDonutChart ='))
  assert.match(source, /uh-donut-layout/)
  assert.match(source, /uh-donut-svg/)
  assert.match(source, /const \[activeIndex, setActiveIndex\] = React\.useState\(null\)/)
  assert.match(source, /uh-donut-tooltip/)
  assert.ok(source.includes("costDisplay(activeSegment.cost, language, props.costDisplayOptions)"), 'donut tooltip uses the selected display currency')
  assert.ok(source.includes("costDisplay(segment.cost, language, props.costDisplayOptions)"), 'donut legend and accessible segment cost use the same display currency')
  assert.ok(source.includes("className: 'uh-donut-cost'"))
  assert.ok(source.includes('tooltipHeight = 82'))
  assert.match(source, /stroke-dashoffset:1/)
  assert.match(source, /animation:uh-donut-draw/)
  assert.match(source, /const data = React\.useMemo\(\(\) => buildDonutSegments/)
  assert.match(source, /window\.requestAnimationFrame\(flushPointer\)/)
  assert.match(source, /onMouseMove: updatePointer/)
  assert.ok(source.includes("key: 'model-donut-' + detailView + ':' + queryKey + ':' + (liveQueryVersion || 'query') + ':' + modelView"))
  assert.ok(source.includes("key: 'workspace-donut-' + detailView + ':' + queryKey + ':' + (liveQueryVersion || 'query')"))
  assert.match(source, /modelDonutChart,/ )
  assert.match(source, /workspaceDonutChart,/)
})

test('uses one anchored chart tooltip with cc-switch-style transition', () => {
  assert.ok(source.includes('const [tooltipIndex, setTooltipIndex]'))
  assert.match(source, /uh-trend-tooltip-row/)
  assert.match(source, /uh-trend-tooltip-title/)
  assert.match(source, /transition:left \.16s/)
  assert.match(source, /activateHover\(index\)/)
  assert.doesNotMatch(source, /transform:translate\(-50%,-100%\)/)
})

test('normalizes stale tooltip indexes after range changes', () => {
  assert.ok(source.includes('const tooltipRow = tooltipIndex === null ? null : (rows[tooltipIndex] || null)'))
  assert.ok(source.includes('const tooltipPoint = tooltipIndex === null ? null : ((geometry.points[visible[0]] || [])[tooltipIndex] || null)'))
})

test('keeps lightweight legend chips with a distinct selected surface', () => {
  assert.ok(source.includes("className: 'uh-trend-legend-item' + (visible.includes(key) ? ' uh-on' : '')"))
  assert.match(source, /aria-pressed': visible\.includes\(key\)/)
  assert.match(source, /uh-trend-legend-item\.uh-on \{ background:var\(--dsw-alias-interactive-bg-hover\)/)
  assert.doesNotMatch(source, /uh-trend-legend-item\.uh-on \{[^}]*box-shadow/)
  assert.doesNotMatch(source, /uh-trend-legend-state/)
  assert.doesNotMatch(source, /uh-off/)
})

test('removes row-level log buttons from model and workspace details', () => {
  assert.doesNotMatch(source, /modelAuditScope/)
  assert.doesNotMatch(source, /uh-row-audit/)
  assert.doesNotMatch(source, /查看模型明细|查看工作区明细/)
})

test('aligns request log numeric headers with row values', () => {
  const start = source.indexOf("className: 'uh-record-grid uh-record-header'")
  const end = source.indexOf('rows.map((row)', start)
  const header = source.slice(start, end)
  assert.equal((header.match(/className: 'uh-record-num'/g) || []).length, 6)
})

test('places the usage heatmap directly below the trend chart', () => {
  const trend = source.indexOf('          trendPanel,')
  const heatmap = source.indexOf('          React.createElement(MemoUsageHeatmap, {')
  const details = source.indexOf("className: 'uh-detail-tabs'")
  assert.ok(trend >= 0 && heatmap > trend && details > heatmap)
})

test('isolates heatmap pointer motion from the dashboard render path', () => {
  const pageStart = source.indexOf('    function UsagePage(props)')
  const pageEnd = source.indexOf('    class UsageDashboardBoundary')
  const pageSource = source.slice(pageStart, pageEnd)
  const heatmapStart = source.indexOf('    function UsageHeatmap(props)')
  const heatmapEnd = source.indexOf('    const MemoUsageHeatmap = React.memo(UsageHeatmap)')
  const heatmapSource = source.slice(heatmapStart, heatmapEnd)
  assert.doesNotMatch(pageSource, /\[hover, setHover\]/)
  assert.match(heatmapSource, /const \[hoverDate, setHoverDate\] = React\.useState\(null\)/)
  assert.match(heatmapSource, /window\.requestAnimationFrame\(flushTooltipPosition\)/)
  assert.match(heatmapSource, /onMouseMove: moveTooltip/)
  assert.match(heatmapSource, /\[hoverDate, flushTooltipPosition\]/)
  assert.ok(source.includes('const MemoUsageHeatmapTooltip = React.memo(UsageHeatmapTooltip)'))
  assert.ok(source.includes('const cellElements = React.useMemo'))
  assert.ok(source.includes('const calendar = React.useMemo(() => buildCalendarModel'))
})

test('memoizes chart geometry and parent trend rows', () => {
  assert.ok(source.includes('const MemoUsageDonutChart = React.memo(UsageDonutChart)'))
  assert.ok(source.includes('const MemoUsageTrendChart = React.memo(UsageTrendChart)'))
  assert.ok(source.includes('const MemoUsageRecordsPanel = React.memo(UsageRecordsPanel, equalRecordsPanelProps)'))
  assert.ok(source.includes('const MemoUsagePricingDialog = React.memo(UsagePricingDialog'))
  const pricingRevision = source.slice(source.indexOf('const pricingRenderRevision'), source.indexOf('const modelDonutItems'))
  assert.match(pricingRevision, /pricingModelSearchOpen/)
  assert.match(pricingRevision, /pricingModelSearchOptions/)
  // The bar view insets its x domain by half a bar, so the geometry depends on the
  // chart type as well as the rows; the line view keeps the un-inset points.
  assert.ok(source.includes("const geometry = React.useMemo(() => buildTrendGeometry(rows, visible, width, height, chartType === 'bar' ? 'bar' : null), [rows, visible, chartType])"))
  assert.ok(source.includes('const trendRows = React.useMemo(() => buildTrendSeries({'))
})

test('isolates dashboard render errors from the sidebar entry', () => {
  assert.match(source, /class UsageDashboardBoundary extends React\.Component/)
  assert.match(source, /getDerivedStateFromError/)
  assert.match(source, /uh-boundary-fallback/)
  assert.match(source, /dashboardResetKey/)
})

test('keeps audit details in a persistent compact request log panel', () => {
  assert.match(source, /uh-records-panel/)
  assert.match(source, /uh-record-grid/)
  assert.match(source, /getUsageRecords\(selectedDetailScope, null, 20\)/)
  assert.match(source, /uh-record-detail/)
  assert.match(source, /Request Logs/)
  assert.match(source, /uh-detail-tabs/)
  assert.match(source, /scrollIntoView\(\{ behavior: 'smooth'/)
  assert.doesNotMatch(source, /uh-audit-modal/)
})

test('renders cost totals, pricing status, and the merged price table controls', () => {
  assert.match(source, /uh-ios-summary-meta-cost/)
  assert.match(source, /costDisplay/)
  // Balance, granted and top-up use two decimals; estimated cost keeps money()'s
  // four-decimal default. Real currency conversion is covered by client-currency tests.
  assert.match(source, /const balanceDisplay = balanceMoneyDisplay\(balance && balance\.status === 'ok' \? balance\.currencies : \[\], language, exchangeRate\)/)
  assert.match(source, /balanceValue = balanceDisplay\.value/)
  assert.match(source, /const digits = Number\.isFinite\(places\) \? places : 4/)
  assert.match(source, /money\(total\.currency, granted\.amount, language, 2\)/)
  assert.match(source, /money\(total\.currency, toppedUp\.amount, language, 2\)/)
  assert.match(source, /costCoverageLabel/)
  assert.match(source, /api\/all-usage\/pricing/)
  assert.match(source, /api\/all-usage\/pricing\/sync/)
  assert.match(source, /api\/all-usage\/pricing\/models/)
  assert.match(source, /getPricingModels/)
  // The mapping column searches the official catalog per row with a debounced,
  // epoch-guarded request keyed by the stable row key.
  assert.match(source, /searchRowTargets/)
  assert.match(source, /chooseRowTarget/)
  assert.match(source, /pricingModelSearchTimerRef/)
  assert.ok(source.includes('const timerId = setTimeout(() => {'))
  assert.ok(source.includes('clearTimeout(previousTimer)'))
  assert.ok(source.includes('if (!lifecycle.isCurrent(epoch) || pricingSearchEpochRef.current !== searchEpoch) return'))
  assert.ok(source.includes('pricingModelSearchSeqRef.current[key] !== nextSeq'))
  assert.doesNotMatch(source, /shiftIndexedMap/)
  assert.doesNotMatch(source, /selectPricingUsedModel/)
  assert.doesNotMatch(source, /selectPricingOverrideModel/)
  // Rows are derived from the snapshot plus the local draft, keyed by row key.
  assert.match(source, /pricingRowsOf\(currentPricing, pricingDraft, pricingPickedTargets\)/)
  assert.match(source, /pricingUsedModelsOf\(source\)/)
  assert.match(source, /pricingRowKey/)
  assert.match(source, /pricingRowBasis/)
  assert.match(source, /pricingOverrideIndex/)
  assert.match(source, /pricingMappingIndex/)
  assert.match(source, /mapping.identityKey \|\| mapping.usageIdentityKey/)
  assert.match(source, /identityKey: view\.identityKey/)
  // Editing a price cell upserts the manual entry for the row basis and keeps
  // its bands; resetting removes it again.
  assert.match(source, /pricingDraftUpsertOverride/)
  assert.match(source, /pricingDraftSetRate/)
  assert.match(source, /pricingDraftSetMapping/)
  assert.match(source, /pricingDraftWithoutOverride/)
  assert.match(source, /pricingDraftWithoutMapping/)
  assert.match(source, /addRowTier/)
  assert.match(source, /updateRowTier/)
  assert.match(source, /removeRowTier/)
  // Peak/off-peak plans are edited as a loose draft that is validated before it
  // reaches the wire payload.
  assert.match(source, /pricingTemporalDraftOfPlan/)
  assert.match(source, /pricingTemporalDraftValidationError/)
  assert.match(source, /pricingTemporalPlanFromDraft/)
  assert.match(source, /applyTemporalDraft/)
  assert.match(source, /pricingTemporalDrafts/)
  assert.match(source, /startTemporalRules/)
  assert.match(source, /resetTemporalPlan/)
  assert.match(source, /pricingDraftPayloadTooLarge/)
  assert.match(source, /pricingDraftValidationError\(pricingDraft, pricingTemporalDrafts\)/)
  assert.match(source, /USAGE_UI_STATE_KEY/)
  assert.match(source, /storedUsageUiState/)
  assert.match(source, /persistUsageUiState/)
  assert.match(source, /pricingSyncSaving/)
  assert.ok(source.includes("useState(() => usageUiState.detailView"))
  // Labels and structure of the merged table and its two editors.
  assert.match(source, /uh-pricing-price-table/)
  assert.match(source, /uh-pricing-rate-input/)
  assert.match(source, /uh-pricing-chip/)
  assert.match(source, /uh-pricing-map-cell/)
  assert.match(source, /uh-pricing-model-search-input/)
  assert.match(source, /uh-pricing-editor-row/)
  assert.match(source, /uh-pricing-weekday/)
  assert.match(source, /uh-pricing-time-input/)
  assert.match(source, /uh-pricing-model-table/)
  assert.match(source, /React\.createElement\('table'/)
  assert.match(source, /React\.createElement\('thead'/)
  // Icon geometry is module data and the elements are built per render, so the
  // plus icon is checked as geometry instead of as an element literal.
  assert.ok(source.includes("plus: { path: 'M12 5v14M5 12h14' }"))
  assert.equal((source.match(/name: 'plus'/g) || []).length, 3)
  assert.ok(source.includes('输入官方模型 ID 检索'))
  assert.ok(source.includes('上下文费率档位'))
  // The peak windows are stored in UTC but edited in the reader's zone (Beijing
  // time for Chinese), so the label names the zone and both directions shift.
  assert.ok(source.includes('分时段计费（北京时间 UTC+8）'))
  assert.ok(source.includes('pricingTemporalShiftRules'))
  assert.ok((source.match(/pricingTemporalShift\(language\)/g) || []).length >= 5, 'every temporal draft path must shift into the reader zone')
  assert.ok(source.includes('输入 / 1M'))
  assert.ok(source.includes('缓存读 / 1M'))
  assert.ok(source.includes('缓存写 / 1M'))
  assert.ok(source.includes('生效起点（北京时间，留空 = 全部历史）'))
  // The heatmap is a keyboard-navigable grid: cells are buttons with a name, one tab
  // stop, and arrow/Enter handling, so the tooltip is not the only way in.
  assert.match(source, /role: 'button'/)
  assert.match(source, /'data-date': cell\.date/)
  assert.match(source, /'aria-label': label/)
  assert.match(source, /tabIndex: cell\.date === tabbableDate \? 0 : -1/)
  assert.match(source, /onKeyDown: \(event\) => onCellKeyDown\(event, index, cellTotal\)/)
  assert.match(source, /'aria-label': tr\('使用热力图日历：方向键浏览，回车查看当日明细'/)
  assert.ok(source.includes('pricingUtcToDateText(originalInstant, shift)'))
  assert.ok(source.includes('dateMeta: { originalInstant, edited: false'))
  assert.ok(source.includes('pricingTemporalDraftSetDate(draft, event.target.value, draft.dateDisplayShift)'))
  assert.ok(source.includes('该时刻之前的用量没有可用档位，会失败关闭为未计价。'))
  assert.match(source, /pricingTierBandLabel/)
  assert.match(source, /pricingSemanticsLabel/)
  assert.match(source, /pricingStatusLabel\(view\.status, language\)/)
  assert.match(source, /models\.dev/)
  assert.match(source, /Save and backfill/)
  assert.match(source, /pricingDraftValidationError/)
  assert.match(source, /getPricing\(\)\.then/)
  assert.doesNotMatch(source, /draft\.sync\.autoEnabled = uiState\.pricingAutoSync/)
  assert.ok(source.includes('pricingSearchEpochRef.current += 1'))
  assert.match(source, /const closePricingPanel = \(\) => \{[\s\S]*?invalidatePricingSearches\(\)/)
  const invalidations = source.match(/invalidatePricingSearches\(\)/g) || []
  assert.ok(invalidations.length >= 4)
  assert.ok(source.includes('refreshPricingPanelRef.current'))
  assert.match(source, /pricingDraftAfterSync\(prev, data\.pricing\)/)
  assert.match(source, /const closePricingPanel = \(\) => \{\s*if \(pricingSaving \|\| pricingSyncing \|\| pricingSyncSaving\) return/)
  assert.match(source, /\(token\) => setPricingRpc\(pricingDraft, backfill, token\)/)
  // Every write goes through the capability refresh wrapper, and a rejected
  // write is reported as a stale capability rather than a permission error.
  assert.match(source, /const writeWithFreshToken = \(send, onSuccess, onFailure\) => \{/)
  assert.match(source, /reason\.status !== 403\) \{ failure\(reason\); return Promise\.resolve\(\) \}/)
  assert.match(source, /const retry = \(reason\) => \{/)
  assert.ok(source.includes("setPricingError(writeFailureCode(reason, 'save'))"))
  // The reference-rate read uses stats.requestToken, but pricing writes must
  // continue through the refreshed write capability rather than that read token.
  assert.doesNotMatch(source, /setPricingRpc\([^)]*stats\.requestToken/)
  assert.match(source, /\(token\) => setPricingRpc\(\{ sync: \{ autoEnabled: nextEnabled \} \}, false, token\)/)
  assert.match(source, /disabled: pricingBusy, onClick: closePricingPanel/)
  assert.match(source, /pricingLoading/)
  // The two legacy sections are gone and the read-only match table moved into
  // the editable table.
  assert.doesNotMatch(source, /'模型映射', 'Model mappings'/)
  assert.doesNotMatch(source, /'显式价格覆盖', 'Explicit price overrides'/)
  assert.match(source, /'官方模型 \/ 映射', 'Official model \/ mapping'/)
  assert.match(source, /'aria-autocomplete': 'list'/)
  // Focusing the official-model field never clears the row's current model.
  assert.doesNotMatch(source, /setPricingModelSearchText\(\(prev\) => Object\.assign\(\{\}, prev, \{ \[view\.key\]: '' \}\)\)/)
  assert.match(source, /Focusing must never clear the row's current model/)
  assert.doesNotMatch(source, /React\.createElement\('select', \{ value: mapping\.inputTokenSemantics/)
  assert.doesNotMatch(source, /输入 Token 口径/)
  assert.doesNotMatch(source, /tr\('官方厂商 ID'/)
  // Style guards for the merged table and its editors.
  assert.match(source, /max-height:392px/)
  assert.match(source, /uh-pricing-price-table \{ width:100%; min-width:0; \}/)
  assert.match(source, /uh-pricing-table-wrap \{ max-height:392px; overflow-x:hidden;/)
  assert.match(source, /uh-pricing-row-actions \{ display:flex/)
  // A long provider or model list scrolls inside its menu instead of running past
  // the bottom of the window, and opens on the current choice.
  assert.match(source, /\.uh-filter-options \{ max-height:min\(60vh, 420px\); overflow-y:auto; overscroll-behavior:contain; \}/)
  // The request log scrolls in its own box, starts with one page and pulls the next
  // when the reader nears the end (or when a page does not fill the box).
  assert.match(source, /\.uh-records-scroll \{ max-height:min\(62vh, 560px\); overflow:auto; overscroll-behavior:contain;/)
  assert.match(source, /if \(element\.scrollTop \+ element\.clientHeight >= element\.scrollHeight - 120\) pullNextPage\(\)/)
  assert.match(source, /if \(element\.scrollHeight <= element\.clientHeight \+ 4\) pullNextPage\(\)/)
  assert.match(source, /setAuditHasMore\(data\.hasMore === true && data\.items\.length > 0\)/)
  assert.match(source, /getUsageRecords\(selectedDetailScope, null, 20\)/)
  assert.match(source, /ref: active \? activeRef : undefined/)
  assert.match(source, /activeRef\.current\.scrollIntoView\(\{ block: 'nearest', inline: 'nearest' \}\)/)
  assert.match(source, /uh-pricing-rate-input \{ box-sizing:border-box/)
  assert.match(source, /uh-pricing-table-wrap \{[^}]*overflow-y:scroll/)
  assert.match(source, /uh-side-dialog \{[^}]*overflow-y:scroll/)
  assert.match(source, /scrollbar-gutter:stable/)
  assert.match(source, /::-webkit-scrollbar/)
  assert.match(source, /scrollbar-color:var\(--uh-scrollbar-thumb\) var\(--uh-scrollbar-track\)/)
  assert.match(source, /@media \(max-width:640px\) \{[\s\S]*?uh-pricing-price-table \{ min-width:820px/)
  assert.match(source, /uh-pricing-tier-edit-row \{ grid-template-columns:minmax\(0,1fr\) 36px/)
})
test('keeps the replacement cards and merges cache hits into the rate card', () => {
  assert.ok(source.includes("className: 'uh-ios-summary-hero'"))
  assert.ok(source.includes("className: 'uh-ios-summary-meta'"))
  assert.ok(source.includes("className: 'uh-ios-metrics'"))
  assert.ok(source.includes("card(tr('DeepSeek 账户余额', 'DeepSeek Account Balance')"))
  assert.ok(source.includes("card(scopedCountIsCalls ? tr('匹配调用次数', 'Matching Calls')"))
  assert.ok(source.includes("card(tr('连续使用', 'Current Streak')"))
  assert.ok(source.includes('              tokenCard,'))
  assert.ok(source.includes('              summaryRateMetric,'))
  assert.ok(source.includes("className: 'uh-ios-metric-rate-detail'"))
  const rateStart = source.indexOf("className: 'uh-ios-metric uh-ios-metric-rate'")
  const rateBar = source.indexOf("className: 'uh-ios-metric-bar'", rateStart)
  const rateDetail = source.indexOf("className: 'uh-ios-metric-rate-detail'", rateStart)
  assert.ok(rateStart >= 0 && rateBar > rateStart && rateDetail > rateBar)
  assert.ok(source.includes("pickFormat(language, '复用上下文 {count} Token', 'Context reused {count} tokens', { count: fmtCompact(agg.totals.cacheRead) })"))
  assert.ok(source.includes('.uh-ios-metric-rate-detail { min-width:0; overflow:hidden; color:var(--dsw-alias-label-secondary); font-size:12px;'))
  assert.ok(source.includes('fmtCompact(agg.totals.cacheRead)'))
  assert.doesNotMatch(source, /summaryMetric/)
  assert.ok(source.includes('.uh-ios-metrics { display:grid; grid-template-columns:repeat(5,minmax(0,1fr));'))
  // The summary row is deliberately compact: the cards themselves stay at the
  // smaller height, so a full-width row no longer eats a quarter of the screen.
  assert.ok(source.includes('.uh-ios-metrics > .uh-card { min-width:0; min-height:96px; padding:9px 13px;'))
  assert.ok(source.includes('.uh-ios-metric { min-width:0; min-height:80px; padding:10px 13px;'))
  // The workspace card drives the row height, so it shows two bars with the rest
  // pointed at by the details table.
  assert.ok(source.includes('const tokenCardRows = rows.slice(0, 2).map((w) => {'))
  assert.ok(source.includes('.uh-wsbar { display:flex; flex-direction:column; gap:1px; cursor:pointer; padding:1px 6px;'))
  assert.ok(source.includes('.uh-ios-metric-value { min-width:0; color:var(--dsw-alias-label-primary); font-size:22px;'))
  assert.ok(source.includes('.uh-ios-metric-bar { height:5px;'))
  assert.ok(source.includes('.uh-ios-metrics > .uh-card:nth-child(-n+3) { justify-content:center; }'))
  assert.ok(source.includes('.uh-ios-summary-hero { display:grid; grid-template-columns:minmax(0,1fr) minmax(320px,.48fr);'))
})

// ---------- merged price table helpers ----------

const PRICING_ROUTE_KEY = JSON.stringify(['deepseek', 'deepseek-v4-flash', 'deepseek-v4-flash', null])

function flashRow(extra) {
  return Object.assign({
    identityKey: PRICING_ROUTE_KEY,
    provider: 'deepseek',
    requestedModel: 'deepseek-v4-flash',
    actualModel: 'deepseek-v4-flash',
    model: 'deepseek / deepseek-v4-flash',
    status: 'priced',
    reason: '',
    pricingModel: 'deepseek-v4-flash',
    providerId: 'deepseek',
    source: 'models.dev',
    currency: 'USD',
    rates: { input: '0.22', output: '0.66', cacheRead: '0.007', cacheWrite: '0' },
    tiered: false,
    tierCount: 0,
    inputTokenSemantics: 'fresh',
    multiplier: '1',
    temporalScheduleId: 'temporal-0',
    temporalBuiltin: true,
    usageBacked: true,
  }, extra || {})
}

// Helpers live in the vm context, so their objects never share a prototype
// with this realm: compare primitives or serialized values, never deepEqual.
function jsonOf(value) {
  return JSON.stringify(value)
}

test('an unlabelled usage flag degrades to unknown instead of a verdict', () => {
  const draft = { sync: {}, mappings: [], overrides: [] }
  // A host that predates the merged panel sends no usageBacked at all: the panel
  // must not claim either "has ledger usage" or "no ledger usage".
  const old = pricingRowsOf({ usedModels: [{ identityKey: PRICING_ROUTE_KEY, model: 'deepseek-v4-flash', status: 'priced' }] }, draft, {})
  assert.equal(old.length, 1)
  assert.equal(old[0].usageBacked, null)
  const configured = pricingRowsOf({ usedModels: [{ identityKey: PRICING_ROUTE_KEY, model: 'deepseek-v4-flash', status: 'priced', usageBacked: false }] }, draft, {})
  assert.equal(configured[0].usageBacked, false)
  const backed = pricingRowsOf({ usedModels: [{ identityKey: PRICING_ROUTE_KEY, model: 'deepseek-v4-flash', status: 'priced', usageBacked: true }] }, draft, {})
  assert.equal(backed[0].usageBacked, true)
})

test('pricing rows merge draft prices, mapping previews and configured rows', () => {
  const pricing = {
    usedModels: [flashRow()],
    temporalSchedules: [{ id: 'temporal-0', policies: [{ policyId: 'builtin', rules: [{ id: 'peak', weekdays: [1], windows: [{ startMinute: 60, endMinute: 240 }], rates: { input: '0.44', output: '1.32', cacheRead: '0.014', cacheWrite: '0' } }] }] }],
  }
  const base = { sync: {}, mappings: [], overrides: [] }
  const untouched = pricingRowsOf(pricing, base, {})[0]
  assert.equal(untouched.key, PRICING_ROUTE_KEY)
  assert.equal(untouched.source, 'models.dev')
  assert.equal(untouched.rates.input, '0.22')
  assert.equal(untouched.temporalBuiltin, true)
  assert.equal(untouched.temporalExplicit, false)
  assert.equal(untouched.temporalRuleCount, 1)
  assert.equal(untouched.usageBacked, true)
  assert.equal(untouched.mappable, true)
  assert.equal(untouched.basis.providerId, 'deepseek')
  assert.equal(untouched.basis.modelId, 'deepseek-v4-flash')

  const manual = {
    sync: {},
    mappings: [],
    overrides: [{ providerId: 'deepseek', modelId: 'deepseek-v4-flash', input: '0.5', output: '1.5', cacheRead: '0.02', cacheWrite: '0', tiered: true, tiers: [{ type: 'context', size: 200000, input: '1', output: '2', cacheRead: '0.1', cacheWrite: '0' }] }],
  }
  const edited = pricingRowsOf(pricing, manual, {})[0]
  assert.equal(edited.source, 'manual')
  assert.equal(edited.rates.input, '0.5')
  assert.equal(edited.tierCount, 1)
  assert.equal(edited.tiered, true)
  assert.equal(edited.overrideIndex, 0)
  // A manual price never freezes the built-in peak plan.
  assert.equal(edited.temporalBuiltin, true)
  assert.equal(edited.temporalExplicit, false)

  const mapped = {
    sync: {},
    mappings: [{ identityKey: PRICING_ROUTE_KEY, provider: 'deepseek', model: 'deepseek-v4-flash', catalogProviderId: 'openai', catalogModelId: 'gpt-5.5', inputTokenSemantics: 'total', multiplier: '1.5' }],
    overrides: [],
  }
  const preview = pricingRowsOf(pricing, mapped, { [PRICING_ROUTE_KEY]: { value: 'gpt-5.5', providerId: 'openai', rates: { input: '5', output: '30', cacheRead: '0.5', cacheWrite: '6.25' }, tiered: true, tierCount: 3 } })[0]
  assert.equal(preview.mapped, true)
  assert.equal(preview.pricingModel, 'gpt-5.5')
  assert.equal(preview.providerId, 'openai')
  assert.equal(preview.rates.input, '5')
  assert.equal(preview.tierCount, 3)
  assert.equal(preview.multiplier, '1.5')
  assert.equal(preview.inputTokenSemantics, 'total')
  assert.equal(preview.basis.modelId, 'gpt-5.5')
  assert.equal(preview.basis.providerId, 'openai')

  const configured = pricingRowsOf({ usedModels: [flashRow({ identityKey: 'configured-1', usageBacked: false, pricingModel: 'gpt-5.5', providerId: 'openai', model: 'GPT-5.5', source: 'manual' })] }, base, {})[0]
  assert.equal(configured.usageBacked, false)
  assert.equal(configured.key, 'configured-1')
  const synthetic = pricingRowsOf({ usedModels: [flashRow({ identityKey: '', providerId: null, requestedModel: 'glm-4v', actualModel: 'glm-4v', pricingModel: 'glm-4v', model: 'glm-4v', status: 'unpriced', rates: null, source: 'none' })] }, base, {})[0]
  assert.equal(synthetic.mappable, false)
  assert.equal(synthetic.key, 'price||glm-4v')
  assert.equal(synthetic.basis.providerId, '')
  assert.equal(synthetic.basis.modelId, 'glm-4v')
})

test('rate edits upsert one manual entry for the row basis and keep its bands', () => {
  const tiers = [{ type: 'context', size: 200000, input: '1', output: '2', cacheRead: '0.1', cacheWrite: '0' }]
  const view = { basis: { providerId: 'zai', modelId: 'glm-4v' }, model: 'zai / glm-4v', rates: null, tiers: [] }
  const created = pricingDraftSetRate({ sync: {}, mappings: [], overrides: [] }, view, 'input', '0.3')
  assert.equal(created.overrides.length, 1)
  assert.equal(created.overrides[0].providerId, 'zai')
  assert.equal(created.overrides[0].modelId, 'glm-4v')
  assert.equal(created.overrides[0].displayName, 'zai / glm-4v')
  assert.equal(created.overrides[0].input, '0.3')
  assert.equal(created.overrides[0].output, '0')
  assert.equal(created.overrides[0].cacheRead, '0')
  assert.equal(created.overrides[0].cacheWrite, '0')
  assert.equal(created.overrides[0].tiered, false)
  const updated = pricingDraftSetRate(created, view, 'output', '2')
  assert.equal(updated.overrides.length, 1)
  assert.equal(updated.overrides[0].output, '2')
  assert.equal(created.overrides[0].output, '0')

  const tieredView = { basis: { providerId: 'deepseek', modelId: 'deepseek-v4-flash' }, model: 'm', rates: { input: '0.22', output: '0.66', cacheRead: '0.007', cacheWrite: '0' }, tiers }
  const seeded = pricingDraftSetRate({ sync: {}, mappings: [], overrides: [] }, tieredView, 'input', '0.44')
  assert.equal(seeded.overrides[0].tiered, true)
  assert.equal(jsonOf(seeded.overrides[0].tiers), jsonOf(tiers))
  assert.equal(seeded.overrides[0].cacheRead, '0.007')
  assert.equal(pricingDraftWithoutOverride(seeded, tieredView.basis).overrides.length, 0)
  assert.equal(pricingDraftWithoutOverride(created, { providerId: '', modelId: 'nope' }).overrides.length, 1)
  assert.equal(pricingDraftUpsertOverride(created, { basis: { providerId: 'ZAI', modelId: 'GLM-4V' }, model: 'x', rates: null, tiers: [] }, { output: '9' }).overrides.length, 1)
  assert.equal(pricingDraftUpsertOverride(created, { basis: { providerId: 'ZAI', modelId: 'GLM-4V' }, model: 'x', rates: null, tiers: [] }, { output: '9' }).overrides[0].output, '9')
})

test('mapping edits write one identity mapping and can be cleared', () => {
  const view = { identityKey: PRICING_ROUTE_KEY, mappable: true, row: { provider: 'openrouter', actualModel: 'deepseek-v4-flash', requestedModel: 'deepseek-v4-flash' } }
  const draft = pricingDraftSetMapping({ sync: {}, mappings: [], overrides: [] }, view, { value: 'deepseek-v4-pro', providerId: 'deepseek' })
  assert.equal(draft.mappings.length, 1)
  assert.equal(draft.mappings[0].identityKey, PRICING_ROUTE_KEY)
  assert.equal(draft.mappings[0].provider, 'openrouter')
  assert.equal(draft.mappings[0].model, 'deepseek-v4-flash')
  assert.equal(draft.mappings[0].catalogProviderId, 'deepseek')
  assert.equal(draft.mappings[0].catalogModelId, 'deepseek-v4-pro')
  assert.equal(draft.mappings[0].inputTokenSemantics, 'fresh')
  assert.equal(draft.mappings[0].multiplier, '1')
  const tuned = pricingDraftSetMappingField(draft, view, 'multiplier', '2')
  assert.equal(tuned.mappings[0].multiplier, '2')
  assert.equal(draft.mappings[0].multiplier, '1')
  assert.equal(pricingDraftWithoutMapping(tuned, PRICING_ROUTE_KEY).mappings.length, 0)
  assert.equal(pricingDraftWithoutMapping(tuned, 'other').mappings.length, 1)
  assert.equal(pricingDraftSetMapping({ sync: {}, mappings: [], overrides: [] }, { identityKey: '', mappable: false, row: {} }, { value: 'gpt-5.5' }).mappings.length, 0)
})

test('peak and off-peak drafts round-trip, validate and reject overlapping windows', () => {
  assert.equal(pricingTimeTextToMinute('01:30'), 90)
  assert.equal(pricingTimeTextToMinute('1:5'), 65)
  assert.equal(pricingTimeTextToMinute('24:00'), 1440)
  assert.equal(pricingTimeTextToMinute('0100'), null)
  assert.equal(pricingTimeTextToMinute('25:00'), null)
  assert.equal(pricingTimeTextToMinute(''), null)
  assert.equal(pricingMinuteToTimeText(90), '01:30')
  assert.equal(pricingMinuteToTimeText(1440), '24:00')
  assert.equal(pricingDateTextToUtc(''), 0)
  assert.equal(pricingDateTextToUtc('2026-08-16'), Date.UTC(2026, 7, 16))
  assert.equal(pricingDateTextToUtc('2026-02-30'), null)
  assert.equal(pricingDateTextToUtc('16/08/2026'), null)

  const plan = {
    policies: [{
      policyId: 'custom-peak',
      timezone: 'UTC',
      effectiveFrom: Date.UTC(2026, 7, 16),
      effectiveUntil: null,
      defaultPlan: null,
      rules: [{ id: 'peak', weekdays: [5, 1, 2], windows: [{ startMinute: 60, endMinute: 240 }, { startMinute: 360, endMinute: 600 }], rates: { input: '0.44', output: '1.32', cacheRead: '0.014', cacheWrite: '0' } }],
    }],
  }
  const draft = pricingTemporalDraftOfPlan(plan)
  assert.equal(draft.policyId, 'custom-peak')
  assert.equal(draft.effectiveFromText, '2026-08-16')
  assert.equal(jsonOf(draft.rules[0].weekdays), jsonOf([1, 2, 5]))
  assert.equal(jsonOf(draft.rules[0].windows), jsonOf([{ start: '01:00', end: '04:00' }, { start: '06:00', end: '10:00' }]))
  assert.equal(pricingTemporalDraftValidationError(draft), '')
  const wire = pricingTemporalPlanFromDraft(draft)
  assert.equal(jsonOf(wire.policies[0].rules[0].windows), jsonOf([{ startMinute: 60, endMinute: 240 }, { startMinute: 360, endMinute: 600 }]))
  assert.equal(wire.policies[0].effectiveFrom, Date.UTC(2026, 7, 16))
  assert.equal(wire.policies[0].timezone, 'UTC')
  assert.equal(wire.policies[0].defaultPlan, null)
  assert.equal(pricingTemporalDraftOfPlan({ policies: [] }), null)
  assert.equal(pricingTemporalDraftValidationError(pricingTemporalDraftDefault(null)), '')
  assert.equal(pricingTemporalDraftValidationError({ policyId: '', effectiveFromText: '', rules: draft.rules }), 'temporal')
  assert.equal(pricingTemporalDraftValidationError({ policyId: 'p', effectiveFromText: 'nope', rules: draft.rules }), 'temporal')
  const noDays = pricingTemporalDraftClone(draft)
  noDays.rules[0].weekdays = []
  assert.equal(pricingTemporalDraftValidationError(noDays), 'temporal')
  const reversed = pricingTemporalDraftClone(draft)
  reversed.rules[0].windows = [{ start: '04:00', end: '01:00' }]
  assert.equal(pricingTemporalDraftValidationError(reversed), 'temporal')
  const badRate = pricingTemporalDraftClone(draft)
  badRate.rules[0].rates.output = ''
  assert.equal(pricingTemporalDraftValidationError(badRate), 'temporal')
  const overlapping = { policyId: 'p', effectiveFromText: '', rules: [{ id: 'a', weekdays: [1], windows: [{ start: '01:00', end: '05:00' }], rates: { input: '1', output: '1', cacheRead: '0', cacheWrite: '0' } }, { id: 'b', weekdays: [1], windows: [{ start: '04:00', end: '08:00' }], rates: { input: '1', output: '1', cacheRead: '0', cacheWrite: '0' } }] }
  assert.equal(pricingTemporalDraftValidationError(overlapping), 'temporal')
  const disjoint = pricingTemporalDraftClone(overlapping)
  disjoint.rules[1].weekdays = [2]
  assert.equal(pricingTemporalDraftValidationError(disjoint), '')
  assert.equal(pricingTemporalDraftToggleWeekday(disjoint, 1, 2).rules[1].weekdays.length, 0)
  assert.equal(jsonOf(pricingTemporalDraftToggleWeekday(disjoint, 1, 5).rules[1].weekdays), jsonOf([2, 5]))
  assert.equal(pricingTemporalDraftWithRule(disjoint).rules.length, 3)
  assert.equal(pricingTemporalDraftWithoutRule(disjoint, 0).rules.length, 1)
  assert.equal(pricingTemporalDraftWithoutRule(disjoint, 1).rules.length, 1)
  // Loose drafts take part in the save validation.
  assert.equal(pricingDraftValidationError({ mappings: [], overrides: [] }, { row: overlapping }), 'temporal')
  assert.equal(pricingDraftValidationError({ mappings: [], overrides: [] }, { row: draft }), '')
})

test('tier draft helpers keep thresholds increasing and bands removable', () => {
  const first = pricingTierDraftAdd([], { input: '1', output: '2', cacheRead: '0.1', cacheWrite: '0' })
  assert.equal(jsonOf(first), jsonOf([{ type: 'context', size: 200000, input: '1', output: '2', cacheRead: '0.1', cacheWrite: '0' }]))
  const second = pricingTierDraftAdd(first, null)
  assert.equal(second[1].size, 300000)
  assert.equal(second[1].input, '1')
  const patched = pricingTierDraftUpdate(second, 0, 'size', '250000')
  assert.equal(patched[0].size, '250000')
  assert.equal(second[0].size, 200000)
  assert.equal(pricingTierDraftRemove(patched, 0).length, 1)
})

test('a payload from an older host still reports its peak plan', () => {
  const base = { sync: {}, mappings: [], overrides: [] }
  const legacy = flashRow({ temporalScheduleId: undefined, temporalBuiltin: undefined, temporalPolicyId: 'deepseek-v4-2026-08-pricing', temporalRoute: 'official' })
  const view = pricingRowsOf({ usedModels: [legacy] }, base, {})[0]
  assert.equal(view.temporalRulesUnavailable, true)
  assert.equal(view.temporalBuiltin, true)
  assert.equal(view.temporalExplicit, false)
  assert.equal(view.temporalPolicyId, 'deepseek-v4-2026-08-pricing')
  assert.equal(view.temporalRuleCount, 0)
  // A reseller route is never promoted to a peak-plan row.
  const reseller = pricingRowsOf({ usedModels: [flashRow({ temporalScheduleId: undefined, temporalBuiltin: undefined, temporalPolicyId: 'deepseek-v4-2026-08-pricing', temporalRoute: 'other' })] }, base, {})[0]
  assert.equal(reseller.temporalRulesUnavailable, false)
  assert.equal(reseller.temporalBuiltin, false)
  // The current payload shape keeps its schedule and rule count.
  const modern = pricingRowsOf({ usedModels: [flashRow()], temporalSchedules: [{ id: 'temporal-0', policies: [{ policyId: 'builtin', rules: [{ id: 'peak', weekdays: [1], windows: [{ startMinute: 60, endMinute: 240 }], rates: { input: '1', output: '1', cacheRead: '0', cacheWrite: '0' } }] }] }] }, base, {})[0]
  assert.equal(modern.temporalRulesUnavailable, false)
  assert.equal(modern.temporalBuiltin, true)
  assert.equal(modern.temporalRuleCount, 1)
})

// ---------- row memoization ----------

test('the row comparator bails out for identical rows and re-renders on any change', () => {
  const empty = { sync: {}, mappings: [], overrides: [] }
  const view = pricingRowsOf({ usedModels: [flashRow()] }, empty, {})[0]
  const base = { view, busy: false, language: 'zh', openSection: null, searchText: null, searchOpen: false, searchOptions: null, temporalDraft: null, temporalPlan: view.temporalPlan }
  // A rebuilt row with identical content must still bail out.
  const clone = pricingRowsOf({ usedModels: [flashRow()] }, empty, {})[0]
  assert.notEqual(clone, view)
  assert.equal(pricingRowViewEqual(view, clone), true)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { view: clone })), true)
  assert.equal(pricingRowPropsEqual(base, base), true)
  // Every rendered property invalidates the bailout.
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { busy: true })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { language: 'en' })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { openSection: view.key + '|tiers' })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { searchText: 'gpt' })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { searchOpen: true })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { searchOptions: [{ value: 'gpt-5.5' }] })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { temporalDraft: { policyId: 'custom-peak', effectiveFromText: '', rules: [] } })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { temporalPlan: { policies: [] } })), false)
  // Price, band, mapping and peak-plan changes are all visible.
  const editedRate = pricingRowsOf({ usedModels: [flashRow()] }, { sync: {}, mappings: [], overrides: [{ providerId: 'deepseek', modelId: 'deepseek-v4-flash', input: '9', output: '0.66', cacheRead: '0.007', cacheWrite: '0' }] }, {})[0]
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { view: editedRate })), false)
  const editedTiers = pricingRowsOf({ usedModels: [flashRow()] }, { sync: {}, mappings: [], overrides: [{ providerId: 'deepseek', modelId: 'deepseek-v4-flash', input: '0.22', output: '0.66', cacheRead: '0.007', cacheWrite: '0', tiered: true, tiers: [{ type: 'context', size: 200000, input: '1', output: '2', cacheRead: '0.1', cacheWrite: '0' }] }] }, {})[0]
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { view: editedTiers })), false)
  const mapped = pricingRowsOf({ usedModels: [flashRow()] }, { sync: {}, mappings: [{ identityKey: PRICING_ROUTE_KEY, provider: 'deepseek', model: 'deepseek-v4-flash', catalogProviderId: 'openai', catalogModelId: 'gpt-5.5' }], overrides: [] }, {})[0]
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { view: mapped })), false)
  // The legacy peak-plan fallback is part of the row identity too.
  const legacy = pricingRowsOf({ usedModels: [flashRow({ temporalScheduleId: undefined, temporalBuiltin: undefined, temporalPolicyId: 'deepseek-v4-2026-08-pricing', temporalRoute: 'official' })] }, empty, {})[0]
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { view: legacy })), false)
  assert.equal(pricingRatesEqual(null, null), true)
  assert.equal(pricingRatesEqual({ input: '1' }, null), false)
  assert.equal(pricingTiersEqual([], []), true)
  assert.equal(pricingTiersEqual([{ size: 1 }], [{ size: 2 }]), false)
})

test('holiday drafts round-trip dates and ranges', () => {
  const plan = { policies: [{ policyId: 'p', timezone: 'UTC', effectiveFrom: 0, effectiveUntil: null, defaultPlan: null, holidays: ['2026-10-01', '2026-10-02'], rules: [{ id: 'peak', weekdays: [1], windows: [{ startMinute: 60, endMinute: 240 }], rates: { input: '1', output: '1', cacheRead: '0', cacheWrite: '0' } }] }] }
  const draft = pricingTemporalDraftOfPlan(plan)
  assert.equal(draft.holidaysEnabled, true)
  assert.equal(draft.holidaysText, '2026-10-01\n2026-10-02')
  assert.equal(pricingTemporalDraftValidationError(draft), '')
  assert.equal(jsonOf(pricingTemporalPlanFromDraft(draft).policies[0].holidays), jsonOf(['2026-10-01', '2026-10-02']))
  assert.equal(jsonOf(pricingHolidayDatesFromText('2026-10-01..2026-10-03\n2026-10-02\n2025-01-01')), jsonOf(['2025-01-01', '2026-10-01', '2026-10-02', '2026-10-03']))
  assert.equal(jsonOf(pricingHolidayDatesFromText('')), jsonOf([]))
  assert.equal(pricingHolidayDatesFromText('2026-02-30'), null)
  assert.equal(pricingHolidayDatesFromText('2026-10-05..2026-10-01'), null)
  assert.equal(pricingHolidayDatesFromText('2026-10-01..'), null)
  assert.equal(pricingHolidayDatesFromText('国庆'), null)
  const broken = pricingTemporalDraftClone(draft)
  broken.holidaysText = '国庆'
  assert.equal(pricingTemporalDraftValidationError(broken), 'temporal')
  assert.equal(pricingDraftValidationError({ mappings: [], overrides: [] }, { row: broken }), 'temporal')
  const disabled = pricingTemporalDraftClone(draft)
  disabled.holidaysEnabled = false
  disabled.holidaysText = '国庆'
  assert.equal(pricingTemporalDraftValidationError(disabled), '')
  assert.equal(jsonOf(pricingTemporalPlanFromDraft(disabled).policies[0].holidays), jsonOf([]))
  assert.equal(pricingTemporalDraftClone(draft).holidaysEnabled, true)
  assert.equal(pricingTemporalDraftDefault(null).holidaysEnabled, false)
  assert.equal(pricingTemporalDraftDefault(null).holidaysText, '')
  // The comparator sees holiday-only plan changes through the plan identity.
  const view = { key: 'k', model: 'm', status: 'priced', tiers: [], rates: null, basis: { providerId: '', modelId: 'm' } }
  assert.equal(pricingRowViewEqual(view, Object.assign({}, view)), true)
})

test('holiday text merges fetched dates and the plan carries its provenance', () => {
  assert.equal(pricingHolidayTextMerge('', ['2026-10-02', '2026-10-01']), '2026-10-01\n2026-10-02')
  assert.equal(pricingHolidayTextMerge('2026-10-02', ['2026-10-01', '2026-10-02']), '2026-10-01\n2026-10-02')
  assert.equal(pricingHolidayTextMerge('2026-05-01..2026-05-02', ['2026-05-01', '2026-01-01']), '2026-01-01\n2026-05-01\n2026-05-02')
  // A malformed existing list cannot poison the merge: the fetched dates survive.
  assert.equal(pricingHolidayTextMerge('国庆', ['2026-10-01']), '2026-10-01')
  assert.equal(pricingHolidayTextMerge('2026-10-01', []), '2026-10-01')
  assert.equal(pricingHolidayTextMerge('', []), '')
  const plan = { policies: [{ policyId: 'p', timezone: 'UTC', effectiveFrom: 0, effectiveUntil: null, defaultPlan: null, holidays: ['2026-10-01'], holidaysSource: 'https://www.gov.cn/zhengce/content_7047091.htm · 2026-09-28 04:00', rules: [{ id: 'peak', weekdays: [1], windows: [{ startMinute: 60, endMinute: 240 }], rates: { input: '1', output: '1', cacheRead: '0', cacheWrite: '0' } }] }] }
  const draft = pricingTemporalDraftOfPlan(plan)
  assert.equal(draft.holidaysSourceText, 'https://www.gov.cn/zhengce/content_7047091.htm · 2026-09-28 04:00')
  assert.equal(pricingTemporalPlanFromDraft(draft).policies[0].holidaysSource, 'https://www.gov.cn/zhengce/content_7047091.htm · 2026-09-28 04:00')
  const fetched = Object.assign(pricingTemporalDraftClone(draft), { holidaysEnabled: true, holidaysText: pricingHolidayTextMerge(draft.holidaysText, ['2026-10-02']), holidaysSourceText: 'holiday-cn · 2026-09-28 05:00' })
  assert.equal(pricingTemporalDraftValidationError(fetched), '')
  const wire = pricingTemporalPlanFromDraft(fetched)
  assert.equal(jsonOf(wire.policies[0].holidays), jsonOf(['2026-10-01', '2026-10-02']))
  assert.equal(wire.policies[0].holidaysSource, 'holiday-cn · 2026-09-28 05:00')
  // The row comparator notices the loader state of an open editor.
  const view = pricingRowsOf({ usedModels: [flashRow()] }, { sync: {}, mappings: [], overrides: [] }, {})[0]
  const base = { view, busy: false, language: 'zh', openSection: null, searchText: null, searchOpen: false, searchOptions: null, temporalDraft: null, temporalPlan: view.temporalPlan, holidayStatus: '', holidayLoading: false }
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base)), true)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { holidayLoading: true })), false)
  assert.equal(pricingRowPropsEqual(base, Object.assign({}, base, { holidayStatus: '已载入 33 天' })), false)
})

test('draws the trend as bars when the reader picks the bar view', () => {
  assert.ok(source.includes("const [chartType, setChartType] = React.useState(() => (storedUsageUiState().trendChart === 'bar' ? 'bar' : 'line'))"), 'the chart type starts from the remembered view')
  assert.ok(source.includes("chartType === 'bar'"), 'the bar branch must gate the marks')
  assert.ok(source.includes("? bars.map((bar, barIndex) => React.createElement('g', { key: 'bar-' + barIndex, className: 'uh-trend-bar-group'"), 'the bar branch must draw one group per row')
  assert.ok(source.includes('bar.segments.map((segment, segmentIndex) => React.createElement(\'rect\''), 'the group must hold the stacked segments')
  assert.ok(source.includes('@keyframes uh-trend-grow { from { transform: scaleY(0); }'), 'the bars must grow from the baseline')
  assert.ok(source.includes('.uh-trend-bar-group { transform-box: fill-box; transform-origin: 50% 100%;'), 'growth must pivot on the bar base')
  assert.ok(source.includes('@media (prefers-reduced-motion: reduce) { .uh-trend-bar-group { animation:none; } }'), 'growth must respect reduced motion')
  assert.ok(source.includes("chartType === 'bar' ? null : visible.map((key) => { const point = (geometry.points[key] || [])[hoverIndex]"), 'the hover dots belong to the line view')
  assert.ok(source.includes("chartReady ? React.createElement('div', { className: 'uh-trend-head-side' },"), 'the switch sits in the panel head')
  assert.ok(source.includes("React.createElement('div', { className: 'uh-range', role: 'group', 'aria-label': tr('图表类型', 'Chart type') },"), 'the switch reuses the range pill')
  assert.ok(source.includes("'aria-pressed': chartType === entry[0]"), 'the switch must expose its pressed state')
  assert.ok(source.includes('.uh-trend-bar { pointer-events:none; }'), 'the bar marks must not swallow the hover')
    assert.ok(source.includes("if (value.trendChart === 'bar' || value.trendChart === 'line') state.trendChart = value.trendChart"), 'the panel must restore the picked view')
  assert.ok(source.includes('persistUsageUiState({ trendChart: kind })'), 'picking a view must be remembered')
})

// The status poll fires every 15 seconds (2 while a scan runs) and the host hands
// back a fresh object even when nothing moved. Publishing that identity re-renders
// the whole dashboard, so the poll only publishes a payload that differs.
test('publishes a polled status only when the payload changed', () => {
  const statusStart = source.indexOf('        const refreshStatus = () => {')
  const statusEnd = source.indexOf('        const fast = timer.interval(', statusStart)
  assert.notEqual(statusStart, -1, 'refreshStatus must exist')
  assert.notEqual(statusEnd, -1, 'the poll timer must follow the status refresh')
  const poll = source.slice(statusStart, statusEnd)
  assert.ok(poll.includes('appliedSnapshot = Object.assign({}, appliedSnapshot, data)'), 'the freshness baseline still advances on every poll')
  const guard = poll.indexOf('if (statusSignature !== lastStatusSignature) {')
  const publish = poll.indexOf('setStatus(data)')
  assert.notEqual(guard, -1, 'an unchanged poll must be recognised')
  assert.ok(publish === -1 || publish > guard, 'the only rendered status is the changed one')
  const fullStart = source.indexOf('        const refreshStats = () => {')
  const full = source.slice(fullStart, statusStart)
  assert.ok(full.includes('lastStatusSignature = JSON.stringify(data)'), 'the full snapshot seeds the baseline')
})

// The version chip already jumps to the repository; this button is the explicit
// ask, and it sits beside the chip so it reads as part of the header, not a feature.
test('offers a GitHub star button beside the version chip', () => {
  const starStart = source.indexOf("      const starButton = React.createElement('button', {")
  assert.notEqual(starStart, -1, 'the star button must exist')
  const star = source.slice(starStart, source.indexOf('      const rangeLabel', starStart))
  assert.ok(star.includes("className: 'uh-gh'"), 'the star button uses its own chip style')
  assert.ok(star.includes("tr('在 GitHub 上给项目点个星', 'Star this plugin on GitHub')"), 'the call to action is named in both languages')
  assert.ok(star.includes("window.open(GITHUB_REPOSITORY_URL, '_blank', 'noopener,noreferrer')"), 'it opens the repository')
  assert.ok(star.includes("className: 'uh-gh-star'"), 'the star mark is its own element')
  assert.ok(star.includes("className: 'uh-gh-mark'"), 'the GitHub mark follows the star')
  assert.ok(star.includes("'GitHub'"), 'the button is labelled GitHub')
  assert.match(source, /versionBadge,\s+starButton,/, 'it sits right after the version chip')
  assert.ok(source.includes('.uh-gh-star { flex:none; fill:#f5c542; }'), 'the star is yellow')
})

// Exercise the actual effects with controllable promises. A source-string guard
// alone cannot prove that stale status, snapshot and query completions are ignored.
function refreshDeferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settleRefresh = async () => { for (let index = 0; index < 16; index += 1) await Promise.resolve() }
function refreshEffectSlice(start, end) {
  const marker = source.indexOf(start)
  const from = source.lastIndexOf('      React.useEffect(() => {', marker)
  const to = source.indexOf(end, marker)
  assert.ok(marker >= 0 && from >= 0 && to > marker, 'the real refresh effect boundaries must exist')
  return source.slice(from, to)
}
function refreshSnapshot(extra = {}) {
  return { instanceId: 'host-a', revision: 10, dataRevision: 4, metadataRevision: 2, scanRevision: 8, pricingRevision: 1, queryRevision: '4:1', capabilityId: 'cap-a', requestToken: 'token-a', scan: { done: true }, ...extra }
}
function mountRefreshEffect() {
  const pending = [], intervals = [], cleanups = [], retries = new Map()
  const draft = { providerAliases: [], mappings: [], overrides: [{ model: 'local-edit', input: '7' }] }
  const state = { stats: null, status: null, balance: null, statsError: '', pricingError: '', pricingDraft: draft, statusPublications: 0 }
  const request = (kind, args = []) => { const item = { kind, args, ...refreshDeferred() }; pending.push(item); return item.promise }
  const context = {
    createRequestGate, queryVersion, statusRefreshKind, retryDelayFor, pricingDraftAfterSync,
    React: { useCallback: (fn) => fn, useEffect: (fn) => { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup) } },
    lifecycle: createLifecycleGate(), statsGate: createRequestGate(), statusGate: createRequestGate(), balanceGate: createRequestGate(), queryGate: createRequestGate(), recordsGate: createRequestGate(), pricingGate: createRequestGate(),
    getStats: () => request('snapshot'), getStatus: () => request('status'), getBalance: (...args) => request('balance', args), getPricing: () => request('pricing'),
    setStats: (data) => { state.stats = data }, setStatus: (data) => { state.status = data; state.statusPublications += 1 },
    setBalance: (data) => { state.balance = data }, setStatsError: (value) => { state.statsError = value }, setLastStatsAt() {},
    setPricingLoading: (value) => { state.pricingLoading = value }, setPricingError: (update) => { state.pricingError = typeof update === 'function' ? update(state.pricingError) : update },
    setPricingDetails: (value) => { state.pricingDetails = value },
    setPricingDraft: (update) => { state.pricingDraft = typeof update === 'function' ? update(state.pricingDraft) : update },
    pricingOpenRef: { current: true }, pricingSaving: false, pricingSyncing: false, pricingSyncSaving: false,
    invalidatePricingSearches() {}, refreshPricingPanelRef: { current() {} },
    refreshVersionRef: { current() {} }, refreshRef: { current() {} }, refreshStatsRef: { current() {} },
    requestTokenRef: { current: '' }, pricingModelSearchTimerRef: { current: {} }, pricingModelSearchSeqRef: { current: {} }, pricingSearchEpochRef: { current: 0 },
    timer: { interval: (callback, ms) => { const item = { callback, ms, cancelled: false }; intervals.push(item); return () => { item.cancelled = true } } },
    setTimeout: (callback, ms) => { const id = retries.size + 1; retries.set(id, { callback, ms }); return id },
    clearTimeout: (id) => retries.delete(id),
  }
  const pricingStart = source.indexOf('      const refreshOpenPricing = React.useCallback(')
  const pricingEnd = source.indexOf('      const setLanguage =', pricingStart)
  assert.ok(pricingStart >= 0 && pricingEnd > pricingStart)
  vm.runInNewContext(source.slice(pricingStart, pricingEnd) + '\n' +
    refreshEffectSlice('        let scanDone = false', '      // The snapshot carries exactly one timezone calendar per request'), context)
  return { state, pending, context, retries, draft, requests: (kind) => pending.filter((item) => item.kind === kind),
    tick: (ms) => intervals.filter((item) => item.ms === ms && !item.cancelled).forEach((item) => item.callback()),
    unmount: () => cleanups.forEach((cleanup) => cleanup()) }
}
test('real refresh effects discard an older snapshot and retain the current capability', async () => {
  const h = mountRefreshEffect()
  h.context.refreshRef.current()
  h.requests('snapshot')[1].resolve(refreshSnapshot({ instanceId: 'host-b', requestToken: 'token-b', capabilityId: 'cap-b' }))
  await settleRefresh()
  h.requests('snapshot')[0].resolve(refreshSnapshot())
  await settleRefresh()
  assert.equal(h.state.stats.instanceId, 'host-b')
  assert.equal(h.context.requestTokenRef.current, 'token-b')
  assert.equal(h.requests('balance').length, 1)
  assert.equal(h.requests('balance')[0].args[1], 'token-b')
})
test('real status polling ignores an older status after requesting a new snapshot', async () => {
  const h = mountRefreshEffect()
  h.requests('snapshot')[0].resolve(refreshSnapshot())
  await settleRefresh()
  h.tick(15000)
  h.tick(15000)
  h.requests('status')[1].resolve(refreshSnapshot({ instanceId: 'host-b', capabilityId: 'cap-b', requestToken: undefined }))
  await settleRefresh()
  assert.equal(h.requests('snapshot').length, 2)
  h.requests('status')[0].resolve(refreshSnapshot({ dataRevision: 99, queryRevision: '99:1' }))
  h.requests('snapshot')[1].resolve(refreshSnapshot({ instanceId: 'host-b', requestToken: 'token-b', capabilityId: 'cap-b' }))
  await settleRefresh()
  assert.equal(h.state.status.instanceId, 'host-b')
  assert.equal(h.state.status.dataRevision, 4)
  assert.equal(h.context.requestTokenRef.current, 'token-b')
})
test('real query-only status updates avoid snapshots and idle duplicate publications', async () => {
  const h = mountRefreshEffect()
  h.requests('snapshot')[0].resolve(refreshSnapshot())
  await settleRefresh()
  const status = refreshSnapshot({ revision: 11, dataRevision: 5, queryRevision: '5:1' })
  h.tick(15000)
  h.requests('status')[0].resolve(status)
  await settleRefresh()
  const publications = h.state.statusPublications
  h.tick(15000)
  h.requests('status')[1].resolve({ ...status })
  await settleRefresh()
  assert.equal(h.requests('snapshot').length, 1)
  assert.equal(h.state.status.queryRevision, '5:1')
  assert.equal(h.state.statusPublications, publications)
})
test('pricing status refresh preserves the open local price draft', async () => {
  const h = mountRefreshEffect()
  h.requests('snapshot')[0].resolve(refreshSnapshot())
  await settleRefresh()
  h.tick(15000)
  h.requests('status')[0].resolve(refreshSnapshot({ revision: 11, pricingRevision: 2, queryRevision: '4:2' }))
  await settleRefresh()
  assert.equal(h.requests('pricing').length, 1)
  assert.equal(h.requests('snapshot').length, 2)
  h.requests('pricing')[0].resolve({ config: { overrides: [{ model: 'server-price', input: '1' }] }, usedModels: [] })
  h.requests('snapshot')[1].resolve(refreshSnapshot({ revision: 11, pricingRevision: 2, queryRevision: '4:2' }))
  await settleRefresh()
  assert.equal(h.state.pricingDraft.overrides[0].model, 'local-edit')
  assert.equal(h.state.pricingDraft.overrides[0].input, '7')
  assert.equal(h.state.pricingLoading, false)
})
async function pricingStatusRefreshResult(outcome, initialError, pendingError) {
  const h = mountRefreshEffect()
  h.requests('snapshot')[0].resolve(refreshSnapshot())
  await settleRefresh()
  h.state.pricingError = initialError
  h.tick(15000)
  const changed = refreshSnapshot({ revision: 11, pricingRevision: 2, queryRevision: '4:2' })
  h.requests('status')[0].resolve(changed)
  await settleRefresh()
  assert.equal(h.requests('pricing').length, 1)
  if (pendingError !== undefined) h.state.pricingError = pendingError
  if (outcome === 'failure') h.requests('pricing')[0].reject(new Error('pricing read failed'))
  else h.requests('pricing')[0].resolve(outcome === 'invalid' ? null : { config: { overrides: [{ model: 'server-price', input: '1' }] } })
  h.requests('snapshot')[1].resolve(changed)
  await settleRefresh()
  return h
}
for (const outcome of ['success', 'failure', 'invalid']) {
  for (const error of ['persistence', 'save', 'sync', 'stale']) {
    test('pricing status refresh ' + outcome + ' preserves ' + error + ' write errors', async () => {
      const h = await pricingStatusRefreshResult(outcome, error)
      assert.equal(h.state.pricingError, error)
      assert.equal(h.state.pricingDraft.overrides[0].model, 'local-edit')
      assert.equal(h.state.pricingDraft.overrides[0].input, '7')
      assert.equal(h.state.pricingLoading, false)
      assert.equal(h.context.pricingOpenRef.current, true)
    })
  }
  for (const error of ['', 'load']) {
    test('pricing status refresh ' + outcome + ' owns only load errors from ' + (error || 'empty'), async () => {
      const h = await pricingStatusRefreshResult(outcome, error)
      assert.equal(h.state.pricingError, outcome === 'success' ? '' : 'load')
      assert.equal(h.state.pricingLoading, false)
    })
  }
}
test('pricing status refresh preserves a write error published while its GET is pending', async () => {
  const h = await pricingStatusRefreshResult('success', 'load', 'persistence')
  assert.equal(h.state.pricingError, 'persistence')
})

test('snapshot and balance failures stay isolated and unmount cancels publications', async () => {
  const h = mountRefreshEffect()
  h.requests('snapshot')[0].resolve(refreshSnapshot())
  await settleRefresh()
  h.requests('balance')[0].reject(new Error('balance transport'))
  await settleRefresh()
  assert.equal(h.state.balance.status, 'error')
  assert.equal(h.state.statsError, '')
  assert.equal(h.state.stats.queryRevision, '4:1')
  h.tick(15000)
  h.unmount()
  h.requests('status')[0].reject(new Error('late status'))
  await settleRefresh()
  assert.equal(h.state.statsError, '')
  assert.equal(h.retries.size, 0)
})
function mountQueryEffect() {
  const pending = [], state = { result: null, key: '', error: '', loading: false, refreshes: 0 }
  let cleanup
  const context = { queryGate: createRequestGate(), queryVersion,
    React: { useEffect: (fn) => { cleanup = fn() } },
    getUsageQuery: (scope) => { const item = { scope, ...refreshDeferred() }; pending.push(item); return item.promise },
    refreshStatsRef: { current: () => { state.refreshes += 1 } },
    setQueryResult: (value) => { state.result = value }, setQueryResultKey: (value) => { state.key = value },
    setQueryError: (value) => { state.error = value }, setQueryLoading: (value) => { state.loading = value },
  }
  const effect = refreshEffectSlice('        if (queryScope === null || queryKey', '      const openAuditForScope =')
  return { pending, state, mount: (key, version) => {
    if (cleanup) cleanup()
    Object.assign(context, { queryScope: { key }, queryKey: key, liveQueryVersion: version })
    vm.runInNewContext(effect, context)
  }, unmount: () => { if (cleanup) cleanup() } }
}
test('real query effect heals a version transition and ignores the previous scope completion', async () => {
  const h = mountQueryEffect()
  h.mount('scope-a', 'host-a:4:1')
  h.pending[0].resolve(refreshSnapshot({ dataRevision: 5, queryRevision: '5:1' }))
  await settleRefresh()
  assert.equal(h.state.refreshes, 1)
  assert.equal(h.pending.length, 2)
  h.mount('scope-b', 'host-b:4:1')
  h.pending[2].resolve(refreshSnapshot({ instanceId: 'host-b' }))
  await settleRefresh()
  h.pending[1].resolve(refreshSnapshot({ dataRevision: 5, queryRevision: '5:1' }))
  await settleRefresh()
  assert.equal(h.state.key, 'scope-b')
  assert.equal(h.state.result.instanceId, 'host-b')
  assert.equal(h.state.error, '')
  assert.equal(h.state.loading, false)
})
test('real query effect bounds moving-revision recovery and ignores failures after unmount', async () => {
  const h = mountQueryEffect()
  h.mount('scope-a', 'host-a:4:1')
  for (let index = 0; index < 3; index += 1) {
    h.pending[index].resolve(refreshSnapshot({ dataRevision: 5 + index, queryRevision: (5 + index) + ':1' }))
    await settleRefresh()
  }
  assert.equal(h.pending.length, 3)
  assert.equal(h.state.refreshes, 1)
  assert.equal(h.state.error, 'stale')
  assert.equal(h.state.loading, false)
  h.mount('scope-b', 'host-b:4:1')
  h.unmount()
  h.pending[3].reject(new Error('old query'))
  await settleRefresh()
  assert.equal(h.state.error, '')
})
