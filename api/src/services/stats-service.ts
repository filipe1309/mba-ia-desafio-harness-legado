import { StatsRepository } from '../repositories/stats-repository'

export class StatsService {
  constructor(private readonly stats: StatsRepository) {}

  getTicketStats() {
    return this.stats.getTicketStats()
  }
}