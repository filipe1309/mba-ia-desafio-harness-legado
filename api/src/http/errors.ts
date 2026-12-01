import { ErrorRequestHandler, Request, RequestHandler, Response } from 'express'
import { toHttpErrorResponse } from './error-adapter'

export { ApplicationError } from '../domain/application-error'

export function asyncHandler(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    void fn(req, res).catch(next)
  }
}

export const notFoundHandler: RequestHandler = (request, res) => {
  void request
  res.status(404).json({ error: 'not_found', message: 'Rota não encontrada' })
}

export const errorHandler: ErrorRequestHandler = (error, request, res, next) => {
  const mapped = toHttpErrorResponse(error)
  if (mapped.status === 500) console.error('erro inesperado (500)')
  void request
  void next
  res.status(mapped.status).json(mapped.body)
}
