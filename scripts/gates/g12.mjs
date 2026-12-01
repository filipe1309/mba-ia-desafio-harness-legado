import { realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const requiredSeedAssertions = [
  'creates the same three users, tickets, and replies only once across repeated runs',
  'preserves every field of a ticket changed after the first run',
  'rolls back all seed writes when a transaction query fails',
]

function oneLine(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function relativePosix(rootDir, filePath) {
  return path.relative(rootDir, filePath).split(path.sep).join('/') || '.'
}

function toolDiagnostic(message) {
  return { rule: 'G12', file: '<vitest>', message: oneLine(message) || 'Vitest did not complete successfully.' }
}

function seedDiagnostic(rootDir, seedFile, message) {
  return { rule: 'G12', file: relativePosix(rootDir, seedFile), message: oneLine(message) }
}

function canonicalPath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

function assertionFailureMessage(assertion) {
  const details = Array.isArray(assertion.failureMessages)
    ? assertion.failureMessages.filter((message) => typeof message === 'string' && message.trim()).join(' | ')
    : ''
  return oneLine(details || `Seed contract assertion '${assertion.title}' did not pass.`)
}

function validateReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new TypeError('Vitest JSON output must be an object.')
  }
  if (typeof report.success !== 'boolean') {
    throw new TypeError('Vitest JSON output is missing its success boolean.')
  }
  if (!Array.isArray(report.testResults)) {
    throw new TypeError('Vitest JSON output is missing testResults.')
  }
  for (const field of ['numTotalTestSuites', 'numPassedTestSuites', 'numFailedTestSuites', 'numPendingTestSuites']) {
    if (!Number.isInteger(report[field]) || report[field] < 0) {
      throw new TypeError(`Vitest JSON output has an invalid ${field} count.`)
    }
  }
  for (const field of ['numTotalTests', 'numPassedTests', 'numFailedTests', 'numPendingTests', 'numTodoTests']) {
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
    if (!['passed', 'failed', 'pending'].includes(suite.status)) {
      throw new TypeError('Vitest JSON test suite is missing a valid status.')
    }
    if (!Array.isArray(suite.assertionResults)) {
      throw new TypeError('Vitest JSON test suite is missing its assertionResults array.')
    }
    for (const assertion of suite.assertionResults) {
      if (
        !assertion
        || typeof assertion !== 'object'
        || Array.isArray(assertion)
        || typeof assertion.title !== 'string'
        || !['passed', 'failed', 'pending', 'skipped', 'todo', 'disabled'].includes(assertion.status)
        || !Array.isArray(assertion.failureMessages)
        || assertion.failureMessages.some((message) => typeof message !== 'string')
      ) {
        throw new TypeError('Vitest JSON test suite has malformed assertionResults.')
      }
    }
  }
  const suitesByStatus = report.testResults.reduce((counts, suite) => {
    counts[suite.status] += 1
    return counts
  }, { passed: 0, failed: 0, pending: 0 })
  if (
    report.numTotalTestSuites < report.testResults.length
    || report.numPassedTestSuites < suitesByStatus.passed
    || report.numFailedTestSuites < suitesByStatus.failed
    || report.numPendingTestSuites < suitesByStatus.pending
    || report.numTotalTestSuites
      !== report.numPassedTestSuites + report.numFailedTestSuites + report.numPendingTestSuites
  ) {
    throw new TypeError('Vitest JSON output has internally inconsistent suite counts.')
  }
  const assertions = report.testResults.flatMap((suite) => suite.assertionResults)
  const testsByStatus = assertions.reduce((counts, assertion) => {
    counts[assertion.status] = (counts[assertion.status] ?? 0) + 1
    return counts
  }, {})
  if (
    report.numTotalTests !== assertions.length
    || report.numPassedTests !== (testsByStatus.passed ?? 0)
    || report.numFailedTests !== (testsByStatus.failed ?? 0)
    || report.numPendingTests !== (testsByStatus.pending ?? 0) + (testsByStatus.skipped ?? 0) + (testsByStatus.disabled ?? 0)
    || report.numTodoTests !== (testsByStatus.todo ?? 0)
  ) {
    throw new TypeError('Vitest JSON output has internally inconsistent test counts.')
  }
  const hasFailedSuite = report.numFailedTestSuites > 0
    || report.numFailedTests > 0
    || report.testResults.some((suite) => (
      suite.status === 'failed' || suite.assertionResults.some((assertion) => assertion.status === 'failed')
    ))
  if (report.success === hasFailedSuite) {
    throw new TypeError('Vitest JSON output has a success value inconsistent with its test results.')
  }
  return report
}

