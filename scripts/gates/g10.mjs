import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const knipEntrypoint = path.join(repositoryRoot, 'node_modules/knip/bin/knip.js')
const dependencyCategories = [
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
]
const issueCategories = ['files', 'exports', 'types', ...dependencyCategories]
// Knip 6.49 categories outside the current include/G10 contract fail closed if findings appear.
const unsupportedIssueCategories = [
  'subpaths',
  'nsExports',
  'nsTypes',
  'unlisted',
  'binaries',
  'unresolved',
  'enumMembers',
  'namespaceMembers',
  'duplicates',
  'catalog',
  'catalogReferences',
  'cycles',
]

function oneLine(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function relativePosix(rootDir, filePath) {
  const portablePath = filePath.replaceAll('\\', path.sep)
  const absolutePath = path.isAbsolute(portablePath)
    ? path.resolve(portablePath)
    : path.resolve(rootDir, portablePath)
  return oneLine(path.relative(rootDir, absolutePath).split(path.sep).join('/')) || '.'
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function sortDiagnostics(diagnostics) {
  return diagnostics.sort((left, right) => (
    compareText(left.file, right.file)
    || (left.line ?? 0) - (right.line ?? 0)
    || compareText(left.dependency ?? '', right.dependency ?? '')
    || compareText(left.message, right.message)
  ))
}

function validateItems(issue, field, { requireLine = false } = {}) {
  if (!(field in issue)) return []
  if (!Array.isArray(issue[field])) {
    throw new TypeError(`Knip issue ${field} must be an array.`)
  }
  return issue[field].map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError(`Knip issue ${field} must contain objects.`)
    }
    if (typeof item.name !== 'string' || !item.name.trim()) {
      throw new TypeError(`Knip issue ${field} is missing an item name.`)
    }
    if ('line' in item && (!Number.isInteger(item.line) || item.line < 1)) {
      throw new TypeError(`Knip issue ${field} has an invalid line.`)
    }
    if (requireLine && !('line' in item)) {
      throw new TypeError(`Knip issue ${field} is missing a line.`)
    }
    return item
  })
}

export function parseKnipOutput(output, rootDir) {
  let report
  try {
    report = JSON.parse(output)
  } catch (error) {
    throw new TypeError(`Invalid Knip JSON: ${error.message}`)
  }
  if (!report || typeof report !== 'object' || Array.isArray(report) || !Array.isArray(report.issues)) {
    throw new TypeError('Knip JSON must contain an issues array.')
  }

  const diagnostics = []
  const add = (file, message, extras = {}) => {
    const normalizedMessage = oneLine(message)
    if (!normalizedMessage) throw new TypeError('Knip issue produced an empty diagnostic message.')
    diagnostics.push({ rule: 'G10', file: relativePosix(rootDir, file), ...extras, message: normalizedMessage })
  }

  for (const issue of report.issues) {
    if (!issue || typeof issue !== 'object' || Array.isArray(issue)) {
      throw new TypeError('Knip issues must contain issue objects.')
    }
    if (typeof issue.file !== 'string' || !issue.file.trim()) {
      throw new TypeError('Knip issue is missing its file path.')
    }

    for (const category of Object.keys(issue).filter((key) => key !== 'file')) {
      if (issueCategories.includes(category)) continue
      if (unsupportedIssueCategories.includes(category)) {
        if (!Array.isArray(issue[category])) {
          throw new TypeError(`Knip issue ${category} must be an array.`)
        }
        if (issue[category].length > 0) {
          throw new TypeError(`Knip issue contains findings in unsupported category '${category}'.`)
        }
        continue
      }
      if (Array.isArray(issue[category]) && issue[category].length === 0) continue
      throw new TypeError(`Knip issue contains findings or invalid data in unknown category '${category}'.`)
    }

    if (!issueCategories.some((category) => category in issue)) {
      throw new TypeError('Knip issue must contain at least one recognized category.')
    }

    for (const file of validateItems(issue, 'files')) {
      add(file.name, `Unused file: ${file.name}`)
    }
    for (const exported of validateItems(issue, 'exports')) {
      add(issue.file, `Unused export '${exported.name}'.`, exported.line === undefined ? {} : { line: exported.line })
    }
    for (const exportedType of validateItems(issue, 'types')) {
      add(issue.file, `Unused type export '${exportedType.name}'.`, exportedType.line === undefined ? {} : { line: exportedType.line })
    }
    for (const category of dependencyCategories) {
      for (const dependency of validateItems(issue, category)) {
        add(issue.file, `Unused dependency '${dependency.name}'.`, {
          dependency: dependency.name,
          ...(dependency.line === undefined ? {} : { line: dependency.line }),
        })
      }
    }
  }

  return sortDiagnostics(diagnostics)
}

function toolDiagnostic(rootDir, message) {
  return {
    rule: 'G10',
    file: '<knip>',
    message: oneLine(message) || `Knip failed for ${rootDir}.`,
  }
}

function commandOutput(result) {
  return [result.stderr, result.stdout].filter((value) => value.trim()).join('\n')
}

export async function runG10({ rootDir = repositoryRoot, runCommand } = {}) {
  const absoluteRootDir = path.resolve(rootDir)
  if (typeof runCommand !== 'function') {
    return [toolDiagnostic(absoluteRootDir, 'runCommand must be a function.')]
  }

  let result
  try {
    result = await runCommand({
      command: process.execPath,
      args: [
        knipEntrypoint,
        '--no-progress',
        '--no-config-hints',
        '--no-gitignore',
        '--reporter', 'json',
        '--config', path.join(absoluteRootDir, 'knip.json'),
      ],
      cwd: absoluteRootDir,
    })
  } catch (error) {
    return [toolDiagnostic(absoluteRootDir, `Knip could not run: ${error instanceof Error ? error.message : String(error)}`)]
  }

  if (
    !result
    || !Number.isInteger(result.code)
    || typeof result.stdout !== 'string'
    || typeof result.stderr !== 'string'
  ) {
    return [toolDiagnostic(absoluteRootDir, 'Knip runner returned an invalid { code, stdout, stderr } result.')]
  }

  let diagnostics
  try {
    diagnostics = parseKnipOutput(result.stdout, absoluteRootDir)
  } catch (error) {
    return [toolDiagnostic(
      absoluteRootDir,
      `Knip JSON report is invalid: ${error instanceof Error ? error.message : String(error)} ${commandOutput(result)}`,
    )]
  }

  if (result.code !== 0 && result.code !== 1) {
    diagnostics.push(toolDiagnostic(
      absoluteRootDir,
      `Knip exited with code ${result.code}. ${commandOutput(result)}`,
    ))
  } else if (result.code === 1 && diagnostics.length === 0) {
    diagnostics.push(toolDiagnostic(
      absoluteRootDir,
      `Knip exited with code 1 without reporting issues. ${commandOutput(result)}`,
    ))
  }

  return sortDiagnostics(diagnostics)
}
