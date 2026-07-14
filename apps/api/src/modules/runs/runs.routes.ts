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
      createdAt:    r.createdAt,
      completedAt:  r.completedAt,
    })))
  })
}
