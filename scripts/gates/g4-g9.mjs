import { existsSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const dependencyCruiserEntrypoint = path.join(
  repositoryRoot,
  'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs',
)
const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const nodeBuiltins = new Set(builtinModules.map((name) => name.replace(/^node:/, '').split('/')[0]))
const projects = [
  { name: 'api', config: 'api/tsconfig.json', source: 'api/src', scan: 'api/src' },
  { name: 'web', config: 'web/tsconfig.json', source: 'web/src', scan: 'web' },
]
const diagnosticOrder = new Map(['G4', 'G5', 'G6', 'G7', 'G8', 'G9'].map((rule, index) => [rule, index]))

function relativePosix(rootDir, filePath) {
  return path.relative(rootDir, filePath).split(path.sep).join('/') || '.'
}

function isWithin(filePath, directory) {
  const relative = path.relative(path.resolve(directory), path.resolve(filePath))
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function normalizeAbsolute(filePath) {
  return path.normalize(path.resolve(filePath))
}

function getPackageName(specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) {
    return undefined
  }
  const segments = specifier.split('/')
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
}

function isNodeBuiltin(specifier) {
  const name = specifier.replace(/^node:/, '').split('/')[0]
  return specifier.startsWith('node:') || nodeBuiltins.has(name)
}

function sourceLine(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
}

function unwrapExpression(node) {
  let current = node
  while (
    current
    && (ts.isParenthesizedExpression(current)
      || ts.isAsExpression(current)
      || ts.isTypeAssertionExpression(current)
      || ts.isNonNullExpression(current)
      || ts.isSatisfiesExpression(current))
  ) {
    current = current.expression
  }
  return current
}

function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  return undefined
}

function staticStringExpression(node, checker, activeSymbols = new Set()) {
  const expression = unwrapExpression(node)
  if (ts.isStringLiteralLike(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text
  }
  if (!ts.isIdentifier(expression) || !checker) return undefined
  const symbol = checker.getSymbolAtLocation(expression)
  if (!symbol || activeSymbols.has(symbol)) return undefined
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
  const variableDeclaration = declaration && ts.isBindingElement(declaration)
    ? declaration.parent.parent
    : declaration
  if (!variableDeclaration || !ts.isVariableDeclaration(variableDeclaration)
    || !ts.isVariableDeclarationList(variableDeclaration.parent)
    || (variableDeclaration.parent.flags & ts.NodeFlags.Const) === 0) {
    return undefined
  }
  const variable = declaredVariableInitializer(symbol)
  if (!variable?.initializer) return undefined
  const next = new Set(activeSymbols)
  next.add(symbol)
  return staticStringExpression(variable.initializer, checker, next)
}

function accessParts(node, checker) {
  const expression = unwrapExpression(node)
  if (ts.isPropertyAccessExpression(expression)) {
    return { base: expression.expression, property: expression.name.text }
  }
  if (ts.isElementAccessExpression(expression) && expression.argumentExpression) {
    const property = staticStringExpression(expression.argumentExpression, checker)
    if (property !== undefined) return { base: expression.expression, property }
  }
  return undefined
}

function containingImportDeclaration(node) {
  let current = node
  while (current && !ts.isImportDeclaration(current)) current = current.parent
  return current
}

function isNodeProcessImport(node) {
  const declaration = containingImportDeclaration(node)
  if (!declaration?.moduleSpecifier
    || !ts.isStringLiteralLike(declaration.moduleSpecifier)
    || !['node:process', 'process'].includes(declaration.moduleSpecifier.text)) return false
  if (ts.isImportSpecifier(node)) {
    const importedName = node.propertyName?.text ?? node.name.text
    return importedName === 'default' || importedName === 'process'
  }
  return ts.isImportClause(node) || ts.isNamespaceImport(node)
}

function isNodeProcessEnvironmentImport(node) {
  const declaration = containingImportDeclaration(node)
  if (!ts.isImportSpecifier(node)) return false
  const importedName = node.propertyName?.text ?? node.name.text
  return importedName === 'env'
    && declaration?.moduleSpecifier
    && ts.isStringLiteralLike(declaration.moduleSpecifier)
    && ['node:process', 'process'].includes(declaration.moduleSpecifier.text)
}

function declaredVariableInitializer(symbol) {
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0]
  if (declaration && ts.isVariableDeclaration(declaration)) {
    return { initializer: declaration.initializer, declaration }
  }
  if (declaration && ts.isBindingElement(declaration)) {
    const variable = declaration.parent.parent
    if (ts.isVariableDeclaration(variable)) {
      return { initializer: variable.initializer, declaration }
    }
  }
  return undefined
}

