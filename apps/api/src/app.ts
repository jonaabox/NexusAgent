import Fastify from 'fastify'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import { env } from './config/env'
import { authRoutes }        from './modules/auth/auth.routes'
import { dashboardRoutes }   from './modules/dashboard/dashboard.routes'
import { runsRoutes }        from './modules/runs/runs.routes'
import { externalRoutes }    from './modules/external/trigger.routes'
import { chatRoutes }        from './modules/external/chat.routes'
import { hitlRoutes }        from './modules/hitl/hitl.routes'
import { agentsRoutes }      from './modules/agents/agents.routes'
import { skillsRoutes }      from './modules/skills/skills.routes'
import { workflowsRoutes }   from './modules/workflows/workflows.routes'
import { chatTestRoutes }    from './modules/workflows/chat-test.routes'
import { connectorsRoutes }  from './modules/connectors/connectors.routes'

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: any
  }
}

export async function buildApp() {
  const app = Fastify({ logger: { level: 'info' } })

  await app.register(helmet, { contentSecurityPolicy: false })
  await app.register(cors, { origin: env.CORS_ORIGIN, credentials: true })
  await app.register(rateLimit, { max: 200, timeWindow: '1 minute' })
  await app.register(jwt, { secret: env.JWT_SECRET })

  // Auth decorator — verifies JWT and attaches user to request
  app.decorate('authenticate', async (req: any, reply: any) => {
    try {
      await req.jwtVerify()
    } catch {
      reply.status(401).send({ error: 'Unauthorized' })
    }
  })

  const prefix = env.API_PREFIX

  // Public endpoints
  await app.register(authRoutes, { prefix })

  // External integration endpoints (API key auth)
  await app.register(externalRoutes, { prefix })
  await app.register(chatRoutes,     { prefix })

  // Internal endpoints (JWT auth)
  await app.register(hitlRoutes,       { prefix })
  await app.register(dashboardRoutes,  { prefix })
  await app.register(runsRoutes,       { prefix })
  await app.register(agentsRoutes,     { prefix })
  await app.register(skillsRoutes,     { prefix })
  await app.register(workflowsRoutes,  { prefix })
  await app.register(chatTestRoutes,   { prefix })
  await app.register(connectorsRoutes, { prefix })

  // Health check
  app.get('/health', () => ({ status: 'ok', ts: new Date().toISOString() }))

  return app
}