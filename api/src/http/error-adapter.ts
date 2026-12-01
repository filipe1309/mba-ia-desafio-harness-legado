import { ApplicationError } from '../domain/application-error'

export type HttpErrorResponse = {
  status: number
  body: { error: string; message: string }
}

const STATUS_BY_CODE: Record<string, number> = {
  bad_request: 400,
  unauthorized: 401,
  invalid_credentials: 401,
  not_found: 404,
  forbidden: 403,
  validation_error: 422,
  email_taken: 409,
  invalid_transition: 409,
  file_too_large: 413,
  unsupported_type: 415,
}

function isErrorWithProperties(error: unknown): error is Record<string, unknown> {
  return typeof error === 'object' && error !== null
}

export function toHttpErrorResponse(error: unknown): HttpErrorResponse {
  if (error instanceof ApplicationError) {
    const status = STATUS_BY_CODE[error.code]
    if (status !== undefined) {
      return { status, body: { error: error.code, message: error.message } }
    }
  }

  if (isErrorWithProperties(error) && error.name === 'MulterError') {
    const message = typeof error.message === 'string' ? error.message : 'Erro no upload'
    if (error.code === 'LIMIT_FILE_SIZE') {
      return { status: 413, body: { error: 'file_too_large', message } }
    }
    return { status: 422, body: { error: 'validation_error', message } }
  }

  if (isErrorWithProperties(error) && error.type === 'entity.parse.failed') {
    return { status: 400, body: { error: 'bad_request', message: 'JSON inválido' } }
  }

  return { status: 500, body: { error: 'internal_error', message: 'Erro interno' } }
}