function originOf(node, checker, activeSymbols = new Set()) {
  const expression = unwrapExpression(node)
  if (!expression) return undefined

  if (ts.isAwaitExpression(expression)) {
    return originOf(expression.expression, checker, activeSymbols)
  }

  if (ts.isCallExpression(expression)
    && expression.expression.kind === ts.SyntaxKind.ImportKeyword
    && expression.arguments.length > 0
    && ['node:process', 'process'].includes(staticStringExpression(expression.arguments[0], checker))) {
    return 'api-process-namespace'
  }

  if (ts.isMetaProperty(expression)) {
    return expression.keywordToken === ts.SyntaxKind.ImportKeyword && expression.name.text === 'meta'
      ? 'web-meta'
      : undefined
  }

  const access = accessParts(expression, checker)
  if (access) {
    const baseOrigin = originOf(access.base, checker, activeSymbols)
    if (baseOrigin === 'global-object' && access.property === 'process') return 'api-process'
    if (baseOrigin === 'api-process-namespace' && access.property === 'default') return 'api-process'
    if (baseOrigin === 'api-process-namespace' && access.property === 'env') return 'api-env'
    if (baseOrigin === 'api-process' && access.property === 'env') return 'api-env'
    if (baseOrigin === 'web-meta' && access.property === 'env') return 'web-env'
    if (baseOrigin === 'api-env-import') return 'api-env-import'
    if (baseOrigin === 'api-env' || baseOrigin === 'web-env') return baseOrigin
    return undefined
  }

  if (!ts.isIdentifier(expression)) return undefined
  const symbol = checker.getSymbolAtLocation(expression)

  if (expression.text === 'globalThis') {
    const declarations = symbol?.declarations ?? []
    const isShadowed = declarations.some((declaration) => !declaration.getSourceFile().isDeclarationFile)
    return !isShadowed ? 'global-object' : undefined
  }

  if (expression.text === 'process') {
    if (!symbol) return 'api-process'
    const declarations = symbol.declarations ?? []
    if (declarations.some((declaration) => isNodeProcessEnvironmentImport(declaration))) {
      return 'api-env-import'
    }
    if (declarations.some((declaration) => isNodeProcessImport(declaration))) {
      return 'api-process'
    }
    const variable = declaredVariableInitializer(symbol)
    if (variable?.initializer) {
      if (activeSymbols.has(symbol)) return undefined
      const next = new Set(activeSymbols)
      next.add(symbol)
      if (ts.isBindingElement(variable.declaration)
        && originOf(variable.initializer, checker, next) === 'global-object'
        && bindingPropertyName(variable.declaration, checker) === 'process') {
        return 'api-process'
      }
      if (ts.isBindingElement(variable.declaration)) {
        const baseOrigin = originOf(variable.initializer, checker, next)
        const key = bindingPropertyName(variable.declaration, checker)
        if (baseOrigin === 'api-process-namespace' && key === 'default') return 'api-process'
        if (baseOrigin === 'api-process-namespace' && key === 'env') return 'api-env'
      }
      return originOf(variable.initializer, checker, next)
    }
    const isNodeGlobal = declarations.some((declaration) => (
      declaration.getSourceFile().fileName.replaceAll('\\', '/').includes('/@types/node/')
    ))
    return isNodeGlobal ? 'api-process' : undefined
  }

  if (!symbol || activeSymbols.has(symbol)) return undefined
  const next = new Set(activeSymbols)
  next.add(symbol)

  if (isNodeProcessEnvironmentImport(symbol.valueDeclaration ?? symbol.declarations?.[0])) {
    return 'api-env-import'
  }
  if (isNodeProcessImport(symbol.valueDeclaration ?? symbol.declarations?.[0])) {
    return 'api-process'
  }

  const variable = declaredVariableInitializer(symbol)
  if (!variable) return undefined
  if (ts.isBindingElement(variable.declaration)) {
    const binding = variable.declaration
    const bindingOrigin = originOf(variable.initializer, checker, next)
    const key = bindingPropertyName(binding, checker)
    if (bindingOrigin === 'global-object' && key === 'process') return 'api-process'
    if (bindingOrigin === 'api-process-namespace' && key === 'default') return 'api-process'
    if (bindingOrigin === 'api-process-namespace' && key === 'env') return 'api-env'
    if (bindingOrigin === 'api-process' && key === 'env') return 'api-env'
    if (bindingOrigin === 'api-env-import') return 'api-env'
    if (bindingOrigin === 'web-meta' && key === 'env') return 'web-env'
    if (bindingOrigin === 'api-env' || bindingOrigin === 'web-env') return bindingOrigin
  }
  return originOf(variable.initializer, checker, next)
}

function bindingPropertyName(binding, checker) {
  const property = binding.propertyName ?? binding.name
  return ts.isComputedPropertyName(property)
    ? staticStringExpression(property.expression, checker)
    : propertyNameText(property)
}

function bindingEnvironmentOrigin(binding, checker) {
  if (!ts.isBindingElement(binding)) return undefined
  const variable = binding.parent.parent
  if (!ts.isVariableDeclaration(variable)) return undefined
  const baseOrigin = originOf(variable.initializer, checker)
  const property = bindingPropertyName(binding, checker)
  if (baseOrigin === 'api-env-import') return 'api-env'
  if (baseOrigin === 'api-env') return 'api-env'
  if (baseOrigin === 'api-process-namespace' && property === 'env') return 'api-env'
  if (baseOrigin === 'api-process' && property === 'env') return 'api-env'
  if (baseOrigin === 'web-meta' && property === 'env') return 'web-env'
  return undefined
}

