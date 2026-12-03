import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { collectModuleReferences, runG4G9 } from './g4-g9.mjs'

const typescript = createRequire(import.meta.url)('typescript')

async function createFixture(files, rootDir) {
  rootDir ??= await mkdtemp(path.join(os.tmpdir(), 'balcao-g4-g9-'))
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(rootDir, relativePath)
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(filePath, contents)
  }
  return rootDir
}

async function analyze(rootDir) {
  return runG4G9({
    rootDir,
    runCommand: async () => ({
      code: 0,
      stdout: JSON.stringify({ modules: [], summary: { violations: [] } }),
      stderr: '',
    }),
  })
}

function diagnosticsFor(diagnostics, rule) {
  return diagnostics.filter((diagnostic) => diagnostic.rule === rule)
}

const baseConfigs = {
  'api/tsconfig.json': JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'commonjs',
      moduleResolution: 'node',
      baseUrl: '.',
      paths: { '@repo/*': ['src/repositories/*'], '@api/*': ['src/*'] },
    },
  }),
  'web/tsconfig.json': JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      baseUrl: '.',
      paths: { '@api/*': ['../api/src/*'] },
    },
  }),
}

test('G4 resolves type-only repository aliases and G8 rejects web type-only API aliases', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/probe.ts': [
      "import type { Repository } from '@repo/repository'",
      "import { PrismaClient } from '@prisma/client'",
      'export const route = [Repository, PrismaClient]',
    ].join('\n'),
    'api/src/repositories/repository.ts': 'export interface Repository {}\n',
    'api/src/domain/model.ts': 'export interface Model {}\n',
    'web/src/view.ts': "import type { Model } from '@api/domain/model'\nexport type View = Model\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g4 = diagnosticsFor(diagnostics, 'G4')
    const g8 = diagnosticsFor(diagnostics, 'G8')

    assert.deepEqual(g4.map(({ file, line }) => [file, line]), [
      ['api/src/http/routes/probe.ts', 1],
      ['api/src/http/routes/probe.ts', 2],
    ])
    assert.deepEqual(g8.map(({ file, line }) => [file, line]), [['web/src/view.ts', 1]])
    assert.ok(g4.every(({ dependency }) => typeof dependency === 'string'))
    assert.equal(g8[0].dependency, 'api/src/domain/model.ts')
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4 rejects import-equals and literal dynamic imports of Prisma and aliased repositories', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/probe.ts': [
      "import repository = require('@repo/repository')",
      "void import('@repo/repository')",
      "void import('@prisma/client')",
      'export const route = repository',
    ].join('\n'),
    'api/src/repositories/repository.ts': 'export const repository = {}\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g4 = diagnosticsFor(diagnostics, 'G4')

    assert.deepEqual(g4.map(({ line, dependency }) => [line, dependency]), [
      [1, 'api/src/repositories/repository.ts'],
      [2, 'api/src/repositories/repository.ts'],
      [3, '@prisma/client'],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 detects bracket access, aliases, and destructuring in API and web ASTs only outside config', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/config/env.ts': 'export const port = process.env.PORT\n',
    'api/src/bad-env.ts': [
      'const { env: runtime } = process',
      "const port = runtime['PORT']",
      'const proc = process',
      "const key = proc['env']['SECRET']",
      'const { env: renamed } = proc',
      'const secret = renamed.SECRET',
      "const envKey = 'env'",
      'const computed = proc[envKey].SECRET',
      'const { [envKey]: computedEnv } = proc',
    ].join('\n'),
    'web/src/config/env.ts': 'export const url = import.meta.env.VITE_API_URL\n',
    'web/src/bad-env.ts': [
      "const settings = import.meta['env']",
      'const { VITE_URL: alias } = settings',
      'const meta = import.meta',
      "const token = meta['env'].TOKEN",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g5 = diagnosticsFor(diagnostics, 'G5')

    assert.deepEqual(g5.map(({ file }) => file).sort(), [
      'api/src/bad-env.ts',
      'api/src/bad-env.ts',
      'api/src/bad-env.ts',
      'api/src/bad-env.ts',
      'api/src/bad-env.ts',
      'web/src/bad-env.ts',
      'web/src/bad-env.ts',
    ])
    assert.ok(g5.some(({ file, line }) => file === 'api/src/bad-env.ts' && line === 1))
    assert.ok(g5.some(({ file, line }) => file === 'api/src/bad-env.ts' && line === 4))
    assert.ok(g5.some(({ file, line }) => file === 'api/src/bad-env.ts' && line === 8))
    assert.ok(g5.some(({ file, line }) => file === 'api/src/bad-env.ts' && line === 9))
    assert.ok(g5.some(({ file, line }) => file === 'web/src/bad-env.ts' && line === 1))
    assert.ok(g5.some(({ file, line }) => file === 'web/src/bad-env.ts' && line === 4))
    assert.ok(g5.every(({ line }) => Number.isInteger(line)))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 detects environment access through globalThis property and element chains', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/global-env.ts': [
      'const first = globalThis.process.env.PORT',
      "const second = globalThis['process']['env'].SECRET",
      "const runtime = globalThis['process']",
      'const third = runtime.env.TOKEN',
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g5 = diagnosticsFor(diagnostics, 'G5')

    assert.deepEqual(g5.map(({ file, line }) => [file, line]), [
      ['api/src/global-env.ts', 1],
      ['api/src/global-env.ts', 2],
      ['api/src/global-env.ts', 4],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 follows destructured process bindings from globalThis without flagging a local globalThis', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/destructured-global-env.ts': [
      'const { process: runtime } = globalThis',
      'const renamed = runtime.env.SECRET',
      'const { process } = globalThis',
      "const unrenamed = process['env'].TOKEN",
      "const processProperty = 'process'",
      'const { [processProperty]: computedRuntime } = globalThis',
      "const computed = computedRuntime['env'].KEY",
    ].join('\n'),
    'api/src/local-global-shadow.ts': [
      'function readLocal(globalThis: { process: { env: { LOCAL: string } } }) {',
      '  const { process: localRuntime } = globalThis',
      '  return localRuntime.env.LOCAL',
      '}',
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g5 = diagnosticsFor(diagnostics, 'G5')

    assert.deepEqual(g5.map(({ file, line }) => [file, line]), [
      ['api/src/destructured-global-env.ts', 2],
      ['api/src/destructured-global-env.ts', 4],
      ['api/src/destructured-global-env.ts', 7],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G6 follows transitive service imports and G7 rejects type-only OpenAI imports', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/services/ticket-service.ts': "import { format } from '../shared/format'\nexport const ticket = format\n",
    'api/src/shared/format.ts': [
      "import type { Request } from '../http/request-types'",
      "import type ExpressRequest from 'express'",
      "import type Multer from 'multer'",
      'export const format = (request: Request) => request',
      'export type HttpTypes = ExpressRequest | Multer',
    ].join('\n'),
    'api/src/http/request-types.ts': 'export interface Request { body: unknown }\n',
    'api/src/services/ai-service.ts': "import type OpenAI from 'openai'\nexport type Client = OpenAI\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g6 = diagnosticsFor(diagnostics, 'G6')
    const g7 = diagnosticsFor(diagnostics, 'G7')

    assert.ok(g6.some(({ file, line, message }) => (
      file === 'api/src/services/ticket-service.ts'
      && line === 1
      && message.includes('api/src/shared/format.ts:1')
      && message.includes('api/src/services/ticket-service.ts')
    )))
    assert.ok(g6.every(({ message }) => /prohibited edge at api\/src\/[^:]+:\d+/.test(message)))
    assert.deepEqual(g6.map(({ dependency }) => dependency).sort(), [
      'api/src/http/request-types.ts',
      'express',
      'multer',
    ])
    assert.deepEqual(g7.map(({ file, line, dependency }) => [file, line, dependency]), [
      ['api/src/services/ai-service.ts', 1, 'openai'],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G8 checks web configuration and test sources outside web/src', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/domain/model.ts': 'export interface Model {}\n',
    'web/vite.config.ts': [
      "import type { Model } from '@api/domain/model'",
      "import { helper } from './vite-helper'",
      'export const config: Model = { helper }',
    ].join('\n'),
    'web/vite-helper.ts': "import { config } from './vite.config'\nexport const helper = config\n",
    'web/tests/view.test.tsx': "import { Model } from '../../api/src/domain/model'\nexport const testModel: Model = {}\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g8 = diagnosticsFor(diagnostics, 'G8')

    assert.deepEqual(g8.map(({ file, dependency }) => [file, dependency]), [
      ['web/tests/view.test.tsx', 'api/src/domain/model.ts'],
      ['web/vite.config.ts', 'api/src/domain/model.ts'],
    ])
    assert.deepEqual(diagnosticsFor(diagnostics, 'G9'), [])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G9 detects conventional and type-only cycles in orphan source files and lists every member', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/orphan/classic-a.ts': "import { valueB } from './classic-b'\nexport const valueA = valueB\n",
    'api/src/orphan/classic-b.ts': "import { valueA } from './classic-a'\nexport const valueB = valueA\n",
    'api/src/orphan/types-a.ts': "import type { TypeB } from './types-b'\nexport type TypeA = TypeB\n",
    'api/src/orphan/types-b.ts': "import type { TypeA } from './types-a'\nexport type TypeB = TypeA\n",
    'web/src/orphan/unused-a.ts': "export { unusedB } from './unused-b'\n",
    'web/src/orphan/unused-b.ts': "export { unusedA } from './unused-a'\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g9 = diagnosticsFor(diagnostics, 'G9')

    assert.deepEqual(g9.map(({ file }) => file).sort(), [
      'api/src/orphan/classic-a.ts',
      'api/src/orphan/classic-b.ts',
      'api/src/orphan/types-a.ts',
      'api/src/orphan/types-b.ts',
      'web/src/orphan/unused-a.ts',
      'web/src/orphan/unused-b.ts',
    ])
    for (const diagnostic of g9) {
      assert.match(diagnostic.message, /cycle|ciclo/i)
      assert.match(diagnostic.message, /classic-a|classic-b|types-a|types-b|unused-a|unused-b/)
    }
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4-G9 scan every nested source directory while ignoring generated directories outside sources', async () => {
  const files = { ...baseConfigs }
  const expected = []
  for (const project of ['api', 'web']) {
    for (const directory of ['dist', 'node_modules', '.git']) {
      const prefix = `${project}/src/${project === 'api' ? 'http/' : ''}${directory}`
      files[`${prefix}/a.ts`] = [
        "import type { B } from './b'",
        project === 'api' ? 'export const setting = process.env.HOME' : 'export const setting = import.meta.env.MODE',
        'export type A = { next: B }',
        project === 'api' ? "import type { PrismaClient } from '@prisma/client'" : "import type OpenAI from 'openai'",
      ].join('\n')
      files[`${prefix}/b.ts`] = "import type { A } from './a'\nexport type B = { next: A }\n"
      expected.push({ project, prefix })
    }
  }
  files['web/dist/output.ts'] = 'export const setting = import.meta.env.MODE\n'
  files['web/node_modules/dependency/index.ts'] = 'export const setting = process.env.HOME\n'
  files['web/.git/internal.ts'] = "import type OpenAI from 'openai'\n"
  const rootDir = await createFixture(files)

  try {
    const diagnostics = await analyze(rootDir)
    for (const { project, prefix } of expected) {
      for (const rule of ['G5', project === 'api' ? 'G4' : 'G7']) {
        assert.ok(diagnosticsFor(diagnostics, rule).some(({ file }) => file === `${prefix}/a.ts`), `${rule}: ${prefix}`)
      }
      for (const name of ['a', 'b']) {
        assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, message }) => (
          file === `${prefix}/${name}.ts` && message.includes('cycle members')
        )), `G9: ${prefix}/${name}.ts`)
      }
    }
    assert.ok(diagnostics.every(({ file }) => !/^web\/(dist|node_modules|\.git)\//.test(file)))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4-G9 recognize immediately invoked createRequire loaders and reject opaque targets', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/probe.ts': [
      "import { createRequire as makeLoader } from 'node:module'",
      "makeLoader(__filename)('@prisma/client')",
      "import * as moduleApi from 'node:module'",
      "moduleApi.createRequire(__filename)('../repositories/probe')",
      'makeLoader(__filename)(getTarget())',
      'function unrelated(createRequire: (name: string) => (target: string) => unknown) {',
      "  return createRequire(__filename)('@prisma/client')",
      '}',
      'function destructured({ createRequire }: { createRequire: (name: string) => (target: string) => unknown }) {',
      "  return createRequire(__filename)('@prisma/client')",
      '}',
    ].join('\n'),
    'api/src/repositories/probe.ts': 'export const repository = {}\n',
    'api/src/services/probe.ts': [
      "import { createRequire } from 'node:module'",
      "createRequire(__filename)('express')",
      "createRequire(__filename)('multer')",
      "createRequire(__filename)('../http/probe')",
      "createRequire(__filename)('openai')",
    ].join('\n'),
    'web/src/probe.ts': [
      "import { createRequire } from 'node:module'",
      "createRequire('/tmp/probe.js')('../../api/src/repositories/probe')",
      "createRequire('/tmp/probe.js')(getTarget())",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G4').map(({ line, dependency }) => [line, dependency]), [
      [2, '@prisma/client'],
      [4, 'api/src/repositories/probe.ts'],
    ])
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, line, message }) => (
      file === 'api/src/http/probe.ts' && line === 5 && message.includes('not statically resolvable')
    )))
    for (const dependency of ['express', 'multer', 'api/src/http/probe.ts']) {
      assert.ok(diagnosticsFor(diagnostics, 'G6').some((item) => item.dependency === dependency), dependency)
    }
    assert.ok(diagnosticsFor(diagnostics, 'G7').some(({ file, line }) => file === 'api/src/services/probe.ts' && line === 5))
    assert.deepEqual(diagnosticsFor(diagnostics, 'G8').map(({ line }) => line), [2, 3])
    assert.equal(diagnostics.some(({ file, line }) => file === 'api/src/http/probe.ts' && line === 7), false)
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4-G9 terminate when an immediate loader has a self-referencing destructured binding', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/self-reference.ts': "const { createRequire } = createRequire(__filename)('node:module')\n",
  })

  try {
    await assert.doesNotReject(() => analyze(rootDir))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G7 rejects web OpenAI imports including types, configuration, and resolved package paths', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'web/node_modules/openai/index.d.ts': 'export default class OpenAI {}\n',
    'api/node_modules/openai/index.d.ts': 'export default class OpenAI {}\n',
    'api/src/integrations/allowed.ts': "import type OpenAI from 'openai'\nexport type Client = OpenAI\n",
    'web/src/probe.ts': [
      "import type OpenAI from 'openai'",
      "import type ResolvedClient from '../node_modules/openai'",
      'export type Client = OpenAI | ResolvedClient',
    ].join('\n'),
    'web/vite.config.ts': "import type OpenAI from 'openai'\nexport type Client = OpenAI\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G7').map(({ file, line, dependency }) => [file, line, dependency]), [
      ['web/src/probe.ts', 1, 'openai'],
      ['web/src/probe.ts', 2, 'openai'],
      ['web/vite.config.ts', 1, 'openai'],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G9 blocks parser and local module-resolution failures instead of approving', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/broken.ts': "import { Missing } from './does-not-exist'\nexport const broken = ;\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g9 = diagnosticsFor(diagnostics, 'G9')

    assert.ok(g9.some(({ file, message }) => file === 'api/src/broken.ts' && /parse|syntax|TS1\d{3}/i.test(message)))
    assert.ok(g9.some(({ file, message }) => file === 'api/src/broken.ts' && /resolve|module|does-not-exist/i.test(message)))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4-G9 diagnostics have the frozen shape and normalized relative paths', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/route.ts': "import { prisma } from '../repositories/prisma'\nexport { prisma }\n",
    'api/src/repositories/prisma.ts': 'export const prisma = {}\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.ok(diagnostics.length > 0)
    for (const diagnostic of diagnostics) {
      assert.ok(['G4', 'G5', 'G6', 'G7', 'G8', 'G9'].includes(diagnostic.rule))
      assert.equal(typeof diagnostic.file, 'string')
      assert.equal(typeof diagnostic.message, 'string')
      assert.ok(!path.isAbsolute(diagnostic.file))
      assert.ok(!diagnostic.file.includes('\\'))
      assert.ok(diagnostic.line === undefined || Number.isInteger(diagnostic.line))
      assert.ok(diagnostic.dependency === undefined || typeof diagnostic.dependency === 'string')
      assert.deepEqual(Object.keys(diagnostic).sort(), Object.keys(diagnostic).filter((key) => (
        ['rule', 'file', 'line', 'dependency', 'message'].includes(key)
      )).sort())
    }
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('dependency-cruiser JSON parser accepts supported output and rejects malformed formats', async () => {
  const { parseDependencyCruiserOutput } = await import('./g4-g9.mjs')
  assert.equal(typeof parseDependencyCruiserOutput, 'function')

  const report = parseDependencyCruiserOutput(JSON.stringify({
    modules: [{
      source: 'api/src/a.ts',
      dependencies: [{ module: './b', resolved: 'api/src/b.ts', couldNotResolve: false, circular: true }],
    }],
    summary: { violations: [], totalCruised: 1 },
  }))
  assert.equal(report.modules[0].dependencies[0].circular, true)

  for (const invalidOutput of [
    '{',
    JSON.stringify({ modules: [] }),
    JSON.stringify({ modules: [{}], summary: {} }),
    JSON.stringify({ modules: [{ source: 'a.ts', dependencies: [{ module: './b', couldNotResolve: 'yes' }] }], summary: {} }),
    JSON.stringify({ modules: [{ source: 'a.ts', dependencies: [{ module: './b', circular: 'yes' }] }], summary: { violations: [] } }),
  ]) {
    assert.throws(() => parseDependencyCruiserOutput(invalidOutput), /invalid|missing|malformed/i)
  }
})

test('pure module parser collects static, type, export, and dynamic import references with lines', () => {
  const source = typescript.createSourceFile('parser-fixture.ts', [
    "import type { Model } from './model'",
    "export { helper } from './helper'",
    "type External = import('./external').Type",
    "void import('./lazy')",
  ].join('\n'), typescript.ScriptTarget.Latest, true)

  assert.deepEqual(collectModuleReferences(source), [
    { specifier: './model', line: 1, kind: 'import' },
    { specifier: './helper', line: 2, kind: 'export' },
    { specifier: './external', line: 3, kind: 'import-type' },
    { specifier: './lazy', line: 4, kind: 'dynamic-import' },
  ])
})

test('G4 resolves const aliases in import() and require(), while G9 reports opaque dynamic targets', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/probe.ts': [
      "const dynamicPath = '@repo/repository'",
      'void import(dynamicPath)',
      "const requirePath = `@repo/repository`",
      'require(requirePath)',
      'const opaquePath = getDependencyName() as string',
      'void import(opaquePath)',
      'function helper(require: (name: string) => unknown, target: string) { return require(target) }',
      "let mutablePath = '@repo/repository'",
      'void import(mutablePath)',
    ].join('\n'),
    'api/src/repositories/repository.ts': 'export const repository = {}\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g4 = diagnosticsFor(diagnostics, 'G4')
    const g9 = diagnosticsFor(diagnostics, 'G9')

    assert.deepEqual(g4.map(({ line, dependency }) => [line, dependency]), [
      [2, 'api/src/repositories/repository.ts'],
      [4, 'api/src/repositories/repository.ts'],
    ])
    assert.ok(g9.some(({ file, line, message }) => (
      file === 'api/src/http/routes/probe.ts'
      && line === 6
      && /statically|staticamente|dynamic/i.test(message)
    )))
    assert.ok(g9.some(({ file, line }) => file === 'api/src/http/routes/probe.ts' && line === 9))
    assert.equal(g9.some(({ line }) => line === 7), false)
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4 recognizes aliased and namespace createRequire bindings', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'node',
      },
    }),
    'api/src/http/routes/probe.ts': [
      "import { createRequire as makeLoader } from 'node:module'",
      'const load = makeLoader(import.meta.url)',
      "load('@prisma/client')",
      "import * as moduleApi from 'node:module'",
      'const loadAgain = moduleApi.createRequire(import.meta.url)',
      "loadAgain('@prisma/client')",
      'function helper(require: (target: string) => unknown, target: string) { return require(target) }',
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G4').map(({ line, dependency }) => [line, dependency]), [
      [3, '@prisma/client'],
      [6, '@prisma/client'],
    ])
    assert.equal(diagnostics.some(({ file, line, rule }) => (
      file === 'api/src/http/routes/probe.ts' && line === 7 && ['G4', 'G7', 'G9'].includes(rule)
    )), false)
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G8 rejects opaque dynamic imports and requires in every web file', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'web/vite.config.ts': [
      'const candidate = getRuntimeModuleName() as string',
      'void import(candidate)',
      'require(candidate)',
    ].join('\n'),
    'web/src/runtime.ts': 'void import(getRuntimeModuleName())\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    const g8 = diagnosticsFor(diagnostics, 'G8')
    const g9 = diagnosticsFor(diagnostics, 'G9')

    assert.deepEqual(g8.map(({ file, line, dependency }) => [file, line, dependency]), [
      ['web/src/runtime.ts', 1, '<dynamic-import>'],
      ['web/vite.config.ts', 2, '<dynamic-import>'],
      ['web/vite.config.ts', 3, '<dynamic-require>'],
    ])
    assert.ok(g9.some(({ file, line }) => file === 'web/src/runtime.ts' && line === 1))
    assert.equal(g9.some(({ file }) => file === 'web/vite.config.ts'), false)
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G9 invokes dependency-cruiser with type-only dependency analysis and fails closed on tool errors', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/a.ts': "import type { B } from './b'\nexport type A = B\n",
    'api/src/b.ts': "import type { A } from './a'\nexport type B = A\n",
  })

  try {
    const calls = []
    const diagnostics = await runG4G9({
      rootDir,
      runCommand: async (request) => {
        calls.push(request)
        return { code: 1, stdout: '', stderr: 'simulated analyzer failure' }
      },
    })

    assert.equal(calls.length, 1)
    assert.ok(calls[0].args.includes('--ts-pre-compilation-deps'))
    assert.ok(calls[0].args.includes('--no-config'))
    assert.ok(calls[0].args.includes('--exclude'))
    assert.ok(calls[0].args.includes('node_modules'))
    assert.deepEqual(calls[0].args.slice(calls[0].args.indexOf('--ts-config'), calls[0].args.indexOf('--ts-config') + 2), [
      '--ts-config', 'api/tsconfig.json',
    ])
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, message }) => (
      file === 'api/src' && message.includes('simulated analyzer failure')
    )))
    assert.equal(diagnosticsFor(diagnostics, 'G9').filter(({ message }) => message.includes('cycle members')).length, 2)

    const parserFailure = await runG4G9({
      rootDir,
      runCommand: async () => ({ code: 0, stdout: 'not JSON', stderr: '' }),
    })
    assert.ok(diagnosticsFor(parserFailure, 'G9').some(({ message }) => (
      message.includes('dependency-cruiser output parser')
    )))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G9 runs the installed dependency-cruiser binary against a clean temporary fixture', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/entry.ts': "import { helper } from './helper'\nexport const result = helper\n",
    'api/src/helper.ts': 'export const helper = true\n',
    'web/src/entry.ts': "import { helper } from './helper'\nexport const result = helper\n",
    'web/src/helper.ts': 'export const helper = true\n',
  })

  try {
    const calls = []
    const diagnostics = await runG4G9({
      rootDir,
      runCommand: async (request) => {
        calls.push(request)
        const result = spawnSync(request.command, request.args, {
          cwd: request.cwd,
          encoding: 'utf8',
        })
        return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
      },
    })

    assert.equal(calls.length, 2)
    assert.ok(calls.every(({ args }) => args.includes('--no-config')))
    assert.ok(calls.every(({ args }) => args.includes('--exclude') && args.includes('node_modules')))
    assert.deepEqual(diagnosticsFor(diagnostics, 'G9'), [])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G9 treats native modules and existing source assets as resolvable dependencies', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'web/src/main.ts': "import './styles.css'\nimport path from 'node:path'\nexport const joined = path.join('a', 'b')\n",
    'web/src/styles.css': 'body { color: red; }\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.ok(!diagnosticsFor(diagnostics, 'G9').some(({ message }) => (
      message.includes("'./styles.css'") || message.includes("'node:path'")
    )))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4 and G7 recognize require bindings created by node:module createRequire', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'node',
        baseUrl: '.',
        paths: { '@repo/*': ['src/repositories/*'], '@api/*': ['src/*'] },
      },
    }),
    'api/src/http/routes/probe.ts': [
      "import { createRequire } from 'node:module'",
      'const require = createRequire(import.meta.url)',
      "require('@prisma/client')",
      'function helper(require: (target: string) => unknown, target: string) { return require(target) }',
    ].join('\n'),
    'api/src/services/ai-service.ts': [
      "import { createRequire } from 'node:module'",
      'const require = createRequire(import.meta.url)',
      "require('openai')",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual({
      g4: diagnosticsFor(diagnostics, 'G4').map(({ file, line, dependency }) => [file, line, dependency]),
      g7: diagnosticsFor(diagnostics, 'G7').map(({ file, line, dependency }) => [file, line, dependency]),
    }, {
      g4: [['api/src/http/routes/probe.ts', 3, '@prisma/client']],
      g7: [['api/src/services/ai-service.ts', 3, 'openai']],
    })
    assert.ok(!diagnostics.some(({ rule, file, line }) => (
      ['G4', 'G7', 'G9'].includes(rule) && file === 'api/src/http/routes/probe.ts' && line === 4
    )))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G9 rejects relative imports that resolve outside the repository root', async () => {
  const parentDir = await mkdtemp(path.join(os.tmpdir(), 'balcao-g4-g9-escape-'))
  const rootDir = path.join(parentDir, 'nested', 'clone')
  const outsidePath = path.join(parentDir, 'outside.ts')
  try {
    await createFixture({
      ...baseConfigs,
      'api/src/escape.ts': "import { outside } from '../../../../outside.ts'\nexport const value = outside\n",
    }, rootDir)
    await writeFile(outsidePath, 'export const outside = true\n')

    const diagnostics = await analyze(rootDir)
    const escaped = diagnosticsFor(diagnostics, 'G9').filter(({ file }) => file === 'api/src/escape.ts')

    assert.ok(escaped.some(({ line, message }) => (
      line === 1 && /outside|root|repository|raiz/i.test(message)
    )))
    for (const diagnostic of escaped) {
      assert.equal(path.isAbsolute(diagnostic.file), false)
      assert.equal(diagnostic.file.includes('\\'), false)
      assert.equal(diagnostic.file, 'api/src/escape.ts')
    }
  } finally {
    await rm(parentDir, { recursive: true, force: true })
  }
})

