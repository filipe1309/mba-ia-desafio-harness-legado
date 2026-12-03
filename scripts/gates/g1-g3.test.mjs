import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runG1G3 } from './g1-g3.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const makeEslintResult = (filePath, messages = []) => ({
  filePath,
  messages,
  errorCount: messages.filter((message) => message.severity === 2).length,
  fatalErrorCount: messages.filter((message) => message.fatal === true).length,
  warningCount: messages.filter((message) => message.severity === 1).length,
  fixableErrorCount: 0,
  fixableWarningCount: 0,
  usedDeprecatedRules: [],
})

const makeEslintOutput = (filePath, messages = [
  {
    ruleId: '@typescript-eslint/no-explicit-any',
    severity: 1,
    line: 8,
    column: 2,
    endLine: 8,
    endColumn: 5,
    message: 'Unexpected any.',
  },
  {
    ruleId: '@typescript-eslint/no-unused-vars',
    severity: 2,
    line: 4,
    column: 1,
    endLine: 4,
    endColumn: 8,
    message: 'Unused variable.',
  },
]) => JSON.stringify([makeEslintResult(filePath, messages)])

const passingEslintOutput = () => makeEslintOutput(
  path.join(rootDir, 'api/src/example.ts'),
  [],
)

const makeAssertion = (status, overrides = {}) => ({
  status,
  title: `test ${status}`,
  failureMessages: [],
  ...overrides,
})

const makeVitestReport = (suites) => {
  const assertions = suites.flatMap((suite) => suite.assertionResults ?? [])
  const suiteCount = (status) => suites.filter((suite) => suite.status === status).length
  const assertionCount = (status) => assertions.filter((assertion) => assertion.status === status).length

  return {
    numTotalTestSuites: suites.length,
    numPassedTestSuites: suiteCount('passed'),
    numFailedTestSuites: suiteCount('failed'),
    numPendingTestSuites: suiteCount('pending'),
    numTotalTests: assertions.length,
    numPassedTests: assertionCount('passed'),
    numFailedTests: assertionCount('failed'),
    numPendingTests: assertionCount('pending') + assertionCount('skipped'),
    numTodoTests: assertionCount('todo'),
    success: assertionCount('failed') === 0 && suiteCount('failed') === 0,
    testResults: suites.map((suite) => ({
      startTime: 1,
      endTime: 2,
      message: '',
      ...suite,
    })),
  }
}

const makeVitestSuite = (name, status, assertionResults = [], overrides = {}) => ({
  name,
  status,
  assertionResults,
  ...overrides,
})

test('Vitest report cleanup attempts file and directory removal independently', async () => {
  const { cleanupVitestReport } = await import('./g1-g3.mjs')
  assert.equal(typeof cleanupVitestReport, 'function')

  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'balcao-g3-cleanup-test-'))
  const outputFile = path.join(temporaryDirectory, 'vitest-results.json')
  const attempted = []

  try {
    await writeFile(outputFile, '{}')
    const diagnostics = await cleanupVitestReport({
      outputFile,
      temporaryDirectory,
      removeFile: async (filePath) => {
        attempted.push(['file', filePath])
        throw new Error('simulated file removal failure')
      },
      removeDirectory: async (directoryPath) => {
        attempted.push(['directory', directoryPath])
        throw new Error('simulated directory removal failure')
      },
    })

    assert.deepEqual(attempted, [
      ['file', outputFile],
      ['directory', temporaryDirectory],
    ])
    assert.deepEqual(diagnostics, [
      {
        rule: 'G3',
        file: '<vitest>',
        message: 'Vitest report file cleanup: simulated file removal failure',
      },
      {
        rule: 'G3',
        file: '<vitest>',
        message: 'Vitest report directory cleanup: simulated directory removal failure',
      },
    ])
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
})

