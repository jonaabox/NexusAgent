import { Worker, type Job } from 'bullmq'
import type { AgentTemplate as PrismaAgentTemplate } from '@prisma/client'
import { redis } from '../../../config/redis'
import { prisma } from '../../../config/database'
import {
  createLLMProvider,
  buildSystemPrompt,
  getWorkflowExecutionSequence,
  sendWebhookCallback,
  type WorkflowContext,
  type ResolvedModelConfig,
  type WorkflowDefinition,
} from '@nexus/agent-core'
import {
  resolveAgentModelConfig,
  MissingSecretError,
  SecretDecryptionError,
} from '../../../utils/secrets'

export const EXECUTION_QUEUE = 'nexus-workflow-execution'

export interface ExecutionJob {
  runId:      string
  tenantId:   string
  workflowId: string
}

export const executionWorker = new Worker<ExecutionJob>(
  EXECUTION_QUEUE,
  async (job: Job<ExecutionJob>) => {
    const { runId, tenantId, workflowId } = job.data

    // 1. Load run + workflow from DB (siempre acotado por tenantId: invariante 1)
    const run = await prisma.workflowRun.findFirstOrThrow({
      where: { id: runId, tenantId },
      include: { artifacts: true },
    })
    const wfRecord = await prisma.workflowDefinition.findFirstOrThrow({
      where: { id: workflowId, tenantId },
    })

    const wf = {
      ...wfRecord,
      nodes: wfRecord.nodes as WorkflowDefinition['nodes'],
      edges: wfRecord.edges as WorkflowDefinition['edges'],
    } as WorkflowDefinition

    const context = run.context as WorkflowContext

    // 2. Get ordered agent sequence
    const agentIds = getWorkflowExecutionSequence(wf)
    if (agentIds.length === 0) {
      await failRun(runId, tenantId, 'Workflow has no agent sequence (no orchestrator set?)')
      return
    }

    // 3. Pre-vuelo: resolver todos los agentes de la secuencia y descifrar sus
    // claves de modelo ANTES de marcar el run "running" y gastar cuota del
    // proveedor. Una sola query para toda la secuencia (D5/ADR 0003).
    const agents = await prisma.agentTemplate.findMany({
      where: { id: { in: agentIds }, tenantId },
    })
    const agentsById = new Map<string, PrismaAgentTemplate>(agents.map((a) => [a.id, a]))

    const resolvedConfigs = new Map<string, ResolvedModelConfig>()
    for (const agentId of agentIds) {
      const agent = agentsById.get(agentId)
      if (!agent) {
        await failRun(runId, tenantId, `El nodo apunta al agente ${agentId}, que no existe en este tenant`)
        return
      }
      if (resolvedConfigs.has(agentId)) continue // el mismo agente puede aparecer en más de un nodo

      try {
        resolvedConfigs.set(agentId, resolveAgentModelConfig(agent))
      } catch (err) {
        if (err instanceof MissingSecretError) {
          await failRun(
            runId,
            tenantId,
            `El agente ${agent.name} (${agent.id}) no tiene clave de modelo configurada. Cargala en el panel de agentes.`,
          )
          return
        }
        if (err instanceof SecretDecryptionError) {
          await failRun(
            runId,
            tenantId,
            `No se pudo descifrar la clave del modelo del agente ${agent.name} (${agent.id}). Puede que FIELD_ENCRYPTION_KEY haya cambiado; volvé a cargar la clave.`,
          )
          return
        }
        throw err
      }
    }

    // 4. Reclamar el run: la fase es el lease (ADR 0004). Si otro ejecutor ya lo
    // tomó, ya lo barrió el sweeper, o ya terminó, count === 0 y salimos sin
    // gastar cuota del proveedor ni duplicar artefactos.
    const claim = await prisma.workflowRun.updateMany({
      where: { id: runId, tenantId, phase: 'queued' },
      data:  { phase: 'running' },
    })
    if (claim.count === 0) return

    // 5. Execute each agent in sequence
    let previousContent = ''

    for (let step = 0; step < agentIds.length; step++) {
      const agentId = agentIds[step]
      const agent = agentsById.get(agentId)!
      const modelConfig = resolvedConfigs.get(agentId)!

      // Load skills
      const skills = await prisma.agentSkill.findMany({
        where: { id: { in: agent.skillIds }, tenantId },
      })

      // Build prompt with context + previous step output
      const systemPrompt = buildSystemPrompt(
        agent.systemPrompt,
        skills,
        {
          ...context.data,
          triggerType:    context.triggerType,
          entityType:     context.entityType,
          entityId:       context.entityId,
          previousOutput: previousContent || undefined,
        },
      )

      // Call LLM. deadlineMs 240s: un run asincrónico tolera más tiempo que
      // una request HTTP sincrónica (ver ADR 0002).
      const provider = createLLMProvider(modelConfig, { deadlineMs: 240_000 })
      const response = await provider.complete(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user',   content: previousContent
            ? `Continuando el flujo (paso ${step + 1}). El paso anterior produjo:\n\n${previousContent}\n\nAhora completá tu tarea.`
            : 'Procesá el contexto provisto y completá tu tarea.' },
        ],
        // Sin esto, los mensajes de causa de `ProviderError` que sugieren
        // "bajá maxTokens en la configuración del agente" ante un timeout o
        // un bad_request eran falsos: el provider caía a sus defaults
        // hardcodeados y nunca veía el `maxTokens`/`temperature`/`topP` que
        // el agente tiene configurado (QA H4).
        {
          maxTokens:   modelConfig.maxTokens,
          temperature: modelConfig.temperature,
          topP:        modelConfig.topP,
        },
      )

      // Save artifact
      const artifact = await prisma.agentArtifact.create({
        data: {
          runId,
          agentId:   agent.id,
          agentName: agent.name,
          agentRole: agent.roleName,
          step,
          content:   response.content,
          approved:  false,
        },
      })

      previousContent = response.content

      // Avanzar el paso: condicional al lease. Si el barrido de runs colgados
      // ganó de mano (count === 0), salimos sin ejecutar más pasos ni volver a
      // llamar al proveedor — el run ya quedó `failed`.
      const advance = await prisma.workflowRun.updateMany({
        where: { id: runId, phase: 'running' },
        data:  { currentStep: step + 1 },
      })
      if (advance.count === 0) return

      // Check if this agent requires HITL approval
      // (Future: configurable per agent. For now: if it's the last step, mark awaiting approval)
      if (step === agentIds.length - 1) {
        // Test-chat runs auto-approve: a human is already watching the reply live in the
        // chat UI, and this trigger type is never used for real production runs.
        if (context.triggerType === 'test-chat') {
          await prisma.agentArtifact.updateMany({
            where: { runId },
            data:  { approved: true, approvedBy: 'test-chat', approvedAt: new Date() },
          })
          // Condicional al lease (QA H4): consistente con el reclamo y el avance
          // de paso — si el barrido ya ganó de mano, no pisamos su `failed`.
          await prisma.workflowRun.updateMany({
            where: { id: runId, phase: 'running' },
            data:  { phase: 'complete', completedAt: new Date() },
          })
          return
        }

        // Condicional al lease (QA H4), mismo patrón que el reclamo y el avance
        // de paso. Solo notificamos el webhook si la transición realmente
        // ocurrió: si el barrido ya marcó `failed` este run, no tiene sentido
        // avisar "awaiting_approval" sobre un run que ya no lo está.
        const toApproval = await prisma.workflowRun.updateMany({
          where: { id: runId, phase: 'running' },
          data:  { phase: 'awaiting_approval' },
        })
        // Notify via webhook that HITL is needed (partial completion)
        if (toApproval.count > 0 && run.webhookUrl) {
          await notifyWebhook(run, 'awaiting_approval')
        }
        return  // Worker exits here; HITL route will complete the run
      }
    }
  },
  { connection: redis, concurrency: 5 },
)

