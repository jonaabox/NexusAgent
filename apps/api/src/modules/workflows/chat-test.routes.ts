import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { startWorkflowRun, WorkflowNotFoundError } from './services/run-workflow.service'

const ChatTestBody = z.object({
  message: z.string().min(1),
  history: z.array(z.object({
    role:    z.enum(['user', 'assistant']),
    content: z.string(),
  })).default([]),
})

export async function chatTestRoutes(app: FastifyInstance) {
  // POST /workflows/:id/test-chat — run the real workflow engine for one chat turn
  app.post('/workflows/:id/test-chat', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id: workflowId } = req.params as { id: string }

    const body = ChatTestBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    try {
      const result = await startWorkflowRun({
        tenantId,
        workflowId,
        context: {
          triggerType: 'test-chat',
          entityType:  'test-chat',
          data: {
            message:             body.data.message,
            conversationHistory: body.data.history,
          },
        },
      })
      return reply.status(202).send(result)
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return reply.status(404).send({ error: 'Workflow not found' })
      throw err
    }
  })
}