test('runG1G3 runs each gate and adapts TypeScript, ESLint warnings/errors, and Vitest failures', async () => {
  const calls = []
  const failingTestFile = path.join(rootDir, 'api/src/services/failing.test.ts')
  const eslintFile = path.join(rootDir, 'web/src/example.tsx')

  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ command, args, cwd }) => {
      calls.push({ command, args, cwd })

      if (args.some((arg) => arg.includes('typescript/bin/tsc')) && args.includes('api/tsconfig.json')) {
        return {
          code: 2,
          stdout: 'api/src/broken.ts(3,5): error TS2322: Type is not assignable.\n',
          stderr: '',
        }
      }

      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 1, stdout: makeEslintOutput(eslintFile), stderr: '' }
      }

      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        assert.ok(outputArgument, 'Vitest must write its JSON report to a temporary file')
        const outputFile = outputArgument.slice('--outputFile='.length)
        await writeFile(outputFile, JSON.stringify(makeVitestReport([
          makeVitestSuite(failingTestFile, 'failed', [
            makeAssertion('failed', { failureMessages: ['Expected true to be false.'] }),
          ], { message: 'One assertion failed.' }),
        ])))
        return { code: 1, stdout: '', stderr: '' }
      }

      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(diagnostics, [
    { rule: 'G1', file: 'api/src/broken.ts', line: 3, message: 'TS2322: Type is not assignable.' },
    { rule: 'G2', file: 'web/src/example.tsx', line: 8, message: '@typescript-eslint/no-explicit-any: Unexpected any.' },
    { rule: 'G2', file: 'web/src/example.tsx', line: 4, message: '@typescript-eslint/no-unused-vars: Unused variable.' },
    { rule: 'G3', file: 'api/src/services/failing.test.ts', message: 'Expected true to be false.' },
  ])

  assert.equal(calls.length, 4)
  assert.deepEqual(calls.slice(0, 2).map(({ cwd }) => cwd), [rootDir, rootDir])
  assert.ok(calls[0].args.includes('api/tsconfig.json'))
  assert.ok(calls[1].args.includes('web/tsconfig.json'))
  assert.ok(calls[2].args.includes('--ext'))
  assert.ok(calls[2].args.includes('.ts,.tsx,.mts,.cts'))
  assert.ok(calls[2].args.includes('api'))
  assert.ok(calls[2].args.includes('web'))
  assert.ok(calls[3].args.includes('--reporter=json'))
  assert.equal(calls[3].cwd, path.join(rootDir, 'api'))
})

test('runG1G3 reports unparseable command failures and still attempts later gates', async () => {
  const calls = []
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      calls.push(args)
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        return { code: 1, stdout: '', stderr: 'Vitest could not start.' }
      }
      return { code: 2, stdout: 'unrecognized compiler output', stderr: '' }
    },
  })

  assert.equal(calls.length, 4)
  assert.deepEqual(diagnostics.map(({ rule, file }) => [rule, file]), [
    ['G1', '<typescript>'],
    ['G1', '<typescript>'],
    ['G2', '<eslint>'],
    ['G3', '<vitest>'],
  ])
})

test('runG1G3 diagnoses unexpected TypeScript output with exit code zero and continues later gates', async () => {
  const calls = []
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      calls.push(args)
      if (args.some((arg) => arg.includes('typescript/bin/tsc')) && args.includes('api/tsconfig.json')) {
        return { code: 0, stdout: 'compiler emitted an unrecognized note', stderr: '' }
      }
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(calls.length, 4)
  assert.deepEqual(diagnostics.map(({ rule, file }) => [rule, file]), [['G1', '<typescript>']])
  assert.match(diagnostics[0].message, /output parser: Unexpected output/)
})

