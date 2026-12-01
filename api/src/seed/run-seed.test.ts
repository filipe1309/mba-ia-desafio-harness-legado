import bcrypt from 'bcryptjs'
import { describe, expect, it } from 'vitest'
import { runSeed } from './run-seed'
import type { SeedQueries, SeedStore } from './run-seed'

type SeedUser = {
  id: string
  name: string
  email: string
  passwordHash: string
  role: 'admin' | 'agent' | 'customer'
  createdAt: Date
}

type SeedTicket = {
  id: string
  title: string
  description: string
  status: 'open' | 'in_progress' | 'resolved'
  category: 'billing' | 'technical' | 'account' | 'other' | null
  priority: 'low' | 'medium' | 'high' | 'urgent' | null
  triageStatus: 'pending' | 'done' | 'failed'
  customerId: string
  assigneeId: string | null
  createdAt: Date
  updatedAt: Date
}

type SeedReply = {
  id: string
  ticketId: string
  authorId: string
  body: string
  createdAt: Date
}

type MemoryState = {
  users: SeedUser[]
  tickets: SeedTicket[]
  replies: SeedReply[]
  nextId: number
}

class MemorySeedQueries implements SeedQueries {
  constructor(
    private readonly state: MemoryState,
    private readonly beforeReplyCreate?: () => void,
  ) {}

  async findUserByEmail(email: string): Promise<{ id: string } | null> {
    const user = this.state.users.find((candidate) => candidate.email === email)
    return user ? { id: user.id } : null
  }

  async createUser(data: Omit<SeedUser, 'id' | 'createdAt'>): Promise<{ id: string }> {
    const user = { ...data, id: this.id(), createdAt: new Date() }
    this.state.users.push(user)
    return { id: user.id }
  }

  async findTicketByCustomerAndTitle(
    customerId: string,
    title: string,
  ): Promise<{ id: string } | null> {
    const ticket = this.state.tickets.find(
      (candidate) => candidate.customerId === customerId && candidate.title === title,
    )
    return ticket ? { id: ticket.id } : null
  }

  async createTicket(data: Omit<SeedTicket, 'id' | 'createdAt' | 'updatedAt'>): Promise<{ id: string }> {
    const ticket = {
      ...data,
      id: this.id(),
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    this.state.tickets.push(ticket)
    return { id: ticket.id }
  }

  async findReplyByTicketAuthorAndBody(
    ticketId: string,
    authorId: string,
    body: string,
  ): Promise<{ id: string } | null> {
    const reply = this.state.replies.find(
      (candidate) =>
        candidate.ticketId === ticketId && candidate.authorId === authorId && candidate.body === body,
    )
    return reply ? { id: reply.id } : null
  }

  async createReply(data: Omit<SeedReply, 'id' | 'createdAt'>): Promise<{ id: string }> {
    this.beforeReplyCreate?.()
    const reply = { ...data, id: this.id(), createdAt: new Date() }
    this.state.replies.push(reply)
    return { id: reply.id }
  }

  private id(): string {
    const id = `seed-${this.state.nextId}`
    this.state.nextId += 1
    return id
  }
}

class MemorySeedStore extends MemorySeedQueries implements SeedStore {
  private readonly memoryState: MemoryState
  private shouldFailReplyCreation = false

  constructor() {
    const state: MemoryState = { users: [], tickets: [], replies: [], nextId: 1 }
    super(state)
    this.memoryState = state
  }

  armReplyCreationFailure(): void {
    this.shouldFailReplyCreation = true
  }

  async createReply(data: Omit<SeedReply, 'id' | 'createdAt'>): Promise<{ id: string }> {
    return super.createReply(data)
  }

  async transaction<T>(work: (tx: SeedQueries) => Promise<T>): Promise<T> {
    const candidate: MemoryState = {
      users: this.memoryState.users.map((user) => ({ ...user })),
      tickets: this.memoryState.tickets.map((ticket) => ({ ...ticket })),
      replies: this.memoryState.replies.map((reply) => ({ ...reply })),
      nextId: this.memoryState.nextId,
    }
    const result = await work(new MemorySeedQueries(candidate, () => {
      if (this.shouldFailReplyCreation) {
        this.shouldFailReplyCreation = false
        throw new Error('injected reply creation failure')
      }
    }))
    this.memoryState.users.splice(0, this.memoryState.users.length, ...candidate.users)
    this.memoryState.tickets.splice(0, this.memoryState.tickets.length, ...candidate.tickets)
    this.memoryState.replies.splice(0, this.memoryState.replies.length, ...candidate.replies)
    this.memoryState.nextId = candidate.nextId
    return result
  }

  snapshot(): Omit<MemoryState, 'nextId'> {
    return {
      users: this.memoryState.users.map((user) => ({ ...user })),
      tickets: this.memoryState.tickets.map((ticket) => ({ ...ticket })),
      replies: this.memoryState.replies.map((reply) => ({ ...reply })),
    }
  }

  replaceForTest(snapshot: Omit<MemoryState, 'nextId'>): void {
    this.memoryState.users.splice(0, this.memoryState.users.length, ...snapshot.users)
    this.memoryState.tickets.splice(0, this.memoryState.tickets.length, ...snapshot.tickets)
    this.memoryState.replies.splice(0, this.memoryState.replies.length, ...snapshot.replies)
  }

