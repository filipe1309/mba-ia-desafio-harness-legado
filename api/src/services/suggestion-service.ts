import { ApplicationError } from '../domain/application-error'
import { CurrentUser } from '../domain/ticket'
import { UserRepository } from '../repositories/user-repository'
import { TicketService } from './ticket-service'

export interface ReplySuggestionGenerator {
  suggestReply(input: { customerName: string; title: string; description: string }): Promise<string>
}

export class SuggestionService {
  constructor(
    private readonly tickets: TicketService,
    private readonly users: UserRepository,
    private readonly ai: ReplySuggestionGenerator,
  ) {}

  async suggestReply(user: CurrentUser, ticketId: string) {
    if (user.role === 'customer') {
      throw new ApplicationError('forbidden', 'Só atendentes e admins podem pedir sugestão')
    }
    const ticket = await this.tickets.getById(user, ticketId)
    const customer = await this.users.findById(ticket.customerId)
    return this.ai.suggestReply({
      customerName: customer?.name ?? 'cliente',
      title: ticket.title,
      description: ticket.description,
    })
  }
}