export function findEnvironmentReads(sourceFile, checker, projectName) {
  const reads = []
  const seenLines = new Set()
  const sourcePath = sourceFile.fileName.replaceAll('\\', '/')
  const allowed = projectName === 'api'
    ? /\/api\/src\/config(?:\/|$)/.test(sourcePath)
    : /\/web\/src\/config(?:\/|$)/.test(sourcePath)
  if (allowed) return reads

  const addRead = (node, kind) => {
    const line = sourceLine(sourceFile, node)
    const key = `${sourceFile.fileName}:${line}`
    if (seenLines.has(key)) return
    seenLines.add(key)
    reads.push({ line, kind })
  }

  const visit = (node) => {
    if (ts.isBindingElement(node)) {
      const origin = bindingEnvironmentOrigin(node, checker)
      if (origin === 'api-env' || origin === 'web-env') addRead(node, origin)
    }

    const parts = accessParts(node, checker)
    if (parts) {
      const baseOrigin = originOf(parts.base, checker)
      if (parts.property === 'env' && ['api-process', 'api-process-namespace'].includes(baseOrigin)) {
        addRead(node, 'api-env')
      }
      if (parts.property === 'env' && baseOrigin === 'web-meta') addRead(node, 'web-env')
      if (baseOrigin === 'api-env-import') addRead(node, 'api-env')
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return reads
}

function nodeModuleImport(node) {
  const declaration = containingImportDeclaration(node)
  return declaration?.moduleSpecifier
    && ts.isStringLiteralLike(declaration.moduleSpecifier)
    && ['node:module', 'module'].includes(declaration.moduleSpecifier.text)
}

function isConstVariable(variable) {
  const declaration = variable?.declaration
  const variableDeclaration = declaration && ts.isBindingElement(declaration)
    ? declaration.parent.parent
    : declaration
  return variableDeclaration
    && ts.isVariableDeclaration(variableDeclaration)
    && ts.isVariableDeclarationList(variableDeclaration.parent)
    && (variableDeclaration.parent.flags & ts.NodeFlags.Const) !== 0
}

function isNodeModuleGlobal(expression, checker) {
  const identifier = unwrapExpression(expression)
  if (!ts.isIdentifier(identifier) || identifier.text !== 'module') return false
  const symbol = checker?.getSymbolAtLocation(identifier)
  if (!symbol) return true
  return (symbol.declarations ?? []).some((declaration) => (
    declaration.getSourceFile().fileName.replaceAll('\\', '/').includes('/@types/node/')
  ))
}

function isNodeModuleBinding(symbol, checker, activeSymbols = new Set()) {
  if (!symbol || activeSymbols.has(symbol)) return false
  const variable = declaredVariableInitializer(symbol)
  const initializer = variable?.initializer && unwrapExpression(variable.initializer)
  if (!initializer || !isConstVariable(variable) || !ts.isIdentifier(initializer)) return false
  if (isNodeModuleGlobal(initializer, checker)) return true
  const next = new Set(activeSymbols)
  next.add(symbol)
  return isNodeModuleBinding(checker?.getSymbolAtLocation(initializer), checker, next)
}

function isNodeModuleObject(expression, checker) {
  const object = unwrapExpression(expression)
  if (!ts.isIdentifier(object)) return false
  return isNodeModuleGlobal(object, checker)
    || isNodeModuleBinding(checker?.getSymbolAtLocation(object), checker)
}

function isNodeModuleRequireFunctionExpression(expression, checker) {
  const callee = unwrapExpression(expression)
  const access = accessParts(callee, checker)
  if (access?.property === 'require' && isNodeModuleObject(access.base, checker)) return true

  if (!ts.isCallExpression(callee) || !ts.isPropertyAccessExpression(callee.expression)
    || callee.expression.name.text !== 'bind' || callee.arguments.length === 0) return false
  return isNodeModuleRequireFunctionExpression(callee.expression.expression, checker)
    && isNodeModuleObject(callee.arguments[0], checker)
}

function isRequireFunctionExpression(expression, checker, activeSymbols = new Set()) {
  const callee = unwrapExpression(expression)
  if (isNodeModuleRequireFunctionExpression(callee, checker)) return true
  if (isModuleLoaderBindCall(callee, checker)) return true
  if (!ts.isIdentifier(callee)) return false
  if (callee.text === 'require' && !isShadowedRequire(callee, checker)) return true
  return isRequireFunctionBinding(checker?.getSymbolAtLocation(callee), checker, activeSymbols)
}

function isRequireFunctionBinding(symbol, checker, activeSymbols = new Set()) {
  if (!symbol || activeSymbols.has(symbol)) return false
  if (isCreatedRequireBinding(symbol, checker)) return true
  const variable = declaredVariableInitializer(symbol)
  const initializer = variable?.initializer && unwrapExpression(variable.initializer)
  if (!initializer || !isConstVariable(variable)) return false
  if (isNodeModuleRequireFunctionExpression(initializer, checker)
    || isModuleLoaderBindCall(initializer, checker)) return true
  if (!ts.isIdentifier(initializer)) return false
  const next = new Set(activeSymbols)
  next.add(symbol)
  return isRequireFunctionExpression(initializer, checker, next)
}

function isNodeModuleRequireCall(expression, checker) {
  const call = unwrapExpression(expression)
  if (!ts.isCallExpression(call) || call.arguments.length === 0
    || !isRequireFunctionExpression(call.expression, checker)) return false
  return ['node:module', 'module'].includes(staticStringExpression(call.arguments[0], checker))
}

function importedCreateRequire(symbol, checker, activeSymbols = new Set()) {
  if (!symbol || activeSymbols.has(symbol)) return false
  const next = new Set(activeSymbols)
  next.add(symbol)
  return (symbol.declarations ?? []).some((declaration) => {
    if (ts.isImportSpecifier(declaration)) {
      const importedName = declaration.propertyName?.text ?? declaration.name.text
      return importedName === 'createRequire' && nodeModuleImport(declaration)
    }
    if (ts.isBindingElement(declaration)) {
      const variable = declaredVariableInitializer(symbol)
      return bindingPropertyName(declaration, checker) === 'createRequire'
        && isNodeModuleRequireCall(variable?.initializer, checker)
    }
    const variable = declaredVariableInitializer(symbol)
    const initializer = variable?.initializer && unwrapExpression(variable.initializer)
    return isConstVariable(variable)
      && initializer
      && ts.isIdentifier(initializer)
      && importedCreateRequire(checker?.getSymbolAtLocation(initializer), checker, next)
  })
}

function moduleNamespaceImport(symbol, checker, activeSymbols = new Set()) {
  if (!symbol || activeSymbols.has(symbol)) return false
  const next = new Set(activeSymbols)
  next.add(symbol)
  return (symbol.declarations ?? []).some((declaration) => {
    if (ts.isNamespaceImport(declaration)) return Boolean(nodeModuleImport(declaration))
    const variable = declaredVariableInitializer(symbol)
    const initializer = variable?.initializer && unwrapExpression(variable.initializer)
    if (!isConstVariable(variable) || !initializer) return false
    if (isNodeModuleRequireCall(initializer, checker)) return true
    return ts.isIdentifier(initializer)
      && moduleNamespaceImport(checker?.getSymbolAtLocation(initializer), checker, next)
  })
}

function isCreateRequireCall(expression, checker) {
  const callee = unwrapExpression(expression)
  if (ts.isIdentifier(callee)) {
    return importedCreateRequire(checker?.getSymbolAtLocation(callee), checker)
  }
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'createRequire'
    && ts.isIdentifier(callee.expression)) {
    return moduleNamespaceImport(checker?.getSymbolAtLocation(callee.expression), checker)
  }
  return false
}

function isCreatedRequireBinding(symbol, checker, activeSymbols = new Set()) {
  if (!symbol || activeSymbols.has(symbol)) return false
  const variable = declaredVariableInitializer(symbol)
  const initializer = variable?.initializer && unwrapExpression(variable.initializer)
  if (!initializer || !isConstVariable(variable)) return false
  if (ts.isCallExpression(initializer) && isCreateRequireCall(initializer.expression, checker)) return true
  if (!ts.isIdentifier(initializer)) return false
  const next = new Set(activeSymbols)
  next.add(symbol)
  return isCreatedRequireBinding(checker.getSymbolAtLocation(initializer), checker, next)
}

function isModuleLoaderBindCall(expression, checker) {
  const call = unwrapExpression(expression)
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)
    || call.expression.name.text !== 'bind') return false
  const loader = call.expression.expression
  const isCreateRequireInvocation = ts.isCallExpression(unwrapExpression(loader))
    && isCreateRequireCall(unwrapExpression(loader).expression, checker)
  return isRequireFunctionExpression(loader, checker) || isCreateRequireInvocation
}

