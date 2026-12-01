import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runG11 } from './g11.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

async function temporaryRepository(t) {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'balcao-g11-'))
  await mkdir(path.join(rootDir, 'api/src'), { recursive: true })
  await mkdir(path.join(rootDir, 'web/src'), { recursive: true })
  t.after(() => rm(rootDir, { recursive: true, force: true }))
  return rootDir
}

async function writeSource(rootDir, relativePath, contents) {
  const filePath = path.join(rootDir, relativePath)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, contents)
}

test('finds local absolute HTTP literals and the legacy attachment directory with source lines', async (t) => {
  const rootDir = await temporaryRepository(t)
  await writeSource(rootDir, 'api/src/http/unsafe.ts', [
    "const endpoint = 'http://localhost:4000/api/attachments'",
    'const loopback = `http://[::1]:${port}/api`',
    "const uploadRoot = '/tmp/balcao/uploads/files'",
    'void [endpoint, loopback, uploadRoot]',
  ].join('\n'))

  const diagnostics = await runG11({ rootDir })

  assert.deepEqual(diagnostics.map(({ rule, file, line }) => ({ rule, file, line })), [
    { rule: 'G11', file: 'api/src/http/unsafe.ts', line: 1 },
    { rule: 'G11', file: 'api/src/http/unsafe.ts', line: 2 },
    { rule: 'G11', file: 'api/src/http/unsafe.ts', line: 3 },
  ])
  assert.match(diagnostics[0].message, /local absolute HTTP/i)
  assert.match(diagnostics[2].message, /attachment directory/i)
})

test('finds local URLs composed from const string literals without evaluating code', async (t) => {
  const rootDir = await temporaryRepository(t)
  await writeSource(rootDir, 'api/src/http/unsafe.ts', [
    "const scheme = 'http'",
    "const host = 'localhost'",
    'const endpoint = `${scheme}://${host}:4000/api`',
    'const dynamicEndpoint = `http://${getHost()}:4000/api`',
    'void [endpoint, dynamicEndpoint]',
  ].join('\n'))

  const diagnostics = await runG11({ rootDir })

  assert.deepEqual(diagnostics.map(({ file, line }) => ({ file, line })), [
    { file: 'api/src/http/unsafe.ts', line: 3 },
  ])
})

test('finds local URLs composed from a const string in the enclosing function block', async (t) => {
  const rootDir = await temporaryRepository(t)
  await writeSource(rootDir, 'api/src/http/unsafe.ts', [
    'function f() {',
    "  const host = 'localhost'",
    '  return `http://${host}:4000`',
    '}',
  ].join('\n'))

  const diagnostics = await runG11({ rootDir })

  assert.deepEqual(diagnostics.map(({ file, line }) => ({ file, line })), [
    { file: 'api/src/http/unsafe.ts', line: 3 },
  ])
})

test('does not fold an outer const when a nearer lexical binding shadows it', async (t) => {
  const rootDir = await temporaryRepository(t)
  await writeSource(rootDir, 'api/src/http/shadowed.ts', [
    "const host = 'localhost'",
    'function byParameter(host: string) {',
    '  return `http://${host}:4000`',
    '}',
    'function byLocalConst() {',
    "  const host = 'example.test'",
    '  return `http://${host}:4000`',
    '}',
    'function byDynamicLocal() {',
    '  const host = getHost() ',
    '  return `http://${host}:4000`',
    '}',
    'function byNestedVar() {',
    '  { var host = getHost() }',
    '  return `http://${host}:4000`',
    '}',
  ].join('\n'))

  const diagnostics = await runG11({ rootDir })

  assert.deepEqual(diagnostics, [])
})

test('fails closed when a required source directory is absent', async (t) => {
  const rootDir = await temporaryRepository(t)
  await rm(path.join(rootDir, 'api/src'), { recursive: true })

  const diagnostics = await runG11({ rootDir })

  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].rule, 'G11')
  assert.equal(diagnostics[0].file, '<g11>')
  assert.match(diagnostics[0].message, /api\/src.*missing/i)
})

test('ignores comments, tests, configuration defaults, and useful direct logging', async (t) => {
  const rootDir = await temporaryRepository(t)
  await writeSource(rootDir, 'api/src/config/env.ts', [
    "const uploadRoot = '/tmp/balcao/uploads'",
    "const corsOrigin = 'http://localhost:5173'",
    'void [uploadRoot, corsOrigin]',
  ].join('\n'))
  await writeSource(rootDir, 'api/src/services/legacy.test.ts', [
    "const endpoint = 'http://127.0.0.1:4000/api'",
    "const uploadRoot = '/tmp/balcao/uploads'",
    'void [endpoint, uploadRoot]',
  ].join('\n'))
  await writeSource(rootDir, 'web/src/api/client.ts', [
    '// http://localhost:4000 and /tmp/balcao/uploads are explanatory text, not literals',
    "console.log('API listening at http://localhost:4000', '/tmp/balcao/uploads')",
    "const relativeEndpoint = '/api/attachments'",
    'void relativeEndpoint',
  ].join('\n'))

  assert.deepEqual(await runG11({ rootDir }), [])
})

test('still scans executable expressions nested inside console calls', async (t) => {
  const rootDir = await temporaryRepository(t)
  await writeSource(rootDir, 'api/src/services/request.ts', [
    "console.log('API listening at http://localhost:4000')",
    "console.log(fetch('http://localhost:4000/api/tickets'))",
  ].join('\n'))

  const diagnostics = await runG11({ rootDir })

  assert.deepEqual(diagnostics.map(({ file, line }) => ({ file, line })), [
    { file: 'api/src/services/request.ts', line: 2 },
  ])
})

test('detects the checked-in G11 kit example as a real source finding', async (t) => {
  const rootDir = await temporaryRepository(t)
  const fixturePath = path.join(
    repositoryRoot,
    'kit-gates/violacoes/G11-a-local-http/arquivos/web/src/api/attachment-client.ts.modelo',
  )
  const fixture = await readFile(fixturePath, 'utf8')
  await writeSource(rootDir, 'web/src/api/attachment-client.ts', fixture)

  const diagnostics = await runG11({ rootDir })

  assert.equal(diagnostics.length, 2)
  assert.ok(diagnostics.every(({ rule, file }) => rule === 'G11' && file === 'web/src/api/attachment-client.ts'))
  assert.deepEqual(diagnostics.map(({ line }) => line), [1, 2])
})
