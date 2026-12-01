import { PrismaClient, User } from '@prisma/client'

export type NewUser = {
  name: string
  email: string
  passwordHash: string
  role?: 'customer' | 'agent' | 'admin'
}

export interface UserRepository {
  findById(id: string): Promise<User | null>
  findByEmail(email: string): Promise<User | null>
  create(data: NewUser): Promise<User>
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } })
  }

  findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } })
  }

  create(data: NewUser) {
    return this.prisma.user.create({ data })
  }
}