function hasBoundModuleLoaderTarget(expression, checker, activeSymbols = new Set()) {
  const value = unwrapExpression(expression)
  if (isModuleLoaderBindCall(value, checker)) return value.arguments.length > 1
  if (!ts.isIdentifier(value)) return false
  const symbol = checker?.getSymbolAtLocation(value)
  if (!symbol || activeSymbols.has(symbol)) return false
  const variable = declaredVariableInitializer(symbol)
  if (!variable?.initializer || !isConstVariable(variable)) return false
  const next = new Set(activeSymbols)
  next.add(symbol)
  return hasBoundModuleLoaderTarget(variable.initializer, checker, next)
}

function isShadowedRequire(expression, checker) {
  if (!checker) return false
  const symbol = checker.getSymbolAtLocation(expression)
  if (!symbol || isCreatedRequireBinding(symbol, checker)) return false
  return (symbol.declarations ?? []).some((declaration) => (
    !declaration.getSourceFile().fileName.replaceAll('\\', '/').includes('/@types/node/')
  ))
}

export function collectModuleReferences(sourceFile, checker) {
  const references = []
  const add = (specifierNode, node, kind) => {
    if (!specifierNode) return
    const specifier = staticStringExpression(specifierNode, checker)
    if (specifier !== undefined) {
      references.push({ specifier, line: sourceLine(sourceFile, node), kind })
    } else {
      references.push({ line: sourceLine(sourceFile, node), kind, nonStaticTarget: true })
    }
  }

  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier, node, ts.isImportDeclaration(node) ? 'import' : 'export')
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node, 'import-equals')
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, node, 'import-type')
    } else if (ts.isCallExpression(node)) {
      if (isModuleLoaderBindCall(node, checker) && node.arguments.length > 1) {
        add(node.arguments[1], node, 'require')
      } else if (node.arguments.length > 0) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isRequire = isRequireFunctionExpression(node.expression, checker)
          && !hasBoundModuleLoaderTarget(node.expression, checker)
        if (isDynamicImport || isRequire) {
          add(node.arguments[0], node, isDynamicImport ? 'dynamic-import' : 'require')
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return references
}

export function parseDependencyCruiserOutput(output) {
  let report
  try {
    report = JSON.parse(output)
  } catch (error) {
    throw new TypeError(`invalid JSON: ${error.message}`)
  }
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new TypeError('report must be a JSON object')
  }
  if (!Array.isArray(report.modules)) throw new TypeError('report is missing modules array')
  if (!report.summary || typeof report.summary !== 'object' || Array.isArray(report.summary)) {
    throw new TypeError('report is missing summary object')
  }
  if (!Array.isArray(report.summary.violations)) {
    throw new TypeError('report summary is missing violations array')
  }
  for (const module of report.modules) {
    if (!module || typeof module !== 'object' || typeof module.source !== 'string' || !module.source.trim()) {
      throw new TypeError('module entry is missing its source path')
    }
    if (!Array.isArray(module.dependencies)) {
      throw new TypeError(`module ${module.source} is missing dependencies array`)
    }
    for (const dependency of module.dependencies) {
      if (!dependency || typeof dependency !== 'object' || typeof dependency.module !== 'string' || !dependency.module.trim()) {
        throw new TypeError(`module ${module.source} has a malformed dependency entry`)
      }
      if ('couldNotResolve' in dependency && typeof dependency.couldNotResolve !== 'boolean') {
        throw new TypeError(`module ${module.source} has an invalid couldNotResolve flag`)
      }
      if ('circular' in dependency && typeof dependency.circular !== 'boolean') {
        throw new TypeError(`module ${module.source} has an invalid circular flag`)
      }
    }
  }
  return report
}

