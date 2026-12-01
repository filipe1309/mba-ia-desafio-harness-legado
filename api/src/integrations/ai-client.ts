import OpenAI from 'openai'
import { TICKET_CATEGORIES, TICKET_PRIORITIES } from '../domain/ticket'
import type { AiConfig } from '../config/env'
import type { TicketCategory, TicketPriority } from '../domain/ticket'

export type Classification = {
  category: TicketCategory
  priority: TicketPriority
}

type TicketInput = {
  title: string
  description: string
}

const MODEL = 'gpt-4o-mini'

function normalize(text: string) {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

function containsAny(text: string, words: string[]) {
  return words.some((w) => text.includes(w))
}

export function classifyFake(ticket: TicketInput): Classification {
  if (ticket.title.toLowerCase().includes('[falha-ia]')) {
    throw new Error('classificacao falhou')
  }
  const text = normalize(`${ticket.title} ${ticket.description}`)

  let category: TicketCategory = 'other'
  if (containsAny(text, ['fatura', 'cobranca', 'boleto', 'pagamento', 'reembolso'])) category = 'billing'
  else if (containsAny(text, ['senha', 'login', 'acesso', 'conta bloqueada'])) category = 'account'
  else if (containsAny(text, ['erro', 'bug', 'falha', 'nao funciona', 'travou'])) category = 'technical'

  let priority: TicketPriority = 'medium'
  if (containsAny(text, ['urgente', 'fora do ar', 'parado'])) priority = 'urgent'
  else if (containsAny(text, ['nao consigo', 'bloquead'])) priority = 'high'
  else if (containsAny(text, ['duvida', 'sugestao'])) priority = 'low'

  return { category, priority }
}

export function suggestReplyFake(input: { customerName: string; title: string }) {
  return `Olá, ${input.customerName}! Recebemos o seu chamado "${input.title}" e a nossa equipe já está analisando.`
}

export class AiClient {
  constructor(private readonly config: AiConfig) {}

  async classifyTicket(ticket: TicketInput, signal?: AbortSignal): Promise<Classification> {
    if (this.config.AI_MODE === 'fake') return classifyFake(ticket)
    const completion = await this.openai().chat.completions.create({
      model: MODEL,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Você classifica chamados de suporte. Responda só com JSON no formato {"category": "...", "priority": "..."}. ' +
            `category: ${TICKET_CATEGORIES.join(', ')}. priority: ${TICKET_PRIORITIES.join(', ')}.`,
        },
        { role: 'user', content: `Título: ${ticket.title}\n\nDescrição: ${ticket.description}` },
      ],
    }, signal ? { signal } : undefined)
    const data: unknown = JSON.parse(completion.choices[0].message.content || '{}')
    if (typeof data !== 'object' || data === null || !('category' in data) || !('priority' in data)) {
      throw new Error('resposta da IA fora do formato')
    }
    const category = TICKET_CATEGORIES.find((candidate) => candidate === data.category)
    const priority = TICKET_PRIORITIES.find((candidate) => candidate === data.priority)
    if (!category || !priority) throw new Error('resposta da IA fora do formato')
    return { category, priority }
  }

  async suggestReply(input: { customerName: string; title: string; description: string }) {
    if (this.config.AI_MODE === 'fake') return suggestReplyFake(input)
    const completion = await this.openai().chat.completions.create({
      model: MODEL,
      messages: [
        {
          role: 'system',
          content: 'Você é um atendente de suporte. Escreva uma resposta curta e educada, em português, para o chamado.',
        },
        { role: 'user', content: `Cliente: ${input.customerName}\nTítulo: ${input.title}\n\n${input.description}` },
      ],
    })
    return completion.choices[0].message.content || ''
  }

  private openai() {
    if (!this.config.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY é obrigatório quando AI_MODE=openai')
    return new OpenAI({ apiKey: this.config.OPENAI_API_KEY })
  }
}
