import { Queue } from 'bullmq'
import type { Prisma } from '@prisma/client'
import { redis } from '../../../config/redis'
import { prisma } from '../../../config/database'
import { EXECUTION_QUEUE } from '../workers/execution.worker'
import type { WorkflowContext, RunPhase } from '@nexus/agent-core'

export const executionQueue = new Queue(EXECUTION_QUEUE, { connection: redis })

export class WorkflowNotFoundError extends Error {}

/**
 * Crea la fila de `WorkflowRun` usando el cliente de transacción `tx` de un
 * caller externo, sin encolar nada (ADR 0010). Separada de `enqueue` para que
 * `POST /hitl/gates/:runId/approve` pueda crear el run hijo DENTRO de la
 * misma transacción que reclama la compuerta del padre, y recién encolar el
 * job después del commit — así un fallo de Prisma antes de confirmar deja el
 * padre intacto en `awaiting_gate` en vez de un `complete` mentiroso sin hijo.
 */
export async function createRun(
  tx: Prisma.TransactionClient,
  params: {
    tenantId:   string
    workflowId: string
    context:    WorkflowContext
    webhookUrl?: string
    webhookSecret?: string
    idempotencyKey?: string
    /** Sólo al continuar tras aprobar una compuerta (ADR 0010). */
    parent?: { runId: string; startFromNodeId: string; ancestorRunIds: string[] }
  },
): Promise<{ runId: string; phase: RunPhase; message: string }> {
  const workflow = await tx.workflowDefinition.findFirst({
    where: { id: params.workflowId, tenantId: params.tenantId },
  })
  if (!workflow) throw new WorkflowNotFoundError(params.workflowId)

  const run = await tx.workflowRun.create({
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

  return { runId: run.id, phase: 'queued', message: 'Workflow queued for execution' }
}

/**
 * Encola el job de ejecución para un run ya creado. Se llama SIEMPRE después
 * del commit de la transacción que creó la fila (ver `createRun`): si el
 * proceso muriera entre el commit y este `enqueue`, el run queda `queued` sin
 * job y el barrido de runs colgados (30 minutos) lo cierra con causa legible
 * — no hace falta ninguna compensación manual. `tenantId`/`workflowId` viajan
 * en el job porque `ExecutionJob` los necesita: el worker no vuelve a leerlos
 * de ningún otro lado antes de resolver el run.
 */
export async function enqueue(params: { runId: string; tenantId: string; workflowId: string }): Promise<void> {
  await executionQueue.add('execute', {
    runId:      params.runId,
    tenantId:   params.tenantId,
    workflowId: params.workflowId,
  })
}

/**
 * Punto de entrada público para disparar un run raíz o encadenado. Abre su
 * propia transacción de una sola operación (equivalente a la llamada directa
 * de antes de este cambio: cero diferencia de comportamiento para los
 * callers existentes — `/external/trigger` y `/workflows/:id/test-chat`).
 */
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
  const result = await prisma.$transaction((tx) => createRun(tx, params))

  await enqueue({ runId: result.runId, tenantId: params.tenantId, workflowId: params.workflowId })

  return result
}