test('G9 rejects TypeScript path aliases that resolve source files outside the repository root', async () => {
  const parentDir = await mkdtemp(path.join(os.tmpdir(), 'balcao-g4-g9-alias-'))
  const rootDir = path.join(parentDir, 'nested', 'clone')
  const outsidePath = path.join(parentDir, 'shared', 'outside.ts')

  try {
    await createFixture({
      ...baseConfigs,
      'api/tsconfig.json': JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'commonjs',
          moduleResolution: 'node',
          baseUrl: '.',
          paths: { '@outside/*': ['../../../shared/*'] },
        },
      }),
      'api/src/alias-escape.ts': "import { outside } from '@outside/outside'\nexport const value = outside\n",
    }, rootDir)
    await mkdir(path.dirname(outsidePath), { recursive: true })
    await writeFile(outsidePath, 'export const outside = true\n')

    const diagnostics = await analyze(rootDir)
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, line, message }) => (
      file === 'api/src/alias-escape.ts' && line === 1 && /resolves outside the repository root/i.test(message)
    )))
  } finally {
    await rm(parentDir, { recursive: true, force: true })
  }
})

test('G6 traverses a deep service dependency graph iteratively and retains the full path', async () => {
  const { findForbiddenDependenciesFromService } = await import('./g4-g9.mjs')
  assert.equal(typeof findForbiddenDependenciesFromService, 'function')

  const rootDir = '/fixture'
  const depth = 10_000
  const service = path.join(rootDir, 'api/src/services/start.ts')
  const graph = new Map()
  const first = path.join(rootDir, 'api/src/shared/node-0.ts')
  graph.set(service, [{
    importer: service,
    line: 4,
    resolved: first,
    dependencyPath: 'api/src/shared/node-0.ts',
    packageName: undefined,
  }])

  for (let index = 0; index < depth; index += 1) {
    const importer = path.join(rootDir, `api/src/shared/node-${index}.ts`)
    const isLast = index === depth - 1
    graph.set(importer, [isLast ? {
      importer,
      line: 9,
      resolved: undefined,
      dependencyPath: 'express',
      packageName: 'express',
    } : {
      importer,
      line: 1,
      resolved: path.join(rootDir, `api/src/shared/node-${index + 1}.ts`),
      dependencyPath: `api/src/shared/node-${index + 1}.ts`,
      packageName: undefined,
    }])
  }

  const [issue] = findForbiddenDependenciesFromService(service, graph, rootDir)
  assert.equal(issue.firstImport.line, 4)
  assert.equal(issue.forbiddenEdge.importer, path.join(rootDir, `api/src/shared/node-${depth - 1}.ts`))
  assert.equal(issue.forbiddenEdge.line, 9)
  assert.equal(issue.chain.length, depth + 2)
  assert.equal(issue.chain[0], 'api/src/services/start.ts')
  assert.equal(issue.chain[1], 'api/src/shared/node-0.ts')
  assert.equal(issue.chain.at(-1), 'express')
})

