import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
function between(from, to) {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  assert.ok(start >= 0 && end > start, from)
  return source.slice(start, end)
}
const context = { pricingRateText: (value) => value == null ? '' : String(value) }
vm.runInNewContext(between('    function validPricingRateDraft(', '    function pricingTierDraftValid(') + '\n' + between('    function pricingTimeTextToMinute(', '    function pricingDraftPayloadTooLarge(') + '\nglobalThis.codec = { pricingTemporalShift, pricingTemporalDraftOfPlan, pricingTemporalDraftClone, pricingTemporalDraftDefault, pricingTemporalDraftSetDate, pricingTemporalDraftInstant, pricingTemporalDraftReproject, pricingTemporalDraftRates, pricingTemporalDraftWindows, pricingTemporalDraftToggleWeekday, pricingTemporalDraftValidationError, pricingTemporalPlanFromDraft }', context)
const codec = context.codec
const plain = (value) => JSON.parse(JSON.stringify(value))
const languages = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const shift = (language) => language === 'zh' ? 480 : 0
const rates = { input: '1.23', output: '4.56', cacheRead: '0.123', cacheWrite: '0.456' }
function planAt(instant) {
  const until = Date.UTC(2030, 0, 1)
  const policy = {
    policyId: 'first', timezone: 'UTC', effectiveFrom: instant, effectiveUntil: until,
    sourceUrl: 'https://fixture.test/pricing', defaultPlan: { id: 'off-peak', rates: { ...rates } },
    holidays: ['2026-10-01', '2026-10-02'], holidaysSource: 'frozen fixture',
    rules: [{ id: 'sunday-source', weekdays: [0], windows: [{ startMinute: 900, endMinute: 1100 }], rates: { ...rates } }],
  }
  return { policies: [policy, { ...plain(policy), policyId: 'second', effectiveFrom: until, effectiveUntil: null }] }
}
const midnight = Date.UTC(2026, 7, 17)
const beijingMidnight = Date.UTC(2026, 7, 16, 16)
const instants = [0, midnight - 1, midnight, midnight + 1, beijingMidnight - 1, beijingMidnight, beijingMidnight + 1,
  Date.UTC(2024, 1, 29, 8, 1, 2, 123), Date.UTC(2024, 1, 29, 23, 59, 59, 999), Date.UTC(2025, 11, 31, 23, 59, 59, 999),
  Date.UTC(2026, 0, 1, 0, 0, 0, 1), Date.UTC(2026, 3, 30, 23, 59, 59, 123), Date.UTC(2026, 4, 1, 0, 0, 0, 999)]
