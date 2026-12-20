import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const readmes = ['README.md', 'README.en.md', 'README.ja.md', 'README.es.md', 'README.fr.md', 'README.de.md', 'README.ru.md', 'README.pt.md']

test('runtime admission leaves DSH version constraints absent', () => {
  assert.deepEqual(packageJson.engines, { node: '>=22 <25' })
  assert.equal(Object.hasOwn(packageJson.engines, 'dsh'), false)
  assert.equal(Object.hasOwn(packageJson.dsh.compatibility, 'runtime'), false)
  const dshPeers = Object.keys(packageJson.peerDependencies ?? {}).filter((name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
  assert.deepEqual(dshPeers, [])
  assert.ok(Array.isArray(packageJson.dsh.compatibility.verified))
  assert.ok(packageJson.dsh.compatibility.verified.includes('0.3.0-rc.4'))
  assert.ok(packageJson.dsh.compatibility.verified.includes('0.3.0-rc.2'))
})

test('all language READMEs explain the omitted DSH gate and retain tested version records', async () => {
  for (const file of readmes) {
    const text = await readFile(new URL('../' + file, import.meta.url), 'utf8')
    assert.ok(text.includes('engines.dsh'), file)
    assert.equal(/DSH runtime `/.test(text), false, file)
    for (const version of packageJson.dsh.compatibility.verified) assert.ok(text.includes(version), file + ': ' + version)
  }
})