async function collectSourceFiles(directory) {
  const results = []
  const visit = async (currentDirectory) => {
    let entries
    try {
      entries = await readdir(currentDirectory, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (entry.isDirectory() && ['.git', 'dist', 'node_modules'].includes(entry.name)) continue
      const fullPath = path.join(currentDirectory, entry.name)
      if (entry.isDirectory()) {
        await visit(fullPath)
      } else if (entry.isFile() && sourceExtensions.has(path.extname(entry.name))) {
        results.push(normalizeAbsolute(fullPath))
      }
    }
  }
  await visit(directory)
  return results
}

function diagnostic(rule, rootDir, filePath, message, extras = {}) {
  return { rule, file: relativePosix(rootDir, filePath), ...extras, message }
}

function configForProject(project, rootDir, diagnostics) {
  const configPath = path.join(rootDir, project.config)
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile)
  if (loaded.error) {
    const message = ts.flattenDiagnosticMessageText(loaded.error.messageText, '\n')
    diagnostics.push(diagnostic('G9', rootDir, path.join(rootDir, project.source), `TypeScript config: ${message}`))
    return { options: { target: ts.ScriptTarget.ES2022, moduleResolution: ts.ModuleResolutionKind.Node10 }, configPath }
  }

  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(configPath), {
    allowJs: true,
    checkJs: false,
    noEmit: true,
  }, configPath)
  for (const error of parsed.errors) {
    const message = ts.flattenDiagnosticMessageText(error.messageText, '\n')
    diagnostics.push(diagnostic('G9', rootDir, path.join(rootDir, project.config), `TypeScript config parser: ${message}`))
  }
  return { options: parsed.options, configPath }
}

function createProgramForProject(files, options) {
  return ts.createProgram({ rootNames: files, options, host: ts.createCompilerHost(options) })
}

function syntaxDiagnostics(program, files, rootDir, diagnostics) {
  for (const filePath of files) {
    const sourceFile = program.getSourceFile(filePath)
    if (!sourceFile) {
      diagnostics.push(diagnostic('G9', rootDir, filePath, 'TypeScript parser did not produce a source file.'))
      continue
    }
    for (const error of program.getSyntacticDiagnostics(sourceFile)) {
      const message = ts.flattenDiagnosticMessageText(error.messageText, '\n')
      const line = error.start === undefined
        ? undefined
        : sourceFile.getLineAndCharacterOfPosition(error.start).line + 1
      diagnostics.push(diagnostic('G9', rootDir, filePath, `TypeScript parser: ${message}`, line === undefined ? {} : { line }))
    }
  }
}

function findModuleResolution(tsApi, specifier, importer, compilerOptions, host) {
  return tsApi.resolveModuleName(specifier, importer, compilerOptions, host).resolvedModule?.resolvedFileName
}

