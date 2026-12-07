import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return { server: { proxy: {
    '/api': { target: 'http://127.0.0.1:' + (process.env.API_PORT ?? env.API_PORT ?? '3001') },
  } } }
})