test('runG1G3 rejects malformed ESLint JSON reports and still runs G3', async (t) => {
  const filePath = path.join(rootDir, 'api/src/example.ts')
  const malformedSeverity = makeEslintResult(filePath, [{
    ruleId: '@typescript-eslint/no-explicit-any',
    severity: 3,
    message: 'Unexpected any.',
  }])
  const inconsistentCount = { ...makeEslintResult(filePath), errorCount: 1 }
  const invalidReports = [
    ['malformed message severity', JSON.stringify([malformedSeverity])],
    ['inconsistent message counts', JSON.stringify([inconsistentCount])],
    ['empty result array', '[]'],
  ]

  for (const [description, eslintOutput] of invalidReports) {
    await t.test(description, async () => {
      const calls = []
      const diagnostics = await runG1G3({
        rootDir,
        runCommand: async ({ args }) => {
          calls.push(args)
          if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
            return { code: 0, stdout: eslintOutput, stderr: '' }
          }
          if (args.some((arg) => arg.includes('vitest.mjs'))) {
            const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
            await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
              makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
            ])))
          }
          return { code: 0, stdout: '', stderr: '' }
        },
      })

      assert.equal(calls.length, 4)
      assert.deepEqual(diagnostics.map(({ rule, file }) => [rule, file]), [['G2', '<eslint>']])
      assert.match(diagnostics[0].message, /^ESLint JSON report:/)
    })
  }
})

test('runG1G3 preserves valid ESLint diagnostics when report counts are inconsistent', async () => {
  const filePath = path.join(rootDir, 'api/src/example.ts')
  const eslintResult = makeEslintResult(filePath, [{
    ruleId: '@typescript-eslint/no-explicit-any',
    severity: 2,
    line: 12,
    column: 3,
    message: 'Unexpected any.',
  }])
  eslintResult.errorCount = 0

  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 1, stdout: JSON.stringify([eslintResult]), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(diagnostics[0], {
    rule: 'G2',
    file: 'api/src/example.ts',
    line: 12,
    message: '@typescript-eslint/no-explicit-any: Unexpected any.',
  })
  assert.deepEqual([diagnostics[1].rule, diagnostics[1].file], ['G2', '<eslint>'])
  assert.match(diagnostics[1].message, /^ESLint JSON report: ESLint JSON result has errorCount\/warningCount inconsistent with messages\./)
})

test('runG1G3 reports malformed ESLint results and continues parsing later results', async () => {
  const malformedFile = path.join(rootDir, 'api/src/malformed.ts')
  const validFile = path.join(rootDir, 'web/src/valid.ts')
  const malformedResult = { ...makeEslintResult(malformedFile), errorCount: 1 }
  const validResult = makeEslintResult(validFile, [{
    ruleId: '@typescript-eslint/no-explicit-any',
    severity: 2,
    line: 7,
    column: 1,
    message: 'Unexpected any.',
  }])

  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 1, stdout: JSON.stringify([malformedResult, validResult]), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(diagnostics.filter(({ rule }) => rule === 'G2'), [
    {
      rule: 'G2',
      file: '<eslint>',
      message: 'ESLint JSON report: ESLint JSON result has errorCount/warningCount inconsistent with messages.',
    },
    {
      rule: 'G2',
      file: 'web/src/valid.ts',
      line: 7,
      message: '@typescript-eslint/no-explicit-any: Unexpected any.',
    },
  ])
})

test('runG1G3 reports a malformed Vitest suite even when Vitest exits successfully', async () => {
  const calls = []
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      calls.push(args)
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify({
          numTotalTestSuites: 1,
          numPassedTestSuites: 1,
          numFailedTestSuites: 0,
          numPendingTestSuites: 0,
          numTotalTests: 0,
          numPassedTests: 0,
          numFailedTests: 0,
          numPendingTests: 0,
          numTodoTests: 0,
          success: true,
          testResults: [{}],
        }))
      }
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(calls.length, 4)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].rule, 'G3')
  assert.equal(diagnostics[0].file, '<vitest>')
  assert.match(diagnostics[0].message, /^Vitest JSON report:/)
})

