import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstat, readdir, readFile } from 'node:fs/promises'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const localHttpPattern = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i
const legacyAttachmentDirectoryPattern = /(?:^|[^A-Za-z0-9._-])\/tmp\/balcao\/uploads(?:\/|$)/
const consoleMethods = new Set(['debug', 'error', 'info', 'log', 'table', 'trace', 'warn'])

function relativePosix(rootDir, filePath) {
  return path.relative(rootDir, filePath).split(path.sep).join('/') || '.'
}

function isExcludedSource(rootDir, filePath) {
  const relativePath = relativePosix(rootDir, filePath)
  const segments = relativePath.split('/')
  return segments.some((segment) => ['test', 'tests'].includes(segment.toLowerCase()))
    || /\.(?:test|spec)\.[^.]+$/i.test(path.basename(filePath))
    || /(?:^|\/)src\/config(?:\/|$)/i.test(relativePath)
}

function isConsoleCall(node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const receiver = node.expression.expression
  return ts.isIdentifier(receiver)
    && receiver.text === 'console'
    && consoleMethods.has(node.expression.name.text)
}

function isInsideDirectConsoleLog(node) {
  let current = node
  while (current.parent) {
    current = current.parent
    if (ts.isCallExpression(current)) return isConsoleCall(current)
    if (ts.isStatement(current) || ts.isSourceFile(current)) return false
  }
  return false
}

function sourceKind(filePath) {
  if (/\.tsx$/i.test(filePath) || /\.jsx$/i.test(filePath)) return ts.ScriptKind.TSX
  if (/\.js$/i.test(filePath) || /\.(?:mjs|cjs)$/i.test(filePath)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

async function collectSourceFiles(directory, files = [], sourceRoot = directory) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return files
    throw error
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    const filePath = path.join(directory, entry.name)
    if (entry.isSymbolicLink()) {
      throw new Error(`G11 source symlink is not scanned: '${relativePosix(sourceRoot, filePath)}'.`)
    }
    if (entry.isDirectory()) {
      await collectSourceFiles(filePath, files, sourceRoot)
    } else if (entry.isFile() && sourceExtensions.has(path.extname(entry.name).toLowerCase())) {
      files.push(filePath)
    }
  }
  return files
}

function bindingNameMatches(bindingName, targetName) {
  if (ts.isIdentifier(bindingName)) return bindingName.text === targetName
  if (ts.isObjectBindingPattern(bindingName) || ts.isArrayBindingPattern(bindingName)) {
    return bindingName.elements.some((element) => (
      ts.isBindingElement(element) && bindingNameMatches(element.name, targetName)
    ))
  }
  return false
}

function findBindingInStatements(statements, name) {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      const isConst = Boolean(statement.declarationList.flags & ts.NodeFlags.Const)
      for (const declaration of statement.declarationList.declarations) {
        if (bindingNameMatches(declaration.name, name)) return { declaration, isConst }
      }
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
      && statement.name?.text === name
    ) {
      return { declaration: statement, isConst: false }
    }
  }
  return null
}

function findFunctionScopedVarBinding(functionLike, name) {
  let binding = null
  const visit = (node) => {
    if (binding || (node !== functionLike && (
      ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)
    ))) return
    if (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent)
      && !(node.parent.flags & ts.NodeFlags.BlockScoped)
      && bindingNameMatches(node.name, name)) {
      binding = { declaration: node, isConst: false }
      return
    }
    ts.forEachChild(node, visit)
  }
  if (functionLike.body) visit(functionLike.body)
  return binding
}

