import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { open, readFile, mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { hostname, homedir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ensureHooksInstalled } from './git-hooks.mjs'

const COPY_HASH_LABEL = 'com.balcao.harness.copy-hash'
const PROJECT_LABEL = 'com.balcao.harness.project'
const COMPOSE_PROJECT_LABEL = 'com.docker.compose.project'
const SHUTDOWN_TIMEOUT_SECONDS = 15
const READINESS_TIMEOUT_MS = 120_000

export async function resolveCopyIdentity(rootPath) {
  const realPath = await realpath(rootPath)
  const copyHash = createHash('sha256').update(realPath).digest('hex').slice(0, 20)
  return { realPath, copyHash, projectName: `balcao-${copyHash}` }
}

export function validateOwnership(metadata, identity, resourceLabels = []) {
  if (metadata) {
    const matches = metadata.version === 1
      && metadata.realPath === identity.realPath
      && metadata.copyHash === identity.copyHash
      && metadata.projectName === identity.projectName
      && Number.isInteger(metadata.ports?.api)
      && metadata.ports.api > 0
      && metadata.ports.api <= 65_535
      && Number.isInteger(metadata.ports?.web)
      && metadata.ports.web > 0
      && metadata.ports.web <= 65_535
      && metadata.ports.api !== metadata.ports.web
    if (!matches) throw new Error('Harness metadata does not match this real workspace copy')
  }

  for (const labels of resourceLabels) {
    if (!labels
      || labels[COPY_HASH_LABEL] !== identity.copyHash
      || labels[PROJECT_LABEL] !== identity.projectName
      || labels[COMPOSE_PROJECT_LABEL] !== identity.projectName) {
      throw new Error('Docker resource ownership is absent or incompatible; refusing to manipulate resources')
    }
  }
  return true
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'EPERM') return true
    if (error?.code === 'ESRCH') return false
    throw error
  }
}

async function acquireLock(lockPath, identity) {
  await mkdir(path.dirname(lockPath), { recursive: true })
  const token = randomUUID()
  try {
    const handle = await open(lockPath, 'wx', 0o600)
    await handle.writeFile(JSON.stringify({
      version: 1,
      ...identity,
      token,
      pid: process.pid,
      host: hostname(),
      createdAt: new Date().toISOString(),
    }))
    await handle.close()
    return token
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    let existing
    try {
      existing = JSON.parse(await readFile(lockPath, 'utf8'))
    } catch {
      throw new Error(`Lifecycle lock exists and cannot be verified: ${lockPath}`)
    }
    if (existing.version !== 1
      || existing.realPath !== identity.realPath
      || existing.copyHash !== identity.copyHash
      || existing.projectName !== identity.projectName
      || !Number.isInteger(existing.pid)) {
      throw new Error(`Lifecycle lock metadata is incompatible and requires manual inspection: ${lockPath}`)
    }
    if (existing.host !== hostname()) {
      throw new Error(`Lifecycle lock belongs to another host (${existing.pid}@${existing.host}); refusing takeover`)
    }
    if (processIsAlive(existing.pid)) {
      throw new Error(`A lifecycle operation is already in progress for this copy (${existing.pid}@${existing.host})`)
    }
    throw new Error(`Stale lifecycle lock for ${existing.pid}@${existing.host}; inspect and remove it manually before retrying: ${lockPath}`)
  }
}