executionWorker.on('failed', (job, err) => {
  if (job) failRun(job.data.runId, job.data.tenantId, err.message).catch(console.error)
})

// ── Helpers ───────────────────────────────────────────────────────────────────

async function failRun(runId: string, tenantId: string, error: string) {
  // Condicional al lease (ADR 0004) y acotado por tenantId (invariante 1, QA
  // H2): si el run ya salió de queued/running (por ejemplo el sweeper ya lo
  // marcó failed, o ya llegó a awaiting_approval/complete), no lo pisamos; y
  // un `runId` que no pertenece a este tenant nunca se toca, aunque hoy el
  // único productor de jobs siempre encola el par runId/tenantId consistente.
  await prisma.workflowRun.updateMany({
    where: { id: runId, tenantId, phase: { in: ['queued', 'running'] } },
    data:  { phase: 'failed', error, completedAt: new Date() },
  })
}

async function notifyWebhook(
  run: { id: string; workflowId: string; externalId: string | null; externalType: string | null; webhookUrl: string | null; webhookSecret: string | null },
  phase: string,
) {
  if (!run.webhookUrl) return

  const artifacts = await prisma.agentArtifact.findMany({ where: { runId: run.id } })

  await sendWebhookCallback(run.webhookUrl, run.webhookSecret ?? undefined, {
    runId:        run.id,
    workflowId:   run.workflowId,
    phase:        phase as 'awaiting_approval' | 'complete' | 'failed',
    externalId:   run.externalId ?? undefined,
    externalType: run.externalType ?? undefined,
    artifacts:    artifacts.map((a) => ({
      step:      a.step,
      agentName: a.agentName,
      agentRole: a.agentRole,
      content:   a.content,
      approved:  a.approved,
    })),
    completedAt: new Date().toISOString(),
  })
}

export { notifyWebhook }