for (const from of languages) for (const to of languages) {
  test('policy instant and full archive survive rates-only ' + from + ' -> ' + to, () => {
    for (const instant of instants) {
      const input = planAt(instant)
      let draft = codec.pricingTemporalDraftOfPlan(input, shift(from))
      draft = codec.pricingTemporalDraftClone(draft)
      draft = codec.pricingTemporalDraftRates(draft, 0, { ...draft.rules[0].rates, input: '7.89' })
      draft = codec.pricingTemporalDraftReproject(draft, shift(to))
      assert.equal(codec.pricingTemporalDraftValidationError(draft), '', String(instant))
      const expected = plain(input)
      expected.policies[0].rules[0].rates.input = '7.89'
      assert.deepEqual(plain(codec.pricingTemporalPlanFromDraft(draft, shift(to))), expected, String(instant))
      assert.equal(draft.dateMeta.originalInstant, instant)
      assert.equal(draft.dateMeta.edited, false)
      assert.deepEqual(input, planAt(instant), 'helpers never mutate the source snapshot')
    }
  })
  test('explicit date uses input coordinate across ' + from + ' -> ' + to, () => {
    let draft = codec.pricingTemporalDraftOfPlan(planAt(Date.UTC(2026, 0, 1, 8, 0, 0, 123)), shift(from))
    const text = draft.effectiveFromText
    draft = codec.pricingTemporalDraftSetDate(draft, '2026-01-02', shift(from))
    draft = codec.pricingTemporalDraftSetDate(draft, text, shift(from))
    draft = codec.pricingTemporalDraftReproject(draft, shift(to))
    const expected = Date.UTC(2026, 0, 1) - shift(from) * 60000
    assert.equal(draft.dateMeta.edited, true)
    assert.equal(draft.dateMeta.inputShift, shift(from))
    assert.equal(codec.pricingTemporalPlanFromDraft(draft, shift(to)).policies[0].effectiveFrom, expected)
    const cleared = codec.pricingTemporalDraftReproject(codec.pricingTemporalDraftSetDate(draft, '', shift(to)), shift(from))
    assert.equal(codec.pricingTemporalPlanFromDraft(cleared).policies[0].effectiveFrom, 0)
    const fresh = codec.pricingTemporalDraftSetDate(codec.pricingTemporalDraftDefault(rates, shift(from)), '2024-02-29', shift(from))
    assert.equal(codec.pricingTemporalPlanFromDraft(codec.pricingTemporalDraftReproject(fresh, shift(to))).policies[0].effectiveFrom, Date.UTC(2024, 1, 29) - shift(from) * 60000)
  })
}
test('incomplete date and windows retain text, masks and their input coordinates', () => {
  const original = planAt(midnight + 123)
  const invalidDate = codec.pricingTemporalDraftSetDate(codec.pricingTemporalDraftOfPlan(original, 480), '2026-0', 480)
  const movedDate = codec.pricingTemporalDraftReproject(invalidDate, 0)
  assert.equal(movedDate.effectiveFromText, '2026-0')
  assert.equal(movedDate.dateDisplayShift, 480)
  assert.equal(movedDate.dateMeta.inputShift, 480)
  assert.equal(movedDate.dateMeta.editedInstant, null)
  assert.equal(codec.pricingTemporalDraftValidationError(movedDate), 'temporal')
  assert.equal(codec.pricingTemporalPlanFromDraft(movedDate), null)
  const valid = codec.pricingTemporalDraftOfPlan(original, 480)
  const invalidTime = codec.pricingTemporalDraftWindows(valid, 0, [{ start: '2:', end: '24:00' }])
  const movedTime = codec.pricingTemporalDraftReproject(invalidTime, 0)
  assert.equal(movedTime.rules[0].windows[0].start, '2:')
  assert.equal(movedTime.displayShift, 480)
  assert.equal(movedTime.dateDisplayShift, 0)
  assert.equal(movedTime.dateMeta.originalInstant, midnight + 123)
  assert.equal(codec.pricingTemporalDraftValidationError(movedTime), 'temporal')
})
test('mapped Sunday midnight fragments patch one source rule without changing its identity', () => {
  const original = planAt(midnight + 123)
  const draft = codec.pricingTemporalDraftOfPlan(original, 480)
  assert.equal(draft.rules.length, 2)
  assert.deepEqual(plain(draft.rules.map((rule) => rule.weekdays)), [[0], [1]])
  assert.deepEqual(plain(draft.rules.map((rule) => rule.sourceRuleIndex)), [0, 0])
  const edited = codec.pricingTemporalDraftRates(draft, 1, { ...draft.rules[1].rates, cacheRead: '0.99' })
  assert.equal(edited.rules[0].rates.cacheRead, '0.99')
  const expected = plain(original)
  expected.policies[0].rules[0].rates.cacheRead = '0.99'
  assert.deepEqual(plain(codec.pricingTemporalPlanFromDraft(edited)), expected)
  const geometry = codec.pricingTemporalDraftWindows(draft, 1, [{ start: '00:00', end: '03:00' }])
  const changed = codec.pricingTemporalPlanFromDraft(geometry)
  assert.equal(changed.policies[0].rules[0].id, 'sunday-source')
  assert.deepEqual(plain(changed.policies[0].rules[0].windows), [{ startMinute: 900, endMinute: 1140 }])
  assert.equal(changed.policies[0].effectiveFrom, original.policies[0].effectiveFrom)
})
test('a split-source geometry that needs different weekday windows is blocked without a downgraded plan', () => {
  const input = planAt(midnight)
  input.policies[0].rules[0].weekdays = [0, 2]
  const draft = codec.pricingTemporalDraftOfPlan(input, 480)
  const changed = codec.pricingTemporalDraftToggleWeekday(draft, 1, 1)
  assert.equal(codec.pricingTemporalDraftValidationError(changed), 'temporal-shape')
  assert.equal(codec.pricingTemporalPlanFromDraft(changed), null)
  assert.equal(changed.originalPlan.policies.length, 2)
  assert.deepEqual(plain(changed.originalPlan), input)
})
test('the original snapshot preserves unknown policy/rule/tier fields outside the edited rate', () => {
  const input = planAt(midnight + 999)
  input.policies[0].rules[0].tier = { name: 'keep-rule-tier', size: 200000 }
  input.policies[0].defaultPlan.tiers = [{ size: 200000, ...rates }]
  input.extra = { keep: true }
  const draft = codec.pricingTemporalDraftRates(codec.pricingTemporalDraftOfPlan(input, 480), 0, { ...rates, input: '2' })
  const expected = plain(input)
  expected.policies[0].rules[0].rates.input = '2'
  assert.deepEqual(plain(codec.pricingTemporalPlanFromDraft(draft, 0)), expected)
})
