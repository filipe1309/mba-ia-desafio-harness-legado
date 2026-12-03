import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runG12 } from './g12.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const idempotencyTitle = 'creates the same three users, tickets, and replies only once across repeated runs'
const preservationTitle = 'preserves every field of a ticket changed after the first run'
const transactionTitle = 'rolls back all seed writes when a transaction query fails'
const seedTestTitles = [idempotencyTitle, preservationTitle, transactionTitle]

function makeSuite(name, assertions) {
  const failed = assertions.some(({ status }) => status === 'failed')
  return {
    name,
    status: failed ? 'failed' : 'passed',
    startTime: 1,
    endTime: 2,
    message: failed ? 'A seed contract assertion failed.' : '',
    assertionResults: assertions,
  }
}

function makeAssertion(title, status = 'passed') {
  return {
    title,
    status,
    duration: 1,
    failureMessages: status === 'failed' ? ['Expected stable counts and IDs after the second run.'] : [],
  }
}

function makeVitestReport(suites) {
  const assertions = suites.flatMap(({ assertionResults }) => assertionResults)
  const passedSuites = suites.filter(({ status }) => status === 'passed').length
  const failedSuites = suites.filter(({ status }) => status === 'failed').length
  const passedTests = assertions.filter(({ status }) => status === 'passed').length
  const failedTests = assertions.filter(({ status }) => status === 'failed').length
  return {
    success: failedSuites === 0 && failedTests === 0,
    numTotalTestSuites: suites.length,
    numPassedTestSuites: passedSuites,
    numFailedTestSuites: failedSuites,
    numPendingTestSuites: 0,
    numTotalTests: assertions.length,
    numPassedTests: passedTests,
    numFailedTests: failedTests,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: suites,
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

async function makeFakeRunnerRoot(t) {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'balcao-g12-runner-'))
  const testFile = path.join(rootDir, 'api/src/seed/run-seed.test.ts')
  await mkdir(path.dirname(testFile), { recursive: true })
  await writeFile(testFile, '// Vitest runner fixture')
  t.after(() => rm(rootDir, { recursive: true, force: true }))
  return { rootDir, testFile }
}

async function runWithReport(rootDir, report, exitCode = 0) {
  let invocation
  const diagnostics = await runG12({
    rootDir,
    runCommand: async (request) => {
      invocation = request
      const outputArgument = request.args.find((argument) => argument.startsWith('--outputFile='))
      assert.ok(outputArgument, 'G12 must capture the Vitest JSON report outside the repository')
      await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(report))
      return { code: exitCode, stdout: '', stderr: '' }
    },
  })
  return { diagnostics, invocation }
}

test('executes the existing seed test file and accepts its real passing contract assertions', async () => {
  const diagnostics = await runG12({ rootDir: repositoryRoot, runCommand: realRunCommand })

  assert.deepEqual(diagnostics, [])
})

test('runs the existing API seed test with Vitest JSON reporting and requires all seed invariants', async (t) => {
  const { rootDir, testFile } = await makeFakeRunnerRoot(t)
  const report = makeVitestReport([
    makeSuite(testFile, seedTestTitles.map((title) => makeAssertion(title))),
  ])
  const { diagnostics, invocation } = await runWithReport(rootDir, report)

  assert.deepEqual(diagnostics, [])
  assert.equal(invocation.command, process.execPath)
  assert.equal(invocation.cwd, path.join(rootDir, 'api'))
  assert.ok(invocation.args.some((argument) => argument.endsWith('/node_modules/vitest/vitest.mjs')))
  assert.ok(invocation.args.includes('run'))
  assert.ok(invocation.args.includes('src/seed/run-seed.test.ts'))
  assert.ok(invocation.args.includes('--reporter=json'))
})

test('reports a failed repeated-seed invariant against the real seed source path', async (t) => {
  const { rootDir, testFile } = await makeFakeRunnerRoot(t)
  const assertions = seedTestTitles.map((title) => makeAssertion(title))
  assertions[0] = makeAssertion(idempotencyTitle, 'failed')
  const report = makeVitestReport([makeSuite(testFile, assertions)])

  const { diagnostics } = await runWithReport(rootDir, report, 1)

  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].rule, 'G12')
  assert.equal(diagnostics[0].file, 'api/src/seed/run-seed.ts')
  assert.match(diagnostics[0].message, /stable counts and IDs/)
})

