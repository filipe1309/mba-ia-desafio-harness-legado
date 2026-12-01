import { Router } from 'express'
import { ApplicationError, asyncHandler } from '../errors'
import { loginSchema, registerSchema } from '../../services/auth-service'
import { RouteServices } from '../route-services'

export function createAuthRoutes(services: RouteServices) {
  const router = Router()

  router.post(
    '/register',
    asyncHandler(async (req, res) => {
      const parsed = registerSchema.safeParse(req.body)
      if (!parsed.success) throw new ApplicationError('validation_error', parsed.error.issues[0].message)
      const user = await services.authService.register(parsed.data)
      res.status(201).json(user)
    }),
  )

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body)
      if (!parsed.success) throw new ApplicationError('validation_error', parsed.error.issues[0].message)
      const user = await services.authService.login(parsed.data)
      res.json({ token: services.signToken(user), user })
    }),
  )

  router.get(
    '/me',
    services.requireAuth,
    asyncHandler(async (req, res) => {
      const user = await services.authService.findById(req.user.id)
      if (!user) throw new ApplicationError('unauthorized', 'Usuário não encontrado')
      res.json(user)
    }),
  )

  return router
}