test('runG1G3 reports null and undefined runner exceptions and still attempts every gate', async () => {
  for (const thrownValue of [null, undefined]) {
    const calls = []
    const diagnostics = await runG1G3({
      rootDir,
      runCommand: async ({ args }) => {
        calls.push(args)
        if (calls.length === 1) {
          throw thrownValue
        }
        if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
          return { code: 0, stdout: passingEslintOutput(), stderr: '' }
        }
        if (args.some((arg) => arg.includes('vitest.mjs'))) {
          const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
          await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
            makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
          ])))
        }
        return { code: 0, stdout: '', stderr: '' }
      },
    })

    assert.equal(calls.length, 4)
    assert.equal(diagnostics[0].rule, 'G1')
    assert.equal(diagnostics[0].file, '<typescript>')
    assert.match(diagnostics[0].message, /TypeScript:/)
  }
})

test('runG1G3 converts thrown runner errors into diagnostics without skipping subsequent gates', async () => {
  const calls = []
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      calls.push(args)
      if (args.some((arg) => arg.includes('typescript/bin/tsc'))) {
        throw new Error('compiler process unavailable')
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])))
      }
      return { code: 0, stdout: passingEslintOutput(), stderr: '' }
    },
  })

  assert.equal(calls.length, 4)
  assert.deepEqual(diagnostics.map(({ rule, file }) => [rule, file]), [
    ['G1', '<typescript>'],
    ['G1', '<typescript>'],
  ])
})

test('runG1G3 rejects a successful Vitest report when a suite omits assertionResults', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        const report = makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])
        delete report.testResults[0].assertionResults
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(report))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(diagnostics.length, 1)
  assert.deepEqual([diagnostics[0].rule, diagnostics[0].file], ['G3', '<vitest>'])
  assert.match(diagnostics[0].message, /^Vitest JSON report:/)
})

test('runG1G3 accepts valid pending and todo assertions without treating them as parser errors', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/pending.test.ts'), 'pending', [
            makeAssertion('pending'),
            makeAssertion('todo'),
          ]),
        ])))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(diagnostics, [])
})

test('runG1G3 accepts skipped assertions and counts them as pending', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/skipped.test.ts'), 'passed', [
            makeAssertion('skipped'),
            makeAssertion('skipped', { duration: null }),
            makeAssertion('passed'),
            makeAssertion('todo'),
          ]),
        ])))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(diagnostics, [])
})

test('runG1G3 does not accept a skipped-only report when Vitest exits unsuccessfully', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/skipped.test.ts'), 'passed', [
            makeAssertion('skipped'),
          ]),
        ])))
        return { code: 1, stdout: '', stderr: 'Vitest exited unexpectedly.' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].rule, 'G3')
  assert.match(diagnostics[0].message, /conflicts with report success=true/)
})

test('runG1G3 accepts the current Vitest runtime JSON for describe.skip and it.skip', async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'balcao-g3-skipped-runtime-'))
  const testFile = path.join(temporaryDirectory, 'skipped.test.ts')
  const configFile = path.join(temporaryDirectory, 'vitest.config.mjs')
  let actualReport

  try {
    await writeFile(testFile, [
      "import { describe, expect, it } from 'vitest'",
      "describe.skip('skipped suite', () => { it('nested skip', () => expect(true).toBe(true)) })",
      "it.skip('skipped test', () => {})",
      "it.todo('todo test')",
      "it('passing test', () => expect(true).toBe(true))",
    ].join('\n'))
    await writeFile(configFile, `export default { test: { include: [${JSON.stringify(testFile)}] } }\n`)

    const runtimeReportFile = path.join(temporaryDirectory, 'runtime-report.json')
    const runtimeResult = spawnSync(process.execPath, [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--root', temporaryDirectory,
      '--config', configFile,
      '--reporter=json',
      `--outputFile=${runtimeReportFile}`,
    ], { cwd: path.join(rootDir, 'api'), encoding: 'utf8' })
    assert.equal(runtimeResult.error, undefined, runtimeResult.error?.message)
    actualReport = JSON.parse(await readFile(runtimeReportFile, 'utf8'))

    const diagnostics = await runG1G3({
      rootDir,
      runCommand: async ({ args, cwd }) => {
        if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
          return { code: 0, stdout: passingEslintOutput(), stderr: '' }
        }
        if (args.some((arg) => arg.includes('vitest.mjs'))) {
          const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
          await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(actualReport))
          return { code: runtimeResult.status, stdout: runtimeResult.stdout, stderr: runtimeResult.stderr }
        }
        return { code: 0, stdout: '', stderr: '' }
      },
    })

    assert.ok(actualReport, 'the installed Vitest runtime must generate its JSON report')
    assert.equal(actualReport.success, true)
    assert.equal(actualReport.numPendingTests, 2)
    assert.equal(actualReport.numTodoTests, 1)
    assert.deepEqual(
      actualReport.testResults[0].assertionResults.map(({ status }) => status),
      ['skipped', 'skipped', 'todo', 'passed'],
    )
    assert.equal('duration' in actualReport.testResults[0].assertionResults[0], false)
    assert.deepEqual(diagnostics, [])
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
})