test('fails closed when Vitest output is malformed or the runner throws', async (t) => {
  const { rootDir } = await makeFakeRunnerRoot(t)
  const malformed = await runWithReport(rootDir, { success: true })
  assert.equal(malformed.diagnostics[0].rule, 'G12')
  assert.equal(malformed.diagnostics[0].file, '<vitest>')
  assert.match(malformed.diagnostics[0].message, /invalid|missing/i)

  const thrown = await runG12({
    rootDir,
    runCommand: async () => { throw new Error('Vitest spawn failed') },
  })
  assert.equal(thrown[0].rule, 'G12')
  assert.match(thrown[0].message, /Vitest spawn failed/)
})

test('fails closed when aggregate counts disagree with suite and assertion statuses', async (t) => {
  const { rootDir, testFile } = await makeFakeRunnerRoot(t)
  const suiteCountMismatch = makeVitestReport([
    makeSuite(testFile, seedTestTitles.map((title) => makeAssertion(title))),
  ])
  suiteCountMismatch.numPassedTestSuites = 0
  suiteCountMismatch.numPendingTestSuites = 1

  const testCountMismatch = makeVitestReport([
    makeSuite(testFile, seedTestTitles.map((title) => makeAssertion(title))),
  ])
  testCountMismatch.numPassedTests -= 1
  testCountMismatch.numPendingTests = 1

  const hiddenFailedSuite = makeVitestReport([
    makeSuite(testFile, seedTestTitles.map((title) => makeAssertion(title))),
  ])
  hiddenFailedSuite.numTotalTestSuites = 2
  hiddenFailedSuite.numFailedTestSuites = 1

  for (const report of [suiteCountMismatch, testCountMismatch, hiddenFailedSuite]) {
    const { diagnostics } = await runWithReport(rootDir, report)
    assert.equal(diagnostics.length, 1)
    assert.equal(diagnostics[0].rule, 'G12')
    assert.equal(diagnostics[0].file, '<vitest>')
    assert.match(diagnostics[0].message, /inconsistent|counts/i)
  }
})

test('a mutation of the real runSeed implementation fails G12 in an isolated fixture', async (t) => {
  const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'balcao-g12-mutation-'))
  t.after(() => rm(isolatedRoot, { recursive: true, force: true }))
  const apiRoot = path.join(isolatedRoot, 'api')
  const seedDirectory = path.join(apiRoot, 'src/seed')
  await mkdir(seedDirectory, { recursive: true })

  const sourceApiRoot = path.join(repositoryRoot, 'api')
  const seedImplementation = await readFile(path.join(sourceApiRoot, 'src/seed/run-seed.ts'), 'utf8')
  const mutationPath = path.join(repositoryRoot, 'kit-gates/violacoes/G12-a-seed-duplicate/mutacao.json')
  const mutation = JSON.parse(await readFile(mutationPath, 'utf8'))
  assert.equal(mutation.file, 'api/src/seed/run-seed.ts')
  const mutatedImplementation = seedImplementation.replace(mutation.replace, mutation.with)
  assert.notEqual(mutatedImplementation, seedImplementation, 'the isolated mutation must change the real seed routine')

  await writeFile(path.join(seedDirectory, 'run-seed.ts'), mutatedImplementation)
  await copyFile(path.join(sourceApiRoot, 'src/seed/run-seed.test.ts'), path.join(seedDirectory, 'run-seed.test.ts'))
  await copyFile(path.join(sourceApiRoot, 'vitest.config.mts'), path.join(apiRoot, 'vitest.config.mts'))
  await symlink(path.join(sourceApiRoot, 'node_modules'), path.join(apiRoot, 'node_modules'), 'dir')

  const diagnostics = await runG12({
    rootDir: isolatedRoot,
    runCommand: realRunCommand,
  })

  assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics))
  assert.equal(diagnostics[0].rule, 'G12')
  assert.equal(diagnostics[0].file, 'api/src/seed/run-seed.ts', JSON.stringify(diagnostics))
  assert.match(diagnostics[0].message, /Expected|expected|toHaveLength|stable counts/i)
})