test('G6 visits a shared transitive graph once and retains a representative forbidden path', async () => {
  const { reportG6 } = await import('./g4-g9.mjs')
  assert.equal(typeof reportG6, 'function')
  const rootDir = '/fixture'
  const fanOut = 256
  const depth = 256
  const service = path.join(rootDir, 'api/src/services/start.ts')
  const graph = new Map()
  let graphReads = 0
  const originalGet = graph.get.bind(graph)
  graph.get = (key) => {
    graphReads += 1
    return originalGet(key)
  }
  let edgeCount = 0
  const first = path.join(rootDir, 'api/src/shared/node-0.ts')
  graph.set(service, Array.from({ length: fanOut }, (_, index) => ({
    importer: service,
    line: index + 1,
    resolved: first,
    dependencyPath: 'api/src/shared/node-0.ts',
    packageName: undefined,
  })))
  edgeCount += fanOut

  for (let index = 0; index < depth; index += 1) {
    const importer = path.join(rootDir, `api/src/shared/node-${index}.ts`)
    graph.set(importer, [index === depth - 1 ? {
      importer,
      line: 9,
      resolved: undefined,
      dependencyPath: 'express',
      packageName: 'express',
    } : {
      importer,
      line: 1,
      resolved: path.join(rootDir, `api/src/shared/node-${index + 1}.ts`),
      dependencyPath: `api/src/shared/node-${index + 1}.ts`,
      packageName: undefined,
    }])
    edgeCount += 1
  }

  const diagnostics = []
  reportG6(graph, [service], rootDir, diagnostics)
  assert.equal(diagnostics.length, 1)
  const [diagnostic] = diagnostics
  assert.equal(diagnostic.file, 'api/src/services/start.ts')
  assert.equal(diagnostic.line, 1)
  assert.match(diagnostic.message, /api\/src\/services\/start\.ts/)
  assert.match(diagnostic.message, /api\/src\/shared\/node-0\.ts/)
  assert.match(diagnostic.message, /-> express;/)
  assert.ok(diagnostic.message.includes(
    `prohibited edge at api/src/shared/node-${depth - 1}.ts:9`,
  ))
  assert.ok(
    graphReads <= 2 * (graph.size + edgeCount),
    `expected graph reads to stay linear; got ${graphReads} for ${graph.size} nodes and ${edgeCount} edges`,
  )
})

