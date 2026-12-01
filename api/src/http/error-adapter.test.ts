import { describe, expect, it, vi } from 'vitest'
import { ApplicationError } from '../domain/application-error'
import { toHttpErrorResponse } from './error-adapter'
import { errorHandler } from './errors'

describe('toHttpErrorResponse', () => {
  it.each([
    ['bad_request', 400],
    ['unauthorized', 401],
    ['invalid_credentials', 401],
    ['not_found', 404],
    ['forbidden', 403],
    ['validation_error', 422],
    ['email_taken', 409],
    ['invalid_transition', 409],
    ['file_too_large', 413],
    ['unsupported_type', 415],
  ])('mapeia %s preservando código e mensagem', (code, status) => {
    expect(toHttpErrorResponse(new ApplicationError(code, 'mensagem preservada'))).toEqual({
      status,
      body: { error: code, message: 'mensagem preservada' },
    })
  })

  it('mapeia JSON inválido para o contrato bad_request atual', () => {
    expect(toHttpErrorResponse({ type: 'entity.parse.failed' })).toEqual({
      status: 400,
      body: { error: 'bad_request', message: 'JSON inválido' },
    })
  })

  it('mapeia limite Multer para 413 e conserva a mensagem original', () => {
    expect(toHttpErrorResponse({ name: 'MulterError', code: 'LIMIT_FILE_SIZE', message: 'File too large' })).toEqual({
      status: 413,
      body: { error: 'file_too_large', message: 'File too large' },
    })
  })

  it('mapeia outros erros Multer para 422 e conserva a mensagem original', () => {
    expect(toHttpErrorResponse({ name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE', message: 'Unexpected field' })).toEqual({
      status: 422,
      body: { error: 'validation_error', message: 'Unexpected field' },
    })
  })

  it('oculta detalhes de erros desconhecidos', () => {
    expect(toHttpErrorResponse(new Error('database internals'))).toEqual({
      status: 500,
      body: { error: 'internal_error', message: 'Erro interno' },
    })
  })

  it('não registra o objeto ou a mensagem do erro interno', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    }

    try {
      errorHandler(new Error('database password leaked'), {} as never, response as never, vi.fn())
      expect(log).toHaveBeenCalledWith('erro inesperado (500)')
      expect(log).not.toHaveBeenCalledWith('erro inesperado (500)', expect.anything())
    } finally {
      log.mockRestore()
    }
  })
})