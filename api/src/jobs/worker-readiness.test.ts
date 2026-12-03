import { describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { createWorkerHealthHandler, createWorkerReadiness } from './worker-readiness'
import { createIdempotentShutdown, shutdownWorkerResources } from './worker-shutdown'

async function withHealthEndpoint(run: (url: string, readiness: ReturnType<typeof createWorkerReadiness>) => Promise<void>) {
  const readiness = createWorkerReadiness(2000)
  const server = createServer(createWorkerHealthHandler(readiness))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Servidor não iniciou')
  try {
    await run(`http://127.0.0.1:${address.port}/health`, readiness)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

describe('worker readiness', () => {
  it('fica starting até concluir o primeiro ciclo', () => {
    expect(createWorkerReadiness(2000).getStatus(1000)).toEqual({
      status: 'starting',
      ready: false,
      lastCompletedAt: null,
    })
  })

  it('fica pronto após ciclo completo e stale após max(15s, 3 intervalos)', () => {
    const readiness = createWorkerReadiness(2000)
    readiness.markCycleCompleted(1000)
    expect(readiness.getStatus(15999)).toEqual({ status: 'ready', ready: true, lastCompletedAt: 1000 })
    expect(readiness.getStatus(16000)).toEqual({ status: 'stale', ready: false, lastCompletedAt: 1000 })
  })

  it('usa três intervalos quando excedem 15 segundos', () => {
    const readiness = createWorkerReadiness(6000)
    readiness.markCycleCompleted(1000)
    expect(readiness.getStatus(18999).status).toBe('ready')
    expect(readiness.getStatus(19000).status).toBe('stale')
  })

  it('expõe a readiness separada em /health sem alterar a API pública', async () => {
    await withHealthEndpoint(async (url, readiness) => {
      const starting = await fetch(url)
      expect(starting.status).toBe(503)
      expect(await starting.json()).toMatchObject({ status: 'starting', ready: false })

      readiness.markCycleCompleted(Date.now())
      const ready = await fetch(url)
      expect(ready.status).toBe(200)
      expect(await ready.json()).toMatchObject({ status: 'ready', ready: true })
    })
  })
})

describe('worker shutdown', () => {
  it('cancels the active cycle, closes readiness, and forces exit after the deadline', async () => {
    let cancelCalled = false
    let closeHealthCalled = false
    let disconnectCalled = false
    let timedOut = false

    const drained = await shutdownWorkerResources({
      activeCycle: new Promise<void>(() => {}),
      cancelActiveWork: () => { cancelCalled = true },
      timeoutMs: 10,
      closeHealthServer: async () => { closeHealthCalled = true },
      disconnect: async () => { disconnectCalled = true },
      onTimeout: () => { timedOut = true },
    })

    expect(drained).toBe(false)
    expect(cancelCalled).toBe(true)
    expect(closeHealthCalled).toBe(true)
    expect(disconnectCalled).toBe(false)
    expect(timedOut).toBe(true)
  })

  it('drains and disconnects resources when the active cycle finishes in time', async () => {
    const calls: string[] = []
    const drained = await shutdownWorkerResources({
      activeCycle: Promise.resolve(),
      cancelActiveWork: () => calls.push('cancel'),
      timeoutMs: 100,
      closeHealthServer: async () => { calls.push('close-health') },
      disconnect: async () => { calls.push('disconnect') },
      onTimeout: () => { calls.push('timeout') },
    })

    expect(drained).toBe(true)
    expect(calls).toEqual(['cancel', 'close-health', 'disconnect'])
  })

  it('applies the shutdown deadline to closing readiness', async () => {
    let timedOut = false
    const drained = await shutdownWorkerResources({
      activeCycle: Promise.resolve(),
      cancelActiveWork: () => {},
      timeoutMs: 10,
      closeHealthServer: () => new Promise<void>(() => {}),
      disconnect: async () => {},
      onTimeout: () => { timedOut = true },
    })

    expect(drained).toBe(false)
    expect(timedOut).toBe(true)
  })

  it('applies the shutdown deadline to Prisma disconnect', async () => {
    let timedOut = false
    const drained = await shutdownWorkerResources({
      activeCycle: Promise.resolve(),
      cancelActiveWork: () => {},
      timeoutMs: 10,
      closeHealthServer: async () => {},
      disconnect: () => new Promise<void>(() => {}),
      onTimeout: () => { timedOut = true },
    })

    expect(drained).toBe(false)
    expect(timedOut).toBe(true)
  })

  it('still disconnects Prisma when closing readiness throws synchronously', async () => {
    const closeError = new Error('close failed')
    let disconnectCalled = false
    let rejected = false
    let thrown: unknown
    try {
      await shutdownWorkerResources({
        activeCycle: Promise.resolve(),
        cancelActiveWork: () => {},
        timeoutMs: 100,
        closeHealthServer: () => { throw closeError },
        disconnect: async () => { disconnectCalled = true },
        onTimeout: () => {},
      })
    } catch (error: unknown) {
      rejected = true
      thrown = error
    }

    expect(rejected).toBe(true)
    expect(thrown).toBe(closeError)
    expect(disconnectCalled).toBe(true)
  })

  it('does not swallow a falsy rejection from Prisma disconnect', async () => {
    let rejected = false
    let thrown: unknown
    try {
      await shutdownWorkerResources({
        activeCycle: Promise.resolve(),
        cancelActiveWork: () => {},
        timeoutMs: 100,
        closeHealthServer: async () => {},
        disconnect: () => Promise.reject(undefined),
        onTimeout: () => {},
      })
    } catch (error: unknown) {
      rejected = true
      thrown = error
    }

    expect(rejected).toBe(true)
    expect(thrown).toBeUndefined()
  })

  it('runs cleanup only once for concurrent shutdown signals', async () => {
    let calls = 0
    let finish!: () => void
    const close = createIdempotentShutdown(() => {
      calls += 1
      return new Promise<void>((resolve) => { finish = resolve })
    })

    const first = close()
    const second = close()
    expect(second).toBe(first)
    await Promise.resolve()
    expect(calls).toBe(1)
    finish()
    await Promise.all([first, second])
  })
})