test('G6 bounds retained paths when forbidden dependencies occur at every depth', async () => {
  const { findForbiddenDependenciesFromService } = await import('./g4-g9.mjs')
  const rootDir = '/fixture'
  const depth = 1_000
  const service = path.join(rootDir, 'api/src/services/start.ts')
  const graph = new Map()
  const first = path.join(rootDir, 'api/src/shared/node-0.ts')
  graph.set(service, [{
    importer: service,
    line: 1,
    resolved: first,
    dependencyPath: 'api/src/shared/node-0.ts',
    packageName: undefined,
  }])

  for (let index = 0; index < depth; index += 1) {
    const importer = path.join(rootDir, `api/src/shared/node-${index}.ts`)
    const edges = [{
      importer,
      line: 10,
      resolved: undefined,
      dependencyPath: 'express',
      packageName: 'express',
    }]
    if (index + 1 < depth) {
      edges.push({
        importer,
        line: 1,
        resolved: path.join(rootDir, `api/src/shared/node-${index + 1}.ts`),
        dependencyPath: `api/src/shared/node-${index + 1}.ts`,
        packageName: undefined,
      })
    }
    graph.set(importer, edges)
  }

  const issues = findForbiddenDependenciesFromService(service, graph, rootDir)
  assert.equal(issues.length, depth)
  assert.equal(issues[0].chain.length, 3)
  assert.equal(issues[0].chain.at(-1), 'express')
  assert.deepEqual(issues[1].chain, [
    'api/src/services/start.ts',
    'api/src/shared/node-0.ts',
    '…',
    'express',
  ])
  assert.ok(
    issues.reduce((total, issue) => total + issue.chain.length, 0) <= depth * 4,
    'expected retained path entries to stay linear in the number of findings',
  )

  const diagnostics = []
  const { reportG6 } = await import('./g4-g9.mjs')
  reportG6(graph, [service], rootDir, diagnostics)
  assert.equal(diagnostics.length, depth)
  assert.equal(diagnostics[1].line, 1)
  assert.equal(diagnostics[1].dependency, 'express')
  assert.match(diagnostics[1].message, /api\/src\/shared\/node-0\.ts -> … -> express/)
  assert.match(diagnostics[1].message, /prohibited edge at api\/src\/shared\/node-1\.ts:10/)
})

