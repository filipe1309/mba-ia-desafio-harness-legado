import { Attachment } from '@prisma/client'
import { PrismaClient } from '@prisma/client'

export type NewAttachment = {
  ticketId: string
  uploaderId: string
  originalName: string
  storedName: string
  mimeType: string
  sizeBytes: number
}

export interface AttachmentRepository {
  create(data: NewAttachment): Promise<Attachment>
  findById(id: string): Promise<Attachment | null>
}

export class PrismaAttachmentRepository implements AttachmentRepository {
  constructor(private readonly prisma: PrismaClient) {}

  create(data: NewAttachment) {
    return this.prisma.attachment.create({ data })
  }

  findById(id: string) {
    return this.prisma.attachment.findUnique({ where: { id } })
  }
}
