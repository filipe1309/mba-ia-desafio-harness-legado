import { z } from 'zod'

const sharedSchema = z.object({
  DATABASE_URL: z.string().min(1),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  AI_MODE: z.enum(['fake', 'openai']).default('fake'),
  OPENAI_API_KEY: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).optional()),
})

const apiSchema = sharedSchema.extend({
  PORT: z.coerce.number().int().positive().default(4000),
  JWT_SECRET: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).optional()),
  UPLOAD_DIR: z.string().min(1).default('/tmp/balcao/uploads'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
})

const workerSchema = sharedSchema.extend({
  TRIAGE_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(4001),
})

export type AiConfig = Pick<z.infer<typeof sharedSchema>, 'AI_MODE' | 'OPENAI_API_KEY'>

export function parseApiConfig(source: Record<string, string | undefined>) {
  const parsed = apiSchema.parse(source)
  if (parsed.NODE_ENV === 'production' && !parsed.JWT_SECRET) {
    throw new z.ZodError([
      { code: 'custom', path: ['JWT_SECRET'], message: 'JWT_SECRET é obrigatório em production' },
    ])
  }
  if (parsed.AI_MODE === 'openai' && !parsed.OPENAI_API_KEY) {
    throw new z.ZodError([
      { code: 'custom', path: ['OPENAI_API_KEY'], message: 'OPENAI_API_KEY é obrigatório quando AI_MODE=openai' },
    ])
  }
  return { ...parsed, JWT_SECRET: parsed.JWT_SECRET ?? 'dev-secret' }
}

export function parseWorkerConfig(source: Record<string, string | undefined>) {
  const parsed = workerSchema.parse(source)
  if (parsed.AI_MODE === 'openai' && !parsed.OPENAI_API_KEY) {
    throw new z.ZodError([
      { code: 'custom', path: ['OPENAI_API_KEY'], message: 'OPENAI_API_KEY é obrigatório quando AI_MODE=openai' },
    ])
  }
  return parsed
}

export type ApiConfig = ReturnType<typeof parseApiConfig>
export type WorkerConfig = ReturnType<typeof parseWorkerConfig>

export function loadApiConfig() {
  return parseApiConfig(process.env)
}

export function loadWorkerConfig() {
  return parseWorkerConfig(process.env)
}