test('G9 finds deep strongly connected components without recursive traversal', async () => {
  const { findCycleComponents } = await import('./g4-g9.mjs')
  assert.equal(typeof findCycleComponents, 'function', 'findCycleComponents should be exported for stress testing')

  const nodeCount = 20_000
  const graph = new Map()
  const nodes = Array.from({ length: nodeCount }, (_, index) => `/fixture/node-${index}.ts`)
  for (let index = 0; index < nodeCount; index += 1) {
    graph.set(nodes[index], [{ resolved: nodes[(index + 1) % nodeCount] }])
  }

  const components = findCycleComponents(graph)
  assert.equal(components.length, 1)
  assert.equal(components[0].length, nodeCount)
  assert.deepEqual(components[0].slice(0, 3), nodes.slice().sort().slice(0, 3))
})

test('G4, G7, and G8 follow const aliases of the global require function', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/probe.ts': [
      'const load = require',
      "load('@prisma/client')",
    ].join('\n'),
    'api/src/services/ai-service.ts': [
      'const load = require',
      "load('openai')",
    ].join('\n'),
    'api/src/domain/model.ts': 'export interface Model {}\n',
    'web/src/runtime.ts': [
      'const load = require',
      "load('../../api/src/domain/model')",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual({
      g4: diagnosticsFor(diagnostics, 'G4').map(({ file, line, dependency }) => [file, line, dependency]),
      g7: diagnosticsFor(diagnostics, 'G7').map(({ file, line, dependency }) => [file, line, dependency]),
      g8: diagnosticsFor(diagnostics, 'G8').map(({ file, line, dependency }) => [file, line, dependency]),
    }, {
      g4: [['api/src/http/routes/probe.ts', 2, '@prisma/client']],
      g7: [['api/src/services/ai-service.ts', 2, 'openai']],
      g8: [['web/src/runtime.ts', 2, 'api/src/domain/model.ts']],
    })
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4 and G7 follow CommonJS require aliases used to obtain createRequire', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'node',
      },
    }),
    'api/src/http/routes/probe.ts': [
      "const { createRequire } = require('node:module')",
      'const load = createRequire(import.meta.url)',
      "load('@prisma/client')",
      "const moduleApi = require('module')",
      'const loadAgain = moduleApi.createRequire(import.meta.url)',
      "loadAgain('@prisma/client')",
    ].join('\n'),
    'api/src/services/ai-service.ts': [
      "const { createRequire } = require('module')",
      'const load = createRequire(import.meta.url)',
      "load('openai')",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual({
      g4: diagnosticsFor(diagnostics, 'G4').map(({ file, line, dependency }) => [file, line, dependency]),
      g7: diagnosticsFor(diagnostics, 'G7').map(({ file, line, dependency }) => [file, line, dependency]),
    }, {
      g4: [
        ['api/src/http/routes/probe.ts', 3, '@prisma/client'],
        ['api/src/http/routes/probe.ts', 6, '@prisma/client'],
      ],
      g7: [['api/src/services/ai-service.ts', 3, 'openai']],
    })
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 detects imported process.env bindings, aliases, bracket access, and destructuring', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/named-env.ts': [
      "import { env } from 'node:process'",
      'const first = env.SECRET',
      "const second = env['TOKEN']",
      'const { API_KEY: secret } = env',
      "import { env as runtimeEnv } from 'process'",
      'const third = runtimeEnv.SECRET',
      'const envAlias = runtimeEnv',
      "const fourth = envAlias['KEY']",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G5').map(({ file, line }) => [file, line]), [
      ['api/src/named-env.ts', 2],
      ['api/src/named-env.ts', 3],
      ['api/src/named-env.ts', 4],
      ['api/src/named-env.ts', 6],
      ['api/src/named-env.ts', 8],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4, G7, and G8 collect Node module.require calls and const module aliases', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/probe.ts': [
      "module.require('@prisma/client')",
      'const nodeModule = module',
      "const repositoryName = '@repo/repository'",
      'nodeModule.require(repositoryName)',
      'const boundRequire = module.require.bind(module)',
      "boundRequire('@prisma/client')",
    ].join('\n'),
    'api/src/services/ai-service.ts': "module.require('openai')\n",
    'api/src/repositories/repository.ts': 'export const repository = {}\n',
    'api/src/domain/model.ts': 'export interface Model {}\n',
    'web/src/runtime.ts': "module.require('../../api/src/domain/model')\n",
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual({
      g4: diagnosticsFor(diagnostics, 'G4').map(({ file, line, dependency }) => [file, line, dependency]),
      g7: diagnosticsFor(diagnostics, 'G7').map(({ file, line, dependency }) => [file, line, dependency]),
      g8: diagnosticsFor(diagnostics, 'G8').map(({ file, line, dependency }) => [file, line, dependency]),
    }, {
      g4: [
        ['api/src/http/routes/probe.ts', 1, '@prisma/client'],
        ['api/src/http/routes/probe.ts', 4, 'api/src/repositories/repository.ts'],
        ['api/src/http/routes/probe.ts', 6, '@prisma/client'],
      ],
      g7: [['api/src/services/ai-service.ts', 1, 'openai']],
      g8: [['web/src/runtime.ts', 1, 'api/src/domain/model.ts']],
    })
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('shadowed module objects are not treated as the Node module global', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/services/local-module.ts': [
      'function f(module: { require(target: string): unknown }) {',
      "  module.require('express')",
      '}',
    ].join('\n'),
    'web/src/local-module.ts': [
      'function f(module: { require(target: string): unknown }, target: string) {',
      '  module.require(target)',
      '}',
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.equal(diagnostics.some(({ file, line, rule }) => (
      file === 'api/src/services/local-module.ts' && line === 2 && ['G4', 'G7', 'G9'].includes(rule)
    )), false)
    assert.equal(diagnostics.some(({ file, line, rule }) => (
      file === 'web/src/local-module.ts' && line === 2 && ['G8', 'G9'].includes(rule)
    )), false)
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('opaque Node module.require targets fail closed under G9 and G8 policies', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/opaque.ts': 'module.require(getModuleName())\n',
    'web/src/opaque.ts': 'module.require(getModuleName())\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, line }) => (
      file === 'api/src/http/routes/opaque.ts' && line === 1
    )))
    assert.ok(diagnosticsFor(diagnostics, 'G8').some(({ file, line, dependency }) => (
      file === 'web/src/opaque.ts' && line === 1 && dependency === '<dynamic-require>'
    )))
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, line }) => (
      file === 'web/src/opaque.ts' && line === 1
    )))
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 traces process namespace dynamic imports through aliases, destructuring, and bracket access', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/dynamic-process.ts': [
      "const runtime = await import('node:process')",
      'const alias = runtime',
      'const direct = alias.env.SECRET',
      "const { env: runtimeEnv } = await import('process')",
      "const destructured = runtimeEnv['TOKEN']",
      "const namespace = await import('node:process')",
      "const bracketEnv = namespace['env']",
      "const bracketRead = bracketEnv['KEY']",
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G5').map(({ file, line }) => [file, line]), [
      ['api/src/dynamic-process.ts', 3],
      ['api/src/dynamic-process.ts', 4],
      ['api/src/dynamic-process.ts', 7],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 does not classify env properties of dynamically imported ordinary modules as process env', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/ordinary-module.ts': 'export const env = { value: true }\n',
    'api/src/not-process-env.ts': [
      "const runtime = await import('./ordinary-module')",
      'const setting = runtime.env',
    ].join('\n'),
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G5'), [])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G4, G7, G8, and G9 trace bound module loaders and keep local bind calls unrelated', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/http/routes/bound-loader.ts': [
      "const loadPrisma = module.require.bind(module, '@prisma/client')",
      'loadPrisma()',
      "const loadGlobal = require.bind(null, '@prisma/client')",
      'loadGlobal()',
      "const loadOpaque = module.require.bind(module, getModuleName())",
      'loadOpaque()',
      "const localLoader = someFunction.bind(module, '@prisma/client')",
      'localLoader()',
    ].join('\n'),
    'api/src/services/bound-openai.ts': [
      "import { createRequire } from 'node:module'",
      "const loadOpenAI = createRequire(import.meta.url).bind(null, 'openai')",
      'loadOpenAI()',
    ].join('\n'),
    'api/src/orphan/bound-cycle-a.ts': [
      "const loadB = require.bind(null, './bound-cycle-b')",
      'loadB()',
      'export const a = true',
    ].join('\n'),
    'api/src/orphan/bound-cycle-b.ts': [
      "const loadA = require.bind(null, './bound-cycle-a')",
      'loadA()',
      'export const b = true',
    ].join('\n'),
    'web/src/bound-runtime.ts': [
      "const loadApi = require.bind(null, '../../api/src/domain/model')",
      'loadApi()',
      'const loadOpaque = require.bind(null, getModuleName())',
      'loadOpaque()',
      "const localLoader = someFunction.bind(null, '../../api/src/domain/model')",
      'localLoader()',
    ].join('\n'),
    'api/src/domain/model.ts': 'export interface Model {}\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G4').map(({ file, line, dependency }) => [file, line, dependency]), [
      ['api/src/http/routes/bound-loader.ts', 1, '@prisma/client'],
      ['api/src/http/routes/bound-loader.ts', 3, '@prisma/client'],
    ])
    assert.deepEqual(diagnosticsFor(diagnostics, 'G7').map(({ file, line, dependency }) => [file, line, dependency]), [
      ['api/src/services/bound-openai.ts', 2, 'openai'],
    ])
    assert.deepEqual(diagnosticsFor(diagnostics, 'G8').map(({ file, line, dependency }) => [file, line, dependency]), [
      ['web/src/bound-runtime.ts', 1, 'api/src/domain/model.ts'],
      ['web/src/bound-runtime.ts', 3, '<dynamic-require>'],
    ])
    assert.deepEqual(diagnosticsFor(diagnostics, 'G9')
      .filter(({ file }) => file.includes('bound-cycle-'))
      .map(({ file }) => file).sort(), [
      'api/src/orphan/bound-cycle-a.ts',
      'api/src/orphan/bound-cycle-b.ts',
    ])
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, line }) => (
      file === 'api/src/http/routes/bound-loader.ts' && line === 5
    )))
    assert.ok(diagnosticsFor(diagnostics, 'G9').some(({ file, line }) => (
      file === 'web/src/bound-runtime.ts' && line === 3
    )))
    assert.equal(diagnostics.some(({ file, line, rule }) => (
      file === 'api/src/http/routes/bound-loader.ts' && line === 7 && ['G4', 'G7', 'G9'].includes(rule)
    )), false)
    assert.equal(diagnostics.some(({ file, line, rule }) => (
      file === 'web/src/bound-runtime.ts' && line === 5 && ['G8', 'G9'].includes(rule)
    )), false)
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})

