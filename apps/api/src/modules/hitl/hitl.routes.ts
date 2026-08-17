/**
 * HITL (Human-in-the-Loop) routes.
 * Human agents approve or reject artifacts before they're sent via connectors,
 * y aprueban o rechazan compuertas de aprobación que cortan un flujo en dos
 * runs (ADR 0010). Puede llamarse desde la UI de NexusAgent o desde el
 * dashboard propio de InmueblePro.
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { notifyWebhook } from '../workflows/workers/execution.worker'
import { createRun, enqueue } from '../workflows/services/run-workflow.service'
import type { WorkflowContext, WorkflowNode } from '@nexus/agent-core'

const GateDecisionBody = z.object({
  feedback: z.string().max(2000).optional(),
})

const GATE_NOT_WAITING_ERROR =
  'Este run no está esperando la aprobación de una compuerta (ya se aprobó, se rechazó, o el barrido lo cerró).'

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
      artifacts:    r.artifacts.map((a) => ({
        id:        a.id,
        step:      a.step,
        nodeId:    a.nodeId,
        agentName: a.agentName,
        agentRole: a.agentRole,
        content:   a.content,
        approved:  a.approved,
      })),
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

  // GET /hitl/gates — list all runs awaiting gate decision for this tenant.
  //
  // Hoy la aprueba cualquier usuario autenticado del tenant; el filtro por
  // rol es 1.16, atado a 3.7.
  app.get('/hitl/gates', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }

    const runs = await prisma.workflowRun.findMany({
      where:   { tenantId, phase: 'awaiting_gate' },
      include: {
        artifacts: { orderBy: { step: 'asc' } },
        workflow:  { select: { name: true, nodes: true } },
      },
      orderBy: { createdAt: 'desc' },
    })

    return reply.send(runs.map((r) => {
      const nodes = (r.workflow.nodes as unknown as WorkflowNode[]) ?? []
      const gateNode = nodes.find((n) => n.id === r.haltedAtNodeId)
      return {
        runId:           r.id,
        workflowId:      r.workflowId,
        workflowName:    r.workflow.name,
        gateNodeId:      r.haltedAtNodeId,
        approvalMessage: gateNode?.approvalMessage ?? null,
        externalId:      r.externalId,
        externalType:    r.externalType,
        context:         r.context,
        parentRunId:     r.parentRunId,
        ancestorRunIds:  r.ancestorRunIds,
        artifacts:       r.artifacts.map((a) => ({
          id:        a.id,
          step:      a.step,
          nodeId:    a.nodeId,
          agentName: a.agentName,
          agentRole: a.agentRole,
          content:   a.content,
          approved:  a.approved,
        })),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }
    }))
  })

  // POST /hitl/gates/:runId/approve — approve the gate and chain the child run.
  //
  // Reclamo del padre, firma de sus artefactos y creación del run hijo viven
  // en UNA sola transacción (ver `createRun` en run-workflow.service.ts): si
  // el hijo no se puede crear, la transacción entera hace rollback y el padre
  // queda `awaiting_gate` de nuevo — nunca `complete` sin hijo. El `enqueue`
  // del job va DESPUÉS del commit: si el proceso muere entre el commit y el
  // encolado, el hijo queda `queued` sin job y el barrido de runs colgados lo
  // cierra con causa legible, sin compensación manual.
  app.post('/hitl/gates/:runId/approve', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId, userId } = req.user as { tenantId: string; userId: string }
    const { runId } = req.params as { runId: string }

    const body = GateDecisionBody.safeParse(req.body ?? {})
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const run = await prisma.workflowRun.findFirst({
      where: { id: runId, tenantId },
    })
    if (!run) return reply.status(404).send({ error: 'Run not found' })
    if (run.phase !== 'awaiting_gate') {
      return reply.status(409).send({ error: GATE_NOT_WAITING_ERROR })
    }
    if (!run.haltedAtNodeId) {
      return reply.status(409).send({
        error: 'Este run está en awaiting_gate sin nodo de compuerta registrado; no se puede continuar.',
      })
    }

    const result = await prisma.$transaction(async (tx) => {
      const claim = await tx.workflowRun.updateMany({
        where: { id: run.id, tenantId, phase: 'awaiting_gate' },
        data: {
          phase:         'complete',
          gateDecidedBy: userId,
          gateFeedback:  body.data.feedback ?? null,
        },
      })
      // Otro request ganó la carrera (doble aprobación, o el barrido de 7
      // días cerró la compuerta entre la lectura de arriba y acá): no
      // creamos ningún hijo ni tocamos ningún artefacto.
      if (claim.count === 0) return null

      // Firmar el tramo del padre: la aprobación de la compuerta aprueba
      // también los `AgentArtifact` sin firmar de ese tramo (ADR 0010) — la
      // firma es sobre el tramo, no sobre cada artefacto.
      await tx.agentArtifact.updateMany({
        where: { runId: run.id, approved: false },
        data:  { approved: true, approvedBy: userId, approvedAt: new Date() },
      })

      const child = await createRun(tx, {
        tenantId,
        workflowId: run.workflowId,
        context:    run.context as unknown as WorkflowContext,
        webhookUrl: run.webhookUrl ?? undefined,
        webhookSecret: run.webhookSecret ?? undefined,
        parent: {
          runId:           run.id,
          startFromNodeId: run.haltedAtNodeId!,
          ancestorRunIds:  [...run.ancestorRunIds, run.id],
        },
      })
      return child
    })

    if (!result) return reply.status(409).send({ error: GATE_NOT_WAITING_ERROR })

    // Fuera de la transacción, después del commit (ver comentario de la ruta).
    await enqueue({ runId: result.runId, tenantId, workflowId: run.workflowId })

    // No se dispara el webhook del padre acá: decirle `complete` al
    // integrador mientras el flujo lógico sigue corriendo sería mentira. El
    // hijo notifica cuando termine, y lleva `parentRunId` para correlacionar.
    return reply.send({
      ok:          true,
      runId:       run.id,
      gateNodeId:  run.haltedAtNodeId,
      childRunId:  result.runId,
      childPhase:  'queued',
    })
  })

  // POST /hitl/gates/:runId/reject — reject the gate and mark the run as failed.
  // El rechazo es definitivo: no hay hijo, y los artefactos del padre quedan
  // sin firmar porque nadie los aprobó.
  app.post('/hitl/gates/:runId/reject', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { tenantId, userId } = req.user as { tenantId: string; userId: string }
    const { runId } = req.params as { runId: string }

    const body = GateDecisionBody.safeParse(req.body ?? {})
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const run = await prisma.workflowRun.findFirst({
      where: { id: runId, tenantId },
    })
    if (!run) return reply.status(404).send({ error: 'Run not found' })
    if (run.phase !== 'awaiting_gate') {
      return reply.status(409).send({ error: GATE_NOT_WAITING_ERROR })
    }
    if (!run.haltedAtNodeId) {
      return reply.status(409).send({
        error: 'Este run está en awaiting_gate sin nodo de compuerta registrado; no se puede continuar.',
      })
    }

    const errorMessage =
      `Compuerta rechazada en el nodo ${run.haltedAtNodeId} por el usuario ${userId}: ${body.data.feedback ?? 'sin comentario'}`
        .slice(0, 1000)

    // No toca `completedAt`: ya se escribió al cortar en la compuerta.
    const rejected = await prisma.workflowRun.updateMany({
      where: { id: run.id, tenantId, phase: 'awaiting_gate' },
      data: {
        phase:         'failed',
        error:         errorMessage,
        gateDecidedBy: userId,
        gateFeedback:  body.data.feedback ?? null,
      },
    })
    if (rejected.count === 0) return reply.status(409).send({ error: GATE_NOT_WAITING_ERROR })

    if (run.webhookUrl) {
      await notifyWebhook(
        { ...run, error: errorMessage },
        'failed',
      )
    }

    return reply.send({ ok: true, runId: run.id, gateNodeId: run.haltedAtNodeId })
  })
}
