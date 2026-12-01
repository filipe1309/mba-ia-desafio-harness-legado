import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDirFromModule = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const typescriptEntrypoint = 'node_modules/typescript/bin/tsc'
const eslintEntrypoint = 'node_modules/eslint/bin/eslint.js'
const vitestEntrypoint = 'node_modules/vitest/vitest.mjs'

function relativeFile(filePath, rootDir, cwd = rootDir) {
  const absolutePath = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(cwd, filePath)
  return path.relative(rootDir, absolutePath).split(path.sep).join('/') || '.'
}

function commandOutput(result) {
  return [result?.stderr, result?.stdout]
    .filter((output) => typeof output === 'string' && output.trim())
    .join('\n')
    .trim()
}

function toolDiagnostic(rule, file, tool, message) {
  const detail = message?.trim().split(/\r?\n/, 1)[0]
  return {
    rule,
    file,
    message: detail ? `${tool}: ${detail}` : `${tool} did not complete successfully.`,
  }
}

function parseTypeScriptOutput(output, rootDir, cwd) {
  const diagnostics = []

  for (const line of output.split(/\r?\n/)) {
    const located = line.match(/^(.+)\((\d+),\d+\):\s*error\s+TS(\d+):\s*(.*)$/)
    if (located) {
      diagnostics.push({
        rule: 'G1',
        file: relativeFile(located[1], rootDir, cwd),
        line: Number(located[2]),
        message: `TS${located[3]}: ${located[4]}`,
      })
      continue
    }

    const unlocated = line.match(/^error\s+TS(\d+):\s*(.*)$/)
    if (unlocated) {
      diagnostics.push({
        rule: 'G1',
        file: '<typescript>',
        message: `TS${unlocated[1]}: ${unlocated[2]}`,
      })
    }
  }

  return diagnostics
}

function parseEslintOutput(output, rootDir) {
  const results = JSON.parse(output)
  if (!Array.isArray(results)) {
    throw new TypeError('ESLint JSON output must be an array.')
  }
  if (results.length === 0) {
    throw new TypeError('ESLint JSON output must contain at least one file result.')
  }

  const entries = []
  for (const result of results) {
    const resultDiagnostics = []
    let parseError
    try {
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new TypeError('ESLint JSON results must contain result objects.')
      }
      if (typeof result.filePath !== 'string' || !result.filePath.trim()) {
        throw new TypeError('ESLint JSON result is missing its filePath.')
      }
      if (!Array.isArray(result.messages)) {
        throw new TypeError('ESLint JSON result is missing its messages array.')
      }

      for (const field of ['errorCount', 'warningCount']) {
        if (!Number.isInteger(result[field]) || result[field] < 0) {
          throw new TypeError(`ESLint JSON result has an invalid ${field}.`)
        }
      }
      if (
        'fatalErrorCount' in result
        && (!Number.isInteger(result.fatalErrorCount) || result.fatalErrorCount < 0)
      ) {
        throw new TypeError('ESLint JSON result has an invalid fatalErrorCount.')
      }

      let errorCount = 0
      let warningCount = 0
      let fatalErrorCount = 0
      for (const message of result.messages) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
          throw new TypeError('ESLint JSON messages must contain message objects.')
        }
        if (message.severity !== 1 && message.severity !== 2) {
          throw new TypeError('ESLint JSON message has an invalid severity.')
        }
        if (typeof message.message !== 'string' || !message.message.trim()) {
          throw new TypeError('ESLint JSON message is missing its message text.')
        }
        if (typeof message.ruleId !== 'string' && message.ruleId !== null) {
          throw new TypeError('ESLint JSON message has an invalid ruleId.')
        }
        for (const field of ['line', 'column', 'endLine', 'endColumn']) {
          if (field in message && (!Number.isInteger(message[field]) || message[field] <= 0)) {
            throw new TypeError(`ESLint JSON message has an invalid ${field}.`)
          }
        }
        if ('fatal' in message && typeof message.fatal !== 'boolean') {
          throw new TypeError('ESLint JSON message has an invalid fatal flag.')
        }

        if (message.severity === 2) {
          errorCount += 1
        } else {
          warningCount += 1
        }
        if (message.fatal === true) {
          fatalErrorCount += 1
        }

        resultDiagnostics.push({
          rule: 'G2',
          file: relativeFile(result.filePath, rootDir),
          ...(message.line === undefined ? {} : { line: message.line }),
          message: [message.ruleId, message.message].filter(Boolean).join(': '),
        })
      }

      if (result.errorCount !== errorCount || result.warningCount !== warningCount) {
        throw new TypeError('ESLint JSON result has errorCount/warningCount inconsistent with messages.')
      }
      if ('fatalErrorCount' in result && result.fatalErrorCount !== fatalErrorCount) {
        throw new TypeError('ESLint JSON result has fatalErrorCount inconsistent with messages.')
      }
    } catch (error) {
      parseError = error.message
    }
    entries.push(...resultDiagnostics)
    if (parseError) {
      entries.push({ parseError })
    }
  }

  return entries
}

