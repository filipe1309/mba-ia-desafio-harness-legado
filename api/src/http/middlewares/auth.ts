import { NextFunction, Request, Response } from 'express'
import jwt, { JwtPayload } from 'jsonwebtoken'
import { CurrentUser, Role } from '../../domain/ticket'

const ROLES: Role[] = ['customer', 'agent', 'admin']

export function createTokenSigner(secret: string) {
  return (user: CurrentUser) => jwt.sign({ sub: user.id, role: user.role }, secret, { expiresIn: '8h' })
}

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && ROLES.some((role) => role === value)
}

function isAuthenticatedPayload(value: string | JwtPayload): value is JwtPayload & { sub: string; role: Role } {
  return (
    typeof value !== 'string' &&
    typeof value.sub === 'string' &&
    isRole(value.role)
  )
}

export function createRequireAuth(secret: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'unauthorized', message: 'Token ausente' })
    }
    try {
      const payload = jwt.verify(header.slice(7), secret)
      if (!isAuthenticatedPayload(payload)) throw new Error('Token inválido')
      req.user = { id: payload.sub, role: payload.role }
      next()
    } catch {
      return res.status(401).json({ error: 'unauthorized', message: 'Token inválido' })
    }
  }
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'forbidden', message: 'Sem permissão' })
    }
    next()
  }
}
