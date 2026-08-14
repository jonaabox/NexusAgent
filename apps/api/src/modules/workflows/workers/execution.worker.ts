import { Worker, type Job } from 'bullmq'
import { redis } from '../../../config/redis'
import { prisma } from '../../../config/database'
import {
  createLLMProvider,
  buildSystemPrompt,
  getWorkflowExecutionSequence,
  sendWebhookCallback,
  type WorkflowContext,
  type AgentModelConfig,
  type WorkflowDefinition,
} from '@nexus/agent-core'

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

    // 1. Load run + workflow from DB
    const run = await prisma.workflowRun.findUniqueOrThrow({
      where: { id: runId },
      include: { artifacts: true },
    })
    const wfRecord = await prisma.workflowDefinition.findUniqueOrThrow({
      where: { id: workflowId },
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
      await failRun(runId, 'Workflow has no agent sequence (no orchestrator set?)')
      return
    }

    // 3. Mark as running
    await prisma.workflowRun.update({ where: { id: runId }, data: { phase: 'running' } })

    // 4. Execute each agent in sequence
    let previousContent = ''

    for (let step = 0; step < agentIds.length; step++) {
      const agentId = agentIds[step]

      const agent = await prisma.agentTemplate.findFirst({
        where: { id: agentId, tenantId },
      })
      if (!agent) {
        await failRun(runId, `Agent ${agentId} not found in tenant ${tenantId}`)
        return
      }

      // Load skills
      const skills = await prisma.agentSkill.findMany({
        where: { id: { in: agent.skillIds }, tenantId },
      })

      // Build prompt with context + previous step output
      const modelConfig = agent.modelConfig as AgentModelConfig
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

      // Call LLM
      const provider = createLLMProvider(modelConfig)
      const response = await provider.complete([
        { role: 'system', content: systemPrompt },
        { role: 'user',   content: previousContent
          ? `Continuando el flujo (paso ${step + 1}). El paso anterior produjo:\n\n${previousContent}\n\nAhora completá tu tarea.`
          : 'Procesá el contexto provisto y completá tu tarea.' },
      ])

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

      // Update run step
      await prisma.workflowRun.update({
        where: { id: runId },
        data:  { currentStep: step + 1 },
      })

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
          await prisma.workflowRun.update({
            where: { id: runId },
            data:  { phase: 'complete', completedAt: new Date() },
          })
          return
        }

        await prisma.workflowRun.update({
          where: { id: runId },
          data:  { phase: 'awaiting_approval' },
        })
        // Notify via webhook that HITL is needed (partial completion)
        if (run.webhookUrl) {
          await notifyWebhook(run, 'awaiting_approval')
        }
        return  // Worker exits here; HITL route will complete the run
      }
    }
  },
  { connection: redis, concurrency: 5 },
)

executionWorker.on('failed', async (job, err) => {
  if (job) await failRun(job.data.runId, err.message)
})

// ── Helpers ───────────────────────────────────────────────────────────────────

async function failRun(runId: string, error: string) {
  await prisma.workflowRun.update({
    where: { id: runId },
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