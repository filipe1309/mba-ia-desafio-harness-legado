import { IncomingMessage, RequestListener, ServerResponse } from 'node:http'

type WorkerReadinessStatus = {
  status: 'starting' | 'ready' | 'stale'
  ready: boolean
  lastCompletedAt: number | null
}

export type WorkerReadiness = {
  markCycleCompleted(at?: number): void
  getStatus(now?: number): WorkerReadinessStatus
}

export function createWorkerReadiness(intervalMs: number): WorkerReadiness {
  const staleAfterMs = Math.max(15_000, 3 * intervalMs)
  let lastCompletedAt: number | null = null

  return {
    markCycleCompleted(at = Date.now()) {
      lastCompletedAt = at
    },
    getStatus(now = Date.now()) {
      if (lastCompletedAt === null) return { status: 'starting', ready: false, lastCompletedAt }
      if (now - lastCompletedAt >= staleAfterMs) return { status: 'stale', ready: false, lastCompletedAt }
      return { status: 'ready', ready: true, lastCompletedAt }
    },
  }
}

function sendJson(response: ServerResponse, status: number, body: WorkerReadinessStatus) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

export function createWorkerHealthHandler(readiness: WorkerReadiness): RequestListener {
  return (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== 'GET' || request.url !== '/health') {
      response.writeHead(404)
      response.end()
      return
    }
    const status = readiness.getStatus()
    sendJson(response, status.ready ? 200 : 503, status)
  }
}