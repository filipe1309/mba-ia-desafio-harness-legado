import { loadApiConfig } from './config/env'
import { createServiceContainer } from './composition/services'
import { createApp } from './http/app'

function startApi() {
  const config = loadApiConfig()
  const services = createServiceContainer(config)
  const app = createApp({ services, corsOrigin: config.CORS_ORIGIN })
  const server = app.listen(config.PORT, () => {
    console.log(`API rodando em http://localhost:${config.PORT}`)
  })

  return {
    server,
    async close() {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
      } finally {
        await services.close()
      }
    },
  }
}

if (require.main === module) {
  void Promise.resolve()
    .then(startApi)
    .then(({ close }) => {
      const shutdown = () => {
        void close().catch((error: unknown) => {
          console.error('falha ao encerrar API', error)
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch((error: unknown) => {
      console.error('falha ao iniciar API', error)
      process.exitCode = 1
    })
}
