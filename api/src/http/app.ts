import express from 'express'
import cors from 'cors'
import { createHealthRoutes } from './routes/health'
import { createAuthRoutes } from './routes/auth'
import { createTicketRoutes } from './routes/tickets'
import { createAttachmentRoutes } from './routes/attachments'
import { createStatsRoutes } from './routes/stats'
import { errorHandler, notFoundHandler } from './errors'
import { RouteServices } from './route-services'

export type AppServices = RouteServices

export function createApp({ services, corsOrigin }: { services: AppServices; corsOrigin: string }) {
	const app = express()

	app.use(cors({ origin: corsOrigin }))
	app.use(express.json())

	app.use('/api/health', createHealthRoutes(services))
	app.use('/api/auth', createAuthRoutes(services))
	app.use('/api/tickets', createTicketRoutes(services))
	app.use('/api/attachments', createAttachmentRoutes(services))
	app.use('/api/stats', createStatsRoutes(services))

	app.use(notFoundHandler)
	app.use(errorHandler)
	return app
}
