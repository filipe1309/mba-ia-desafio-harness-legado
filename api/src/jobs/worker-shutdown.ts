type WorkerShutdownOptions = {
  activeCycle: Promise<void>
  cancelActiveWork(): void
  closeHealthServer(): Promise<void>
  disconnect(): Promise<void>
  timeoutMs: number
  onTimeout(): void
}

type DeadlineResult = { completed: true; hasError: boolean; error?: unknown } | { completed: false }

async function beforeDeadline(action: () => Promise<void>, deadline: number): Promise<DeadlineResult> {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) return { completed: false }

  let timer: NodeJS.Timeout | undefined
  const completion: Promise<DeadlineResult> = Promise.resolve().then(action).then(
    (): DeadlineResult => ({ completed: true, hasError: false }),
    (error: unknown): DeadlineResult => ({ completed: true, hasError: true, error }),
  )
  const timeout = new Promise<DeadlineResult>((resolve) => {
    timer = setTimeout(() => resolve({ completed: false }), remainingMs)
  })
  const result = await Promise.race([
    completion,
    timeout,
  ])
  if (timer) clearTimeout(timer)
  return result
}

export async function shutdownWorkerResources({
  activeCycle,
  cancelActiveWork,
  closeHealthServer,
  disconnect,
  timeoutMs,
  onTimeout,
}: WorkerShutdownOptions): Promise<boolean> {
  cancelActiveWork()
  const deadline = Date.now() + timeoutMs
  let shutdownError: { value: unknown } | undefined

  const serverClosed = await beforeDeadline(closeHealthServer, deadline)
  if (!serverClosed.completed) {
    onTimeout()
    return false
  }
  if (serverClosed.hasError) shutdownError = { value: serverClosed.error }

  const cycleDrained = await beforeDeadline(
    () => activeCycle.then(() => undefined, () => undefined),
    deadline,
  )
  if (!cycleDrained.completed) {
    onTimeout()
    return false
  }

  const prismaDisconnected = await beforeDeadline(disconnect, deadline)
  if (!prismaDisconnected.completed) {
    onTimeout()
    return false
  }
  if (prismaDisconnected.hasError && !shutdownError) shutdownError = { value: prismaDisconnected.error }

  if (shutdownError) throw shutdownError.value
  return true
}

export function createIdempotentShutdown(shutdown: () => Promise<void>): () => Promise<void> {
  let shutdownPromise: Promise<void> | undefined
  return () => {
    shutdownPromise ??= Promise.resolve().then(shutdown)
    return shutdownPromise
  }
}