export async function runWithLifecycleLock(lockPath, operation, identity) {
  if (!identity?.realPath || !identity?.copyHash || !identity?.projectName) {
    throw new Error('A verified copy identity is required before acquiring the lifecycle lock')
  }
  const token = await acquireLock(lockPath, identity)
  try {
    return await operation()
  } finally {
    try {
      const current = JSON.parse(await readFile(lockPath, 'utf8'))
      if (current.token === token) await unlink(lockPath)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
}

export function buildComposeArgs(identity, envFile, composeFile, commandArgs) {
  return [
    'compose',
    '--project-name', identity.projectName,
    '--file', composeFile,
    '--env-file', envFile,
    ...commandArgs,
  ]
}

export function isPortBindingConflict(error) {
  return /port is already allocated|address already in use|only one usage of each socket address/i.test(error?.message || '')
}

export function buildContainerCleanupCommands(containerId, isRunning) {
  return [
    ...(isRunning ? [['stop', '--time', String(SHUTDOWN_TIMEOUT_SECONDS), containerId]] : []),
    ['rm', containerId],
  ]
}

export function shouldPreserveContainerForBaselineService(serviceName, baselineServices) {
  return baselineServices.has(serviceName)
}

export function getStateDirectory(identity, environment = process.env) {
  let base
  if (environment.BALCAO_HARNESS_HOME) {
    base = path.resolve(environment.BALCAO_HARNESS_HOME)
  } else if (process.platform === 'win32') {
    base = path.join(environment.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'BalcaoHarness')
  } else if (process.platform === 'darwin') {
    base = path.join(homedir(), 'Library', 'Application Support', 'BalcaoHarness')
  } else {
    base = path.join(environment.XDG_STATE_HOME || path.join(homedir(), '.local', 'state'), 'balcao-harness')
  }
  return path.join(base, identity.copyHash)
}

export async function findAvailableLoopbackPort() {
  const { createServer } = await import('node:net')
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  if (!address || typeof address === 'string') throw new Error('Could not allocate an ephemeral loopback port')
  return address.port
}

function dotenvQuote(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('$', () => '$$').replaceAll('\n', '\\n')}"`
}

export async function writeComposeEnvironment(filePath, values) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const body = Object.entries(values).map(([key, value]) => `${key}=${dotenvQuote(value)}`).join('\n') + '\n'
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`
  await writeFile(temporaryPath, body, { mode: 0o600 })
  await rename(temporaryPath, filePath)
}

export function runCommand(command, args, options = {}) {
  const { cwd, inherit = false, tee = false, allowFailure = false, timeoutMs, signal } = options
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: inherit && !tee ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timeout
    const cleanup = () => {
      if (timeout) clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      child.kill('SIGTERM')
      reject(error)
    }
    const abort = () => fail(signal.reason || new Error(`${command} was aborted`))
    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
    if (timeoutMs) timeout = setTimeout(() => fail(new Error(`${command} ${args.join(' ')} timed out after ${timeoutMs}ms`)), timeoutMs)
    if (!inherit || tee) {
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        stdout += chunk
        if (tee) process.stdout.write(chunk)
      })
      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        stderr += chunk
        if (tee) process.stderr.write(chunk)
      })
    }
    child.once('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
    child.once('close', (code, signal) => {
      if (settled) return
      settled = true
      cleanup()
      const result = { code: code ?? 1, signal, stdout: stdout.trim(), stderr: stderr.trim() }
      if (!allowFailure && result.code !== 0) {
        reject(new Error(`${command} ${args.join(' ')} failed (${result.code}): ${result.stderr || result.stdout}`))
      } else {
        resolve(result)
      }
    })
  })
}

export async function prepareGateDependencies(rootPath, execute = runCommand) {
  for (const [directory, stage] of [
    [rootPath, 'raiz'],
    [path.join(rootPath, 'api'), 'api'],
    [path.join(rootPath, 'web'), 'web'],
  ]) {
    console.log(`Preparando dependências dos gates: ${stage}`)
    try {
      await execute('npm', ['ci', '--include=dev'], { cwd: directory, tee: true })
    } catch (error) {
      throw new Error(`Falha ao instalar dependências dos gates em ${stage}`, { cause: error })
    }
  }

  console.log('Gerando Prisma Client local para os gates')
  try {
    await execute(process.execPath, [
      path.join(rootPath, 'api', 'node_modules', 'prisma', 'build', 'index.js'),
      'generate',
      '--schema',
      path.join(rootPath, 'api', 'prisma', 'schema.prisma'),
    ], { cwd: path.join(rootPath, 'api'), tee: true })
  } catch (error) {
    throw new Error('Falha ao gerar Prisma Client local para os gates', { cause: error })
  }
}

function dockerExecutable() {
  return process.platform === 'win32' ? 'docker.exe' : 'docker'
}

async function docker(args, options = {}) {
  return runCommand(dockerExecutable(), args, options)
}

function composePrefix(identity, paths) {
  return buildComposeArgs(identity, paths.envFile, paths.composeFile, [])
}

async function compose(identity, paths, commandArgs, options = {}) {
  const prefix = composePrefix(identity, paths)
  return docker([...prefix, ...commandArgs], { cwd: identity.realPath, ...options })
}

async function listProjectContainerIds(identity, options = {}) {
  const result = await docker(['ps', '-aq', '--filter', `label=${COMPOSE_PROJECT_LABEL}=${identity.projectName}`], options)
  return result.stdout.split(/\s+/).filter(Boolean)
}

async function inspectJson(kind, name) {
  const result = await docker([kind, 'inspect', name], { allowFailure: true })
  if (result.code !== 0) {
    if (/no such (volume|network)|not found/i.test(result.stderr)) return null
    throw new Error(`Could not inspect ${kind} resource ${name}: ${result.stderr}`)
  }
  return JSON.parse(result.stdout)[0]
}

async function inspectOwnedResources(identity, metadata) {
  const containerIds = await listProjectContainerIds(identity)
  const containers = []
  for (const id of containerIds) {
    const inspected = await docker(['inspect', id])
    const item = JSON.parse(inspected.stdout)[0]
    validateOwnership(metadata, identity, [item.Config?.Labels])
    containers.push(item)
  }

  const volumeName = `${identity.projectName}-pgdata`
  const networkName = `${identity.projectName}-app`
  const volume = await inspectJson('volume', volumeName)
  const network = await inspectJson('network', networkName)
  for (const resource of [volume, network]) {
    if (resource) validateOwnership(metadata, identity, [resource.Labels])
  }
  return { containers, volume, network }
}

function loadPortBindings(container) {
  const bindings = container?.HostConfig?.PortBindings || {}
  const extract = (port) => {
    const entries = bindings[`${port}/tcp`]
    if (!Array.isArray(entries) || entries.length !== 1 || entries[0].HostIp !== '127.0.0.1') return undefined
    const value = Number(entries[0].HostPort)
    return Number.isInteger(value) && value > 0 && value <= 65_535 ? value : undefined
  }
  return { api: extract(4000), web: extract(5173) }
}

function metadataFromResources(identity, resourceState) {
  const api = resourceState.containers.find((item) => item.Config?.Labels?.['com.docker.compose.service'] === 'api')
  const web = resourceState.containers.find((item) => item.Config?.Labels?.['com.docker.compose.service'] === 'web')
  const apiPort = loadPortBindings(api).api
  const webPort = loadPortBindings(web).web
  if ((api && !apiPort) || (web && !webPort)) {
    throw new Error('Existing Compose resources have invalid loopback port bindings; refusing to guess state')
  }
  return {
    version: 1,
    ...identity,
    ports: { api: apiPort, web: webPort },
    createdAt: new Date().toISOString(),
  }
}

async function saveMetadata(metadata, paths) {
  await mkdir(paths.stateDirectory, { recursive: true })
  const temporaryPath = `${paths.metadataFile}.${randomUUID()}.tmp`
  await writeFile(temporaryPath, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 })
  await rename(temporaryPath, paths.metadataFile)
}

async function loadMetadata(paths, identity) {
  try {
    const metadata = JSON.parse(await readFile(paths.metadataFile, 'utf8'))
    validateOwnership(metadata, identity)
    return metadata
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function buildState(identity, paths, resources, existingMetadata) {
  let metadata = existingMetadata
    ? { ...existingMetadata }
    : metadataFromResources(identity, resources)
  if (!metadata.ports.api) metadata.ports.api = await findAvailableLoopbackPort()
  if (!metadata.ports.web) metadata.ports.web = await findAvailableLoopbackPort()
  while (metadata.ports.api === metadata.ports.web) metadata.ports.web = await findAvailableLoopbackPort()
  metadata.updatedAt = new Date().toISOString()
  await mkdir(paths.uploadDirectory, { recursive: true })
  await saveMetadata(metadata, paths)
  await writeComposeEnvironment(paths.envFile, composeEnvironment(identity, paths, metadata))
  return metadata
}

async function replacePortBindings(metadata, identity, paths) {
  const usedPorts = new Set([metadata.ports.api, metadata.ports.web])
  let api
  let web
  do { api = await findAvailableLoopbackPort() } while (usedPorts.has(api))
  usedPorts.add(api)
  do { web = await findAvailableLoopbackPort() } while (usedPorts.has(web))
  const updated = { ...metadata, ports: { api, web }, updatedAt: new Date().toISOString() }
  await saveMetadata(updated, paths)
  await writeComposeEnvironment(paths.envFile, composeEnvironment(identity, paths, updated))
  return updated
}

function composeEnvironment(identity, paths, metadata) {
  return {
    BALCAO_COPY_HASH: identity.copyHash,
    BALCAO_PROJECT_NAME: identity.projectName,
    BALCAO_API_HOST_PORT: metadata.ports.api,
    BALCAO_WEB_HOST_PORT: metadata.ports.web,
    BALCAO_CORS_ORIGIN: `http://localhost:${metadata.ports.web}`,
    BALCAO_UPLOAD_DIR: paths.uploadDirectory,
    BALCAO_API_SOURCE: path.join(identity.realPath, 'api'),
    BALCAO_WEB_SOURCE: path.join(identity.realPath, 'web'),
  }
}