test('G5 traces default process objects from dynamic imports through aliases and computed access only', async () => {
  const rootDir = await createFixture({
    ...baseConfigs,
    'api/src/config/env.ts': 'export const configured = process.env.CONFIGURED\n',
    'api/src/dynamic-process-default.ts': [
      "const proc = (await import('node:process')).default",
      'const direct = proc.env.SECRET',
      "const procBracket = (await import('node:process'))['default']",
      "const bracket = procBracket['env']['TOKEN']",
      "const procComputed = (await import('process'))['default']",
      'const alias = procComputed',
      "const computed = alias['env'].KEY",
      "const ordinary = (await import('./ordinary-module')).default",
      'const ordinaryEnv = ordinary.env.LOCAL',
    ].join('\n'),
    'api/src/ordinary-module.ts': 'export default { env: { LOCAL: true } }\n',
  })

  try {
    const diagnostics = await analyze(rootDir)
    assert.deepEqual(diagnosticsFor(diagnostics, 'G5').map(({ file, line }) => [file, line]), [
      ['api/src/dynamic-process-default.ts', 2],
      ['api/src/dynamic-process-default.ts', 4],
      ['api/src/dynamic-process-default.ts', 7],
    ])
  } finally {
    await rm(rootDir, { recursive: true, force: true })
  }
})
