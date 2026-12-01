import bcrypt from 'bcryptjs'

type SeedUserCreate = {
  name: string
  email: string
  passwordHash: string
  role: 'admin' | 'agent' | 'customer'
}

type SeedTicketCreate = {
  title: string
  description: string
  status: 'open' | 'in_progress' | 'resolved'
  category: 'billing' | 'technical' | 'account' | 'other' | null
  priority: 'low' | 'medium' | 'high' | 'urgent' | null
  triageStatus: 'pending' | 'done' | 'failed'
  customerId: string
  assigneeId: string | null
}

type SeedReplyCreate = {
  ticketId: string
  authorId: string
  body: string
}

export interface SeedQueries {
  findUserByEmail(email: string): Promise<{ id: string } | null>
  createUser(data: SeedUserCreate): Promise<{ id: string }>
  findTicketByCustomerAndTitle(customerId: string, title: string): Promise<{ id: string } | null>
  createTicket(data: SeedTicketCreate): Promise<{ id: string }>
  findReplyByTicketAuthorAndBody(
    ticketId: string,
    authorId: string,
    body: string,
  ): Promise<{ id: string } | null>
  createReply(data: SeedReplyCreate): Promise<{ id: string }>
}

export interface SeedStore extends SeedQueries {
  transaction<T>(work: (tx: SeedQueries) => Promise<T>): Promise<T>
}

type SeedUserFixture = Omit<SeedUserCreate, 'passwordHash'> & { password: string }

type SeedTicketFixture = Omit<SeedTicketCreate, 'customerId' | 'assigneeId'> & {
  customerEmail: string
  assigneeEmail: string | null
  replies: { authorEmail: string; body: string }[]
}

const users: SeedUserFixture[] = [
  { name: 'Admin', email: 'admin@balcao.dev', password: 'Admin@123', role: 'admin' },
  { name: 'Ana Atendente', email: 'agente@balcao.dev', password: 'Agente@123', role: 'agent' },
  { name: 'Carlos Cliente', email: 'cliente@balcao.dev', password: 'Cliente@123', role: 'customer' },
]

const tickets: SeedTicketFixture[] = [
  {
    title: 'Não consigo emitir a segunda via do boleto',
    description: 'Quando clico em segunda via aparece uma tela em branco. Preciso pagar até sexta.',
    status: 'open',
    category: null,
    priority: null,
    triageStatus: 'pending',
    customerEmail: 'cliente@balcao.dev',
    assigneeEmail: null,
    replies: [],
  },
  {
    title: 'Erro ao salvar o perfil',
    description: 'Ao alterar o telefone no perfil aparece a mensagem "erro inesperado".',
    status: 'in_progress',
    category: 'technical',
    priority: 'medium',
    triageStatus: 'done',
    customerEmail: 'cliente@balcao.dev',
    assigneeEmail: 'agente@balcao.dev',
    replies: [{ authorEmail: 'agente@balcao.dev', body: 'Oi, Carlos! Já estamos olhando o problema.' }],
  },
  {
    title: 'Dúvida sobre troca de senha',
    description: 'Qual o tamanho mínimo de senha que o sistema aceita?',
    status: 'resolved',
    category: 'account',
    priority: 'low',
    triageStatus: 'done',
    customerEmail: 'cliente@balcao.dev',
    assigneeEmail: 'agente@balcao.dev',
    replies: [
      { authorEmail: 'agente@balcao.dev', body: 'A senha precisa ter pelo menos 8 caracteres.' },
      { authorEmail: 'cliente@balcao.dev', body: 'Obrigado!' },
    ],
  },
]

async function findRequiredUser(queries: SeedQueries, email: string): Promise<{ id: string }> {
  const user = await queries.findUserByEmail(email)
  if (!user) throw new Error(`Seed user not found: ${email}`)
  return user
}

async function seedFixtures(queries: SeedQueries): Promise<void> {
  for (const fixture of users) {
    const existing = await queries.findUserByEmail(fixture.email)
    if (!existing) {
      await queries.createUser({
        name: fixture.name,
        email: fixture.email,
        passwordHash: await bcrypt.hash(fixture.password, 10),
        role: fixture.role,
      })
    }
  }

  for (const fixture of tickets) {
    const customer = await findRequiredUser(queries, fixture.customerEmail)
    const existing = await queries.findTicketByCustomerAndTitle(customer.id, fixture.title)
    const ticket = existing ?? await queries.createTicket({
      title: fixture.title,
      description: fixture.description,
      status: fixture.status,
      category: fixture.category,
      priority: fixture.priority,
      triageStatus: fixture.triageStatus,
      customerId: customer.id,
      assigneeId: fixture.assigneeEmail
        ? (await findRequiredUser(queries, fixture.assigneeEmail)).id
        : null,
    })

    for (const replyFixture of fixture.replies) {
      const author = await findRequiredUser(queries, replyFixture.authorEmail)
      const existingReply = await queries.findReplyByTicketAuthorAndBody(
        ticket.id,
        author.id,
        replyFixture.body,
      )
      if (!existingReply) {
        await queries.createReply({
          ticketId: ticket.id,
          authorId: author.id,
          body: replyFixture.body,
        })
      }
    }
  }
}

export function runSeed(store: SeedStore): Promise<void> {
  return store.transaction(seedFixtures)
}
