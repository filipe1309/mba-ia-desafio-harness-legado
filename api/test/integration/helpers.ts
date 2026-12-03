import { loadApiConfig } from '../../src/config/env'
import { PrismaAttachmentRepository } from '../../src/repositories/attachment-repository'
import { PrismaReplyRepository } from '../../src/repositories/reply-repository'
import { createPrismaClient } from '../../src/repositories/prisma'
import { PrismaTicketRepository } from '../../src/repositories/ticket-repository'
import { PrismaUserRepository } from '../../src/repositories/user-repository'

export const prisma = createPrismaClient(loadApiConfig())
export const attachmentRepository = new PrismaAttachmentRepository(prisma)
export const replyRepository = new PrismaReplyRepository(prisma)
export const ticketRepository = new PrismaTicketRepository(prisma)
export const userRepository = new PrismaUserRepository(prisma)

export async function cleanDatabase() {
  await prisma.attachment.deleteMany()
  await prisma.reply.deleteMany()
  await prisma.ticket.deleteMany()
  await prisma.user.deleteMany()
}
