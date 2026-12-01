import { spawnSync } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const HOOKS_PATH = '.githooks'
const PRE_COMMIT = path.join(HOOKS_PATH, 'pre-commit')

function runGit(rootDir, args) {
  const result = spawnSync('git', ['-C', rootDir, ...args], { encoding: 'utf8' })
  if (result.error) throw new Error(`Could not run git ${args.join(' ')}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`)
  }
  return result.stdout.trim()
}

function readGitConfigValues(rootDir, key) {
  const result = spawnSync('git', ['-C', rootDir, 'config', '--get-all', key], { encoding: 'utf8' })
  if (result.error) throw new Error(`Could not read git config ${key}: ${result.error.message}`)
  if (result.status === 1) return []
  if (result.status !== 0) {
    throw new Error(`Could not read git config ${key}: ${(result.stderr || result.stdout).trim()}`)
  }
  return result.stdout.trim().split(/\r?\n/).filter(Boolean)
}

export async function ensureHooksInstalled(rootPath) {
  const rootDir = await realpath(rootPath)
  const repositoryRoot = await realpath(runGit(rootDir, ['rev-parse', '--show-toplevel']))
  if (repositoryRoot !== rootDir) {
    throw new Error(`Run hook installation from the repository root: ${repositoryRoot}`)
  }

  const hookFile = path.join(rootDir, PRE_COMMIT)
  let hookInfo
  try {
    hookInfo = await stat(hookFile)
  } catch (error) {
    throw new Error(`Versioned pre-commit hook is missing: ${hookFile}`, { cause: error })
  }
  if (!hookInfo.isFile() || (hookInfo.mode & 0o111) === 0) {
    throw new Error(`Versioned pre-commit hook must be an executable file: ${hookFile}`)
  }

  const configuredValues = readGitConfigValues(rootDir, 'core.hooksPath')
  if (configuredValues.some((value) => value !== HOOKS_PATH) || configuredValues.length > 1) {
    throw new Error(
      `Existing core.hooksPath conflicts with ${HOOKS_PATH}: ${configuredValues.join(', ')}. `
      + 'Resolve this configuration manually; it was not changed.',
    )
  }
  if (configuredValues.length === 0) {
    runGit(rootDir, ['config', '--local', 'core.hooksPath', HOOKS_PATH])
    console.log(`Git pre-commit hook enabled via relative ${HOOKS_PATH}.`)
  }
}
