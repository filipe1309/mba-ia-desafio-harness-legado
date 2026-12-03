import { Router } from 'express'
import type { RequestHandler } from 'express'
import multer from 'multer'
import { Ticket } from '../../domain/ticket'
import { FileData } from '../../domain/file-data'
import { Role } from '../../domain/ticket'
import { asyncHandler } from '../errors'
import { RouteServices } from '../route-services'

const MAX_FILE_SIZE = 5 * 1024 * 1024

type RouteReply = {
  id: string
  ticketId: string
  authorId: string
  body: string
  createdAt: Date
  author: { id: string; name: string; role: Role }
}

type RouteAttachment = {
  id: string
  ticketId: string
  uploaderId: string
  originalName: string
  storedName: string
  mimeType: string
  sizeBytes: number
  createdAt: Date
}

type RouteTicketDetails = Ticket & { replies: RouteReply[]; attachments: RouteAttachment[] }

function toTicketJson(ticket: Ticket) {
  return {
    id: ticket.id,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status,
    category: ticket.category,
    priority: ticket.priority,
    triageStatus: ticket.triageStatus,
    customerId: ticket.customerId,
    assigneeId: ticket.assigneeId,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
  }
}

function toReplyJson(reply: RouteReply) {
  return {
    id: reply.id,
    ticketId: reply.ticketId,
    authorId: reply.authorId,
    body: reply.body,
    createdAt: reply.createdAt.toISOString(),
    author: reply.author,
  }
}

function toFileData(file: Express.Multer.File | undefined): FileData | undefined {
  if (!file) return undefined
  return {
    originalName: file.originalname,
    mimeType: file.mimetype,
    sizeBytes: file.size,
    buffer: file.buffer,
  }
}

function queryString(value: unknown) {
  return typeof value === 'string' ? value : undefined
}

function toTicketDetailsJson(ticket: RouteTicketDetails) {
  return {
    ...toTicketJson(ticket),
    replies: ticket.replies.map(toReplyJson),
    attachments: ticket.attachments,
  }
}

function authorizeTicketAccess(services: RouteServices): RequestHandler {
  return (request, response, next) => {
    void response
    void services.ticketService.getById(request.user, request.params.id).then(
      () => next(),
      next,
    )
  }
}

export function createTicketRoutes(services: RouteServices) {
  const router = Router()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_SIZE } })

  router.use(services.requireAuth)

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const result = await services.ticketService.list(req.user, {
        status: queryString(req.query.status),
        page: queryString(req.query.page),
      })
      res.json({ ...result, items: result.items.map(toTicketJson) })
    }),
  )

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const ticket = await services.ticketService.create(req.user, req.body)
      res.status(201).json(toTicketJson(ticket))
    }),
  )

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const ticket = await services.ticketService.getDetails(req.user, req.params.id)
      res.json(toTicketDetailsJson(ticket))
    }),
  )

  router.post(
    '/:id/assign',
    asyncHandler(async (req, res) => {
      const ticket = await services.ticketService.assign(req.user, req.params.id)
      res.json(toTicketJson(ticket))
    }),
  )

  router.post(
    '/:id/resolve',
    asyncHandler(async (req, res) => {
      const ticket = await services.ticketService.resolve(req.user, req.params.id)
      res.json(toTicketJson(ticket))
    }),
  )

  router.post(
    '/:id/replies',
    asyncHandler(async (req, res) => {
      const reply = await services.ticketService.addReply(req.user, req.params.id, req.body)
      res.status(201).json(toReplyJson(reply))
    }),
  )

  router.post(
    '/:id/attachments',
    authorizeTicketAccess(services),
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const attachment = await services.attachmentService.upload(req.user, req.params.id, toFileData(req.file))
      res.status(201).json(attachment)
    }),
  )

  router.post(
    '/:id/suggest-reply',
    asyncHandler(async (req, res) => {
      const suggestion = await services.suggestionService.suggestReply(req.user, req.params.id)
      res.json({ suggestion })
    }),
  )

  return router
}
