import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runG1G3 } from './g1-g3.mjs'
import { runG4G9 } from './g4-g9.mjs'
import { runG10 } from './g10.mjs'
import { runG11 } from './g11.mjs'
import { runG12 } from './g12.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const defaultGateRunners = [
  { name: 'G1–G3', rule: 'G1', run: runG1G3 },
  { name: 'G4–G9', rule: 'G4', run: runG4G9 },
  { name: 'G10', rule: 'G10', run: runG10 },
  { name: 'G11', rule: 'G11', run: runG11 },
  { name: 'G12', rule: 'G12', run: runG12 },
]

function executeCommand({ command, args, cwd }) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status === null) {
    throw new Error(`Process terminated${result.signal ? ` by ${result.signal}` : ''}.`)
  }
  return {
    code: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

function oneLine(value) {
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function normalizeDiagnostic(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new TypeError('diagnostic must be an object.')
  }
  if (!/^G(?:[1-9]|1[0-2])$/.test(item.rule)) {
    throw new TypeError('diagnostic rule must be G1 through G12.')
  }
  if (typeof item.file !== 'string' || !item.file.trim()) {
    throw new TypeError('diagnostic file must be a non-empty string.')
  }
  if (typeof item.message !== 'string' || !item.message.trim()) {
    throw new TypeError('diagnostic message must be a non-empty string.')
  }
  if (item.line !== undefined && (!Number.isInteger(item.line) || item.line < 1)) {
    throw new TypeError('diagnostic line must be a positive integer when provided.')
  }
  if (item.dependency !== undefined && typeof item.dependency !== 'string') {
    throw new TypeError('diagnostic dependency must be a string when provided.')
  }

  return {
    rule: item.rule,
    file: oneLine(item.file.replaceAll('\\', '/')),
    ...(item.line === undefined ? {} : { line: item.line }),
    ...(item.dependency === undefined ? {} : { dependency: oneLine(item.dependency) }),
    message: oneLine(item.message),
  }
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareDiagnostics(left, right) {
  return Number(left.rule.slice(1)) - Number(right.rule.slice(1))
    || compareText(left.file, right.file)
    || (left.line ?? 0) - (right.line ?? 0)
    || compareText(left.dependency ?? '', right.dependency ?? '')
    || compareText(left.message, right.message)
}

export async function runAllGates({
  rootDir = repositoryRoot,
  runCommand = executeCommand,
  gateRunners = defaultGateRunners,
} = {}) {
  const diagnostics = []
  for (const runner of gateRunners) {
    try {
      const result = await runner.run({ rootDir, runCommand })
      if (!Array.isArray(result)) {
        throw new TypeError('gate runner must return a diagnostics array.')
      }
      result.forEach((item, index) => {
        try {
          diagnostics.push(normalizeDiagnostic(item))
        } catch (error) {
          diagnostics.push({
            rule: runner.rule,
            file: '<gates>',
            message: oneLine(`${runner.name} returned invalid diagnostic ${index + 1}: ${error.message}`),
          })
        }
      })
    } catch (error) {
      diagnostics.push({
        rule: runner.rule,
        file: '<gates>',
        message: oneLine(`${runner.name} gate runner failed: ${error instanceof Error ? error.message : String(error)}`),
      })
    }
  }

  const unique = new Map()
  for (const item of diagnostics) unique.set(JSON.stringify(item), item)
  return [...unique.values()].sort(compareDiagnostics)
}

export function formatDiagnostics(diagnostics) {
  if (diagnostics.length === 0) return 'Gates PASSED: 12 rules, 0 findings.'
  const rules = new Set(diagnostics.map(({ rule }) => rule)).size
  const lines = [`Gates FAILED: ${diagnostics.length} finding(s) across ${rules} rule(s).`]
  for (const item of diagnostics) {
    const location = `${item.file}${item.line === undefined ? '' : `:${item.line}`}`
    const dependency = item.dependency === undefined ? '' : ` [${item.dependency}]`
    lines.push(`[${item.rule}] ${location}${dependency} — ${item.message}`)
  }
  return lines.join('\n')
}

export function isDirectExecution(entryPath, moduleUrl) {
  if (!entryPath) return false
  try {
    return realpathSync(entryPath) === realpathSync(fileURLToPath(moduleUrl))
  } catch {
    return false
  }
}

if (isDirectExecution(process.argv[1], import.meta.url)) {
  const diagnostics = await runAllGates()
  process.stdout.write(`${formatDiagnostics(diagnostics)}\n`)
  if (diagnostics.length > 0) process.exitCode = 1
}