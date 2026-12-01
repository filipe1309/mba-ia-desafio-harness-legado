import { HealthRepository } from '../repositories/health-repository'

export class HealthService {
  constructor(private readonly health: HealthRepository) {}

  async getStatus() {
    try {
      await this.health.checkDatabase()
      return { status: 'ok' as const, db: 'ok' as const }
    } catch {
      return {
        status: 'unavailable' as const,
        error: 'db_unavailable' as const,
        message: 'Banco de dados não responde',
      }
    }
  }
}