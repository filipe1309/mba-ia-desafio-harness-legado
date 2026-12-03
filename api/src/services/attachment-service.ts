import { ApplicationError } from '../domain/application-error'
import { FileData } from '../domain/file-data'
import { FileStorage } from '../domain/file-storage'
import { CurrentUser } from '../domain/ticket'
import { AttachmentRepository } from '../repositories/attachment-repository'
import { TicketService } from './ticket-service'

const MAX_SIZE = 5 * 1024 * 1024
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'application/pdf', 'text/plain']

export class AttachmentService {
  constructor(
    private readonly attachments: AttachmentRepository,
    private readonly tickets: TicketService,
    private readonly storage: FileStorage,
  ) {}

  async upload(user: CurrentUser, ticketId: string, file?: FileData) {
    await this.tickets.getById(user, ticketId)

    if (!file) {
      throw new ApplicationError('validation_error', 'Envie o arquivo no campo file')
    }
    if (file.sizeBytes > MAX_SIZE) {
      throw new ApplicationError('file_too_large', 'O arquivo pode ter no máximo 5 MB')
    }
    if (!ALLOWED_TYPES.includes(file.mimeType)) {
      throw new ApplicationError('unsupported_type', 'Tipo de arquivo não suportado')
    }

    const { storedName } = await this.storage.save(file)

    return this.attachments.create({
      ticketId,
      uploaderId: user.id,
      originalName: file.originalName,
      storedName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
    })
  }

  async getForDownload(user: CurrentUser, attachmentId: string) {
    const attachment = await this.attachments.findById(attachmentId)
    if (!attachment) {
      throw new ApplicationError('not_found', 'Anexo não encontrado')
    }
    try {
      await this.tickets.getById(user, attachment.ticketId)
    } catch {
      throw new ApplicationError('not_found', 'Anexo não encontrado')
    }
    const { filePath } = await this.storage.get(attachment.storedName)
    return { attachment, filePath }
  }
}
