import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  applyMutation,
  plantFile,
  restoreManifests,
  restoreMutations,
  restorePlantedFiles,
  setManifestDependency,
  validateTargetPath,
} from '../../kit-gates/mutations.mjs'

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'balcao-kit-mutation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('mutation fixture changes one exact source occurrence and restores original bytes', async (t) => {
  const root = await fixture(t)
  const target = path.join(root, 'api/src/seed.ts')
  const backups = path.join(root, 'backups')
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, 'if (!existing) create()\n', 'utf8')
  await writeFile(path.join(root, 'mutation.json'), JSON.stringify({
    file: 'api/src/seed.ts',
    replace: 'if (!existing) create()',
    with: 'if (true) create()',
  }))

  await applyMutation(root, path.join(root, 'mutation.json'), backups)
  assert.equal(await readFile(target, 'utf8'), 'if (true) create()\n')
  await restoreMutations(backups)
  assert.equal(await readFile(target, 'utf8'), 'if (!existing) create()\n')
  assert.deepEqual(await import('node:fs/promises').then(({ readdir }) => readdir(backups)), [])
})

test('mutation restore refuses to overwrite an edit made after the fixture was applied', async (t) => {
  const root = await fixture(t)
  const target = path.join(root, 'api/src/seed.ts')
  const backups = path.join(root, 'backups')
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, 'if (!existing) create()\n', 'utf8')
  await writeFile(path.join(root, 'mutation.json'), JSON.stringify({
    file: 'api/src/seed.ts',
    replace: 'if (!existing) create()',
    with: 'if (true) create()',
  }))

  await applyMutation(root, path.join(root, 'mutation.json'), backups)
  await writeFile(target, 'concurrent user edit\n', 'utf8')
  await assert.rejects(restoreMutations(backups), /changed after the kit mutation/i)
  assert.equal(await readFile(target, 'utf8'), 'concurrent user edit\n')
})

test('mutation fixtures reject paths outside the checked repository and ambiguous replacements', async (t) => {
  const root = await fixture(t)
  const target = path.join(root, 'source.ts')
  const backups = path.join(root, 'backups')
  await writeFile(target, 'same same', 'utf8')
  const mutationFile = path.join(root, 'mutation.json')
  await writeFile(mutationFile, JSON.stringify({ file: '../outside.ts', replace: 'x', with: 'y' }))
  await assert.rejects(applyMutation(root, mutationFile, backups), /inside repository/i)
  await writeFile(mutationFile, JSON.stringify({ file: 'source.ts', replace: 'same', with: 'different' }))
  await assert.rejects(applyMutation(root, mutationFile, backups), /exactly one occurrence/i)
})

test('mutation targets reject symlinked directories that escape the repository', async (t) => {
  const root = await fixture(t)
  const repository = path.join(root, 'repo')
  const outside = path.join(root, 'outside')
  await mkdir(repository)
  await mkdir(outside)
  await symlink(outside, path.join(repository, 'api'))
  const mutationFile = path.join(root, 'mutation.json')
  await writeFile(path.join(outside, 'seed.ts'), 'if (!existing) create()\n')
  await writeFile(mutationFile, JSON.stringify({
    file: 'api/seed.ts',
    replace: 'if (!existing) create()',
    with: 'if (true) create()',
  }))

  await assert.rejects(applyMutation(repository, mutationFile, path.join(root, 'backups')), /symlink/i)
  assert.equal(await readFile(path.join(outside, 'seed.ts'), 'utf8'), 'if (!existing) create()\n')
})

test('target validation rejects symlinks before the caller creates destination directories', async (t) => {
  const root = await fixture(t)
  const repository = path.join(root, 'repo')
  const outside = path.join(root, 'outside')
  await mkdir(repository)
  await mkdir(outside)
  await symlink(outside, path.join(repository, 'api'))

  await assert.rejects(validateTargetPath(repository, 'api/new/sub/fixture.ts'), /symlink/i)
  await assert.rejects(stat(path.join(outside, 'new')), { code: 'ENOENT' })
})

test('mutation fixtures refuse targets without write permission', async (t) => {
  const root = await fixture(t)
  const target = path.join(root, 'source.ts')
  const backups = path.join(root, 'backups')
  const mutationFile = path.join(root, 'mutation.json')
  await writeFile(target, 'original', { mode: 0o400 })
  await writeFile(mutationFile, JSON.stringify({ file: 'source.ts', replace: 'original', with: 'changed' }))
  await assert.rejects(applyMutation(root, mutationFile, backups), /read-only/i)
  assert.equal(await readFile(target, 'utf8'), 'original')
})