function parseVitestOutput(output, rootDir, cwd) {
  const report = JSON.parse(output)
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new TypeError('Vitest JSON output must be an object.')
  }
  if (typeof report.success !== 'boolean') {
    throw new TypeError('Vitest JSON output is missing its success boolean.')
  }
  if (!Array.isArray(report.testResults)) {
    throw new TypeError('Vitest JSON output is missing testResults.')
  }

  const countFields = [
    'numTotalTestSuites',
    'numPassedTestSuites',
    'numFailedTestSuites',
    'numPendingTestSuites',
    'numTotalTests',
    'numPassedTests',
    'numFailedTests',
    'numPendingTests',
    'numTodoTests',
  ]
  for (const field of countFields) {
    if (!Number.isInteger(report[field]) || report[field] < 0) {
      throw new TypeError(`Vitest JSON output has an invalid ${field} count.`)
    }
  }

  for (const suite of report.testResults) {
    if (!suite || typeof suite !== 'object' || Array.isArray(suite)) {
      throw new TypeError('Vitest JSON testResults must contain suite objects.')
    }
    if (typeof suite.name !== 'string' || !suite.name.trim()) {
      throw new TypeError('Vitest JSON test suite is missing its name.')
    }
    if (!Number.isFinite(suite.startTime) || !Number.isFinite(suite.endTime)) {
      throw new TypeError('Vitest JSON test suite is missing valid startTime/endTime numbers.')
    }
    if (!['passed', 'failed', 'pending'].includes(suite.status)) {
      throw new TypeError('Vitest JSON test suite is missing a valid status.')
    }
    if (typeof suite.message !== 'string') {
      throw new TypeError('Vitest JSON test suite is missing its message string.')
    }
    if (!Array.isArray(suite.assertionResults)) {
      throw new TypeError('Vitest JSON test suite is missing its assertionResults array.')
    }
    for (const assertion of suite.assertionResults) {
      if (
        !assertion
        || typeof assertion !== 'object'
        || Array.isArray(assertion)
        || !['passed', 'failed', 'pending', 'skipped', 'todo'].includes(assertion.status)
        || typeof assertion.title !== 'string'
        || (
          assertion.duration !== undefined
          && assertion.duration !== null
          && (!Number.isFinite(assertion.duration) || assertion.duration < 0)
        )
        || !Array.isArray(assertion.failureMessages)
        || assertion.failureMessages.some((message) => typeof message !== 'string')
      ) {
        throw new TypeError('Vitest JSON test suite has malformed assertionResults.')
      }
    }
  }

  const suites = report.testResults
  const assertions = suites.flatMap((suite) => suite.assertionResults)
  const assertionCount = (status) => assertions.filter((assertion) => assertion.status === status).length
  const expectedCounts = {
    numTotalTests: assertions.length,
    numPassedTests: assertionCount('passed'),
    numFailedTests: assertionCount('failed'),
    numPendingTests: assertionCount('pending') + assertionCount('skipped'),
    numTodoTests: assertionCount('todo'),
  }
  for (const [field, expected] of Object.entries(expectedCounts)) {
    if (report[field] !== expected) {
      throw new TypeError(`Vitest JSON output has inconsistent ${field} count.`)
    }
  }
  if (
    report.numTotalTestSuites
    !== report.numPassedTestSuites + report.numFailedTestSuites + report.numPendingTestSuites
  ) {
    throw new TypeError('Vitest JSON output has internally inconsistent suite counts.')
  }
  const expectedSuccess = report.numFailedTestSuites === 0 && report.numFailedTests === 0
  if (report.success !== expectedSuccess) {
    throw new TypeError('Vitest JSON output has a success value inconsistent with its failure counts.')
  }

  const failedSuites = report.testResults.filter((suite) => (
    suite.status === 'failed'
    || suite.assertionResults.some((assertion) => assertion.status === 'failed')
  ))

  return {
    failedSuites,
    totalSuites: report.testResults.length,
    success: report.success,
    diagnostics: failedSuites.map((suite) => {
      const failureMessages = suite.assertionResults
        .filter((assertion) => assertion.status === 'failed')
        .flatMap((assertion) => assertion.failureMessages ?? [])
        .filter((message) => typeof message === 'string' && message.trim()) ?? []
      const message = failureMessages.join(' | ') || suite.message?.trim() || 'Unit test suite failed.'

      return {
        rule: 'G3',
        file: suite.name ? relativeFile(suite.name, rootDir, cwd) : '<vitest>',
        message: message.split(/\r?\n/, 1)[0],
      }
    }),
  }
}

