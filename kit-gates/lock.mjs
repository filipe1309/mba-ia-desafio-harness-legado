import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

async function lockPath(repositoryRoot) {
  const canonicalRoot = await realpath(repositoryRoot)
  const key = createHash('sha256').update(canonicalRoot).digest('hex')
  return path.join(os.tmpdir(), `balcao-kit-${key}.lock`)
}

export async function acquireKitLock(repositoryRoot) {
  const directory = await lockPath(repositoryRoot)
  try {
    await mkdir(directory)
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error(`Another kit execution holds ${directory}; inspect and remove a stale lock manually if no run is active.`)
    }
    throw error
  }

  const token = randomUUID()
  try {
    await writeFile(path.join(directory, 'owner.json'), JSON.stringify({ token, pid: process.pid }), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return { directory, token }
}

export async function releaseKitLock(directory, token) {
  const ownerPath = path.join(directory, 'owner.json')
  let owner
  try {
    owner = JSON.parse(await readFile(ownerPath, 'utf8'))
  } catch (error) {
    throw new Error(`Cannot verify kit lock ownership at ${directory}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof token !== 'string' || owner.token !== token) {
    throw new Error(`Refusing to release a kit lock not owned by this execution: ${directory}`)
  }
  await rm(ownerPath)
  await rmdir(directory)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [, , command, ...args] = process.argv
  try {
    if (command === 'acquire' && args.length === 1) {
      const lock = await acquireKitLock(args[0])
      process.stdout.write(`${lock.directory}\n${lock.token}\n`)
    } else if (command === 'release' && args.length === 2) {
      await releaseKitLock(args[0], args[1])
    } else {
      throw new Error('Usage: lock.mjs acquire <repo> | release <lock-directory> <token>')
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}