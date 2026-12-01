import { FileData } from './file-data'

export interface FileStorage {
  save(file: FileData): Promise<{ storedName: string; filePath: string }>
  get(storedName: string): Promise<{ filePath: string }>
}