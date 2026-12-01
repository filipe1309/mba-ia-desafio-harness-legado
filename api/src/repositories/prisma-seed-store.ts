import { Prisma, type PrismaClient } from '@prisma/client'
import type { SeedQueries, SeedStore } from '../seed/run-seed'

function createQueries(client: Prisma.TransactionClient): SeedQueries {
  return {
    async findUserByEmail(email) {
      return client.user.findUnique({ where: { email }, select: { id: true } })
    },
    async createUser(data) {
      return client.user.create({
        data: {
          name: data.name,
          email: data.email,
          passwordHash: data.passwordHash,
          role: data.role,
        },
        select: { id: true },
      })
    },
    async findTicketByCustomerAndTitle(customerId, title) {
      return client.ticket.findFirst({
        where: { customerId, title },
        select: { id: true },
      })
    },
    async createTicket(data) {
      return client.ticket.create({
        data: {
          title: data.title,
          description: data.description,
          status: data.status,
          category: data.category,
          priority: data.priority,
          triageStatus: data.triageStatus,
          customerId: data.customerId,
          assigneeId: data.assigneeId,
        },
        select: { id: true },
      })
    },
    async findReplyByTicketAuthorAndBody(ticketId, authorId, body) {
      return client.reply.findFirst({
        where: { ticketId, authorId, body },
        select: { id: true },
      })
    },
    async createReply(data) {
      return client.reply.create({
        data: {
          ticketId: data.ticketId,
          authorId: data.authorId,
          body: data.body,
        },
        select: { id: true },
      })
    },
  }
}

export function createPrismaSeedStore(prisma: PrismaClient): SeedStore {
  const queries = createQueries(prisma)

  return {
    ...queries,
    async transaction<T>(work: (tx: SeedQueries) => Promise<T>): Promise<T> {
      return prisma.$transaction(async (transactionClient) => {
        await transactionClient.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('balcao:seed')::bigint) IS NULL AS locked`
        return work(createQueries(transactionClient))
      })
    },
  }
}
