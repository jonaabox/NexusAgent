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

    // Confirmar que el run sigue esperando aprobación ANTES de tocar el
    // artefacto (QA N1): si ya no está en `awaiting_approval` (por ejemplo el
    // barrido ya lo marcó `failed`), cortamos acá con 409 y no escribimos
    // nada — ni siquiera cuando el artefacto que se aprueba no es el último
    // pendiente, caso que antes se colaba sin ningún chequeo de fase.
    const run = await prisma.workflowRun.findFirst({
      where: { id: artifact.runId, tenantId, phase: 'awaiting_approval' },
      include: { artifacts: true },
    })
    if (!run) {
      return reply.status(409).send({
        error: 'Este run ya no está en curso (probablemente el barrido de runs colgados lo marcó failed); no se puede aprobar.',
      })
    }

    await prisma.agentArtifact.update({
      where: { id: artifactId },
      data: { approved: true, feedback, approvedBy: userId, approvedAt: new Date() },
    })

    // Check if all artifacts in this run are now approved
    const allApproved = run.artifacts.every((a) => a.id === artifactId ? true : a.approved)

    if (allApproved) {
      // Condicional a que el run siga esperando aprobación (ADR 0004 / QA H1):
      // entre la lectura de arriba y esta escritura sigue habiendo una ventana
      // (aunque mínima, sin ningún `await` de red entremedio salvo la propia
      // escritura del artefacto) para que el barrido gane de mano — no lo
      // pisamos a `complete` ni disparamos un webhook con artefactos que ya
      // se consideraron incompletos.
      const finalize = await prisma.workflowRun.updateMany({
        where: { id: run.id, tenantId, phase: 'awaiting_approval' },
        data:  { phase: 'complete', completedAt: new Date() },
      })
      if (finalize.count === 0) {
        return reply.status(409).send({
          error: 'Este run ya no está en curso (probablemente el barrido de runs colgados lo marcó failed); no se puede aprobar.',
        })
      }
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

    // Condicional a que el run siga esperando aprobación (ADR 0004 / QA H1,
    // espejo del approve): si el barrido ya lo marcó `failed`, no lo pisamos
    // (mismo `error` final, pero no queremos reemplazar la causa real del
    // barrido por "Rejected by human" cuando nadie llegó a rechazarlo a tiempo).
    // A diferencia de approve, reject no escribe el `agentArtifact` (no hay
    // campo de "rechazado" persistido hoy): la única escritura es esta, así
    // que el chequeo de fase de por sí ya corre antes de cualquier escritura
    // — no hace falta el reordenamiento de QA N1 acá.
    const rejected = await prisma.workflowRun.updateMany({
      where: { id: artifact.runId, tenantId, phase: 'awaiting_approval' },
      data:  { phase: 'failed', error: `Rejected by human: ${feedback ?? 'no feedback'}`, completedAt: new Date() },
    })
    if (rejected.count === 0) {
      return reply.status(409).send({
        error: 'Este run ya no está en curso (probablemente el barrido de runs colgados lo marcó failed); no se puede rechazar.',
      })
    }

    return reply.send({ ok: true })
  })
}