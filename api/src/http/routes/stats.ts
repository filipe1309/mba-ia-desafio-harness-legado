import { Router } from 'express'
import { requireRole } from '../middlewares/auth'
import { RouteServices } from '../route-services'

export function createStatsRoutes(services: RouteServices) {
  const router = Router()

  router.get('/', services.requireAuth, requireRole('admin'), async (request, res, next) => {
    void request
    try {
      res.json(await services.statsService.getTicketStats())
    } catch (error) {
      next(error)
    }
  })

  return router
}