function buildProjectGraph(project, rootDir, files, program, compilerOptions, diagnostics, graph) {
  const checker = program.getTypeChecker()
  const host = ts.createCompilerHost(compilerOptions)
  const projectSource = path.join(rootDir, project.source)

  for (const filePath of files) {
    const sourceFile = program.getSourceFile(filePath)
    if (!sourceFile) continue
    const imports = []

    if (isWithin(filePath, projectSource)) {
      for (const environmentRead of findEnvironmentReads(sourceFile, checker, project.name)) {
        if (project.name === 'api') {
          diagnostics.push(diagnostic(
            'G5', rootDir, filePath, 'process.env may only be read under api/src/config.', { line: environmentRead.line },
          ))
        } else {
          diagnostics.push(diagnostic(
            'G5', rootDir, filePath, 'import.meta.env may only be read under web/src/config.', { line: environmentRead.line },
          ))
        }
      }
    }

    for (const reference of collectModuleReferences(sourceFile, checker)) {
      if (reference.nonStaticTarget) {
        if (project.name === 'web') {
          const dependency = reference.kind === 'dynamic-import' ? '<dynamic-import>' : '<dynamic-require>'
          diagnostics.push(diagnostic(
            'G8', rootDir, filePath,
            `Web must not use an opaque ${reference.kind} target because it could resolve to api/.`,
            { line: reference.line, dependency },
          ))
        }
        if (isWithin(filePath, projectSource)) {
          diagnostics.push(diagnostic(
            'G9', rootDir, filePath,
            `Dynamic ${reference.kind} target is not statically resolvable; use a string literal or constant string.`,
            { line: reference.line },
          ))
        }
        continue
      }
      let resolvedPath
      try {
        resolvedPath = findModuleResolution(ts, reference.specifier, filePath, compilerOptions, host)
      } catch (error) {
        if (isWithin(filePath, projectSource)) {
          diagnostics.push(diagnostic(
            'G9', rootDir, filePath,
            `Module resolution failed for '${reference.specifier}': ${error.message}`,
            { line: reference.line },
          ))
        }
      }
      if (!resolvedPath && !isNodeBuiltin(reference.specifier) && reference.specifier.startsWith('.')) {
        const assetCandidate = path.resolve(path.dirname(filePath), reference.specifier)
        try {
          if (existsSync(assetCandidate) && statSync(assetCandidate).isFile()
            && !sourceExtensions.has(path.extname(assetCandidate))) {
            resolvedPath = assetCandidate
          }
        } catch {
          // A disappearing asset is reported as an unresolved dependency below.
        }
      }
      if (!resolvedPath && !isNodeBuiltin(reference.specifier) && isWithin(filePath, projectSource)) {
        diagnostics.push(diagnostic(
          'G9', rootDir, filePath,
          `Module resolution failed for '${reference.specifier}'.`,
          { line: reference.line },
        ))
      }

      const resolvedAbsolute = resolvedPath ? normalizeAbsolute(resolvedPath) : undefined
      const resolvedSourceFile = resolvedAbsolute && sourceExtensions.has(path.extname(resolvedAbsolute))
      if (resolvedAbsolute && isWithin(filePath, projectSource) && !isWithin(resolvedAbsolute, rootDir)
        && (reference.specifier.startsWith('.') || resolvedSourceFile)) {
        diagnostics.push(diagnostic(
          'G9', rootDir, filePath,
          reference.specifier.startsWith('.')
            ? `Relative module '${reference.specifier}' resolves outside the repository root.`
            : `Source module '${reference.specifier}' resolves outside the repository root.`,
          { line: reference.line },
        ))
      }
      const packageName = getPackageName(reference.specifier)
      const dependencyPath = resolvedAbsolute
        ? relativePosix(rootDir, resolvedAbsolute)
        : reference.specifier
      const record = { ...reference, resolved: resolvedAbsolute, packageName, dependencyPath, importer: filePath }
      imports.push(record)

      if (project.name === 'api' && isWithin(filePath, path.join(rootDir, 'api/src/http'))) {
        if (packageName === '@prisma/client') {
          diagnostics.push(diagnostic('G4', rootDir, filePath, 'HTTP must not import @prisma/client.', {
            line: reference.line,
            dependency: '@prisma/client',
          }))
        }
        if (resolvedAbsolute && isWithin(resolvedAbsolute, path.join(rootDir, 'api/src/repositories'))) {
          diagnostics.push(diagnostic('G4', rootDir, filePath, 'HTTP must not import repository modules.', {
            line: reference.line,
            dependency: relativePosix(rootDir, resolvedAbsolute),
          }))
        }
      }

      if (project.name === 'api' && packageName === 'openai' && !isWithin(filePath, path.join(rootDir, 'api/src/integrations'))) {
        diagnostics.push(diagnostic('G7', rootDir, filePath, 'The openai package may only be imported under api/src/integrations.', {
          line: reference.line,
          dependency: packageName,
        }))
      }

      if (project.name === 'api' && isWithin(filePath, path.join(rootDir, 'api/src/integrations')) === false
        && resolvedAbsolute && /(?:^|\/)node_modules\/openai(?:\/|$)/.test(resolvedAbsolute.replaceAll('\\', '/'))) {
        diagnostics.push(diagnostic('G7', rootDir, filePath, 'The openai package may only be imported under api/src/integrations.', {
          line: reference.line,
          dependency: 'openai',
        }))
      }

      if (project.name === 'web' && resolvedAbsolute && isWithin(resolvedAbsolute, path.join(rootDir, 'api'))) {
        diagnostics.push(diagnostic('G8', rootDir, filePath, 'Web must not import files from api/.', {
          line: reference.line,
          dependency: relativePosix(rootDir, resolvedAbsolute),
        }))
      }

      if (resolvedAbsolute) record.resolved = normalizeAbsolute(resolvedAbsolute)
    }
    graph.set(normalizeAbsolute(filePath), imports)
  }
}

