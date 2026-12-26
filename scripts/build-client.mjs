import { readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { minify } from 'terser'
import { assertSafeSvg } from './svg-guard.mjs'
import { collectClientStrings, verifyDictionary } from './locale-keys.mjs'

const sourceUrl = new URL('../src/client.js', import.meta.url)
const outputUrl = new URL('../lib/client.js', import.meta.url)
const iconsUrl = new URL('../assets/model-icons/', import.meta.url)
const ICON_PLACEHOLDER = '/* __MODEL_ICON_DATA__ */ null'
// The client compares this against the host's `pluginVersion`: DSH imports the
// plugin only at startup, so a page served by a newer package than the running
// host has to be able to say so.
const VERSION_PLACEHOLDER = '/* __PLUGIN_VERSION__ */ "0.0.0"'
// The six non-Chinese locales DSH ships live beside the source as keyed dictionaries
// (keys are the English source strings) and are inlined here, so the runtime bundle
// carries them and the package ships no extra files.
const localesUrl = new URL('../src/locales/', import.meta.url)
const LOCALE_PLACEHOLDER = '/* __LOCALE_MESSAGES__ */ {}'
const LOCALE_IDS = ['ja', 'es', 'fr', 'de', 'ru', 'pt']

/**
 * Build the icon table the client bundle carries: resolution metadata and a host
 * URL per brand, never the artwork itself. Every file is still validated here, so
 * an unsafe or oversized SVG fails the build rather than reaching the runtime.
 */
async function buildIconTable(pluginVersion) {
  let manifestRaw
  try {
    manifestRaw = await readFile(new URL('manifest.json', iconsUrl), 'utf8')
  } catch (error) {
    throw new Error('assets/model-icons/manifest.json is required to embed model icons: ' + error.message)
  }
  const manifest = JSON.parse(manifestRaw)
  if (manifest === null || typeof manifest !== 'object' || !Array.isArray(manifest.icons) || manifest.icons.length === 0) throw new Error('model icon manifest must list at least one icon')
  // Provenance is a release requirement: a pinned upstream revision, the
  // licence text that ships with the package, and per-file attribution.
  const upstream = manifest.upstream
  if (upstream === null || typeof upstream !== 'object') throw new Error('model icon manifest must declare its upstream provenance')
  if (typeof upstream.revision !== 'string' || !/^[0-9a-f]{40}$/.test(upstream.revision)) throw new Error('model icon manifest must pin a full upstream commit revision')
  if (typeof upstream.license !== 'string' || upstream.license === '' || typeof upstream.copyright !== 'string' || upstream.copyright === '') throw new Error('model icon manifest must record the upstream licence and copyright')
  if (typeof upstream.licenseFile !== 'string' || upstream.licenseFile === '') throw new Error('model icon manifest must reference the bundled licence file')
  try {
    const licenceText = await readFile(new URL(upstream.licenseFile, iconsUrl), 'utf8')
    if (!licenceText.includes(upstream.revision)) throw new Error('the bundled licence file must reference the pinned revision')
  } catch (error) {
    throw new Error('model icon licence file is unusable: ' + error.message)
  }
  const present = new Set((await readdir(fileURLToPath(iconsUrl))).filter((name) => name.toLowerCase().endsWith('.svg')))
  const icons = []
  const seen = new Set()
  for (const entry of manifest.icons) {
    if (entry === null || typeof entry !== 'object' || typeof entry.key !== 'string' || entry.key === '' || typeof entry.file !== 'string' || entry.file === '') throw new Error('model icon manifest entries need a key and a file')
    if (seen.has(entry.key)) throw new Error('duplicate model icon key: ' + entry.key)
    seen.add(entry.key)
    if (entry.vendorLabel !== undefined && (typeof entry.vendorLabel !== 'string' || entry.vendorLabel.trim() === '')) throw new Error('empty model vendor label for icon: ' + entry.key)
    if (entry.vendorKey !== undefined && (typeof entry.vendorKey !== 'string' || entry.vendorKey === '' || entry.vendorKey === entry.key || entry.vendorLabel !== undefined)) throw new Error('invalid canonical model vendor for icon: ' + entry.key)
    if (typeof entry.upstreamPath !== 'string' || entry.upstreamPath === '' || typeof entry.modified !== 'boolean') throw new Error('model icon ' + entry.key + ' must record its upstream path and modification state')
    if (!present.has(entry.file)) throw new Error('model icon file is missing: ' + entry.file)
    present.delete(entry.file)
    const svg = assertSafeSvg(entry.file, await readFile(new URL(entry.file, iconsUrl), 'utf8'))
    const compact = svg.replace(/>\s+</g, '><').trim()
    icons.push({
      key: entry.key,
      label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : entry.key,
      ...(entry.vendorLabel === undefined ? {} : { vendorLabel: entry.vendorLabel }),
      ...(entry.vendorKey === undefined ? {} : { vendorKey: entry.vendorKey }),
      providers: Array.isArray(entry.providers) ? entry.providers.map((value) => String(value).toLowerCase()) : [],
      prefixes: Array.isArray(entry.prefixes) ? entry.prefixes.map((value) => String(value).toLowerCase()) : [],
      exact: Array.isArray(entry.exact) ? entry.exact.map((value) => String(value).toLowerCase()) : [],
      // Served by the host on demand (lib/icons.js); ?v busts the browser cache on upgrade.
      href: '/api/all-usage/icon?key=' + encodeURIComponent(entry.key) + '&v=' + encodeURIComponent(pluginVersion),
    })
  }
  if (present.size > 0) throw new Error('model icon files are not referenced by the manifest: ' + Array.from(present).sort().join(', '))
  const byKey = new Map(icons.map((icon) => [icon.key, icon]))
  for (const { key, vendorKey } of icons) {
    if (vendorKey !== undefined && (!byKey.has(vendorKey) || byKey.get(vendorKey).vendorKey !== undefined)) throw new Error(key + ' must refer directly to a canonical model vendor icon: ' + vendorKey)
  }
  return icons
}

async function buildLocaleTable(source) {
  const { entries, dynamic } = collectClientStrings(source)
  if (dynamic.length > 0) {
    const where = dynamic.map((call) => 'line ' + call.line + ' (' + call.call + ')').join(', ')
    throw new Error('src/client.js has ui strings that are not literals, so no dictionary can cover them: ' + where)
  }
  const table = {}
  for (const id of LOCALE_IDS) {
    let raw
    try {
      raw = await readFile(new URL(id + '.json', localesUrl), 'utf8')
    } catch (error) {
      throw new Error('src/locales/' + id + '.json is required: ' + error.message)
    }
    const dictionary = JSON.parse(raw)
    if (dictionary === null || typeof dictionary !== 'object' || Array.isArray(dictionary)) throw new Error('src/locales/' + id + '.json must be an object keyed by the English source string')
    const report = verifyDictionary(id, dictionary, entries)
    const problems = [
      report.missing.length > 0 ? 'missing ' + report.missing.length + ': ' + report.missing.slice(0, 5).map((key) => JSON.stringify(key)).join(', ') : '',
      report.extra.length > 0 ? 'unused ' + report.extra.length + ': ' + report.extra.slice(0, 5).map((key) => JSON.stringify(key)).join(', ') : '',
      report.empty.length > 0 ? 'empty ' + report.empty.length + ': ' + report.empty.slice(0, 5).map((key) => JSON.stringify(key)).join(', ') : '',
      report.placeholders.length > 0 ? 'placeholder mismatch ' + report.placeholders.length + ': ' + report.placeholders.slice(0, 5).map((key) => JSON.stringify(key)).join(', ') : '',
    ].filter(Boolean)
    if (problems.length > 0) throw new Error('src/locales/' + id + '.json does not cover the panel strings: ' + problems.join('; '))
    table[id] = dictionary
  }
  return table
}

const rawSource = await readFile(sourceUrl, 'utf8')
if (!rawSource.includes(ICON_PLACEHOLDER)) throw new Error('src/client.js must contain the model icon placeholder: ' + ICON_PLACEHOLDER)
if (!rawSource.includes(VERSION_PLACEHOLDER)) throw new Error('src/client.js must contain the plugin version placeholder: ' + VERSION_PLACEHOLDER)
if (!rawSource.includes(LOCALE_PLACEHOLDER)) throw new Error('src/client.js must contain the locale placeholder: ' + LOCALE_PLACEHOLDER)
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
if (typeof packageJson.version !== 'string' || packageJson.version === '') throw new Error('package.json must declare a version')
const iconTable = await buildIconTable(packageJson.version)
const localeTable = await buildLocaleTable(rawSource)
const source = rawSource.replace(ICON_PLACEHOLDER, JSON.stringify(iconTable)).replace(VERSION_PLACEHOLDER, JSON.stringify(packageJson.version)).replace(LOCALE_PLACEHOLDER, JSON.stringify(localeTable))
const result = await minify(source, {
  ecma: 2022,
  compress: { passes: 2 },
  mangle: true,
  format: { comments: false },
})
if (typeof result.code !== 'string' || result.code === '') throw new Error('Terser did not emit a client bundle')
await writeFile(outputUrl, result.code + '\n', 'utf8')
const sourceBytes = Buffer.byteLength(rawSource)
const outputBytes = Buffer.byteLength(result.code + '\n')
console.error('client ' + sourceBytes + ' B -> ' + outputBytes + ' B (' + Math.round(outputBytes / sourceBytes * 1000) / 10 + '%), ' + iconTable.length + ' model icons served on demand')
