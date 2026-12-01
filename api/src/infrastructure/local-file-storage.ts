import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { FileData } from '../domain/file-data'
import { FileStorage } from '../domain/file-storage'

export class LocalFileStorage implements FileStorage {
  constructor(private readonly directory: string) {}

  async save(file: FileData) {
    await mkdir(this.directory, { recursive: true })
    const extension = path.extname(path.basename(file.originalName))
    const storedName = `${randomUUID()}${extension}`
    const filePath = path.join(this.directory, storedName)
    await writeFile(filePath, file.buffer)
    return { storedName, filePath }
  }

  async get(storedName: string) {
    if (path.basename(storedName) !== storedName) throw new Error('Nome de arquivo inválido')
    return { filePath: path.join(this.directory, storedName) }
  }
}