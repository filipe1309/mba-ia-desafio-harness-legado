import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stopWorkspace } from './lifecycle.mjs'

const scriptPath = fileURLToPath(import.meta.url)
const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url))

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  void stopWorkspace(workspaceRoot).catch((error) => {
    console.error(`Falha ao encerrar Balcão: ${error.message}`)
    process.exitCode = 1
  })
}