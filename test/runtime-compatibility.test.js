import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const readmes = ['README.md', 'README.en.md', 'README.ja.md', 'README.es.md', 'README.fr.md', 'README.de.md', 'README.ru.md', 'README.pt.md']

test('runtime admission includes the Web development rc.1 without changing the verified list', () => {
  const range = packageJson.dsh.compatibility.runtime
  assert.equal(packageJson.engines.dsh, range)
  assert.match(range, / \|\| >=0\.3\.0-rc\.1 <0\.5\.0-0$/)
  assert.ok(packageJson.dsh.compatibility.verified.includes('0.3.0-rc.2'))
})

test('all language READMEs quote the same DSH admission range', async () => {
  for (const file of readmes) {
    const text = await readFile(new URL('../' + file, import.meta.url), 'utf8')
    const quoted = text.match(/`(>=0\.1\.1-rc\.1 <0\.1\.5-0[^`]+)`/)?.[1]
    assert.equal(quoted, packageJson.dsh.compatibility.runtime, file)
  }
})
