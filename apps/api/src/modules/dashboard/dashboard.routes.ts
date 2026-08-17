import type { FastifyInstance } from 'fastify'
import { prisma } from '../../config/database'

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/dashboard/stats', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }

    const today = new Date()
    today.setHours(0, 0, 0, 0)

    const [totalAgents, totalWorkflows, runsToday, pendingHitl] = await Promise.all([
      prisma.agentTemplate.count({ where: { tenantId } }),
      prisma.workflowDefinition.count({ where: { tenantId } }),
      prisma.workflowRun.count({ where: { tenantId, createdAt: { gte: today } } }),
      prisma.workflowRun.count({
        where: {
          tenantId,
          phase: { in: ['awaiting_approval', 'awaiting_gate'] },
        },
      }),
    ])

    return reply.send({ totalAgents, totalWorkflows, runsToday, pendingHitl })
  })
}
