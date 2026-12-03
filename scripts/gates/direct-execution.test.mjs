import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDirectExecution } from './run.mjs'

const runnerPath = fileURLToPath(import.meta.url)

test('direct execution recognizes a symlink alias whose target URL is canonicalized', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'balcao runner path with spaces-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const aliasPath = path.join(directory, 'runner alias.mjs')
  await symlink(runnerPath, aliasPath)

  const canonicalModuleUrl = pathToFileURL(await realpath(aliasPath)).href

  assert.equal(isDirectExecution(aliasPath, canonicalModuleUrl), true)
})

test('direct execution rejects unrelated entry paths and missing entry paths', async () => {
  assert.equal(isDirectExecution(runnerPath, pathToFileURL(`${runnerPath}.other`).href), false)
  assert.equal(isDirectExecution(undefined, import.meta.url), false)
})
