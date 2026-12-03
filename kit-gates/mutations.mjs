import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { chmod, lstat, link, mkdir, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function containedPath(root, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath)) {
    throw new TypeError('Mutation target must be a non-empty relative path inside repository')
  }
  const absoluteRoot = path.resolve(root)
  const absolute = path.resolve(absoluteRoot, relativePath)
  const relative = path.relative(absoluteRoot, absolute)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Mutation target must stay inside repository')
  }
  const canonicalRoot = await realpath(absoluteRoot)
  let current = canonicalRoot
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error(`Mutation target must not traverse symlinks: ${relativePath}`)
      }
    } catch (error) {
      if (error?.code === 'ENOENT') break
      throw error
    }
  }
  return path.join(canonicalRoot, relative)
}

export async function validateTargetPath(repositoryRoot, relativePath) {
  return containedPath(repositoryRoot, relativePath)
}

async function atomicWrite(filePath, contents, mode) {
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { mode })
    await chmod(temporary, mode)
    await rename(temporary, filePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

async function createRecord(recordRoot, metadata, original) {
  const recordDirectory = path.join(recordRoot, randomUUID())
  await mkdir(recordDirectory, { recursive: true })
  if (original) await writeFile(path.join(recordDirectory, 'original.bin'), original, { mode: 0o600 })
  await writeFile(path.join(recordDirectory, 'metadata.json'), JSON.stringify(metadata), { mode: 0o600 })
  return recordDirectory
}

async function restoreRecordedFiles(recordRoot, changedMessage, restoreOriginal, resolveTarget = async (metadata) => metadata.target) {
  let entries
  try {
    entries = await readdir(recordRoot, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  const errors = []
  for (const entry of entries.filter((item) => item.isDirectory()).sort((left, right) => left.name.localeCompare(right.name))) {
    const recordDirectory = path.join(recordRoot, entry.name)
    try {
      const metadata = JSON.parse(await readFile(path.join(recordDirectory, 'metadata.json'), 'utf8'))
      const target = await resolveTarget(metadata)
      const current = await readFile(target)
      if (hash(current) !== metadata.expectedHash) {
        throw new Error(`Refusing cleanup of ${target}: it changed after ${changedMessage}`)
      }
      await restoreOriginal(metadata, recordDirectory, target)
      await rm(recordDirectory, { recursive: true })
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (errors.length > 0) throw new Error(errors.join('; '))
}

export async function plantFile(sourcePath, targetPath, recordRoot, repositoryRoot) {
  if (!repositoryRoot) throw new TypeError('Planting a fixture requires its repository root')
  const relativePath = path.relative(path.resolve(repositoryRoot), path.resolve(targetPath))
  const target = await containedPath(repositoryRoot, relativePath)
  const source = await readFile(sourcePath)
  const sourceInfo = await stat(sourcePath)
  const temporary = `${target}.${randomUUID()}.tmp`
  const recordDirectory = await createRecord(recordRoot, {
    repositoryRoot: await realpath(repositoryRoot),
    relativePath,
    target,
    expectedHash: hash(source),
  })
  try {
    await writeFile(temporary, source, { flag: 'wx', mode: sourceInfo.mode & 0o777 })
    await chmod(temporary, sourceInfo.mode & 0o777)
    await link(temporary, target)
    await unlink(temporary)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    await rm(recordDirectory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export async function restorePlantedFiles(recordRoot) {
  await restoreRecordedFiles(
    recordRoot,
    'the kit fixture',
    async (_metadata, _recordDirectory, target) => rm(target),
    async (metadata) => {
      const target = await containedPath(metadata.repositoryRoot, metadata.relativePath)
      if (target !== metadata.target) throw new Error(`Refusing cleanup of unexpected target: ${metadata.relativePath}`)
      return target
    },
  )
}

export async function setManifestDependency(repositoryRoot, relativeManifest, dependency, version, backupRoot) {
  const root = path.resolve(repositoryRoot)
  const target = await containedPath(root, relativeManifest)
  const fileInfo = await stat(target)
  if (!fileInfo.isFile()) throw new Error(`Manifest is not a regular file: ${relativeManifest}`)
  const original = await readFile(target)
  const originalHash = hash(original)
  const mode = fileInfo.mode & 0o777
  const recordDirectory = await createRecord(backupRoot, {
    repositoryRoot: await realpath(root),
    relativePath: relativeManifest,
    target,
    originalHash,
    expectedHash: '',
    originalMode: mode,
  }, original)
  const stagingDirectory = path.join(recordDirectory, 'staging')
  try {
    await mkdir(stagingDirectory)
    await writeFile(path.join(stagingDirectory, 'package.json'), original, { mode })
    const npm = spawnSync('npm', ['pkg', 'set', `dependencies.${dependency}=${version}`], {
      cwd: stagingDirectory,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      stdio: 'ignore',
    })
    if (npm.error) throw npm.error
    if (npm.status !== 0) throw new Error(`npm pkg set failed for ${relativeManifest}`)
    const changed = await readFile(path.join(stagingDirectory, 'package.json'))
    const metadataPath = path.join(recordDirectory, 'metadata.json')
    await writeFile(metadataPath, JSON.stringify({
      repositoryRoot: await realpath(root),
      relativePath: relativeManifest,
      target,
      originalHash,
      expectedHash: hash(changed),
      originalMode: mode,
    }), { mode: 0o600 })

    if (hash(await readFile(target)) !== originalHash) {
      throw new Error(`Refusing to update ${target}: it changed while preparing the kit manifest update`)
    }
    await atomicWrite(target, changed, mode)
  } catch (error) {
    const current = await readFile(target).catch(() => null)
    if (current && hash(current) === originalHash) {
      await rm(recordDirectory, { recursive: true, force: true }).catch(() => {})
    }
    throw error
  }
}

export async function restoreManifests(backupRoot) {
  await restoreRecordedFiles(
    backupRoot,
    'the kit manifest update',
    async (metadata, recordDirectory, target) => {
      const original = await readFile(path.join(recordDirectory, 'original.bin'))
      await atomicWrite(target, original, metadata.originalMode)
    },
    async (metadata) => containedPath(metadata.repositoryRoot, metadata.relativePath),
  )
}

export async function applyMutation(repositoryRoot, mutationFile, backupRoot) {
  const root = path.resolve(repositoryRoot)
  const mutation = JSON.parse(await readFile(mutationFile, 'utf8'))
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation)
    || typeof mutation.file !== 'string'
    || typeof mutation.replace !== 'string' || mutation.replace.length === 0
    || typeof mutation.with !== 'string') {
    throw new TypeError('Mutation fixture must contain file, non-empty replace, and with strings')
  }

  const target = await containedPath(root, mutation.file)
  const fileInfo = await stat(target)
  if (!fileInfo.isFile()) throw new Error(`Mutation target is not a regular file: ${mutation.file}`)
  if ((fileInfo.mode & 0o222) === 0) throw new Error(`Mutation target is read-only: ${mutation.file}`)
  const original = await readFile(target)
  const originalText = original.toString('utf8')
  const first = originalText.indexOf(mutation.replace)
  if (first < 0 || originalText.indexOf(mutation.replace, first + mutation.replace.length) >= 0) {
    throw new Error('Mutation target must contain exactly one occurrence of replace text')
  }

  const changedText = `${originalText.slice(0, first)}${mutation.with}${originalText.slice(first + mutation.replace.length)}`
  const backupDirectory = path.join(backupRoot, randomUUID())
  await mkdir(backupDirectory, { recursive: true })
  await writeFile(path.join(backupDirectory, 'original.bin'), original, { mode: 0o600 })
  await writeFile(path.join(backupDirectory, 'metadata.json'), JSON.stringify({
    repositoryRoot: await realpath(root),
    file: mutation.file,
    relativePath: mutation.file,
    originalMode: fileInfo.mode & 0o777,
    mutatedHash: hash(Buffer.from(changedText)),
  }), { mode: 0o600 })

  try {
    await atomicWrite(target, changedText, fileInfo.mode & 0o777)
  } catch (error) {
    await rm(backupDirectory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return backupDirectory
}

export async function restoreMutations(backupRoot) {
  let entries
  try {
    entries = await readdir(backupRoot, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  const errors = []
  for (const entry of entries.filter((item) => item.isDirectory()).sort((left, right) => left.name.localeCompare(right.name))) {
    const backupDirectory = path.join(backupRoot, entry.name)
    try {
      const metadata = JSON.parse(await readFile(path.join(backupDirectory, 'metadata.json'), 'utf8'))
      const target = await containedPath(metadata.repositoryRoot, metadata.relativePath ?? metadata.file)
      const current = await readFile(target)
      if (hash(current) !== metadata.mutatedHash) {
        throw new Error(`Refusing to overwrite ${metadata.file}: it changed after the kit mutation`)
      }
      const original = await readFile(path.join(backupDirectory, 'original.bin'))
      await atomicWrite(target, original, metadata.originalMode)
      await rm(backupDirectory, { recursive: true })
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (errors.length > 0) throw new Error(errors.join('; '))
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [, , command, ...args] = process.argv
  try {
    if (command === 'apply' && args.length === 3) {
      process.stdout.write(`${await applyMutation(args[0], args[1], args[2])}\n`)
    } else if (command === 'restore-all' && args.length === 1) {
      await restoreMutations(args[0])
    } else if (command === 'plant-file' && args.length === 4) {
      await plantFile(args[0], args[1], args[2], args[3])
    } else if (command === 'validate-target' && args.length === 2) {
      await validateTargetPath(args[0], args[1])
    } else if (command === 'restore-planted' && args.length === 1) {
      await restorePlantedFiles(args[0])
    } else if (command === 'set-manifest-dependency' && args.length === 5) {
      await setManifestDependency(args[0], args[1], args[2], args[3], args[4])
    } else if (command === 'restore-manifests' && args.length === 1) {
      await restoreManifests(args[0])
    } else {
      throw new Error('Usage: mutations.mjs apply <repo> <mutation.json> <backup-root> | restore-all <backup-root> | plant-file <source> <target> <record-root> <repo> | validate-target <repo> <relative-path> | restore-planted <record-root> | set-manifest-dependency <repo> <manifest> <dependency> <version> <backup-root> | restore-manifests <backup-root>')
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}