test('planted file cleanup removes an unchanged fixture', async (t) => {
  const root = await fixture(t)
  const source = path.join(root, 'fixture.modelo')
  const target = path.join(root, 'repo/api/src/fixture.ts')
  const state = path.join(root, 'state/planted')
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(source, 'fixture content\n')

  await plantFile(source, target, state, path.join(root, 'repo'))
  await restorePlantedFiles(state)

  await assert.rejects(stat(target), { code: 'ENOENT' })
  assert.deepEqual(await readdir(state), [])
})

test('planted file cleanup preserves and reports a concurrent edit', async (t) => {
  const root = await fixture(t)
  const source = path.join(root, 'fixture.modelo')
  const target = path.join(root, 'repo/api/src/fixture.ts')
  const state = path.join(root, 'state/planted')
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(source, 'fixture content\n')

  await plantFile(source, target, state, path.join(root, 'repo'))
  await writeFile(target, 'concurrent user edit\n')
  await assert.rejects(restorePlantedFiles(state), (error) => {
    assert.match(error.message, /changed after the kit fixture/i)
    assert.match(error.message, /api[\\/]src[\\/]fixture\.ts/)
    return true
  })
  assert.equal(await readFile(target, 'utf8'), 'concurrent user edit\n')
  assert.equal((await readdir(state)).length, 1)
})

test('planted files reject targets reached through symlinked directories outside the repository', async (t) => {
  const root = await fixture(t)
  const repository = path.join(root, 'repo')
  const outside = path.join(root, 'outside')
  const source = path.join(root, 'fixture.modelo')
  const target = path.join(repository, 'api/fixture.ts')
  const state = path.join(root, 'state/planted')
  await mkdir(repository)
  await mkdir(outside)
  await symlink(outside, path.join(repository, 'api'))
  await writeFile(source, 'fixture content\n')

  await assert.rejects(plantFile(source, target, state, repository), /symlink/i)
  await assert.rejects(stat(path.join(outside, 'fixture.ts')), { code: 'ENOENT' })
})

test('mutation CLI runs when its script path contains spaces', async (t) => {
  const root = await fixture(t)
  const scriptDirectory = path.join(root, 'kit scripts')
  await mkdir(scriptDirectory)
  const script = path.join(scriptDirectory, 'mutations.mjs')
  const repository = path.join(root, 'repo')
  const source = path.join(root, 'fixture.modelo')
  const target = path.join(repository, 'api/src/fixture.ts')
  const state = path.join(root, 'state/planted')
  await copyFile(new URL('../../kit-gates/mutations.mjs', import.meta.url), script)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(source, 'fixture content\n')

  const plant = spawnSync(process.execPath, [script, 'plant-file', source, target, state, repository], { encoding: 'utf8' })
  assert.equal(plant.status, 0, plant.stderr)
  assert.equal(await readFile(target, 'utf8'), 'fixture content\n')
  const restore = spawnSync(process.execPath, [script, 'restore-planted', state], { encoding: 'utf8' })
  assert.equal(restore.status, 0, restore.stderr)
  await assert.rejects(stat(target), { code: 'ENOENT' })
})

test('manifest cleanup restores original bytes and mode when unchanged', async (t) => {
  const root = await fixture(t)
  const manifest = path.join(root, 'repo/api/package.json')
  const original = Buffer.from('{"name":"fixture","dependencies":{"keep":"1"}}\n')
  const backups = path.join(root, 'state/manifests')
  await mkdir(path.dirname(manifest), { recursive: true })
  await writeFile(manifest, original, { mode: 0o640 })

  await setManifestDependency(path.join(root, 'repo'), 'api/package.json', 'left-pad', '1.3.0', backups)
  assert.match(await readFile(manifest, 'utf8'), /left-pad/)
  await restoreManifests(backups)

  assert.deepEqual(await readFile(manifest), original)
  assert.equal((await stat(manifest)).mode & 0o777, 0o640)
  assert.deepEqual(await readdir(backups), [])
})

test('manifest cleanup preserves a concurrent edit and its original backup', async (t) => {
  const root = await fixture(t)
  const manifest = path.join(root, 'repo/api/package.json')
  const backups = path.join(root, 'state/manifests')
  await mkdir(path.dirname(manifest), { recursive: true })
  await writeFile(manifest, '{"name":"fixture"}\n', { mode: 0o640 })

  await setManifestDependency(path.join(root, 'repo'), 'api/package.json', 'left-pad', '1.3.0', backups)
  await writeFile(manifest, '{"name":"concurrent edit"}\n')
  await assert.rejects(restoreManifests(backups), (error) => {
    assert.match(error.message, /changed after the kit manifest update/i)
    assert.match(error.message, /api[\\/]package\.json/)
    return true
  })
  assert.equal(await readFile(manifest, 'utf8'), '{"name":"concurrent edit"}\n')
  assert.equal((await readdir(backups)).length, 1)
})