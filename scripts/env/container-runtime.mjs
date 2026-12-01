import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'

const environmentKeys = [
  'DATABASE_URL',
  'NODE_ENV',
  'AI_MODE',
  'OPENAI_API_KEY',
  'PORT',
  'JWT_SECRET',
  'UPLOAD_DIR',
  'CORS_ORIGIN',
  'TRIAGE_INTERVAL_MS',
  'WORKER_HEALTH_PORT',
]

function dotenvQuote(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`
}

async function writeRuntimeEnv() {
  const entries = environmentKeys
    .filter((key) => process.env[key] !== undefined)
    .map((key) => `${key}=${dotenvQuote(process.env[key])}`)
  await writeFile('/app/.env', `${entries.join('\n')}\n`, { mode: 0o600 })
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    let stopping = false
    const handlers = new Map()
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const handler = () => {
        stopping = true
        child.kill(signal)
      }
      handlers.set(signal, handler)
      process.once(signal, handler)
    }
    child.once('error', reject)
    child.once('close', (code, signal) => {
      for (const [handledSignal, handler] of handlers) process.removeListener(handledSignal, handler)
      if (signal && !stopping) reject(new Error(`Child process ended with ${signal}`))
      else if (code !== 0 && code !== null) reject(new Error(`${command} exited with ${code}`))
      else process.exitCode = stopping ? 0 : (code ?? (signal ? 1 : 0))
      resolve()
    })
  })
}

const mode = process.argv[2]
try {
  await writeRuntimeEnv()
  if (mode === 'init') {
    await run('npm', ['exec', '--', 'prisma', 'migrate', 'deploy'])
    await run('npm', ['run', 'seed'])
  } else if (mode === 'api') {
    await run('npm', ['run', 'start'])
  } else if (mode === 'worker') {
    await run('npm', ['run', 'worker'])
  } else {
    throw new Error(`Unknown container runtime mode: ${mode}`)
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
}