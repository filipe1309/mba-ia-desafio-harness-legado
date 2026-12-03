const DEFAULT_API_PROXY_TARGET = 'http://localhost:4000'

export function getApiProxyTarget(env: Record<string, string | undefined>): string {
  return env.API_PROXY_TARGET || DEFAULT_API_PROXY_TARGET
}