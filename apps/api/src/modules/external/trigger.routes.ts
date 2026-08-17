/**
 * External trigger endpoint — this is the integration point for
 * InmueblePro, concesionaria, and any other project that calls NexusAgent.
 *
 * Authentication: API key in Authorization header (Bearer <key>)
 * The key is resolved to a Tenant; all data is automatically scoped.
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../../config/database'
import { startWorkflowRun, WorkflowNotFoundError } from '../workflows/services/run-workflow.service'

// ── Validation schemas ────────────────────────────────────────────────────────

const TriggerBody = z.object({
  workflowId:    z.string().cuid(),
  context: z.object({
    entityType:  z.string().optional(),
    entityId:    z.string().optional(),
    triggerType: z.string().optional(),
    data:        z.record(z.unknown()),
  }),
  webhookUrl:    z.string().url().optional(),
  webhookSecret: z.string().optional(),
})

// ── Routes ────────────────────────────────────────────────────────────────────

export async function externalRoutes(app: FastifyInstance) {
  // POST /external/trigger
  // Used by: InmueblePro campaign worker, concesionaria inquiry handler, etc.
  app.post('/external/trigger', async (req, reply) => {
    const tenant = await resolveTenant(req.headers.authorization)
    if (!tenant) return reply.status(401).send({ error: 'Invalid or missing API key' })

    const body = TriggerBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const { workflowId, context, webhookUrl, webhookSecret } = body.data
    const idempotencyKey = req.headers['idempotency-key'] as string | undefined

    req.log.info({
      tag:      'external.trigger.received',
      tenant:   tenant.slug,
      workflowId,
      context,
      webhookUrl,
      idempotencyKey,
    }, `[/external/trigger] payload from tenant=${tenant.slug}`)

    if (idempotencyKey) {
      const existing = await prisma.workflowRun.findUnique({
        where: {
          tenantId_idempotencyKey: {
            tenantId: tenant.id,
            idempotencyKey,
          },
        },
      })
      if (existing) {
        req.log.info({ tag: 'external.trigger.idempotent', runId: existing.id }, 'Trigger duplicado evitado por idempotencia.')
        return reply.status(200).send({
          runId:    existing.id,
          phase:    existing.phase,
          message:  'Workflow run already exists (idempotent request)',
        })
      }
    }

    try {
      const result = await startWorkflowRun({
        tenantId: tenant.id,
        workflowId,
        context,
        webhookUrl,
        webhookSecret,
        idempotencyKey,
      })
      return reply.status(202).send(result)
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return reply.status(404).send({ error: 'Workflow not found' })

      // Ventana de carrera (TOCTOU) entre el `findUnique` de arriba y el
      // `create` de `startWorkflowRun`: dos requests concurrentes con la
      // misma Idempotency-Key pueden pasar los dos el chequeo previo, y el
      // segundo `create` choca contra `@@unique([tenantId, idempotencyKey])`
      // con el código P2002 de Prisma. En vez de dejar que se propague como
      // 500 crudo, volvemos a leer la fila (ahora sí existe, la creó el
      // request que ganó la carrera) y devolvemos el run existente — el
      // mismo comportamiento idempotente del camino feliz de arriba.
      if (
        idempotencyKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const existing = await prisma.workflowRun.findUnique({
          where: {
            tenantId_idempotencyKey: {
              tenantId: tenant.id,
              idempotencyKey,
            },
          },
        })
        if (existing) {
          req.log.info(
            { tag: 'external.trigger.idempotent.race', runId: existing.id },
            'Trigger duplicado evitado por idempotencia (carrera resuelta tras P2002).',
          )
          return reply.status(200).send({
            runId:   existing.id,
            phase:   existing.phase,
            message: 'Workflow run already exists (idempotent request)',
          })
        }
      }

      throw err
    }
  })

  // GET /external/runs/:runId — poll run status
  app.get('/external/runs/:runId', async (req, reply) => {
    const tenant = await resolveTenant(req.headers.authorization)
    if (!tenant) return reply.status(401).send({ error: 'Invalid or missing API key' })

    const { runId } = req.params as { runId: string }

    const run = await prisma.workflowRun.findFirst({
      where:   { id: runId, tenantId: tenant.id },
      include: { artifacts: { orderBy: { step: 'asc' } } },
    })
    if (!run) return reply.status(404).send({ error: 'Run not found' })

    return reply.send({
      runId:       run.id,
      phase:       run.phase,
      currentStep: run.currentStep,
      error:       run.error,
      artifacts:   run.artifacts.map((a) => ({
        step:      a.step,
        agentName: a.agentName,
        agentRole: a.agentRole,
        content:   a.content,
        approved:  a.approved,
      })),
      createdAt:   run.createdAt,
      completedAt: run.completedAt,
    })
  })
}

// ── API key resolver ──────────────────────────────────────────────────────────

async function resolveTenant(authHeader: string | undefined) {
  if (!authHeader?.startsWith('Bearer ')) return null

  const rawKey = authHeader.slice(7)
  const keyHash = await hashApiKey(rawKey)

  const apiKey = await prisma.apiKey.findFirst({
    where:   { keyHash, enabled: true },
    include: { tenant: true },
  })
  if (!apiKey) return null

  // Update last used (fire-and-forget)
  prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsed: new Date() } }).catch(() => {})

  return apiKey.tenant
}

async function hashApiKey(key: string): Promise<string> {
  const data = new TextEncoder().encode(key)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Buffer.from(hash).toString('hex')
}