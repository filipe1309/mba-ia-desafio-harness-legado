import { describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { createPrismaSeedStore } from './prisma-seed-store'

describe('createPrismaSeedStore', () => {
  it('acquires a transaction advisory lock using a Prisma-decodable result', async () => {
    const queryRaw = vi.fn(async (query: TemplateStringsArray) => {
      if (!query.join('').includes('IS NULL')) {
        throw new Error("Failed to deserialize column of type 'void'")
      }
      return [{ locked: true }]
    })
    const transaction = vi.fn(async (work: (client: unknown) => Promise<unknown>) => work({ $queryRaw: queryRaw }))
    const prisma = { $transaction: transaction } as unknown as PrismaClient
    const store = createPrismaSeedStore(prisma)
    const work = vi.fn(async () => 'seeded')

    await expect(store.transaction(work)).resolves.toBe('seeded')

    expect(queryRaw).toHaveBeenCalledOnce()
    expect(queryRaw.mock.calls[0][0].join('')).toContain('pg_advisory_xact_lock')
    expect(queryRaw.mock.calls[0][0].join('')).toContain('IS NULL')
    expect(work).toHaveBeenCalledOnce()
  })
})
