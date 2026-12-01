import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { getApiProxyTarget } from './src/config/server.ts'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: getApiProxyTarget(loadEnv(mode, process.cwd(), '')),
      },
    },
  },
}))
