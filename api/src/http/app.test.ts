import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { RequestHandler } from 'express'
import { describe, expect, it } from 'vitest'
import { createApp } from './app'
import { RouteServices } from './route-services'
import { ApplicationError } from '../domain/application-error'

async function withApp(
  run: (baseUrl: string) => Promise<void>,
  healthStatus: 'ok' | 'unavailable' = 'ok',
  ticketLookup: () => Promise<unknown> = async () => ({}),
  attachmentUpload: () => Promise<unknown> = async () => ({}),
) {
  const requireAuth: RequestHandler = (...args) => {
    args[2]()
  }
  const services = {
    authService: {},
    ticketService: { getById: ticketLookup },
    attachmentService: { upload: attachmentUpload },
    suggestionService: {},
    healthService: {
      getStatus: async () =>
        healthStatus === 'ok'
          ? { status: 'ok', db: 'ok' }
          : { status: 'unavailable', error: 'db_unavailable', message: 'Banco de dados não responde' },
    },
    statsService: {},
    requireAuth,
    signToken: () => 'test-token',
  } as unknown as RouteServices
  const server = createServer(createApp({ services, corsOrigin: 'http://localhost:5173' }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

describe('createApp', () => {
  it('mantém o health público verificando somente API/DB', async () => {
    await withApp(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/health`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ status: 'ok', db: 'ok' })
    })
  })

  it('mantém resposta 503 do health quando o banco não responde', async () => {
    await withApp(
      async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health`)
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({
          error: 'db_unavailable',
          message: 'Banco de dados não responde',
        })
      },
      'unavailable',
    )
  })

  it('mantém JSON inválido como bad_request 400', async () => {
    await withApp(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{invalid',
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'bad_request', message: 'JSON inválido' })
    })
  })

  it('oculta a autorização do chamado antes de rejeitar upload por tamanho', async () => {
    await withApp(async (baseUrl) => {
      const body = new FormData()
      body.append('file', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'text/plain' }), 'large.txt')
      const response = await fetch(`${baseUrl}/api/tickets/private-ticket/attachments`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body,
        signal: AbortSignal.timeout(10_000),
      })
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found', message: 'Chamado não encontrado' })
    }, 'ok', async () => {
      throw new ApplicationError('not_found', 'Chamado não encontrado')
    })
  })

  it('continua o middleware após autorizar o chamado e conclui o upload', async () => {
    await withApp(async (baseUrl) => {
      const body = new FormData()
      body.append('file', new Blob(['ok'], { type: 'text/plain' }), 'ok.txt')
      const response = await fetch(`${baseUrl}/api/tickets/authorized-ticket/attachments`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body,
        signal: AbortSignal.timeout(2_000),
      })
      expect(response.status).toBe(201)
      expect(await response.json()).toEqual({ id: 'att1' })
    }, 'ok', async () => ({}), async () => ({ id: 'att1' }))
  })
})