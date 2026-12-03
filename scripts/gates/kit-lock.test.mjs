import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { acquireKitLock, releaseKitLock } from '../../kit-gates/lock.mjs'

async function temporaryRepository(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'balcao-kit-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('kit lock serializes executions by canonical repository path and releases only its owner token', async (t) => {
  const root = await temporaryRepository(t)
  const alias = `${root}-alias`
  await symlink(root, alias)
  t.after(() => rm(alias, { force: true }))

  const first = await acquireKitLock(root)
  await assert.rejects(acquireKitLock(alias), /Another kit execution holds/)
  await assert.rejects(releaseKitLock(first.directory, 'not-the-owner'), /not owned by this execution/)
  await releaseKitLock(first.directory, first.token)

  const second = await acquireKitLock(alias)
  await releaseKitLock(second.directory, second.token)
})

test('lock CLI runs when its script path contains spaces', async (t) => {
  const root = await temporaryRepository(t)
  const scriptDirectory = path.join(root, 'kit scripts')
  await mkdir(scriptDirectory)
  const script = path.join(scriptDirectory, 'lock.mjs')
  await copyFile(new URL('../../kit-gates/lock.mjs', import.meta.url), script)

  const acquire = spawnSync(process.execPath, [script, 'acquire', root], { encoding: 'utf8' })
  assert.equal(acquire.status, 0, acquire.stderr)
  const [directory, token] = acquire.stdout.trim().split('\n')
  assert.ok(directory)
  assert.ok(token)

  const release = spawnSync(process.execPath, [script, 'release', directory, token], { encoding: 'utf8' })
  assert.equal(release.status, 0, release.stderr)
})