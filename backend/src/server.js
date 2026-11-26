import app from './app.js'
import { config } from './config/env.js'
import { localStorageService } from './services/localStorageService.js'
import { recoveryService } from './services/recoveryService.js'

async function startServer() {
  await localStorageService.ensureDirectories()
  const { interruptedCount } = await recoveryService.reconcileInterruptedJobs()
  if (interruptedCount > 0) {
    console.warn(`[RecoverBOX Backend] Marked ${interruptedCount} interrupted recovery job(s) from previous run.`)
  }

  app.listen(config.port, () => {
    console.log(`[RecoverBOX Backend] Running on http://localhost:${config.port}`)
    console.log(`[RecoverBOX Backend] Storage mode: ${config.storageMode} (${config.uploadDir})`)
    console.log(`[RecoverBOX Backend] AWS S3 backup enabled: ${config.aws.backupEnabled}`)
  })
}

startServer().catch((err) => {
  console.error('[RecoverBOX Backend] Failed to start:', err)
  process.exit(1)
})
