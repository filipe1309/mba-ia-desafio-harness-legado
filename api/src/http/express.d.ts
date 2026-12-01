import { CurrentUser } from '../domain/ticket'

declare global {
  namespace Express {
    interface Request {
      user: CurrentUser
    }
  }
}

export {}