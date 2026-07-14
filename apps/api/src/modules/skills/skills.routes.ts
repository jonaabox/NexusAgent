import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'

const SkillBody = z.object({
  name:    z.string().min(1),
  content: z.string().min(1),
})

const auth = (app: FastifyInstance) => ({ onRequest: [app.authenticate] })

export async function skillsRoutes(app: FastifyInstance) {
  app.get('/skills', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const skills = await prisma.agentSkill.findMany({
      where:   { tenantId },
      orderBy: { createdAt: 'asc' },
    })
    return reply.send(skills)
  })

  app.post('/skills', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const body = SkillBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const skill = await prisma.agentSkill.create({
      data: { tenantId, ...body.data },
    })
    return reply.status(201).send(skill)
  })

  app.delete('/skills/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }

    const existing = await prisma.agentSkill.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    await prisma.agentSkill.delete({ where: { id } })
    return reply.status(204).send()
  })
}
