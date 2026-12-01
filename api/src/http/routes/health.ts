import { Router } from 'express'
import { RouteServices } from '../route-services'

export function createHealthRoutes(services: RouteServices) {
  const router = Router()

  router.get('/', async (request, res) => {
    void request
    const status = await services.healthService.getStatus()
    if (status.status === 'ok') {
      res.json(status)
      return
    }
    console.log('health: banco fora')
    res.status(503).json({ error: status.error, message: status.message })
  })

  return router
}