export function findCycleComponents(graph) {
  let nextIndex = 0
  const indices = new Map()
  const lowLinks = new Map()
  const stack = []
  const onStack = new Set()
  const components = []

  const discover = (node) => {
    indices.set(node, nextIndex)
    lowLinks.set(node, nextIndex)
    nextIndex += 1
    stack.push(node)
    onStack.add(node)
  }

  for (const node of graph.keys()) {
    if (indices.has(node)) continue
    discover(node)
    const frames = [{ node, nextEdge: 0 }]

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]
      const edges = graph.get(frame.node) ?? []
      let descended = false

      while (frame.nextEdge < edges.length) {
        const dependency = edges[frame.nextEdge].resolved
        frame.nextEdge += 1
        if (!dependency || !graph.has(dependency)) continue
        if (!indices.has(dependency)) {
          discover(dependency)
          frames.push({ node: dependency, nextEdge: 0 })
          descended = true
          break
        }
        if (onStack.has(dependency)) {
          lowLinks.set(frame.node, Math.min(lowLinks.get(frame.node), indices.get(dependency)))
        }
      }
      if (descended) continue

      frames.pop()
      const parent = frames[frames.length - 1]
      if (parent) {
        lowLinks.set(parent.node, Math.min(lowLinks.get(parent.node), lowLinks.get(frame.node)))
      }

      if (lowLinks.get(frame.node) !== indices.get(frame.node)) continue
      const component = []
      let member
      do {
        member = stack.pop()
        onStack.delete(member)
        component.push(member)
      } while (member !== frame.node)

      const selfCycle = component.length === 1
        && (graph.get(component[0]) ?? []).some((edge) => edge.resolved === component[0])
      if (component.length > 1 || selfCycle) components.push(component.sort())
    }
  }
  return components
}

function reportCycles(graph, rootDir, diagnostics) {
  for (const component of findCycleComponents(graph)) {
    const members = component.map((filePath) => relativePosix(rootDir, filePath)).sort()
    const listedMembers = members.join(' -> ')
    for (const filePath of component) {
      diagnostics.push(diagnostic(
        'G9', rootDir, filePath, `Dependency cycle members: ${listedMembers}.`,
      ))
    }
  }
}

export function findForbiddenDependenciesFromService(startPath, graph, rootDir) {
  const issues = new Map()
  const httpDirectory = path.join(rootDir, 'api/src/http')
  const apiSourceDirectory = path.join(rootDir, 'api/src')
  const recordIssue = (edge, initialImport) => {
    const isHttpDependency = edge.resolved && isWithin(edge.resolved, httpDirectory)
    const target = isHttpDependency ? edge.dependencyPath : edge.packageName
    const key = `${edge.importer}:${edge.line}:${target}`
    if (!issues.has(key)) {
      issues.set(key, {
        firstImport: initialImport,
        forbiddenEdge: edge,
        target,
      })
    }
  }
  const isForbidden = (edge) => (
    (edge.resolved && isWithin(edge.resolved, httpDirectory))
    || ['express', 'express-serve-static-core', 'multer'].includes(edge.packageName)
  )
  const parents = new Map()
  const visited = new Set([startPath])
  const frames = [{ currentPath: startPath, nextEdge: 0 }]

  while (frames.length > 0) {
    const frame = frames[frames.length - 1]
    const outgoing = graph.get(frame.currentPath) ?? []
    if (frame.nextEdge >= outgoing.length) {
      frames.pop()
      continue
    }

    const dependency = outgoing[frame.nextEdge]
    frame.nextEdge += 1
    if (isForbidden(dependency)) {
      const initialImport = frame.currentPath === startPath
        ? dependency
        : parents.get(frame.currentPath)?.initialImport
      recordIssue(dependency, initialImport)
      continue
    }

    if (!dependency.resolved || !isWithin(dependency.resolved, apiSourceDirectory)
      || visited.has(dependency.resolved)) continue
    visited.add(dependency.resolved)
    const initialImport = frame.currentPath === startPath
      ? dependency
      : parents.get(frame.currentPath)?.initialImport
    parents.set(dependency.resolved, { previous: frame.currentPath, edge: dependency, initialImport })
    frames.push({ currentPath: dependency.resolved, nextEdge: 0 })
  }

  return [...issues.values()].map((issue, index) => {
    const chain = [relativePosix(rootDir, startPath)]
    if (issue.forbiddenEdge.importer === startPath) {
      chain.push(issue.forbiddenEdge.dependencyPath)
    } else if (index > 0) {
      chain.push(issue.firstImport?.dependencyPath ?? relativePosix(rootDir, issue.forbiddenEdge.importer))
      chain.push('…', issue.forbiddenEdge.dependencyPath)
    } else {
      const reverseChain = []
      let currentPath = issue.forbiddenEdge.importer
      while (currentPath !== startPath) {
        const parent = parents.get(currentPath)
        if (!parent) break
        reverseChain.push(parent.edge.dependencyPath)
        currentPath = parent.previous
      }
      reverseChain.reverse()
      chain.push(...reverseChain, issue.forbiddenEdge.dependencyPath)
    }
    return { ...issue, chain }
  })
}

export function reportG6(graph, files, rootDir, diagnostics) {
  const services = files.filter((filePath) => isWithin(filePath, path.join(rootDir, 'api/src/services')))
  for (const filePath of services) {
    for (const issue of findForbiddenDependenciesFromService(filePath, graph, rootDir)) {
      diagnostics.push(diagnostic(
        'G6', rootDir, filePath,
        `Service ${relativePosix(rootDir, filePath)} reaches prohibited ${issue.target} via ${issue.chain.join(' -> ')}; prohibited edge at ${relativePosix(rootDir, issue.forbiddenEdge.importer)}:${issue.forbiddenEdge.line}.`,
        { line: issue.firstImport.line, dependency: issue.target },
      ))
    }
  }
}

