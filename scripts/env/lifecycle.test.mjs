import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  buildComposeArgs,
  buildContainerCleanupCommands,
  getStateDirectory,
  prepareGateDependencies,
  resolveCopyIdentity,
  runCommand,
  runWithLifecycleLock,
  shouldPreserveContainerForBaselineService,
  validateOwnership,
  writeComposeEnvironment,
} from './lifecycle.mjs'

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'balcao-env-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('gate preparation installs all local dependencies before generating Prisma', async (t) => {
  const root = path.join(await temporaryDirectory(t), 'copy with spaces')
  const calls = []

  await prepareGateDependencies(root, async (command, args, options) => {
    calls.push({ command, args, options })
  })

  assert.deepEqual(calls, [
    { command: 'npm', args: ['ci', '--include=dev'], options: { cwd: root, tee: true } },
    { command: 'npm', args: ['ci', '--include=dev'], options: { cwd: path.join(root, 'api'), tee: true } },
    { command: 'npm', args: ['ci', '--include=dev'], options: { cwd: path.join(root, 'web'), tee: true } },
    {
      command: process.execPath,
      args: [
        path.join(root, 'api', 'node_modules', 'prisma', 'build', 'index.js'),
        'generate',
        '--schema',
        path.join(root, 'api', 'prisma', 'schema.prisma'),
      ],
      options: { cwd: path.join(root, 'api'), tee: true },
    },
  ])
})

for (const [failureIndex, stage] of [
  [0, 'raiz'],
  [1, 'api'],
  [2, 'web'],
  [3, 'Prisma Client'],
]) {
  test(`gate preparation stops and reports failure at ${stage}`, async (t) => {
    const root = await temporaryDirectory(t)
    const failure = new Error('simulated command failure')
    let calls = 0

    await assert.rejects(
      prepareGateDependencies(root, async () => {
        const index = calls++
        if (index === failureIndex) throw failure
      }),
      (error) => {
        assert.ok(error.message.includes(stage), error.message)
        assert.equal(error.cause, failure)
        return true
      },
    )
    assert.equal(calls, failureIndex + 1)
  })
}

test('copy identity hashes the absolute real path, not its alias or basename', async (t) => {
  const directory = await temporaryDirectory(t)
  const actualCopy = path.join(directory, 'repo')
  const alias = path.join(directory, 'repo-alias')
  const secondRoot = path.join(directory, 'second-root')
  const otherCopy = path.join(secondRoot, 'repo')
  await mkdir(actualCopy)
  await mkdir(otherCopy, { recursive: true })
  await symlink(actualCopy, alias)

  const identity = await resolveCopyIdentity(alias)
  const expectedPath = await import('node:fs/promises').then(({ realpath }) => realpath(actualCopy))
  const expectedHash = createHash('sha256').update(expectedPath).digest('hex').slice(0, 20)

  assert.equal(identity.realPath, expectedPath)
  assert.equal(identity.copyHash, expectedHash)
  assert.equal(identity.projectName, `balcao-${expectedHash}`)
  assert.notEqual((await resolveCopyIdentity(otherCopy)).copyHash, identity.copyHash)
})

test('ownership validation rejects metadata or Docker labels from another copy', () => {
  const identity = {
    realPath: '/work/copy-a',
    copyHash: 'a'.repeat(20),
    projectName: `balcao-${'a'.repeat(20)}`,
  }
  const metadata = { version: 1, ...identity, ports: { api: 41234, web: 41235 } }
  const labels = {
    'com.docker.compose.project': identity.projectName,
    'com.balcao.harness.copy-hash': identity.copyHash,
    'com.balcao.harness.project': identity.projectName,
  }

  assert.equal(validateOwnership(metadata, identity, [labels]), true)
  assert.throws(() => validateOwnership({ ...metadata, realPath: '/work/copy-b' }, identity, [labels]), /metadata/i)
  assert.throws(() => validateOwnership(metadata, identity, [{ ...labels, 'com.balcao.harness.copy-hash': 'b'.repeat(20) }]), /ownership/i)
  assert.throws(() => validateOwnership(metadata, identity, [{ ...labels, 'com.balcao.harness.copy-hash': undefined }]), /ownership/i)
})

test('lifecycle lock rejects concurrent work and is released after completion', async (t) => {
  const directory = await temporaryDirectory(t)
  const lockPath = path.join(directory, 'lifecycle.lock')
  const identity = { realPath: directory, copyHash: 'd'.repeat(20), projectName: `balcao-${'d'.repeat(20)}` }
  let releaseFirst
  const first = runWithLifecycleLock(lockPath, () => new Promise((resolve) => { releaseFirst = resolve }), identity)

  while (!releaseFirst) await new Promise((resolve) => setImmediate(resolve))
  const lockMetadata = JSON.parse(await readFile(lockPath, 'utf8'))
  assert.equal(lockMetadata.realPath, identity.realPath)
  assert.equal(lockMetadata.copyHash, identity.copyHash)
  assert.equal(lockMetadata.projectName, identity.projectName)
  await assert.rejects(runWithLifecycleLock(lockPath, async () => {}, identity), /already in progress/i)
  releaseFirst()
  await first
  await assert.doesNotReject(runWithLifecycleLock(lockPath, async () => 'released', identity))
})

test('lifecycle lock is removed when its operation fails', async (t) => {
  const directory = await temporaryDirectory(t)
  const lockPath = path.join(directory, 'lifecycle.lock')
  const identity = { realPath: directory, copyHash: 'e'.repeat(20), projectName: `balcao-${'e'.repeat(20)}` }

  await assert.rejects(runWithLifecycleLock(lockPath, async () => { throw new Error('expected failure') }, identity), /expected failure/)
  await assert.doesNotReject(runWithLifecycleLock(lockPath, async () => 'recovered', identity))
})

