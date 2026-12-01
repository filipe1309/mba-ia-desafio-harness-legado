import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { ensureHooksInstalled } from './git-hooks.mjs'

async function temporaryGitRepository(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'balcao-hooks-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const initialized = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8' })
  assert.equal(initialized.status, 0, initialized.stderr)
  const hooksDirectory = path.join(root, '.githooks')
  await mkdir(hooksDirectory)
  const hookPath = path.join(hooksDirectory, 'pre-commit')
  await writeFile(hookPath, '#!/bin/sh\nnpm run gates\n')
  await chmod(hookPath, 0o755)
  return { root, hookPath }
}

function configuredHooksPath(root) {
  const result = spawnSync('git', ['-C', root, 'config', '--local', '--get', 'core.hooksPath'], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

test('installs the versioned relative hook path idempotently', async (t) => {
  const { root } = await temporaryGitRepository(t)

  await ensureHooksInstalled(root)
  await ensureHooksInstalled(root)

  assert.equal(configuredHooksPath(root), '.githooks')
})

test('refuses to overwrite a preexisting hooks path', async (t) => {
  const { root } = await temporaryGitRepository(t)
  const configured = spawnSync('git', ['-C', root, 'config', '--local', 'core.hooksPath', '/custom/hooks'], { encoding: 'utf8' })
  assert.equal(configured.status, 0, configured.stderr)

  await assert.rejects(ensureHooksInstalled(root), /existing core\.hooksPath.*\/custom\/hooks/i)

  assert.equal(configuredHooksPath(root), '/custom/hooks')
})

test('refuses to install when the versioned hook is not executable', async (t) => {
  const { root, hookPath } = await temporaryGitRepository(t)
  await chmod(hookPath, 0o644)

  await assert.rejects(ensureHooksInstalled(root), /pre-commit.*executable/i)

  assert.equal(configuredHooksPath(root), null)
  assert.match(await readFile(hookPath, 'utf8'), /npm run gates/)
})
