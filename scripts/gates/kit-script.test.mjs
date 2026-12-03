import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { acquireKitLock, releaseKitLock } from '../../kit-gates/lock.mjs'

const repositoryRoot = path.resolve(import.meta.dirname, '../..')
const verifierPath = path.join(repositoryRoot, 'kit-gates/verificar.sh')

async function temporaryGitRepository(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'balcao kit script with spaces-'))
  const repository = path.join(parent, 'repo')
  await mkdir(path.join(repository, 'api/src/services'), { recursive: true })
  await mkdir(path.join(repository, 'web/src'), { recursive: true })
  t.after(() => rm(parent, { recursive: true, force: true }))
  execFileSync('git', ['init', repository], { stdio: 'ignore' })
  execFileSync('git', ['-C', repository, 'config', 'user.name', 'Kit Script Test'])
  execFileSync('git', ['-C', repository, 'config', 'user.email', 'kit-script@example.invalid'])
  await writeFile(path.join(repository, 'gate.mjs'), [
    "import { existsSync, writeFileSync } from 'node:fs'",
    "const target = 'api/src/services/contagem-pendentes.ts'",
    "if (!existsSync(target)) { console.log('baseline passed'); process.exit(0) }",
    "writeFileSync(target, 'edited by concurrent process')",
    "console.log('[G1] api/src/services/contagem-pendentes.ts: simulated finding')",
    'process.exitCode = 1',
  ].join('\n'))
  execFileSync('git', ['-C', repository, 'add', '.'])
  execFileSync('git', ['-C', repository, 'commit', '-m', 'fixture baseline'], { stdio: 'ignore' })
  return repository
}

test('kit aborts after cleanup detects a concurrent edit and releases its lock', async (t) => {
  const repository = await temporaryGitRepository(t)
  const result = spawnSync('bash', [verifierPath, repository, 'node gate.mjs', 'G1'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0, result.stdout)
  assert.doesNotMatch(result.stdout, /\[2\/2\] G01-b-rotulo-texto-no-front/)
  assert.match(result.stderr, /ERRO: arquivo do kit foi alterado/)
  assert.equal(await readFile(path.join(repository, 'api/src/services/contagem-pendentes.ts'), 'utf8'), 'edited by concurrent process')

  const lock = await acquireKitLock(repository)
  await releaseKitLock(lock.directory, lock.token)
})