test('stale lock recovery refuses a race-prone automatic takeover', async (t) => {
  const directory = await temporaryDirectory(t)
  const lockPath = path.join(directory, 'lifecycle.lock')
  const identity = { realPath: directory, copyHash: 'b'.repeat(20), projectName: `balcao-${'b'.repeat(20)}` }
  await writeFile(lockPath, JSON.stringify({
    version: 1,
    ...identity,
    token: 'stale-token',
    pid: 2_147_483_647,
    host: (await import('node:os')).hostname(),
    createdAt: new Date().toISOString(),
  }))

  await assert.rejects(runWithLifecycleLock(lockPath, async () => {}, identity), /stale lifecycle lock.*manually/i)
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).token, 'stale-token')
})

test('container cleanup sends a graceful stop before removing a new container', () => {
  assert.deepEqual(buildContainerCleanupCommands('container-id', true), [
    ['stop', '--time', '15', 'container-id'],
    ['rm', 'container-id'],
  ])
  assert.deepEqual(buildContainerCleanupCommands('stopped-id', false), [['rm', 'stopped-id']])
})

test('container cleanup fails closed when the service existed in the baseline', () => {
  const baselineServices = new Set(['api', 'db'])

  assert.equal(shouldPreserveContainerForBaselineService('api', baselineServices), true)
  assert.equal(shouldPreserveContainerForBaselineService('worker', baselineServices), false)
})

test('Compose config keeps services, ports, uploads, proxy and persistent storage isolated', async () => {
  const compose = await readFile(new URL('../../docker-compose.yml', import.meta.url), 'utf8')
  const apiDockerfile = await readFile(new URL('./Dockerfile.api', import.meta.url), 'utf8')
  const webDockerfile = await readFile(new URL('./Dockerfile.web', import.meta.url), 'utf8')
  const dockerignore = await readFile(new URL('../../.dockerignore', import.meta.url), 'utf8')

  for (const service of ['db', 'init', 'api', 'worker', 'web']) {
    assert.match(compose, new RegExp(`^  ${service}:`, 'm'))
  }
  assert.doesNotMatch(compose, /^\s*container_name:/m)
  assert.doesNotMatch(compose, /5432:5432/)
  assert.match(compose, /127\.0\.0\.1:\$\{BALCAO_API_HOST_PORT\}:4000/)
  assert.match(compose, /127\.0\.0\.1:\$\{BALCAO_WEB_HOST_PORT\}:5173/)
  assert.match(compose, /API_PROXY_TARGET: http:\/\/api:4000/)
  assert.match(compose, /source: \$\{BALCAO_UPLOAD_DIR\}/)
  assert.match(compose, /name: \$\{BALCAO_PROJECT_NAME\}-pgdata/)
  assert.match(compose, /name: \$\{BALCAO_PROJECT_NAME\}-app/)
  assert.doesNotMatch(compose, /node_modules/)
  assert.match(apiDockerfile, /COPY api\/package\.json api\/package-lock\.json/)
  assert.match(apiDockerfile, /RUN npm ci/)
  assert.match(webDockerfile, /COPY web\/package\.json web\/package-lock\.json/)
  assert.match(webDockerfile, /RUN npm ci/)
  assert.match(dockerignore, /\*\*\/node_modules/)
})

test('Compose arguments pin all commands to the hash project and owned files', () => {
  const identity = {
    realPath: '/workspace/balcao',
    copyHash: 'c'.repeat(20),
    projectName: `balcao-${'c'.repeat(20)}`,
  }
  const args = buildComposeArgs(identity, '/cache/balcao/state.env', '/workspace/balcao/docker-compose.yml', ['up', '-d'])

  assert.deepEqual(args, [
    'compose',
    '--project-name', identity.projectName,
    '--file', '/workspace/balcao/docker-compose.yml',
    '--env-file', '/cache/balcao/state.env',
    'up',
    '-d',
  ])

  const downArgs = buildComposeArgs(identity, '/cache/balcao/state.env', '/workspace/balcao/docker-compose.yml', ['down', '--timeout', '15'])
  assert.ok(downArgs.includes('--timeout'))
  assert.ok(!downArgs.includes('-v'))
})

test('custom harness state directory is normalized to an absolute path', () => {
  const identity = { realPath: '/workspace/balcao', copyHash: 'f'.repeat(20), projectName: `balcao-${'f'.repeat(20)}` }
  const stateDirectory = getStateDirectory(identity, { BALCAO_HARNESS_HOME: 'relative/state' })
  assert.equal(path.isAbsolute(stateDirectory), true)
  assert.equal(stateDirectory, path.resolve('relative/state', identity.copyHash))
})

test('Compose environment escaping prevents dollar interpolation in values', async (t) => {
  const directory = await temporaryDirectory(t)
  const envFile = path.join(directory, 'compose.env')

  await writeComposeEnvironment(envFile, { BALCAO_UPLOAD_DIR: '/Users/test/$FILES/uploads' })

  assert.equal(await readFile(envFile, 'utf8'), 'BALCAO_UPLOAD_DIR="/Users/test/$$FILES/uploads"\n')
})

test('streamed commands retain stderr in errors for retry classification', async () => {
  await assert.rejects(
    runCommand(process.execPath, ['-e', "process.stderr.write(['address', 'already', 'in', 'use'].join(' ')); process.exit(1)"], {
      inherit: true,
      tee: true,
    }),
    /address already in use/,
  )
})