test('runG1G3 rejects inconsistent Vitest aggregate counts', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        const report = makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])
        report.numPassedTests = 2
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(report))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(diagnostics.length, 1)
  assert.deepEqual([diagnostics[0].rule, diagnostics[0].file], ['G3', '<vitest>'])
  assert.match(diagnostics[0].message, /^Vitest JSON report:/)
})

test('runG1G3 accepts Vitest aggregate suite counts that differ from file result count', async () => {
  const fileSuites = Array.from({ length: 4 }, (_, index) => makeVitestSuite(
    path.join(rootDir, `api/src/file-${index + 1}.test.ts`),
    'passed',
    [makeAssertion('passed')],
  ))
  const report = makeVitestReport(fileSuites)
  report.numTotalTestSuites = 10
  report.numPassedTestSuites = 10

  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(report))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(diagnostics, [])
})

test('runG1G3 rejects internally inconsistent Vitest aggregate suite counts', async () => {
  const report = makeVitestReport([
    makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
  ])
  report.numTotalTestSuites = 10
  report.numPassedTestSuites = 9

  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(report))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(diagnostics.length, 1)
  assert.deepEqual([diagnostics[0].rule, diagnostics[0].file], ['G3', '<vitest>'])
  assert.match(diagnostics[0].message, /^Vitest JSON report:/)
})

test('runG1G3 rejects a Vitest report whose success field is not boolean', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        const report = makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])
        report.success = 'true'
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(report))
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(diagnostics.length, 1)
  assert.deepEqual([diagnostics[0].rule, diagnostics[0].file], ['G3', '<vitest>'])
  assert.match(diagnostics[0].message, /^Vitest JSON report:/)
})

test('runG1G3 diagnoses an exit code that conflicts with a successful Vitest report', async () => {
  const diagnostics = await runG1G3({
    rootDir,
    runCommand: async ({ args }) => {
      if (args.some((arg) => arg.includes('eslint/bin/eslint.js'))) {
        return { code: 0, stdout: passingEslintOutput(), stderr: '' }
      }
      if (args.some((arg) => arg.includes('vitest.mjs'))) {
        const outputArgument = args.find((arg) => arg.startsWith('--outputFile='))
        await writeFile(outputArgument.slice('--outputFile='.length), JSON.stringify(makeVitestReport([
          makeVitestSuite(path.join(rootDir, 'api/src/passing.test.ts'), 'passed', [makeAssertion('passed')]),
        ])))
        return { code: 1, stdout: '', stderr: 'Vitest exited unexpectedly.' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(diagnostics.length, 1)
  assert.deepEqual([diagnostics[0].rule, diagnostics[0].file], ['G3', '<vitest>'])
  assert.match(diagnostics[0].message, /conflicts with report success=true/)
})
