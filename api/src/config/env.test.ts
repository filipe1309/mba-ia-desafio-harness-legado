import { describe, expect, it } from 'vitest'
import { parseApiConfig, parseWorkerConfig } from './env'

const database = 'postgresql://user:pass@localhost:5432/balcao'

describe('parseApiConfig', () => {
  it('aplica defaults de development sem exigir chave de IA', () => {
    expect(parseApiConfig({ DATABASE_URL: database })).toMatchObject({
      DATABASE_URL: database,
      NODE_ENV: 'development',
      PORT: 4000,
      JWT_SECRET: 'dev-secret',
      UPLOAD_DIR: '/tmp/balcao/uploads',
      CORS_ORIGIN: 'http://localhost:5173',
      AI_MODE: 'fake',
    })
  })

  it('exige o banco somente quando a configuração de runtime é solicitada', () => {
    expect(() => parseApiConfig({ NODE_ENV: 'test' })).toThrow()
  })

  it('exige segredo JWT explícito em production', () => {
    expect(() => parseApiConfig({ DATABASE_URL: database, NODE_ENV: 'production' })).toThrow()
    expect(parseApiConfig({ DATABASE_URL: database, NODE_ENV: 'production', JWT_SECRET: 'secret' }).JWT_SECRET).toBe(
      'secret',
    )
  })

  it('exige chave OpenAI somente no modo openai', () => {
    expect(() => parseApiConfig({ DATABASE_URL: database, AI_MODE: 'openai' })).toThrow()
    expect(parseApiConfig({ DATABASE_URL: database, AI_MODE: 'openai', OPENAI_API_KEY: 'key' }).AI_MODE).toBe('openai')
  })
})

describe('parseWorkerConfig', () => {
  it('usa intervalo positivo padrão e porta interna de readiness', () => {
    expect(parseWorkerConfig({ DATABASE_URL: database })).toMatchObject({
      DATABASE_URL: database,
      AI_MODE: 'fake',
      TRIAGE_INTERVAL_MS: 2000,
      WORKER_HEALTH_PORT: 4001,
    })
  })

  it.each(['0', '-1', '1.5', 'NaN'])('rejeita TRIAGE_INTERVAL_MS=%s', (value) => {
    expect(() => parseWorkerConfig({ DATABASE_URL: database, TRIAGE_INTERVAL_MS: value })).toThrow()
  })
})