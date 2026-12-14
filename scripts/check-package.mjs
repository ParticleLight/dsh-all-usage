import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const dshCompatibility = packageJson.dsh && packageJson.dsh.compatibility
if (!packageJson.engines || packageJson.engines.node !== '>=22 <25') throw new Error('package.json must declare Node.js engines >=22 <25')
// DSH admission is intentionally unrestricted: omit engines.dsh and DSH peer requirements so the host applies its default admission instead of rejecting a usable runtime by version range. Keep the verified list as test evidence only, not as an installation constraint. Strict smoke still covers only rc.2.
if (Object.hasOwn(packageJson.engines, 'dsh')) throw new Error('package.json must not declare engines.dsh')
const dshPeers = Object.keys(packageJson.peerDependencies ?? {}).filter((name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
if (dshPeers.length > 0) throw new Error('package.json must not declare DSH peer compatibility requirements: ' + dshPeers.join(', '))
const REQUIRED_VERIFIED = ['0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.2', '0.2.2-rc.1', '0.2.2-alpha.3', '0.2.1-rc.2', '0.2.1-rc.1', '0.2.1-alpha.2', '0.2.0-rc.2', '0.1.7-rc.2', '0.1.5-rc.2', '0.1.5-rc.1', '0.1.1-rc.2', '0.1.1-rc.1']
if (!dshCompatibility || Object.hasOwn(dshCompatibility, 'runtime') || !Array.isArray(dshCompatibility.verified)) throw new Error('package.json must keep verified DSH test records without a runtime constraint')
const missingVerified = REQUIRED_VERIFIED.filter((version) => !dshCompatibility.verified.includes(version))
if (missingVerified.length > 0) throw new Error('package.json must list these verified DSH runtimes: ' + missingVerified.join(', '))
// A version may only be called verified when it is actually smoke-tested, so
// every verified runtime must appear in the CI matrix and carry a smoke profile.
const workflow = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')
const smokeTest = readFileSync(join(root, 'test', 'dsh-runtime.test.js'), 'utf8')
for (const version of dshCompatibility.verified) {
  if (!workflow.includes("'" + version + "'")) throw new Error('the CI smoke matrix does not cover the verified runtime ' + version)
  if (!smokeTest.includes("'" + version + "':")) throw new Error('test/dsh-runtime.test.js has no profile for the verified runtime ' + version)
}
// Keep documented test records aligned with package.json; they are evidence, not admission constraints.
for (const [path, language] of [['README.md', 'Chinese'], ['README.en.md', 'English'], ['README.ja.md', 'Japanese'], ['README.es.md', 'Spanish'], ['README.fr.md', 'French'], ['README.de.md', 'German'], ['README.ru.md', 'Russian'], ['README.pt.md', 'Portuguese']]) {
  const readme = readFileSync(join(root, path), 'utf8')
  if (!readme.includes('engines.dsh')) throw new Error(`${path} (${language}) must explain that engines.dsh is intentionally omitted`)
  if (readme.includes('DSH runtime `')) throw new Error(`${path} (${language}) must not document a declared DSH runtime constraint`)
  const undocumented = dshCompatibility.verified.filter((version) => !readme.includes(version))
  if (undocumented.length > 0) throw new Error(`${path} (${language}) does not mention the verified DSH runtime(s): ${undocumented.join(', ')}`)
}
const packPath = process.argv[2]
const raw = packPath === undefined
  ? execFileSync(process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm', process.platform === 'win32' ? ['/d', '/s', '/c', 'npm.cmd pack --dry-run --json'] : ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' })
  : readFileSync(packPath, 'utf8')
const results = JSON.parse(raw)
if (!Array.isArray(results) || results.length !== 1 || results[0] === null || typeof results[0] !== 'object') throw new Error('npm pack must return exactly one package record')
const metadata = results[0]
// Icon files come from the manifest rather than a hand-written list: adding a
// brand used to require editing this array too, and forgetting it failed the
// gate (v1.2.0 added 24 in one go).
const iconManifest = JSON.parse(readFileSync(join(root, 'assets', 'model-icons', 'manifest.json'), 'utf8'))
const iconFiles = [
  'assets/model-icons/LICENSE.upstream-lobe-icons.txt',
  'assets/model-icons/manifest.json',
  ...iconManifest.icons.map((icon) => 'assets/model-icons/' + String(icon.file)),
]
const expected = [
  'CHANGELOG.md',
  'LICENSE',
  'README.md',
  'README.en.md',
  'README.ja.md',
  'README.es.md',
  'README.fr.md',
  'README.de.md',
  'README.ru.md',
  'README.pt.md',
  ...iconFiles,
  'assets/cover-zh.png',
  'assets/cover-en.png',
  'assets/screenshots/zh/01-overview.png',
  'assets/screenshots/zh/02-trend.png',
  'assets/screenshots/zh/02-trend-bars.png',
  'assets/screenshots/zh/03-heatmap.png',
  'assets/screenshots/zh/04-model-stats.png',
  'assets/screenshots/zh/05-request-logs.png',
  'assets/screenshots/zh/06-cost-settings.png',
  'assets/screenshots/zh/07-maintenance.png',
  'assets/screenshots/en/01-overview.png',
  'assets/screenshots/en/02-trend.png',
  'assets/screenshots/en/02-trend-bars.png',
  'assets/screenshots/en/03-heatmap.png',
  'assets/screenshots/en/04-model-stats.png',
  'assets/screenshots/en/05-request-logs.png',
  'assets/screenshots/en/06-cost-settings.png',
  'assets/screenshots/en/07-maintenance.png',
  'assets/readme-architecture-en.svg',
  'assets/readme-architecture-zh.svg',
  'assets/readme-sync-en.svg',
  'assets/readme-sync-zh.svg',
  'cordis.patch.yml',
  'lib/aggregation.js',
  'lib/archive.js',
  'lib/records-cache.js',
  'lib/balance.js',
  'lib/exchange-rate.js',
  'lib/client.js',
  'lib/http.js',
  'lib/index.js',
  'lib/icons.js',
  'lib/ledger.js',
  'lib/plugin.js',
  'lib/pricing-runtime.js',
  'lib/pricing.js',
  'lib/session-sync.js',
  'lib/usage-core.js',
  'lib/version-check.js',
  'package.json',
  'screenshots.json',
  'fixtures/usage-events.json',
  'scripts/replay-fixture.mjs',
  'scripts/archive-ledger.mjs',
]
const expectedSet = new Set(expected)
const actual = metadata.files.map((entry) => String(entry.path).replaceAll('\\\\', '/')).sort()
if (new Set(actual).size !== actual.length) throw new Error('npm pack returned duplicate file paths')
const missing = expected.filter((path) => !actual.includes(path))
const unexpected = actual.filter((path) => !expectedSet.has(path))
const physicalMissing = expected.filter((path) => !existsSync(join(root, ...path.split('/'))))
if (metadata.id !== packageJson.name + '@' + packageJson.version) throw new Error('package id does not match package.json version: ' + metadata.id)
if (metadata.filename !== packageJson.name + '-' + packageJson.version + '.tgz') throw new Error('package filename does not match package.json version: ' + metadata.filename)
if (missing.length > 0 || unexpected.length > 0 || physicalMissing.length > 0) {
  throw new Error(JSON.stringify({ missing, unexpected, physicalMissing, actual }))
}
const rootLeaks = actual.filter((path) => path.startsWith('docs/') || path.startsWith('test/') || path.endsWith('.tgz'))
if (rootLeaks.length > 0) throw new Error('development files leaked into package: ' + rootLeaks.join(', '))
console.log(packageJson.name + '@' + packageJson.version + ' package content check passed (' + actual.length + ' files)')
