import { Queue } from 'bullmq'
import { redis } from '../../../config/redis'
import { prisma } from '../../../config/database'
import { EXECUTION_QUEUE } from '../workers/execution.worker'
import type { WorkflowContext, RunPhase } from '@nexus/agent-core'

export const executionQueue = new Queue(EXECUTION_QUEUE, { connection: redis })

export class WorkflowNotFoundError extends Error {}

export async function startWorkflowRun(params: {
  tenantId:   string
  workflowId: string
  context:    WorkflowContext
  webhookUrl?: string
  webhookSecret?: string
  idempotencyKey?: string
  /** Sólo al continuar tras aprobar una compuerta (ADR 0010). */
  parent?: { runId: string; startFromNodeId: string; ancestorRunIds: string[] }
}): Promise<{ runId: string; phase: RunPhase; message: string }> {
  const workflow = await prisma.workflowDefinition.findFirst({
    where: { id: params.workflowId, tenantId: params.tenantId },
  })
  if (!workflow) throw new WorkflowNotFoundError(params.workflowId)

  const run = await prisma.workflowRun.create({
    data: {
      tenantId:      params.tenantId,
      workflowId:    workflow.id,
      externalId:    params.context.entityId,
      externalType:  params.context.entityType,
      context:       params.context,
      webhookUrl:    params.webhookUrl,
      webhookSecret: params.webhookSecret,
      phase:         'queued',
      idempotencyKey: params.idempotencyKey,
      parentRunId:     params.parent?.runId,
      startFromNodeId: params.parent?.startFromNodeId,
      ancestorRunIds:  params.parent?.ancestorRunIds ?? [],
    },
  })

  await executionQueue.add('execute', {
    runId:      run.id,
    tenantId:   params.tenantId,
    workflowId: workflow.id,
  })

  return { runId: run.id, phase: 'queued', message: 'Workflow queued for execution' }
}
