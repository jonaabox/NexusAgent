import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { getWorkflowExecutionOrder, describeCycle, type WorkflowNode, type WorkflowEdge } from '@nexus/agent-core'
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

// .max(500): protección contra un body enorme que haga que el algoritmo
// O(V²+V·E) de getWorkflowExecutionOrder bloquee el event loop (ADR 0007).
const WorkflowBody = z.object({
  name:               z.string().min(1),
  orchestratorNodeId: z.string().nullable().optional(),
  nodes:              z.array(NodeSchema).max(500).default([]),
  edges:              z.array(EdgeSchema).max(500).default([]),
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

    // Único motivo de rechazo al guardar: un ciclo (ADR 0007). Misma función
    // que usa el worker (ADR 0005) — sin reimplementar la detección. Nodos
    // huérfanos, orquestador inexistente, aristas colgando: alcance de 1.5.
    const orderResult = getWorkflowExecutionOrder({
      nodes:              body.data.nodes,
      edges:              body.data.edges,
      orchestratorNodeId: body.data.orchestratorNodeId ?? null,
    })
    if (!orderResult.ok) {
      return reply.status(400).send({
        error:          describeCycle(orderResult.blockedNodeIds),
        code:           'workflow_cycle',
        blockedNodeIds: orderResult.blockedNodeIds,
      })
    }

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

    // La validación de ciclo corre SOLO si el body toca el grafo (`nodes`,
    // `edges` u `orchestratorNodeId`) — un `PATCH` que solo cambia `name` no
    // recalcula nada, ni siquiera sobre un flujo persistido que ya tuviera
    // un ciclo (ADR 0007). `'clave' in body.data` distingue "ausente" de
    // cualquier otro valor: `.partial()` descarta el `.default([])`, así que
    // una clave ausente en el body directamente no aparece en `body.data`
    // (verificado — ver ADR 0007).
    const touchesGraph =
      'nodes' in body.data || 'edges' in body.data || 'orchestratorNodeId' in body.data

    if (touchesGraph) {
      // Fusión con lo persistido DESPUÉS del findFirst por id+tenantId de
      // arriba, para no filtrar entre tenants. `orchestratorNodeId` no usa
      // `??`: `null` es una desasignación legítima, distinta de "no vino en
      // el body" (que conserva lo existente).
      const graph = {
        nodes:              body.data.nodes ?? (existing.nodes as unknown as WorkflowNode[]),
        edges:              body.data.edges ?? (existing.edges as unknown as WorkflowEdge[]),
        orchestratorNodeId: 'orchestratorNodeId' in body.data
          ? body.data.orchestratorNodeId ?? null
          : existing.orchestratorNodeId,
      }
      const orderResult = getWorkflowExecutionOrder(graph)
      if (!orderResult.ok) {
        return reply.status(400).send({
          error:          describeCycle(orderResult.blockedNodeIds),
          code:           'workflow_cycle',
          blockedNodeIds: orderResult.blockedNodeIds,
        })
      }
    }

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
