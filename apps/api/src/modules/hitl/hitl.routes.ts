/**
 * HITL (Human-in-the-Loop) routes.
 * Human agents approve or reject artifacts before they're sent via connectors.
 * Can be called from the NexusAgent UI or from InmueblePro's own dashboard.
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { notifyWebhook } from '../workflows/workers/execution.worker'

export async function hitlRoutes(app: FastifyInstance) {
  // GET /hitl/pending — list all artifacts awaiting approval for this tenant
  app.get('/hitl/pending', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }

    const runs = await prisma.workflowRun.findMany({
      where:   { tenantId, phase: 'awaiting_approval' },
      include: {
        artifacts: { orderBy: { step: 'asc' } },
        workflow:  { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    })

    return reply.send(runs.map((r) => ({
      runId:        r.id,
      workflowName: r.workflow.name,
      externalId:   r.externalId,
      externalType: r.externalType,
      context:      r.context,
      artifacts:    r.artifacts,
      createdAt:    r.createdAt,
    })))
  })

  // POST /hitl/:artifactId/approve
  app.post('/hitl/:artifactId/approve', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId, userId } = req.user as { tenantId: string; userId: string }
    const { artifactId } = req.params as { artifactId: string }
    const { feedback } = (req.body as { feedback?: string }) ?? {}

    const artifact = await prisma.agentArtifact.findFirst({
      where: { id: artifactId, run: { tenantId } },
    })
    if (!artifact) return reply.status(404).send({ error: 'Artifact not found' })

    await prisma.agentArtifact.update({
      where: { id: artifactId },
      data: { approved: true, feedback, approvedBy: userId, approvedAt: new Date() },
    })

    // Check if all artifacts in this run are now approved
    const run = await prisma.workflowRun.findUniqueOrThrow({
      where: { id: artifact.runId },
      include: { artifacts: true },
    })

    const allApproved = run.artifacts.every((a) => a.id === artifactId ? true : a.approved)

    if (allApproved) {
      await prisma.workflowRun.update({
        where: { id: run.id },
        data: { phase: 'complete', completedAt: new Date() },
      })
      if (run.webhookUrl) await notifyWebhook(run as Parameters<typeof notifyWebhook>[0], 'complete')
    }

    return reply.send({ ok: true, runPhase: allApproved ? 'complete' : 'awaiting_approval' })
  })

  // POST /hitl/:artifactId/reject
  app.post('/hitl/:artifactId/reject', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { artifactId } = req.params as { artifactId: string }
    const { feedback } = (req.body as { feedback?: string }) ?? {}

    const artifact = await prisma.agentArtifact.findFirst({
      where: { id: artifactId, run: { tenantId } },
    })
    if (!artifact) return reply.status(404).send({ error: 'Artifact not found' })

    await prisma.workflowRun.update({
      where: { id: artifact.runId },
      data:  { phase: 'failed', error: `Rejected by human: ${feedback ?? 'no feedback'}`, completedAt: new Date() },
    })

    return reply.send({ ok: true })
  })
}