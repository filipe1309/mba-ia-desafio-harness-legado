import { PrismaClient } from '@prisma/client'
import { ApiConfig } from '../config/env'

export function createPrismaClient(config: Pick<ApiConfig, 'DATABASE_URL' | 'NODE_ENV'>) {
  return new PrismaClient({
    datasources: { db: { url: config.DATABASE_URL } },
    log: config.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  })
}
