import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'

const AgentBody = z.object({
  name:         z.string().min(1),
  roleName:     z.string().min(1),
  systemPrompt: z.string().min(1),
  modelId:      z.string().min(1),
  modelConfig:  z.record(z.unknown()),
  skillIds:     z.array(z.string()).default([]),
})

const auth = (app: FastifyInstance) => ({ onRequest: [app.authenticate] })

export async function agentsRoutes(app: FastifyInstance) {
  app.get('/agents', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const agents = await prisma.agentTemplate.findMany({
      where:   { tenantId },
      orderBy: { createdAt: 'asc' },
    })
    return reply.send(agents)
  })

  app.post('/agents', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const body = AgentBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const agent = await prisma.agentTemplate.create({
      data: { tenantId, ...body.data },
    })
    return reply.status(201).send(agent)
  })

  app.patch('/agents/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }
    const body = AgentBody.partial().safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const existing = await prisma.agentTemplate.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    const updated = await prisma.agentTemplate.update({ where: { id }, data: body.data })
    return reply.send(updated)
  })

  app.delete('/agents/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }

    const existing = await prisma.agentTemplate.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    await prisma.agentTemplate.delete({ where: { id } })
    return reply.status(204).send()
  })
}
