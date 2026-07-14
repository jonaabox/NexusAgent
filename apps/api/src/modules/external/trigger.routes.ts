/**
 * External trigger endpoint — this is the integration point for
 * InmueblePro, concesionaria, and any other project that calls NexusAgent.
 *
 * Authentication: API key in Authorization header (Bearer <key>)
 * The key is resolved to a Tenant; all data is automatically scoped.
 */
import type { FastifyInstance } from 'fastify'
import { Queue } from 'bullmq'
import { z } from 'zod'
import { redis } from '../../config/redis'
import { prisma } from '../../config/database'
import { EXECUTION_QUEUE } from '../workflows/workers/execution.worker'

const executionQueue = new Queue(EXECUTION_QUEUE, { connection: redis })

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

    // Verify workflow belongs to this tenant
    const workflow = await prisma.workflowDefinition.findFirst({
      where: { id: workflowId, tenantId: tenant.id },
    })
    if (!workflow) return reply.status(404).send({ error: 'Workflow not found' })

    // Create run record
    const run = await prisma.workflowRun.create({
      data: {
        tenantId:     tenant.id,
        workflowId,
        externalId:   context.entityId,
        externalType: context.entityType,
        context,
        webhookUrl,
        webhookSecret,
        phase:        'queued',
      },
    })

    // Enqueue execution
    await executionQueue.add('execute', {
      runId:      run.id,
      tenantId:   tenant.id,
      workflowId: workflow.id,
    })

    return reply.status(202).send({
      runId:   run.id,
      phase:   'queued',
      message: 'Workflow queued for execution',
    })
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