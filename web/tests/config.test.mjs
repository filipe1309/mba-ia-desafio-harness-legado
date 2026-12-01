import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadConfigFromFile } from 'vite'

import { API_BASE_PATH } from '../src/config/browser.ts'
import { getApiProxyTarget } from '../src/config/server.ts'
import { getErrorMessage } from '../src/utils/error-message.ts'

const viteConfigPath = fileURLToPath(new URL('../vite.config.ts', import.meta.url))

test('browser API base is relative and rooted at /api', () => {
  assert.equal(API_BASE_PATH, '/api')
  assert.equal(API_BASE_PATH.startsWith('http'), false)
})

test('unknown errors preserve their message when available and use a safe fallback otherwise', () => {
  assert.equal(getErrorMessage(new Error('Falha específica')), 'Falha específica')
  assert.equal(getErrorMessage({ message: 'Falha serializada' }), 'Falha serializada')
  assert.equal(getErrorMessage('falha'), 'Erro inesperado')
})

test('server proxy target defaults to localhost:4000', () => {
  assert.equal(getApiProxyTarget({}), 'http://localhost:4000')
})

test('Vite listens on all interfaces and proxies /api without rewriting or exposing the target', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, viteConfigPath)
  assert.ok(loaded)

  const { config } = loaded
  const proxy = config.server?.proxy?.['/api']
  assert.equal(config.server?.host, '0.0.0.0')
  assert.equal(proxy?.target, 'http://localhost:4000')
  assert.equal('rewrite' in (proxy ?? {}), false)
  assert.equal(JSON.stringify(config.define ?? {}).includes('API_PROXY_TARGET'), false)
})

test('Vite proxy loads the unprefixed API_PROXY_TARGET from the active mode', async () => {
  const previousTarget = process.env.API_PROXY_TARGET
  const previousCwd = process.cwd()
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'balcao-web-config-'))

  try {
    delete process.env.API_PROXY_TARGET
    await mkdir(tempDir, { recursive: true })
    await writeFile(path.join(tempDir, '.env.test'), 'API_PROXY_TARGET=http://api:4000\n')
    process.chdir(tempDir)

    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, viteConfigPath, tempDir)
    assert.equal(loaded?.config.server?.proxy?.['/api']?.target, 'http://api:4000')
    assert.equal(JSON.stringify(loaded?.config.define ?? {}).includes('http://api:4000'), false)
  } finally {
    process.chdir(previousCwd)
    if (previousTarget === undefined) delete process.env.API_PROXY_TARGET
    else process.env.API_PROXY_TARGET = previousTarget
    await rm(tempDir, { recursive: true, force: true })
  }
})