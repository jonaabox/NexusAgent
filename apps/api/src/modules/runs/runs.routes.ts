import type { FastifyInstance } from 'fastify'
import { prisma } from '../../config/database'

export async function runsRoutes(app: FastifyInstance) {
  app.get('/runs', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }

    const runs = await prisma.workflowRun.findMany({
      where:   { tenantId },
      include: { workflow: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take:    100,
    })

    return reply.send(runs.map((r) => ({
      id:           r.id,
      workflowId:   r.workflowId,
      workflowName: r.workflow.name,
      phase:        r.phase,
      externalId:   r.externalId,
      externalType: r.externalType,
      currentStep:  r.currentStep,
      error:        r.error,
      parentRunId:  r.parentRunId,
      haltedAtNodeId: r.haltedAtNodeId,
      createdAt:    r.createdAt,
      completedAt:  r.completedAt,
    })))
  })

  app.get('/runs/:id', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id } = req.params as { id: string }

    const run = await prisma.workflowRun.findFirst({
      where:   { id, tenantId },
      include: { artifacts: { orderBy: { step: 'asc' } } },
    })
    if (!run) return reply.status(404).send({ error: 'Run not found' })

    return reply.send({
      runId:       run.id,
      phase:       run.phase,
      currentStep: run.currentStep,
      error:       run.error,
      parentRunId: run.parentRunId,
      ancestorRunIds: run.ancestorRunIds,
      startFromNodeId: run.startFromNodeId,
      haltedAtNodeId: run.haltedAtNodeId,
      gateDecidedBy: run.gateDecidedBy,
      gateFeedback:  run.gateFeedback,
      artifacts:   run.artifacts.map((a) => ({
        step:      a.step,
        nodeId:    a.nodeId,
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