async function runDependencyCruiser(project, rootDir, runCommand, diagnostics) {
  const sourcePath = path.join(rootDir, project.source)
  let sourceEntries
  try {
    sourceEntries = await readdir(sourcePath)
  } catch (error) {
    if (error.code === 'ENOENT') return
    diagnostics.push(diagnostic('G9', rootDir, sourcePath, `Source discovery failed: ${error.message}`))
    return
  }
  if (sourceEntries.length === 0) return

  const configPath = relativePosix(rootDir, path.join(rootDir, project.config))
  const sourceArgument = relativePosix(rootDir, sourcePath)
  let result
  try {
    result = await runCommand({
      command: process.execPath,
      args: [
        dependencyCruiserEntrypoint,
        '--no-config',
        '--output-type', 'json',
        '--exclude', 'node_modules',
        '--ts-pre-compilation-deps',
        '--ts-config', configPath,
        sourceArgument,
      ],
      cwd: rootDir,
    })
  } catch (error) {
    diagnostics.push(diagnostic('G9', rootDir, sourcePath, `dependency-cruiser failed: ${error.message}`))
    return
  }

  if (!result || !Number.isInteger(result.code) || typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
    diagnostics.push(diagnostic('G9', rootDir, sourcePath, 'dependency-cruiser returned an invalid runCommand result.'))
    return
  }

  if (result.code !== 0) {
    const detail = [result.stderr, result.stdout].find((text) => text.trim())?.trim().split(/\r?\n/, 1)[0]
    diagnostics.push(diagnostic(
      'G9', rootDir, sourcePath,
      `dependency-cruiser exited with code ${result.code}${detail ? `: ${detail}` : '.'}`,
    ))
  }

  if (!result.stdout.trim()) {
    if (result.code === 0) {
      diagnostics.push(diagnostic('G9', rootDir, sourcePath, 'dependency-cruiser output parser: empty JSON report.'))
    }
    return
  }

  let report
  try {
    report = parseDependencyCruiserOutput(result.stdout)
  } catch (error) {
    diagnostics.push(diagnostic('G9', rootDir, sourcePath, `dependency-cruiser output parser: ${error.message}`))
    return
  }

  for (const module of report.modules) {
    for (const dependency of module.dependencies) {
      if (dependency.couldNotResolve !== true) continue
      const modulePath = path.isAbsolute(module.source)
        ? module.source
        : path.resolve(rootDir, module.source)
      diagnostics.push(diagnostic(
        'G9', rootDir, modulePath,
        `dependency-cruiser could not resolve '${dependency.module}'.`,
      ))
    }
  }
}

function sortDiagnostics(diagnostics) {
  const unique = new Map()
  for (const item of diagnostics) {
    const normalized = {
      rule: item.rule,
      file: item.file.replaceAll('\\', '/'),
      ...(item.line === undefined ? {} : { line: item.line }),
      ...(item.dependency === undefined ? {} : { dependency: item.dependency }),
      message: item.message,
    }
    const key = JSON.stringify(normalized)
    unique.set(key, normalized)
  }
  return [...unique.values()].sort((left, right) => (
    diagnosticOrder.get(left.rule) - diagnosticOrder.get(right.rule)
    || left.file.localeCompare(right.file)
    || (left.line ?? 0) - (right.line ?? 0)
    || left.message.localeCompare(right.message)
  ))
}

export async function runG4G9({ rootDir, runCommand }) {
  const absoluteRoot = path.resolve(rootDir)
  const diagnostics = []
  if (typeof runCommand !== 'function') {
    return [diagnostic('G9', absoluteRoot, path.join(absoluteRoot, 'api/src'), 'runCommand must be a function.')]
  }

  const graphs = new Map()
  const sourceFilesByProject = new Map()

  for (const project of projects) {
    const sourceDirectory = path.join(absoluteRoot, project.source)
    const scanDirectory = path.join(absoluteRoot, project.scan)
    let files
    try {
      files = await collectSourceFiles(scanDirectory)
    } catch (error) {
      diagnostics.push(diagnostic('G9', absoluteRoot, scanDirectory, `Source discovery failed: ${error.message}`))
      continue
    }
    if (files.length === 0) {
      sourceFilesByProject.set(project.name, [])
      continue
    }
    const projectFiles = files.filter((filePath) => isWithin(filePath, sourceDirectory))

    const { options } = configForProject(project, absoluteRoot, diagnostics)
    let program
    try {
      program = createProgramForProject(files, options)
    } catch (error) {
      diagnostics.push(diagnostic('G9', absoluteRoot, sourceDirectory, `TypeScript parser failed: ${error.message}`))
      continue
    }

    syntaxDiagnostics(program, projectFiles, absoluteRoot, diagnostics)
    const graph = new Map()
    buildProjectGraph(project, absoluteRoot, files, program, options, diagnostics, graph)
    graphs.set(project.name, graph)
    sourceFilesByProject.set(project.name, projectFiles)
  }

  reportG6(graphs.get('api') ?? new Map(), sourceFilesByProject.get('api') ?? [], absoluteRoot, diagnostics)
  const combinedGraph = new Map()
  for (const project of projects) {
    const graph = graphs.get(project.name) ?? new Map()
    for (const filePath of sourceFilesByProject.get(project.name) ?? []) {
      if (graph.has(filePath)) combinedGraph.set(filePath, graph.get(filePath))
    }
  }
  reportCycles(combinedGraph, absoluteRoot, diagnostics)

  for (const project of projects) {
    await runDependencyCruiser(project, absoluteRoot, runCommand, diagnostics)
  }

  return sortDiagnostics(diagnostics)
}
