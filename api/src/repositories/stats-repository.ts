import { PrismaClient } from '@prisma/client'
import { TicketCategory, TicketPriority, TicketStatus } from '../domain/ticket'

export type TicketStats = {
  byStatus: Record<TicketStatus, number>
  byCategory: Record<TicketCategory | 'untriaged', number>
  byPriority: Record<TicketPriority | 'untriaged', number>
}

export interface StatsRepository {
  getTicketStats(): Promise<TicketStats>
}

export class PrismaStatsRepository implements StatsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getTicketStats(): Promise<TicketStats> {
    const [statusRows, categoryRows, priorityRows] = await Promise.all([
      this.prisma.ticket.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.ticket.groupBy({ by: ['category'], _count: { _all: true } }),
      this.prisma.ticket.groupBy({ by: ['priority'], _count: { _all: true } }),
    ])

    const byStatus: TicketStats['byStatus'] = { open: 0, in_progress: 0, resolved: 0 }
    for (const row of statusRows) byStatus[row.status] = row._count._all

    const byCategory: TicketStats['byCategory'] = { billing: 0, technical: 0, account: 0, other: 0, untriaged: 0 }
    for (const row of categoryRows) byCategory[row.category ?? 'untriaged'] = row._count._all

    const byPriority: TicketStats['byPriority'] = { low: 0, medium: 0, high: 0, urgent: 0, untriaged: 0 }
    for (const row of priorityRows) byPriority[row.priority ?? 'untriaged'] = row._count._all

    return { byStatus, byCategory, byPriority }
  }
}