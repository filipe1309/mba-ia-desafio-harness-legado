import { RequestHandler } from 'express'
import { CurrentUser } from '../domain/ticket'
import { AttachmentService } from '../services/attachment-service'
import { AuthService } from '../services/auth-service'
import { HealthService } from '../services/health-service'
import { StatsService } from '../services/stats-service'
import { SuggestionService } from '../services/suggestion-service'
import { TicketService } from '../services/ticket-service'

export type RouteServices = {
  authService: AuthService
  ticketService: TicketService
  attachmentService: AttachmentService
  suggestionService: SuggestionService
  healthService: HealthService
  statsService: StatsService
  requireAuth: RequestHandler
  signToken(user: CurrentUser): string
}