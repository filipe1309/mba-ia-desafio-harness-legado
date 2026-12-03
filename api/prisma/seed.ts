import { PrismaClient } from '@prisma/client'
import { createPrismaSeedStore } from '../src/repositories/prisma-seed-store'
import { runSeed } from '../src/seed/run-seed'

const prisma = new PrismaClient()

async function main() {
  try {
    await runSeed(createPrismaSeedStore(prisma))
    console.log('seed ok: admin@balcao.dev, agente@balcao.dev, cliente@balcao.dev')
  } finally {
    await prisma.$disconnect()
  }
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
