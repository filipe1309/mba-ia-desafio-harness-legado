import { ApiConfig } from '../config/env'
import { AiClient } from '../integrations/ai-client'
import { createRequireAuth, createTokenSigner } from '../http/middlewares/auth'
import { RouteServices } from '../http/route-services'
import { PrismaAttachmentRepository } from '../repositories/attachment-repository'
import { PrismaHealthRepository } from '../repositories/health-repository'
import { PrismaReplyRepository } from '../repositories/reply-repository'
import { createPrismaClient } from '../repositories/prisma'
import { PrismaStatsRepository } from '../repositories/stats-repository'
import { PrismaTicketRepository } from '../repositories/ticket-repository'
import { PrismaUserRepository } from '../repositories/user-repository'
import { AttachmentService } from '../services/attachment-service'
import { AuthService } from '../services/auth-service'
import { HealthService } from '../services/health-service'
import { StatsService } from '../services/stats-service'
import { SuggestionService } from '../services/suggestion-service'
import { TicketService } from '../services/ticket-service'
import { LocalFileStorage } from '../infrastructure/local-file-storage'

export type ServiceContainer = RouteServices & { close(): Promise<void> }

export function createServiceContainer(config: ApiConfig): ServiceContainer {
  const prisma = createPrismaClient(config)
  const users = new PrismaUserRepository(prisma)
  const tickets = new PrismaTicketRepository(prisma)
  const replies = new PrismaReplyRepository(prisma)
  const attachments = new PrismaAttachmentRepository(prisma)
  const ai = new AiClient(config)
  const ticketService = new TicketService(tickets, replies)

  return {
    authService: new AuthService(users),
    ticketService,
    attachmentService: new AttachmentService(attachments, ticketService, new LocalFileStorage(config.UPLOAD_DIR)),
    suggestionService: new SuggestionService(ticketService, users, ai),
    healthService: new HealthService(new PrismaHealthRepository(prisma)),
    statsService: new StatsService(new PrismaStatsRepository(prisma)),
    requireAuth: createRequireAuth(config.JWT_SECRET),
    signToken: createTokenSigner(config.JWT_SECRET),
    close: () => prisma.$disconnect(),
  }
}