function findNearestBinding(node, name) {
  for (let current = node; current; current = current.parent) {
    if (ts.isCaseBlock(current)) {
      const statements = current.clauses.flatMap((clause) => clause.statements)
      const binding = findBindingInStatements(statements, name)
      if (binding) return binding
    } else if (ts.isBlock(current) || ts.isSourceFile(current)) {
      const binding = findBindingInStatements(current.statements, name)
      if (binding) return binding
    } else if (ts.isFunctionLike(current)) {
      for (const parameter of current.parameters) {
        if (bindingNameMatches(parameter.name, name)) return { declaration: parameter, isConst: false }
      }
      if (ts.isFunctionExpression(current) && current.name?.text === name) {
        return { declaration: current, isConst: false }
      }
      const varBinding = findFunctionScopedVarBinding(current, name)
      if (varBinding) return varBinding
    } else if (ts.isCatchClause(current) && current.variableDeclaration
      && bindingNameMatches(current.variableDeclaration.name, name)) {
      return { declaration: current.variableDeclaration, isConst: false }
    } else if (
      (ts.isForStatement(current) || ts.isForInStatement(current) || ts.isForOfStatement(current))
      && current.initializer && ts.isVariableDeclarationList(current.initializer)
    ) {
      const declaration = current.initializer.declarations.find((item) => bindingNameMatches(item.name, name))
      if (declaration) {
        return {
          declaration,
          isConst: Boolean(current.initializer.flags & ts.NodeFlags.Const),
        }
      }
    }
  }
  return null
}

function evaluateStaticString(expression, resolveIdentifier) {
  if (ts.isStringLiteralLike(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text
  }
  if (ts.isIdentifier(expression)) return resolveIdentifier(expression.text, expression)
  if (ts.isParenthesizedExpression(expression)) {
    return evaluateStaticString(expression.expression, resolveIdentifier)
  }
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluateStaticString(expression.left, resolveIdentifier)
    const right = evaluateStaticString(expression.right, resolveIdentifier)
    return left === null || right === null ? null : left + right
  }
  if (!ts.isTemplateExpression(expression)) return null

  let value = expression.head.text
  for (const span of expression.templateSpans) {
    const resolved = evaluateStaticString(span.expression, resolveIdentifier)
    if (resolved === null) return null
    value += resolved + span.literal.text
  }
  return value
}

async function inspectSourceDirectory(rootDir, relativePath) {
  let currentPath = rootDir
  let info
  try {
    info = await lstat(currentPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'missing', path: relativePath }
    throw error
  }
  if (info.isSymbolicLink()) return { kind: 'symlink', path: '.' }
  if (!info.isDirectory()) return { kind: 'not-directory', path: '.' }

  const segments = relativePath.split('/')
  for (const [index, segment] of segments.entries()) {
    currentPath = path.join(currentPath, segment)
    try {
      info = await lstat(currentPath)
    } catch (error) {
      if (error?.code === 'ENOENT') return { kind: 'missing', path: relativePath }
      if (error?.code === 'ENOTDIR') return { kind: 'not-directory', path: segments.slice(0, index + 1).join('/') }
      throw error
    }
    const inspectedPath = segments.slice(0, index + 1).join('/')
    if (info.isSymbolicLink()) return { kind: 'symlink', path: inspectedPath }
    if (!info.isDirectory()) return { kind: 'not-directory', path: inspectedPath }
  }
  return { kind: 'directory', path: relativePath }
}

function resolveStaticString(name, position, resolving = new Set()) {
  const binding = findNearestBinding(position, name)
  const declaration = binding?.declaration
  if (!binding?.isConst || !ts.isVariableDeclaration(declaration)
    || !ts.isIdentifier(declaration.name) || declaration.name.text !== name || !declaration.initializer
    || resolving.has(declaration)) {
    return null
  }

  resolving.add(declaration)
  const value = evaluateStaticString(
    declaration.initializer,
    (nestedName, nestedPosition) => resolveStaticString(nestedName, nestedPosition, resolving),
  )
  resolving.delete(declaration)
  return value
}

function diagnostic(rootDir, filePath, line, message) {
  return { rule: 'G11', file: relativePosix(rootDir, filePath), line, message }
}