async function serviceContainerIds(identity, service, options = {}) {
  const result = await docker([
    'ps', '-aq',
    '--filter', `label=${COMPOSE_PROJECT_LABEL}=${identity.projectName}`,
    '--filter', `label=com.docker.compose.service=${service}`,
  ], options)
  return result.stdout.split(/\s+/).filter(Boolean)
}

async function assertSingleWorker(identity) {
  const workerIds = await serviceContainerIds(identity, 'worker')
  if (workerIds.length > 1) {
    throw new Error(`Expected one worker for this copy, found ${workerIds.length}; resources are preserved for inspection`)
  }
}

async function waitForHttp(url, description, deadline, signal) {
  let lastError
  while (Date.now() < deadline) {
    if (signal.aborted) throw signal.reason
    try {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(2_000)])
      const response = await fetch(url, { signal: requestSignal })
      if (response.ok) return
      lastError = new Error(`${description} returned HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await delay(1_000, undefined, { signal })
  }
  throw new Error(`${description} did not become ready: ${lastError?.message || 'timeout'}`)
}

async function waitForWorkerHealth(identity, deadline, signal) {
  let lastStatus = 'container absent'
  while (Date.now() < deadline) {
    if (signal.aborted) throw signal.reason
    const listOptions = { timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())), signal }
    const ids = await serviceContainerIds(identity, 'worker', listOptions)
    if (Date.now() >= deadline) break
    if (ids.length > 1) throw new Error(`Expected one worker for this copy, found ${ids.length}`)
    if (ids.length === 1) {
      const inspectOptions = { timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())), signal }
      const result = await docker(['inspect', '--format', '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}', ids[0]], inspectOptions)
      lastStatus = result.stdout
      if (lastStatus === 'healthy') return
      if (lastStatus === 'unhealthy') throw new Error('Worker healthcheck is unhealthy')
    }
    await delay(1_000, undefined, { signal })
  }
  throw new Error(`Worker readiness did not become healthy: ${lastStatus}`)
}

async function removeNewResources(identity, baselineIds, baselineServices, baselineNetworkId) {
  const baseline = new Set(baselineIds)
  const currentIds = await listProjectContainerIds(identity)
  for (const id of currentIds.filter((candidate) => !baseline.has(candidate))) {
    const result = await docker(['inspect', id], { allowFailure: true })
    if (result.code !== 0) continue
    const item = JSON.parse(result.stdout)[0]
    validateOwnership(null, identity, [item.Config?.Labels])
    const serviceName = item.Config?.Labels?.['com.docker.compose.service']
    if (shouldPreserveContainerForBaselineService(serviceName, baselineServices)) {
      console.error(`Preservando container ${id} do serviço ${serviceName}: ele existia no baseline; inspecione manualmente antes de removê-lo.`)
      continue
    }
    for (const command of buildContainerCleanupCommands(id, Boolean(item.State?.Running))) {
      await docker(command, { allowFailure: true })
    }
  }
  const networkName = `${identity.projectName}-app`
  const network = await inspectJson('network', networkName)
  if (network && network.Id !== baselineNetworkId) {
    validateOwnership(null, identity, [network.Labels])
    await docker(['network', 'rm', networkName], { allowFailure: true })
  }
}

async function printComposeLogs(identity, paths) {
  await compose(identity, paths, ['logs', '--no-color', '--tail', '80'], { allowFailure: true }).catch(() => {})
}

export async function startWorkspace(rootPath) {
  const identity = await resolveCopyIdentity(rootPath)
  const stateDirectory = getStateDirectory(identity)
  const paths = {
    stateDirectory,
    lockFile: path.join(stateDirectory, 'lifecycle.lock'),
    metadataFile: path.join(stateDirectory, 'state.json'),
    envFile: path.join(stateDirectory, 'compose.env'),
    uploadDirectory: path.join(stateDirectory, 'uploads'),
    composeFile: path.join(identity.realPath, 'docker-compose.yml'),
  }

  return runWithLifecycleLock(paths.lockFile, async () => {
    await docker(['compose', 'version'])
    const existingMetadata = await loadMetadata(paths, identity)
    const before = await inspectOwnedResources(identity, existingMetadata)
    await assertSingleWorker(identity)
    await prepareGateDependencies(identity.realPath)
    await ensureHooksInstalled(identity.realPath)
    let metadata = await buildState(identity, paths, before, existingMetadata)
    const baselineIds = before.containers.map((item) => item.Id)
    const baselineServices = new Set(before.containers.map((item) => item.Config?.Labels?.['com.docker.compose.service']))
    const baselineNetworkId = before.network?.Id

    try {
      let started = false
      for (let attempt = 0; attempt < 3 && !started; attempt += 1) {
        try {
          await compose(identity, paths, ['up', '--detach', '--build'], { tee: true })
          started = true
        } catch (error) {
          if (!isPortBindingConflict(error) || attempt === 2) throw error
          metadata = await replacePortBindings(metadata, identity, paths)
        }
      }
      const deadline = Date.now() + READINESS_TIMEOUT_MS
      const readinessAbort = new AbortController()
      try {
        await Promise.all([
          waitForHttp(`http://127.0.0.1:${metadata.ports.api}/api/health`, 'API', deadline, readinessAbort.signal),
          waitForHttp(`http://127.0.0.1:${metadata.ports.web}/`, 'Vite', deadline, readinessAbort.signal),
          waitForWorkerHealth(identity, deadline, readinessAbort.signal),
        ])
      } catch (error) {
        readinessAbort.abort(error)
        throw error
      }
      console.log(`Balcão pronto: http://localhost:${metadata.ports.web}`)
      console.log(`API: http://localhost:${metadata.ports.api}`)
      console.log(
        `Banco desta cópia: PostgreSQL db:5432/balcao (interno ao projeto ${identity.projectName}; `
        + `rede ${identity.projectName}-app; volume ${identity.projectName}-pgdata; sem porta no host)`,
      )
      console.log(`Anexos desta cópia: ${paths.uploadDirectory}`)
      return { identity, metadata, paths }
    } catch (error) {
      await printComposeLogs(identity, paths)
      try {
        await removeNewResources(identity, baselineIds, baselineServices, baselineNetworkId)
      } catch (cleanupError) {
        console.error(`Falha parcial: cleanup interrompido por validação de ownership: ${cleanupError.message}`)
      }
      throw error
    }
  }, identity)
}

