import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { parseKnipOutput, runG10 } from './g10.mjs'

function knipReport(issues) {
  return JSON.stringify({ issues })
}

function assertG10(diagnostics) {
  assert.ok(diagnostics.length > 0)
  assert.ok(diagnostics.every((diagnostic) => diagnostic.rule === 'G10'))
  assert.ok(diagnostics.every((diagnostic) => !diagnostic.message.includes('\n')))
}

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'balcao-g10-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function writeFixture(rootDir, { apiFiles = {}, apiDependencies = {}, apiDevDependencies = {} } = {}) {
  await mkdir(path.join(rootDir, 'api/src'), { recursive: true })
  await writeFile(path.join(rootDir, 'package.json'), JSON.stringify({
    name: 'g10-fixture',
    private: true,
    workspaces: ['api'],
  }, null, 2))
  await writeFile(path.join(rootDir, 'knip.json'), JSON.stringify({
    includeEntryExports: true,
    include: ['files', 'exports', 'types', 'dependencies'],
    ignoreWorkspaces: ['.'],
    workspaces: {
      api: {
        entry: ['src/main.ts'],
        project: ['src/**/*.ts'],
      },
    },
  }, null, 2))
  await writeFile(path.join(rootDir, 'api/package.json'), JSON.stringify({
    name: 'g10-fixture-api',
    private: true,
    type: 'module',
    dependencies: apiDependencies,
    devDependencies: apiDevDependencies,
  }, null, 2))
  for (const [file, contents] of Object.entries(apiFiles)) {
    const fullPath = path.join(rootDir, 'api', file)
    await mkdir(path.dirname(fullPath), { recursive: true })
    await writeFile(fullPath, contents)
  }
}

function realRunCommand({ command, args, cwd }) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
  }
}

test('adapts Knip file, normal export, type export and dependency findings without dropping them', () => {
  const diagnostics = parseKnipOutput(knipReport([
    { file: 'api/src/orphan.ts', files: [{ name: 'api/src/orphan.ts' }] },
    {
      file: 'api/src/reachable.ts',
      exports: [{ name: 'unusedFunction', line: 7 }],
      types: [{ name: 'UnusedContract', line: 13 }],
    },
    { file: 'api/package.json', dependencies: [{ name: 'ghost-package' }] },
  ]), '/tmp/fixture')

  assert.deepEqual(diagnostics.map(({ file, line, dependency }) => ({ file, line, dependency })), [
    { file: 'api/package.json', line: undefined, dependency: 'ghost-package' },
    { file: 'api/src/orphan.ts', line: undefined, dependency: undefined },
    { file: 'api/src/reachable.ts', line: 7, dependency: undefined },
    { file: 'api/src/reachable.ts', line: 13, dependency: undefined },
  ])
  assert.ok(diagnostics.some(({ message }) => message.includes('unusedFunction')))
  assert.ok(diagnostics.some(({ message }) => message.includes('UnusedContract')))
  assertG10(diagnostics)
})

test('rejects Knip issues without any recognized category', () => {
  assert.throws(
    () => parseKnipOutput(knipReport([{ file: 'api/package.json' }]), '/tmp/fixture'),
    /recognized category/,
  )
})

test('rejects Knip issues that contain only unknown categories', () => {
  assert.throws(
    () => parseKnipOutput(knipReport([{ file: 'api/package.json', unknown: [] }]), '/tmp/fixture'),
    /recognized category/,
  )
})

test('rejects nonempty unknown categories even when no recognized category is present', () => {
  assert.throws(
    () => parseKnipOutput(knipReport([
      { file: 'api/package.json', unknownCategory: [{ name: 'finding' }] },
    ]), '/tmp/fixture'),
    /unknown category/,
  )
})

test('rejects nonempty unknown categories beside an empty recognized category', () => {
  assert.throws(
    () => parseKnipOutput(knipReport([
      { file: 'api/package.json', files: [], unknownCategory: [{ name: 'finding' }] },
    ]), '/tmp/fixture'),
    /unknown category/,
  )
})

test('accepts empty reports and ignores unknown categories beside recognized ones', () => {
  assert.deepEqual(parseKnipOutput(knipReport([]), '/tmp/fixture'), [])
  assert.deepEqual(parseKnipOutput(knipReport([
    { file: 'api/package.json', unknown: [], dependencies: [] },
  ]), '/tmp/fixture'), [])
})

test('normalizes Windows separators to POSIX paths and sorts diagnostics deterministically', () => {
  const diagnostics = parseKnipOutput(knipReport([
    { file: 'web\\src\\z.ts', files: [{ name: 'web\\src\\z.ts' }] },
    { file: 'api\\src\\a.ts', exports: [{ name: 'x', line: 2 }] },
  ]), '/tmp/fixture')

  assert.deepEqual(diagnostics.map(({ file }) => file), ['api/src/a.ts', 'web/src/z.ts'])
  assertG10(diagnostics)
})

test('reports malformed Knip JSON and structurally invalid reports as G10 failures', async (t) => {
  const rootDir = await temporaryDirectory(t)
  for (const stdout of ['not-json', JSON.stringify({ issues: [{ file: 'api/src/a.ts', exports: 'broken' }] })]) {
    const diagnostics = await runG10({
      rootDir,
      runCommand: async () => ({ code: 0, stdout, stderr: '' }),
    })
    assertG10(diagnostics)
  }
})

