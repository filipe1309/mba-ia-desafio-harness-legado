import { Prisma, PrismaClient } from '@prisma/client'

export type ReplyWithAuthor = Prisma.ReplyGetPayload<{
  include: { author: { select: { id: true; name: true; role: true } } }
}>

export interface ReplyRepository {
  create(data: { ticketId: string; authorId: string; body: string }): Promise<ReplyWithAuthor>
}

export class PrismaReplyRepository implements ReplyRepository {
  constructor(private readonly prisma: PrismaClient) {}

  create(data: { ticketId: string; authorId: string; body: string }) {
    return this.prisma.reply.create({
      data,
      include: { author: { select: { id: true, name: true, role: true } } },
    })
  }
}
