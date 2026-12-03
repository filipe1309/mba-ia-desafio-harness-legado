import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startWorkspace } from './lifecycle.mjs'

const scriptPath = fileURLToPath(import.meta.url)
const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url))

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  void startWorkspace(workspaceRoot).catch((error) => {
    console.error(`Falha ao subir Balcão: ${error.message}`)
    process.exitCode = 1
  })
}