async function invoke(runCommand, command, args, cwd) {
  try {
    const result = await runCommand({ command, args, cwd })
    if (!result || !('code' in result) || typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
      throw new TypeError('runCommand must return { code, stdout, stderr }.')
    }
    return { ok: true, result }
  } catch (error) {
    return { ok: false, error }
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

export async function cleanupVitestReport({
  outputFile,
  temporaryDirectory,
  removeFile = rm,
  removeDirectory = rmdir,
}) {
  const diagnostics = []

  try {
    await removeFile(outputFile, { force: true })
  } catch (error) {
    diagnostics.push(toolDiagnostic(
      'G3', '<vitest>', 'Vitest report file cleanup', errorMessage(error),
    ))
  }

  try {
    await removeDirectory(temporaryDirectory)
  } catch (error) {
    diagnostics.push(toolDiagnostic(
      'G3', '<vitest>', 'Vitest report directory cleanup', errorMessage(error),
    ))
  }

  return diagnostics
}

async function runTypeScriptProject({ rootDir, runCommand, project }) {
  const cwd = rootDir
  const args = [typescriptEntrypoint, '--noEmit', '--pretty', 'false', '--project', `${project}/tsconfig.json`]
  const invocation = await invoke(runCommand, process.execPath, args, cwd)
  if (!invocation.ok) {
    return [toolDiagnostic('G1', '<typescript>', 'TypeScript', errorMessage(invocation.error))]
  }
  const { result } = invocation

  const output = commandOutput(result)
  if (result.code === 0 && (result.stdout.length > 0 || result.stderr.length > 0)) {
    return [toolDiagnostic(
      'G1',
      '<typescript>',
      'TypeScript output parser',
      `Unexpected output from a successful TypeScript CLI run. ${output || '(whitespace only)'}`,
    )]
  }

  const diagnostics = parseTypeScriptOutput(output, rootDir, cwd)
  if (diagnostics.length > 0) {
    return diagnostics
  }
  if (result.code !== 0) {
    return [toolDiagnostic('G1', '<typescript>', 'TypeScript', commandOutput(result))]
  }
  return []
}

async function runEslint({ rootDir, runCommand }) {
  const args = [
    eslintEntrypoint,
    '--format', 'json',
    '--max-warnings=0',
    '--ext', '.ts,.tsx,.mts,.cts',
    'api',
    'web',
  ]
  const invocation = await invoke(runCommand, process.execPath, args, rootDir)
  if (!invocation.ok) {
    return [toolDiagnostic('G2', '<eslint>', 'ESLint', errorMessage(invocation.error))]
  }
  const { result } = invocation

  let entries
  try {
    entries = parseEslintOutput(result.stdout, rootDir)
  } catch (parseError) {
    return [toolDiagnostic(
      'G2', '<eslint>', 'ESLint JSON report', `${parseError.message} ${commandOutput(result)}`,
    )]
  }

  const diagnostics = entries.map((entry) => ('parseError' in entry
    ? toolDiagnostic('G2', '<eslint>', 'ESLint JSON report', entry.parseError)
    : entry))
  if (diagnostics.length > 0) {
    return diagnostics
  }
  if (result.code !== 0) {
    return [toolDiagnostic('G2', '<eslint>', 'ESLint', commandOutput(result))]
  }
  return []
}

async function runVitest({ rootDir, runCommand }) {
  const cwd = path.join(rootDir, 'api')
  let temporaryDirectory
  let outputFile
  const diagnostics = []

  try {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'balcao-g3-'))
    outputFile = path.join(temporaryDirectory, 'vitest-results.json')
  } catch (error) {
    return [toolDiagnostic('G3', '<vitest>', 'Vitest report setup', errorMessage(error))]
  }

  try {
    const args = [
      vitestEntrypoint,
      'run',
      '--config', 'vitest.config.mts',
      '--reporter=json',
      `--outputFile=${outputFile}`,
    ]
    const invocation = await invoke(runCommand, process.execPath, args, cwd)
    if (!invocation.ok) {
      diagnostics.push(toolDiagnostic('G3', '<vitest>', 'Vitest', errorMessage(invocation.error)))
      return diagnostics
    }
    const { result } = invocation

    let reportText
    try {
      reportText = await readFile(outputFile, 'utf8')
    } catch (readError) {
      diagnostics.push(toolDiagnostic('G3', '<vitest>', 'Vitest JSON report', `${readError.message} ${commandOutput(result)}`))
      return diagnostics
    }

    let report
    try {
      report = parseVitestOutput(reportText, rootDir, cwd)
    } catch (parseError) {
      diagnostics.push(toolDiagnostic('G3', '<vitest>', 'Vitest JSON report', `${parseError.message} ${commandOutput(result)}`))
      return diagnostics
    }

    diagnostics.push(...report.diagnostics)
    if ((result.code === 0) !== report.success) {
      diagnostics.push(toolDiagnostic(
        'G3',
        '<vitest>',
        'Vitest',
        `Exit code ${result.code} conflicts with report success=${report.success}. ${commandOutput(result)}`,
      ))
    } else if (result.code !== 0 && report.failedSuites.length === 0) {
      diagnostics.push(toolDiagnostic('G3', '<vitest>', 'Vitest', commandOutput(result)))
    } else if (result.code === 0 && report.totalSuites === 0) {
      diagnostics.push(toolDiagnostic('G3', '<vitest>', 'Vitest', 'No unit test files were reported.'))
    }
    return diagnostics
  } finally {
    diagnostics.push(...await cleanupVitestReport({ outputFile, temporaryDirectory }))
  }
}

export async function runG1G3({ rootDir = rootDirFromModule, runCommand }) {
  if (typeof runCommand !== 'function') {
    throw new TypeError('runG1G3 requires a runCommand function.')
  }

  const absoluteRootDir = path.resolve(rootDir)
  const diagnostics = []
  diagnostics.push(...await runTypeScriptProject({ rootDir: absoluteRootDir, runCommand, project: 'api' }))
  diagnostics.push(...await runTypeScriptProject({ rootDir: absoluteRootDir, runCommand, project: 'web' }))
  diagnostics.push(...await runEslint({ rootDir: absoluteRootDir, runCommand }))
  diagnostics.push(...await runVitest({ rootDir: absoluteRootDir, runCommand }))
  return diagnostics
}
