import { createServer, Server } from 'node:http'
import { WorkerConfig, loadWorkerConfig } from '../config/env'
import { AiClient } from '../integrations/ai-client'
import { createPrismaClient } from '../repositories/prisma'
import { createWorkerHealthHandler, createWorkerReadiness } from './worker-readiness'
import { createIdempotentShutdown, shutdownWorkerResources } from './worker-shutdown'

const WORKER_SHUTDOWN_TIMEOUT_MS = 10_000

async function startTriageWorker(config: WorkerConfig) {
  const prisma = createPrismaClient(config)
  const ai = new AiClient(config)
  const readiness = createWorkerReadiness(config.TRIAGE_INTERVAL_MS)
  const server = createServer(createWorkerHealthHandler(readiness))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.WORKER_HEALTH_PORT, '0.0.0.0', resolve)
  })

  let stopping = false
  let timer: NodeJS.Timeout | undefined
  let activeController: AbortController | undefined
  let activeCycle: Promise<void> = Promise.resolve()

  const runCycle = async (signal: AbortSignal) => {
    if (signal.aborted) return
    const tickets = await prisma.ticket.findMany({
      where: { triageStatus: 'pending' },
      orderBy: { createdAt: 'asc' },
      take: 10,
    })

    for (const ticket of tickets) {
      if (signal.aborted) return
      try {
        const result = await ai.classifyTicket(ticket, signal)
        if (signal.aborted) return
        await prisma.ticket.update({
          where: { id: ticket.id },
          data: { category: result.category, priority: result.priority, triageStatus: 'done' },
        })
        console.log(`chamado ${ticket.id} triado: ${result.category}/${result.priority}`)
      } catch (error: unknown) {
        if (signal.aborted) return
        const message = error instanceof Error ? error.message : String(error)
        console.log(`falha na triagem do chamado ${ticket.id}: ${message}`)
        await prisma.ticket.update({ where: { id: ticket.id }, data: { triageStatus: 'failed' } })
      }
    }
    readiness.markCycleCompleted()
  }

  const runNextCycle = async (): Promise<void> => {
    if (stopping) return
    activeController = new AbortController()
    activeCycle = runCycle(activeController.signal)
    try {
      await activeCycle
    } catch (error: unknown) {
      console.log('erro no worker', error)
    } finally {
      activeController = undefined
    }
    if (!stopping) timer = setTimeout(() => void runNextCycle(), config.TRIAGE_INTERVAL_MS)
  }

  console.log(`worker de triagem rodando a cada ${config.TRIAGE_INTERVAL_MS}ms`)
  void runNextCycle()

  const close = createIdempotentShutdown(async () => {
    stopping = true
    if (timer) clearTimeout(timer)
    const drained = await shutdownWorkerResources({
      activeCycle,
      cancelActiveWork: () => activeController?.abort(),
      closeHealthServer: () => closeServer(server),
      disconnect: () => prisma.$disconnect(),
      timeoutMs: WORKER_SHUTDOWN_TIMEOUT_MS,
      onTimeout: () => {
        console.error('worker shutdown deadline exceeded; forcing process exit')
        process.exit(1)
      },
    })
    if (!drained) console.warn('worker cycle did not drain before shutdown timeout')
  })

  return {
    server,
    close,
  }
}

function closeServer(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

async function startWorkerProcess() {
  const worker = await startTriageWorker(loadWorkerConfig())
  const shutdown = () => {
    void worker.close().catch((error: unknown) => {
      console.error('falha ao encerrar worker', error)
      process.exitCode = 1
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  return worker
}

if (require.main === module) {
  void startWorkerProcess().catch((error: unknown) => {
    console.error('falha ao iniciar worker', error)
    process.exitCode = 1
  })
}
