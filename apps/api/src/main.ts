import 'dotenv/config'
import { buildApp } from './app'
import { env } from './config/env'
import './modules/workflows/workers/execution.worker'  // start BullMQ worker

async function main() {
  const app = await buildApp()
  await app.listen({ port: env.PORT, host: '0.0.0.0' })
  console.log(`NexusAgent API running on port ${env.PORT}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})