test('turns unknown or out-of-contract findings into a Knip tool failure at exit code 0', async (t) => {
  const rootDir = await temporaryDirectory(t)
  const categories = [
    ['unknownCategory', /unknown category/],
    ...[
      'subpaths', 'nsExports', 'nsTypes', 'unlisted', 'binaries', 'unresolved',
      'enumMembers', 'namespaceMembers', 'duplicates', 'catalog', 'catalogReferences', 'cycles',
    ].map((category) => [category, /unsupported category/]),
  ]
  for (const [category, expectedMessage] of categories) {
    const diagnostics = await runG10({
      rootDir,
      runCommand: async () => ({
        code: 0,
        stdout: knipReport([{ file: 'api/package.json', [category]: [{ name: 'finding' }] }]),
        stderr: '',
      }),
    })

    assert.equal(diagnostics[0].file, '<knip>')
    assert.match(diagnostics[0].message, expectedMessage)
    assertG10(diagnostics)
  }
})

test('reports command errors and tool exit failures instead of approving', async (t) => {
  const rootDir = await temporaryDirectory(t)
  const thrown = await runG10({
    rootDir,
    runCommand: async () => { throw new Error('spawn failed') },
  })
  assertG10(thrown)
  assert.ok(thrown[0].message.includes('spawn failed'))

  const timedOut = await runG10({
    rootDir,
    runCommand: async () => { throw new Error('Knip timed out (ETIMEDOUT)') },
  })
  assertG10(timedOut)
  assert.ok(timedOut[0].message.includes('ETIMEDOUT'))

  const failed = await runG10({
    rootDir,
    runCommand: async () => ({ code: 2, stdout: '', stderr: 'Knip failed to initialize' }),
  })
  assertG10(failed)

  const nonZeroWithoutIssues = await runG10({
    rootDir,
    runCommand: async () => ({ code: 1, stdout: knipReport([]), stderr: '' }),
  })
  assertG10(nonZeroWithoutIssues)
})

test('real Knip CLI reports dead files and unused exports in a temporary project', async (t) => {
  const rootDir = await temporaryDirectory(t)
  await writeFixture(rootDir, {
    apiFiles: {
      'src/main.ts': "import { used } from './reachable.js'\nconsole.log(used())\n",
      'src/reachable.ts': [
        'export function used(): string { return "used" }',
        'export function unusedFunction(): string { return "dead" }',
        'export type UnusedContract = { value: string }',
      ].join('\n'),
      'src/orphan.ts': 'export const orphan = true\n',
    },
  })

  const diagnostics = await runG10({ rootDir, runCommand: realRunCommand })

  assertG10(diagnostics)
  assert.ok(diagnostics.some(({ file, message }) => (
    file === 'api/src/orphan.ts' && message.toLowerCase().includes('file')
  )), JSON.stringify(diagnostics))
  assert.ok(diagnostics.some(({ file, message }) => (
    file === 'api/src/reachable.ts' && message.includes('unusedFunction')
  )), JSON.stringify(diagnostics))
  assert.ok(diagnostics.some(({ file, message }) => (
    file === 'api/src/reachable.ts' && message.includes('UnusedContract')
  )), JSON.stringify(diagnostics))
})

test('real Knip reports unused sources even when nested paths match gitignore', async (t) => {
  const rootDir = await temporaryDirectory(t)
  await writeFixture(rootDir, {
    apiFiles: {
      'src/main.ts': 'export {}\n',
      'src/dist/abandoned.ts': 'export const abandoned = true\n',
    },
  })
  await writeFile(path.join(rootDir, '.gitignore'), 'dist\n')

  const diagnostics = await runG10({ rootDir, runCommand: realRunCommand })

  assert.ok(diagnostics.some(({ file, message }) => (
    file === 'api/src/dist/abandoned.ts' && message.includes('Unused file')
  )), JSON.stringify(diagnostics))
})

test('real Knip detects a manifest-only dependency without installing it', async (t) => {
  const rootDir = await temporaryDirectory(t)
  await writeFixture(rootDir, {
    apiFiles: { 'src/main.ts': 'export {}\n' },
    apiDependencies: { 'not-installed-fixture-package': '1.0.0' },
  })

  const diagnostics = await runG10({ rootDir, runCommand: realRunCommand })

  assert.ok(diagnostics.some(({ file, dependency }) => (
    file === 'api/package.json' && dependency === 'not-installed-fixture-package'
  )), JSON.stringify(diagnostics))
})

test('real Knip detects an uninstalled manifest-only devDependency', async (t) => {
  const rootDir = await temporaryDirectory(t)
  await writeFixture(rootDir, {
    apiFiles: { 'src/main.ts': 'export {}\n' },
    apiDevDependencies: { 'not-installed-fixture-dev-package': '1.0.0' },
  })

  const diagnostics = await runG10({ rootDir, runCommand: realRunCommand })

  assert.ok(diagnostics.some(({ file, dependency }) => (
    file === 'api/package.json' && dependency === 'not-installed-fixture-dev-package'
  )), JSON.stringify(diagnostics))
})
