import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'

const NodeSchema = z.object({
  id:           z.string(),
  nodeType:     z.enum(['agent', 'connector']),
  agentId:      z.string().optional(),
  connectorId:  z.string().optional(),
  x:            z.number(),
  y:            z.number(),
})

const EdgeSchema = z.object({
  id:           z.string(),
  sourceNodeId: z.string(),
  targetNodeId: z.string(),
})

const WorkflowBody = z.object({
  name:               z.string().min(1),
  orchestratorNodeId: z.string().nullable().optional(),
  nodes:              z.array(NodeSchema).default([]),
  edges:              z.array(EdgeSchema).default([]),
})

const auth = (app: FastifyInstance) => ({ onRequest: [app.authenticate] })

export async function workflowsRoutes(app: FastifyInstance) {
  app.get('/workflows', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const workflows = await prisma.workflowDefinition.findMany({
      where:   { tenantId },
      orderBy: { createdAt: 'asc' },
    })
    return reply.send(workflows)
  })

  app.post('/workflows', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const body = WorkflowBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const wf = await prisma.workflowDefinition.create({
      data: {
        tenantId,
        name:               body.data.name,
        orchestratorNodeId: body.data.orchestratorNodeId ?? null,
        nodes:              body.data.nodes,
        edges:              body.data.edges,
      },
    })
    return reply.status(201).send(wf)
  })

  app.patch('/workflows/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }
    const body = WorkflowBody.partial().safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const existing = await prisma.workflowDefinition.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    const updated = await prisma.workflowDefinition.update({
      where: { id },
      data:  body.data,
    })
    return reply.send(updated)
  })

  app.delete('/workflows/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }

    const existing = await prisma.workflowDefinition.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    await prisma.workflowDefinition.delete({ where: { id } })
    return reply.status(204).send()
  })
}