export async function stopWorkspace(rootPath) {
  const identity = await resolveCopyIdentity(rootPath)
  const stateDirectory = getStateDirectory(identity)
  const paths = {
    stateDirectory,
    lockFile: path.join(stateDirectory, 'lifecycle.lock'),
    metadataFile: path.join(stateDirectory, 'state.json'),
    envFile: path.join(stateDirectory, 'compose.env'),
    uploadDirectory: path.join(stateDirectory, 'uploads'),
    composeFile: path.join(identity.realPath, 'docker-compose.yml'),
  }

  return runWithLifecycleLock(paths.lockFile, async () => {
    await docker(['compose', 'version'])
    let runtimeMetadata = await loadMetadata(paths, identity)
    const resources = await inspectOwnedResources(identity, runtimeMetadata)
    if (resources.containers.length === 0 && !resources.network) {
      console.log('Esta cópia já está parada; volume/anexos, se existentes, foram preservados.')
      return
    }
    if (!runtimeMetadata) {
      runtimeMetadata = metadataFromResources(identity, resources)
      if (!runtimeMetadata.ports.api) runtimeMetadata.ports.api = await findAvailableLoopbackPort()
      if (!runtimeMetadata.ports.web) runtimeMetadata.ports.web = await findAvailableLoopbackPort()
      while (runtimeMetadata.ports.api === runtimeMetadata.ports.web) runtimeMetadata.ports.web = await findAvailableLoopbackPort()
      await saveMetadata(runtimeMetadata, paths)
    }
    await mkdir(paths.uploadDirectory, { recursive: true })
    await writeComposeEnvironment(paths.envFile, composeEnvironment(identity, paths, runtimeMetadata))
    await compose(identity, paths, ['down', '--timeout', String(SHUTDOWN_TIMEOUT_SECONDS)], { inherit: true })
    await saveMetadata({ ...runtimeMetadata, stoppedAt: new Date().toISOString() }, paths)
    console.log(`Cópia ${identity.projectName} encerrada; Postgres e anexos preservados.`)
  }, identity)
}