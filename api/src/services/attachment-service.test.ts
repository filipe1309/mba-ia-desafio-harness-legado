import { describe, expect, it } from 'vitest'
import { AttachmentService } from './attachment-service'
import { TicketService } from './ticket-service'
import { ApplicationError } from '../domain/application-error'
import { CurrentUser, Ticket } from '../domain/ticket'
import { AttachmentRepository } from '../repositories/attachment-repository'
import { FileStorage } from '../domain/file-storage'
import { FileData } from '../domain/file-data'

const ticket: Ticket = {
  id: 't1',
  title: 'Problema no app',
  description: 'O aplicativo fecha sozinho ao abrir',
  status: 'open',
  category: null,
  priority: null,
  triageStatus: 'pending',
  customerId: 'c1',
  assigneeId: null,
  createdAt: new Date('2024-01-01T00:00:00.000Z'),
  updatedAt: new Date('2024-01-01T00:00:00.000Z'),
}

function fakeTicketService() {
  return {
    getById: async (user: CurrentUser, id: string) => {
      if (id !== ticket.id || (user.role === 'customer' && user.id !== ticket.customerId)) {
        throw new ApplicationError('not_found', 'Chamado não encontrado')
      }
      return ticket
    },
  } as unknown as TicketService
}

function fakeAttachments(): AttachmentRepository {
  return {
    create: async (data) => ({ id: 'att1', createdAt: new Date(), ...data }),
    findById: async (id) =>
      id === 'att1'
        ? {
            id,
            ticketId: ticket.id,
            uploaderId: 'c1',
            originalName: 'a.txt',
            storedName: 'stored-a.txt',
            mimeType: 'text/plain',
            sizeBytes: 4,
            createdAt: new Date(),
          }
        : null,
  }
}

function fakeStorage(): FileStorage & { saved: boolean } {
  return {
    saved: false,
    async save(file: FileData) {
      this.saved = true
      return { storedName: `stored-${file.originalName}`, filePath: '/uploads/stored-a.txt' }
    },
    async get(storedName: string) {
      return { filePath: `/uploads/${storedName}` }
    },
  }
}

const customer: CurrentUser = { id: 'c1', role: 'customer' }
const file = { originalName: 'a.txt', mimeType: 'text/plain', sizeBytes: 4, buffer: Buffer.from('text') }

describe('AttachmentService', () => {
  it('recebe usuário e DTO de arquivo sem depender de Request', async () => {
    const storage = fakeStorage()
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), storage)

    const attachment = await service.upload(customer, 't1', file)

    expect(attachment).toMatchObject({
      ticketId: 't1',
      uploaderId: 'c1',
      originalName: 'a.txt',
      mimeType: 'text/plain',
      sizeBytes: 4,
    })
    expect(storage.saved).toBe(true)
  })

  it('exige arquivo', async () => {
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), fakeStorage())
    await expect(service.upload(customer, 't1')).rejects.toMatchObject({
      code: 'validation_error',
      message: 'Envie o arquivo no campo file',
    })
  })

  it('recusa arquivo maior que 5 MB', async () => {
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), fakeStorage())
    await expect(service.upload(customer, 't1', { ...file, sizeBytes: 5 * 1024 * 1024 + 1 })).rejects.toMatchObject({
      code: 'file_too_large',
      message: 'O arquivo pode ter no máximo 5 MB',
    })
  })

  it('recusa tipo não suportado', async () => {
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), fakeStorage())
    await expect(service.upload(customer, 't1', { ...file, mimeType: 'image/gif' })).rejects.toMatchObject({
      code: 'unsupported_type',
      message: 'Tipo de arquivo não suportado',
    })
  })

  it('não deixa outro cliente enviar', async () => {
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), fakeStorage())
    await expect(service.upload({ id: 'c2', role: 'customer' }, 't1')).rejects.toMatchObject({
      code: 'not_found',
      message: 'Chamado não encontrado',
    })
  })

  it('oculta anexos de chamados não autorizados no download', async () => {
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), fakeStorage())
    await expect(service.getForDownload({ id: 'c2', role: 'customer' }, 'att1')).rejects.toMatchObject({
      code: 'not_found',
      message: 'Anexo não encontrado',
    })
  })

  it('retorna o caminho fornecido pelo storage para download', async () => {
    const service = new AttachmentService(fakeAttachments(), fakeTicketService(), fakeStorage())
    await expect(service.getForDownload(customer, 'att1')).resolves.toMatchObject({
      filePath: '/uploads/stored-a.txt',
    })
  })
})