function inspectSeedReport(report, rootDir, apiDirectory, seedTestFile, seedFile, exitCode) {
  const suite = report.testResults.find((result) => (
    canonicalPath(path.resolve(apiDirectory, result.name)) === canonicalPath(seedTestFile)
  ))
  if (!suite) {
    return [seedDiagnostic(rootDir, seedFile, 'Vitest did not report execution of api/src/seed/run-seed.test.ts.')]
  }

  const assertions = new Map(suite.assertionResults.map((assertion) => [assertion.title, assertion]))
  const diagnostics = []
  for (const title of requiredSeedAssertions) {
    const assertion = assertions.get(title)
    if (!assertion) {
      diagnostics.push(seedDiagnostic(rootDir, seedFile, `Required seed verification was not executed: '${title}'.`))
    } else if (assertion.status !== 'passed') {
      diagnostics.push(seedDiagnostic(rootDir, seedFile, assertionFailureMessage(assertion)))
    }
  }

  const failedAssertions = suite.assertionResults.filter((assertion) => assertion.status === 'failed')
  for (const assertion of failedAssertions) {
    const message = assertionFailureMessage(assertion)
    if (!diagnostics.some((item) => item.message === message)) {
      diagnostics.push(seedDiagnostic(rootDir, seedFile, message))
    }
  }
  if ((suite.status !== 'passed' || !report.success || exitCode !== 0) && diagnostics.length === 0) {
    diagnostics.push(seedDiagnostic(rootDir, seedFile, 'Vitest reported a failed seed suite without a failed assertion.'))
  }
  return diagnostics
}

export async function runG12({ rootDir = repositoryRoot, runCommand } = {}) {
  const absoluteRoot = path.resolve(rootDir)
  const apiDirectory = path.join(absoluteRoot, 'api')
  const seedTestFile = path.join(apiDirectory, 'src/seed/run-seed.test.ts')
  const seedFile = path.join(apiDirectory, 'src/seed/run-seed.ts')
  if (typeof runCommand !== 'function') return [toolDiagnostic('runCommand must be a function.')]

  let temporaryDirectory
  try {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'balcao-g12-'))
    const outputFile = path.join(temporaryDirectory, 'vitest-results.json')
    const result = await runCommand({
      command: process.execPath,
      args: [
        path.join(apiDirectory, 'node_modules/vitest/vitest.mjs'),
        'run',
        'src/seed/run-seed.test.ts',
        '--reporter=json',
        `--outputFile=${outputFile}`,
      ],
      cwd: apiDirectory,
    })
    if (
      !result
      || !Number.isInteger(result.code)
      || typeof result.stdout !== 'string'
      || typeof result.stderr !== 'string'
    ) {
      return [toolDiagnostic('Vitest runner returned an invalid { code, stdout, stderr } result.')]
    }

    let report
    try {
      report = validateReport(JSON.parse(await readFile(outputFile, 'utf8')))
    } catch (error) {
      return [toolDiagnostic(`Vitest JSON report is invalid: ${error instanceof Error ? error.message : String(error)}`)]
    }
    return inspectSeedReport(report, absoluteRoot, apiDirectory, seedTestFile, seedFile, result.code)
  } catch (error) {
    return [toolDiagnostic(`Vitest could not run the real seed test: ${error instanceof Error ? error.message : String(error)}`)]
  } finally {
    if (temporaryDirectory) {
      try {
        await rm(temporaryDirectory, { recursive: true, force: true })
      } catch {
        // Temporary report cleanup must not conceal the seed test result.
      }
    }
  }
}
