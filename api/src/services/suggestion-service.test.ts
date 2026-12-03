import { describe, expect, it } from 'vitest'
import { ApplicationError } from '../domain/application-error'
import { Ticket } from '../domain/ticket'
import { UserRepository } from '../repositories/user-repository'
import { TicketService } from './ticket-service'
import { SuggestionService } from './suggestion-service'

const ticket: Ticket = {
  id: 'ticket-1',
  title: 'Erro no login',
  description: 'Não consigo entrar na minha conta',
  status: 'open',
  category: null,
  priority: null,
  triageStatus: 'pending',
  customerId: 'customer-1',
  assigneeId: null,
  createdAt: new Date('2024-01-01T00:00:00.000Z'),
  updatedAt: new Date('2024-01-01T00:00:00.000Z'),
}

function makeService(customerName: string | null = 'Maria') {
  const ticketService = { getById: async () => ticket } as unknown as TicketService
  const users = {
    findById: async () => (customerName ? { id: ticket.customerId, name: customerName } : null),
  } as unknown as UserRepository
  const ai = {
    suggestReply: async ({ customerName: name, title }: { customerName: string; title: string }) =>
      `Olá, ${name}! Recebemos o seu chamado "${title}" e a nossa equipe já está analisando.`,
  }
  return new SuggestionService(ticketService, users, ai)
}

describe('SuggestionService', () => {
  it('mantém a sugestão fake e usa o nome do cliente', async () => {
    await expect(makeService().suggestReply({ id: 'agent-1', role: 'agent' }, 'ticket-1')).resolves.toBe(
      'Olá, Maria! Recebemos o seu chamado "Erro no login" e a nossa equipe já está analisando.',
    )
  })

  it('usa cliente quando o registro do usuário não existe', async () => {
    await expect(makeService(null).suggestReply({ id: 'agent-1', role: 'agent' }, 'ticket-1')).resolves.toContain(
      'Olá, cliente!',
    )
  })

  it('recusa sugestão solicitada por cliente', async () => {
    await expect(makeService().suggestReply({ id: 'customer-1', role: 'customer' }, 'ticket-1')).rejects.toMatchObject(
      { code: 'forbidden', message: 'Só atendentes e admins podem pedir sugestão' } satisfies Partial<ApplicationError>,
    )
  })
})