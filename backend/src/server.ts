import { createApp } from './app.js'
import { readConfig } from './config.js'

async function start() {
  let config
  try {
    config = readConfig()
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'API yapılandırması geçersiz.')
    process.exitCode = 1
    return
  }
  const app = createApp(config)
  try {
    await app.listen({ host: config.host, port: config.port })
  } catch {
    app.log.error('API dinlemeye başlayamadı. Host ve port ayarlarını kontrol edin.')
    await app.close()
    process.exitCode = 1
    return
  }
  const close = () => {
    app.close().catch(() => {
      app.log.error('API kapanışı tamamlanamadı.')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

void start()