function scanSourceFile(rootDir, filePath, text) {
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, sourceKind(filePath))
  if (sourceFile.parseDiagnostics.length > 0) {
    const parseError = sourceFile.parseDiagnostics[0]
    const line = sourceFile.getLineAndCharacterOfPosition(parseError.start ?? 0).line + 1
    return [diagnostic(rootDir, filePath, line, `G11 TypeScript parser: ${ts.flattenDiagnosticMessageText(parseError.messageText, ' ')}`)]
  }

  const findings = []
  const seen = new Set()
  const findMatches = (value) => {
    const matches = []
    if (localHttpPattern.test(value)) {
      matches.push('Hardcoded local absolute HTTP URL; use the configured proxy or a relative URL.')
    }
    if (legacyAttachmentDirectoryPattern.test(value)) {
      matches.push("Hardcoded global legacy attachment directory '/tmp/balcao/uploads'; use the configured storage directory.")
    }
    return matches
  }
  const isFoldedStringChild = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      const isFoldableParent = ts.isTemplateExpression(parent)
        || ts.isParenthesizedExpression(parent)
        || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken)
      if (!isFoldableParent) break
      if (evaluateStaticString(parent, (name, position) => resolveStaticString(name, position)) !== null) {
        return true
      }
    }
    return false
  }
  const visit = (node) => {
    if (isInsideDirectConsoleLog(node)) {
      ts.forEachChild(node, visit)
      return
    }

    const isTemplateChunk = node.kind === ts.SyntaxKind.TemplateHead
      || node.kind === ts.SyntaxKind.TemplateMiddle
      || node.kind === ts.SyntaxKind.TemplateTail
    const isStaticComposition = ts.isTemplateExpression(node)
      || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    const foldedValue = isStaticComposition
      ? evaluateStaticString(node, (name, position) => resolveStaticString(name, position))
      : null
    const isStringPart = ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node) || isTemplateChunk
    if (foldedValue !== null || (isStringPart && !isFoldedStringChild(node))) {
      const value = foldedValue ?? node.text
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
      for (const message of findMatches(value)) {
        const key = `${node.getStart(sourceFile)}:${message}`
        if (seen.has(key)) continue
        seen.add(key)
        findings.push(diagnostic(rootDir, filePath, line, message))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return findings
}

export async function runG11({ rootDir = repositoryRoot } = {}) {
  const absoluteRoot = path.resolve(rootDir)
  const sources = [path.join(absoluteRoot, 'api/src'), path.join(absoluteRoot, 'web/src')]
  const diagnostics = []
  try {
    for (const sourceDirectory of sources) {
      const relativeSourcePath = relativePosix(absoluteRoot, sourceDirectory)
      const sourceStatus = await inspectSourceDirectory(absoluteRoot, relativeSourcePath)
      if (sourceStatus.kind === 'symlink') {
        return [{
          rule: 'G11',
          file: '<g11>',
          message: `G11 required source path '${sourceStatus.path}' is a symlink.`,
        }]
      }
      if (sourceStatus.kind === 'missing') {
        return [{
          rule: 'G11',
          file: '<g11>',
          message: `G11 required source directory '${relativeSourcePath}' is missing.`,
        }]
      }
      if (sourceStatus.kind === 'not-directory') {
        return [{
          rule: 'G11',
          file: '<g11>',
          message: `G11 required source path '${sourceStatus.path}' is not a directory.`,
        }]
      }
      const files = await collectSourceFiles(sourceDirectory)
      for (const filePath of files) {
        if (isExcludedSource(absoluteRoot, filePath)) continue
        diagnostics.push(...scanSourceFile(absoluteRoot, filePath, await readFile(filePath, 'utf8')))
      }
    }
  } catch (error) {
    return [{
      rule: 'G11',
      file: '<g11>',
      message: `G11 source scan failed: ${error instanceof Error ? error.message : String(error)}`,
    }]
  }

  return diagnostics.sort((left, right) => (
    left.file.localeCompare(right.file)
    || left.line - right.line
    || left.message.localeCompare(right.message)
  ))
}
