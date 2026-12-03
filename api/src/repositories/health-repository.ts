import { PrismaClient } from '@prisma/client'

export interface HealthRepository {
  checkDatabase(): Promise<void>
}

export class PrismaHealthRepository implements HealthRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async checkDatabase() {
    await this.prisma.$queryRaw`SELECT 1`
  }
}