  override async findUserByEmail(email: string): Promise<{ id: string } | null> {
    return super.findUserByEmail(email)
  }

  override async createUser(data: Omit<SeedUser, 'id' | 'createdAt'>): Promise<{ id: string }> {
    return super.createUser(data)
  }

  override async findTicketByCustomerAndTitle(
    customerId: string,
    title: string,
  ): Promise<{ id: string } | null> {
    return super.findTicketByCustomerAndTitle(customerId, title)
  }

  override async createTicket(
    data: Omit<SeedTicket, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<{ id: string }> {
    return super.createTicket(data)
  }

  override async findReplyByTicketAuthorAndBody(
    ticketId: string,
    authorId: string,
    body: string,
  ): Promise<{ id: string } | null> {
    return super.findReplyByTicketAuthorAndBody(ticketId, authorId, body)
  }
}

function ids(snapshot: Omit<MemoryState, 'nextId'>): string[] {
  return [
    ...snapshot.users.map((user) => user.id),
    ...snapshot.tickets.map((ticket) => ticket.id),
    ...snapshot.replies.map((reply) => reply.id),
  ]
}

describe('runSeed', () => {
  it('creates the same three users, tickets, and replies only once across repeated runs', async () => {
    const store = new MemorySeedStore()

    await runSeed(store)
    const first = store.snapshot()
    await runSeed(store)
    const second = store.snapshot()

    expect(first.users).toHaveLength(3)
    expect(first.tickets).toHaveLength(3)
    expect(first.replies).toHaveLength(3)
    expect(second.users).toHaveLength(3)
    expect(second.tickets).toHaveLength(3)
    expect(second.replies).toHaveLength(3)
    expect(ids(second)).toEqual(ids(first))
    expect(second.users.map(({ name, email, role }) => ({ name, email, role }))).toEqual([
      { name: 'Admin', email: 'admin@balcao.dev', role: 'admin' },
      { name: 'Ana Atendente', email: 'agente@balcao.dev', role: 'agent' },
      { name: 'Carlos Cliente', email: 'cliente@balcao.dev', role: 'customer' },
    ])
    expect(await Promise.all(second.users.map((user, index) =>
      bcrypt.compare(['Admin@123', 'Agente@123', 'Cliente@123'][index], user.passwordHash),
    ))).toEqual([true, true, true])
    expect(second.tickets.map(({ title, description, status, category, priority, triageStatus, customerId, assigneeId }) => ({
      title,
      description,
      status,
      category,
      priority,
      triageStatus,
      customerId,
      assigneeId,
    }))).toEqual([
      {
        title: 'Não consigo emitir a segunda via do boleto',
        description: 'Quando clico em segunda via aparece uma tela em branco. Preciso pagar até sexta.',
        status: 'open',
        category: null,
        priority: null,
        triageStatus: 'pending',
        customerId: first.users[2].id,
        assigneeId: null,
      },
      {
        title: 'Erro ao salvar o perfil',
        description: 'Ao alterar o telefone no perfil aparece a mensagem "erro inesperado".',
        status: 'in_progress',
        category: 'technical',
        priority: 'medium',
        triageStatus: 'done',
        customerId: first.users[2].id,
        assigneeId: first.users[1].id,
      },
      {
        title: 'Dúvida sobre troca de senha',
        description: 'Qual o tamanho mínimo de senha que o sistema aceita?',
        status: 'resolved',
        category: 'account',
        priority: 'low',
        triageStatus: 'done',
        customerId: first.users[2].id,
        assigneeId: first.users[1].id,
      },
    ])
    expect(second.replies.map(({ body, authorId }) => ({ body, authorId }))).toEqual([
      { body: 'Oi, Carlos! Já estamos olhando o problema.', authorId: first.users[1].id },
      { body: 'A senha precisa ter pelo menos 8 caracteres.', authorId: first.users[1].id },
      { body: 'Obrigado!', authorId: first.users[2].id },
    ])
  })

  it('preserves every field of a ticket changed after the first run', async () => {
    const store = new MemorySeedStore()
    await runSeed(store)

    const changedTicket = {
      ...store.snapshot().tickets[0],
      description: 'Descrição editada manualmente',
      status: 'resolved' as const,
      category: 'other' as const,
      priority: 'urgent' as const,
      triageStatus: 'failed' as const,
      assigneeId: store.snapshot().users[1].id,
      updatedAt: new Date('2026-01-02T03:04:05.000Z'),
    }
    const changedSnapshot = store.snapshot()
    changedSnapshot.tickets[0] = changedTicket
    store.replaceForTest(changedSnapshot)

    await runSeed(store)

    expect(store.snapshot().tickets[0]).toEqual(changedTicket)
  })

  it('rolls back all seed writes when a transaction query fails', async () => {
    const store = new MemorySeedStore()
    store.armReplyCreationFailure()

    await expect(runSeed(store)).rejects.toThrow('injected reply creation failure')
    expect(store.snapshot()).toEqual({ users: [], tickets: [], replies: [] })
  })
})
