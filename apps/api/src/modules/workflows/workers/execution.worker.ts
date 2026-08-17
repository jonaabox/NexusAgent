import { Worker, type Job } from 'bullmq'
import type { AgentTemplate as PrismaAgentTemplate, ConnectorInstance as PrismaConnectorInstance } from '@prisma/client'
import { redis } from '../../../config/redis'
import { prisma } from '../../../config/database'
import {
  createLLMProvider,
  buildSystemPrompt,
  getWorkflowExecutionOrder,
  describeCycle,
  describeEmptySequence,
  describeAgentNotFound,
  describeAgentMissingApiKey,
  describeAgentKeyUndecryptable,
  describeConnectorNotFound,
  describeConnectorDisabled,
  describeConnectorTypeNotExecutable,
  describeConnectorConfigUndecryptable,
  describeGateNodeGone,
  buildStepUserMessage,
  renderPredecessorOutputs,
  renderConnectorMessage,
  fireConnector,
  sendWebhookCallback,
  EXECUTABLE_CONNECTOR_TYPES,
  PROVIDER_MESSAGE_MAX_LEN,
  type WorkflowContext,
  type ResolvedModelConfig,
  type ResolvedConnectorInstance,
  type WorkflowDefinition,
  type WorkflowNode,
  type ConnectorType,
  type PredecessorOutput,
  type RunPhase,
} from '@nexus/agent-core'
import {
  resolveAgentModelConfig,
  resolveConnectorInstance,
  MissingSecretError,
  SecretDecryptionError,
  ConnectorConfigDecryptionError,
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

    // 1. Load run + workflow from DB (siempre acotado por tenantId: invariante 1).
    // Sin `include: { artifacts: true }`: la acumulación de contexto entre
    // pasos es 100% en memoria durante el run (ADR 0006) y el lease de 0.4
    // garantiza que un run nunca se reanuda — un re-disparo crea un run
    // nuevo con artefactos vacíos, así que no hace falta leer artefactos
    // persistidos para nada.
    const run = await prisma.workflowRun.findFirstOrThrow({
      where: { id: runId, tenantId },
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

    // 2. Orden topológico sobre el subgrafo alcanzable (ADR 0005). Se calcula
    // ANTES del pre-vuelo de agentes/conectores (0.3/1.4) y ANTES del reclamo
    // del lease (0.4): un ciclo no gasta cuota del proveedor ni un envío real
    // ni toca el lease.
    const orderResult = getWorkflowExecutionOrder(wf)
    if (!orderResult.ok) {
      await failRun(runId, tenantId, describeCycle(orderResult.blockedNodeIds))
      return
    }

    // El resultado son ids de NODO. `steps` es la secuencia completa —
    // agentes y conectores intercalados en su posición topológica real (D1 de
    // 1.4, ADR 0008) — a diferencia de la versión anterior, que filtraba los
    // nodos `connector` y los dejaba como no-op silencioso (D4).
    const nodesById = new Map(wf.nodes.map((n) => [n.id, n]))
    const steps: WorkflowNode[] = orderResult.order
      .map((id) => nodesById.get(id)!)
      .filter((n) =>
        (n.nodeType === 'agent' && !!n.agentId) ||
        (n.nodeType === 'connector' && !!n.connectorId) ||
        (n.nodeType === 'approval'),
      )

    if (steps.length === 0) {
      await failRun(runId, tenantId, describeEmptySequence())
      return
    }

    let startIndex = 0
    if (run.startFromNodeId) {
      const idx = steps.findIndex((n) => n.id === run.startFromNodeId)
      if (idx === -1 || steps[idx].nodeType !== 'approval') {
        await failRun(runId, tenantId, describeGateNodeGone(run.startFromNodeId))
        return
      }
      startIndex = idx + 1
    }

    const pendingSteps = steps.slice(startIndex)
    const agentIds = pendingSteps.filter((n) => n.nodeType === 'agent').map((n) => n.agentId!)
    const connectorIds = pendingSteps.filter((n) => n.nodeType === 'connector').map((n) => n.connectorId!)

    // 3. Pre-vuelo de agentes: resolver todos los agentes de la secuencia y
    // descifrar sus claves de modelo ANTES de marcar el run "running" y
    // gastar cuota del proveedor. Una sola query para toda la secuencia
    // (D5/ADR 0003).
    const agents = await prisma.agentTemplate.findMany({
      where: { id: { in: agentIds }, tenantId },
    })
    const agentsById = new Map<string, PrismaAgentTemplate>(agents.map((a) => [a.id, a]))

    const resolvedConfigs = new Map<string, ResolvedModelConfig>()
    for (const agentId of agentIds) {
      const agent = agentsById.get(agentId)
      if (!agent) {
        await failRun(runId, tenantId, describeAgentNotFound(agentId))
        return
      }
      if (resolvedConfigs.has(agentId)) continue // el mismo agente puede aparecer en más de un nodo

      try {
        resolvedConfigs.set(agentId, resolveAgentModelConfig(agent))
      } catch (err) {
        if (err instanceof MissingSecretError) {
          await failRun(runId, tenantId, describeAgentMissingApiKey(agent.name, agent.id))
          return
        }
        if (err instanceof SecretDecryptionError) {
          await failRun(runId, tenantId, describeAgentKeyUndecryptable(agent.name, agent.id))
          return
        }
        throw err
      }
    }

    // 3b. Pre-vuelo de conectores (D2 de 1.4, mismo bloque que el de arriba,
    // mismo patrón que 0.3): una sola query por tenant, nunca `findUnique`
    // (invariante 1). Un conector borrado/de otro tenant, deshabilitado, con
    // config ilegible, o de un tipo que este motor todavía no ejecuta, falla
    // el run entero acá — sin gastar cuota del proveedor ni disparar nada.
    const connectorRows = await prisma.connectorInstance.findMany({
      where: { id: { in: connectorIds }, tenantId },
    })
    const connectorRowsById = new Map<string, PrismaConnectorInstance>(connectorRows.map((c) => [c.id, c]))

    const resolvedConnectors = new Map<string, ResolvedConnectorInstance>()
    for (const connectorId of connectorIds) {
      if (resolvedConnectors.has(connectorId)) continue // el mismo conector puede aparecer en más de un nodo

      const row = connectorRowsById.get(connectorId)
      if (!row) {
        await failRun(runId, tenantId, describeConnectorNotFound(connectorId))
        return
      }
      if (!row.enabled) {
        // NO se saltea en silencio: sería el mismo no-op silencioso (D4) que
        // esta sesión viene a corregir, con otro disfraz.
        await failRun(runId, tenantId, describeConnectorDisabled(row.name))
        return
      }
      if (!EXECUTABLE_CONNECTOR_TYPES.has(row.type as ConnectorType)) {
        await failRun(runId, tenantId, describeConnectorTypeNotExecutable(row.name, row.type))
        return
      }

      try {
        resolvedConnectors.set(connectorId, resolveConnectorInstance(row))
      } catch (err) {
        if (err instanceof ConnectorConfigDecryptionError) {
          await failRun(runId, tenantId, describeConnectorConfigUndecryptable(row.name))
          return
        }
        throw err
      }
    }

    // 5. Execute each step in sequence — agentes y conectores intercalados en
    // su orden topológico real (ADR 0008). Las salidas de agente se acumulan
    // en memoria por nodo (ADR 0006) — nunca se releen de la base, no hay
    // reanudación de runs (ADR 0004). Un conector nunca aporta a
    // `outputsByNodeId`: no produce texto para sus sucesores.
    const outputsByNodeId = new Map<string, PredecessorOutput>()

    // Cargar artefactos de ancestros si es un run hijo para sembrar predecessors (ADR 0010)
    const ancestorIds = [...run.ancestorRunIds]
    if (run.parentRunId && !ancestorIds.includes(run.parentRunId)) {
      ancestorIds.push(run.parentRunId)
    }
    const ancestorArtifacts = ancestorIds.length > 0
      ? await prisma.agentArtifact.findMany({
          where: { runId: { in: ancestorIds }, run: { tenantId } },
          orderBy: { step: 'asc' },
        })
      : []

    for (const artifact of ancestorArtifacts) {
      if (artifact.nodeId) {
        outputsByNodeId.set(artifact.nodeId, {
          nodeId:    artifact.nodeId,
          label:     '', // Se resuelve tras precalcular los labels por nodo
          agentId:   artifact.agentId,
          agentName: artifact.agentName,
          agentRole: artifact.agentRole,
          content:   artifact.content,
        })
      }
    }

    // Labels por nodo, precalculados en una sola pasada ANTES del loop (ADR
    // 0006), ahora sobre TODA la secuencia (agentes y conectores): si dos
    // nodos comparten el mismo label base (mismo agente en dos nodos, o
    // mismo conector en dos nodos), su bloque `### Salida de X` colisionaría
    // en el prompt de un sucesor — se resuelve con un sufijo `· paso N` sobre
    // TODOS los nodos que comparten el label base, no sólo el segundo.
    const baseLabelFor = (node: WorkflowNode): string => {
      if (node.nodeType === 'agent') {
        const agent = agentsById.get(node.agentId!)
        if (agent) {
          return `${agent.name} (${agent.roleName})`
        }
        const seeded = outputsByNodeId.get(node.id)
        if (seeded && seeded.agentName && seeded.agentRole) {
          return `${seeded.agentName} (${seeded.agentRole})`
        }
        return `Agente descontinuado (${node.agentId})`
      }
      if (node.nodeType === 'approval') {
        return `Compuerta de aprobación`
      }
      const connector = resolvedConnectors.get(node.connectorId!)
      if (connector) {
        return `${connector.name} (conector ${connector.type})`
      }
      return `Conector descontinuado (${node.connectorId})`
    }

    const baseLabelCounts = new Map<string, number>()
    for (const node of steps) {
      const baseLabel = baseLabelFor(node)
      baseLabelCounts.set(baseLabel, (baseLabelCounts.get(baseLabel) ?? 0) + 1)
    }
    const labelByNodeId = new Map<string, string>()
    steps.forEach((node, idx) => {
      const baseLabel = baseLabelFor(node)
      labelByNodeId.set(
        node.id,
        (baseLabelCounts.get(baseLabel) ?? 0) > 1 ? `${baseLabel} · paso ${idx + 1}` : baseLabel,
      )
    })

    // Resolver labels de predecesores sembrados
    for (const [nodeId, output] of outputsByNodeId.entries()) {
      output.label = labelByNodeId.get(nodeId) ?? output.label ?? nodeId
    }

    // 4. Reclamar el run: la fase es el lease (ADR 0004). Si otro ejecutor ya lo
    // tomó, ya lo barrió el sweeper, o ya terminó, count === 0 y salimos sin
    // gastar cuota del proveedor ni duplicar artefactos ni disparar nada.
    const claim = await prisma.workflowRun.updateMany({
      where: { id: runId, tenantId, phase: 'queued' },
      data:  { phase: 'running' },
    })
    if (claim.count === 0) return

    // Predecesores directos de un nodo, ya en el orden en que corrieron
    // (ADR 0006). Un predecesor que no produjo texto (un conector, o un
    // agente cuyo output todavía no se resolvió — no debería pasar dentro de
    // un orden topológico válido) entra con `content: null` y se omite del
    // render.
    const resolvePredecessorsFor = (nodeId: string): PredecessorOutput[] => {
      const predecessorIds = orderResult.predecessorsByNodeId[nodeId] ?? []
      return predecessorIds.map((predId) => {
        const output = outputsByNodeId.get(predId)
        if (output) return output
        return {
          nodeId:  predId,
          label:   labelByNodeId.get(predId) ?? predId,
          content: null,
          reason:  'no_text_output' as const,
        }
      })
    }

    for (let step = startIndex; step < steps.length; step++) {
      const node = steps[step]

      if (node.nodeType === 'approval') {
        if (context.triggerType === 'test-chat') {
          await job.log(`[test-chat] Compuerta de aprobación "${node.id}" omitida automáticamente.`)
          continue
        }

        // Corte terminal (ADR 0010): condicional al lease (ADR 0004) y
        // acotado por tenantId (invariante 1). `completedAt` y `currentStep`
        // se escriben ACÁ y ninguna transición posterior los pisa: un run en
        // fase terminal `awaiting_gate` con `completedAt: null` se vería
        // inconsistente con el resto de las transiciones terminales.
        const halt = await prisma.workflowRun.updateMany({
          where: { id: runId, tenantId, phase: 'running' },
          data: {
            phase: 'awaiting_gate',
            haltedAtNodeId: node.id,
            currentStep: step,
            completedAt: new Date(),
          },
        })
        if (halt.count > 0 && run.webhookUrl) {
          await notifyWebhook(
            {
              ...run,
              haltedAtNodeId: node.id,
              tenantId,
            },
            'awaiting_gate',
          )
        }
        return
      }

      if (node.nodeType === 'agent') {
        const agentId      = node.agentId!
        const agent        = agentsById.get(agentId)!
        const modelConfig  = resolvedConfigs.get(agentId)!

        const skills = await prisma.agentSkill.findMany({
          where: { id: { in: agent.skillIds }, tenantId },
        })

        // Build prompt with context. `previousOutput` se elimina (ADR 0006):
        // el mensaje `user` de abajo es el único canal para las salidas de
        // predecesores, sin duplicar contenido escapado en JSON.
        const systemPrompt = buildSystemPrompt(
          agent.systemPrompt,
          skills,
          {
            ...context.data,
            triggerType: context.triggerType,
            entityType:  context.entityType,
            entityId:    context.entityId,
          },
        )

        const predecessors = resolvePredecessorsFor(node.id)
        const userMessage   = buildStepUserMessage(predecessors, step)

        // Call LLM. deadlineMs 240s: un run asincrónico tolera más tiempo que
        // una request HTTP sincrónica (ver ADR 0002).
        const provider = createLLMProvider(modelConfig, { deadlineMs: 240_000 })
        const response = await provider.complete(
          [
            { role: 'system', content: systemPrompt },
            { role: 'user',   content: userMessage },
          ],
          {
            maxTokens:   modelConfig.maxTokens,
            temperature: modelConfig.temperature,
            topP:        modelConfig.topP,
          },
        )

        await prisma.agentArtifact.create({
          data: {
            runId,
            nodeId:    node.id,
            agentId:   agent.id,
            agentName: agent.name,
            agentRole: agent.roleName,
            step,
            content:   response.content,
            approved:  false,
          },
        })

        outputsByNodeId.set(node.id, {
          nodeId:    node.id,
          label:     labelByNodeId.get(node.id)!,
          agentId:   agent.id,
          agentName: agent.name,
          agentRole: agent.roleName,
          content:   response.content,
        })

        // Avanzar el paso: condicional al lease. Si el barrido de runs
        // colgados ganó de mano (count === 0), salimos sin ejecutar más
        // pasos ni volver a llamar al proveedor — el run ya quedó `failed`.
        const advance = await prisma.workflowRun.updateMany({
          where: { id: runId, phase: 'running' },
          data:  { currentStep: step + 1 },
        })
        if (advance.count === 0) return

        continue
      }

      // node.nodeType === 'connector' (D1/D3/D4/D5 de 1.4, ADR 0008)
      const connectorId = node.connectorId!
      const connector    = resolvedConnectors.get(connectorId)!

      const predecessors = resolvePredecessorsFor(node.id)
      const contributing = predecessors.filter(
        (p): p is PredecessorOutput & { content: string } => p.content !== null,
      )
      // Leído directo del `PredecessorOutput`, no de `agentsById` (ALTO 3):
      // en un run hijo, `agentsById` sólo contiene los agentes del tramo
      // propio (`pending`), no los agentes sembrados desde el run padre. Un
      // predecesor sembrado no está en `agentsById` y `agentsById.get(...)`
      // devolvería `undefined` — mensaje real con `{{agent.name}}` vacío,
      // irreversible porque los conectores no tienen reintento (ADR 0008).
      const agentNames = contributing.map((p) => p.agentName).filter((x): x is string => !!x)
      const agentRoles = contributing.map((p) => p.agentRole).filter((x): x is string => !!x)

      const vars: Record<string, string> = {
        'run.id':             run.id,
        'context.entityId':   context.entityId ?? '',
        'context.entityType': context.entityType ?? '',
        'artifact.content':   renderPredecessorOutputs(predecessors),
        'agent.name':         agentNames.join(', '),
        'agent.role':         agentRoles.join(', '),
        'workflow.name':      wf.name,
      }

      const message = renderConnectorMessage(connector.messageTemplate, vars)
      if (message.trim() === '') {
        await failRun(
          runId,
          tenantId,
          `El conector "${connector.name}" quedó sin mensaje que enviar — revisá su plantilla o sus predecesores.`,
        )
        return
      }

      if (context.triggerType === 'test-chat') {
        // Un flujo de prueba disparado desde el chat del panel nunca dispara
        // un conector de verdad (D4 de 1.4): un humano ya está mirando la
        // respuesta en vivo en la UI de chat, y este trigger no se usa en
        // producción. Queda registrado en el log del job, sin gastar el cap
        // de 20s ni tocar ningún sistema externo.
        await job.log(
          `[test-chat] el conector "${connector.name}" (${connector.type}) no se disparó de verdad. ` +
          `Mensaje que hubiera enviado:\n${message}`,
        )
      } else {
        // D5: refrescar `updatedAt` y re-chequear el lease justo antes del
        // único paso lento e irreversible del run. `currentStep: step` es el
        // mismo valor que ya tiene la fila — fuerza el UPDATE igual
        // (`@updatedAt` de Prisma dispara solo), nunca `data: {}`. Si el
        // barrido ya ganó de mano (count === 0), salimos sin mandar nada.
        const alive = await prisma.workflowRun.updateMany({
          where: { id: runId, tenantId, phase: 'running' },
          data:  { currentStep: step },
        })
        if (alive.count === 0) return

        const result = await fireConnector(connector, vars)
        if (result.status === 'error') {
          // Defensa extra sobre "nunca ningún valor de `config` en el mensaje
          // de error" (D4 de 1.4): `fireTelegram` arma la URL con `botToken`
          // en el path, y un error de red de bajo nivel podría en teoría
          // arrastrarlo en su `.message`. Redactamos cualquier valor de
          // `connector.config` antes de truncar, aunque en la práctica los
          // errores de `fetch`/HTTP no suelen incluir la URL completa.
          const cause = redactConnectorSecrets(
            result.error ?? 'fallo desconocido al enviar',
            connector.config,
          ).slice(0, PROVIDER_MESSAGE_MAX_LEN)
          await failRun(
            runId,
            tenantId,
            `El conector "${connector.name}" (${connector.type}) no pudo enviar el mensaje: ${cause}`,
          )
          return
        }
      }

      // El conector no produce texto para sus sucesores (ADR 0008): no se
      // escribe `outputsByNodeId` para este nodo — un predecesor conector
      // siempre entra al mapa de un sucesor con `content: null`.

      const advance = await prisma.workflowRun.updateMany({
        where: { id: runId, phase: 'running' },
        data:  { currentStep: step + 1 },
      })
      if (advance.count === 0) return
    }

    // 6. Terminal: al agotarse `steps` decidimos la fase final (ADR 0008). La
    // aprobación humana deja de depender de "es el último agente de la
    // secuencia" —un conector puede correr después del último agente que sí
    // la necesita— y pasa a ser puramente terminal: `awaiting_approval` si
    // quedó algún `AgentArtifact` sin aprobar en este run, `complete` si no
    // quedó ninguno. Un flujo de sólo conectores (cero artefactos de agente)
    // siempre termina en `complete`, nunca en `awaiting_approval`: el barrido
    // de runs colgados (0.4) ignora esa fase a propósito, así que un run ahí
    // sin nada que aprobar quedaría colgado para siempre (invariante 6).
    if (context.triggerType === 'test-chat') {
      // Test-chat runs auto-approve: a human is already watching the reply
      // live in the chat UI, and this trigger type is never used for real
      // production runs.
      await prisma.agentArtifact.updateMany({
        where: { runId, approved: false },
        data:  { approved: true, approvedBy: 'test-chat', approvedAt: new Date() },
      })
      const toComplete = await prisma.workflowRun.updateMany({
        where: { id: runId, phase: 'running' },
        data:  { phase: 'complete', completedAt: new Date() },
      })
      if (toComplete.count > 0 && run.webhookUrl) await notifyWebhook(run, 'complete')
      return
    }

    const pendingApproval = await prisma.agentArtifact.findFirst({
      where:  { runId, approved: false },
      select: { id: true },
    })

    if (pendingApproval) {
      const toApproval = await prisma.workflowRun.updateMany({
        where: { id: runId, phase: 'running' },
        data:  { phase: 'awaiting_approval' },
      })
      if (toApproval.count > 0 && run.webhookUrl) await notifyWebhook(run, 'awaiting_approval')
      return
    }

    const toComplete = await prisma.workflowRun.updateMany({
      where: { id: runId, phase: 'running' },
      data:  { phase: 'complete', completedAt: new Date() },
    })
    if (toComplete.count > 0 && run.webhookUrl) await notifyWebhook(run, 'complete')
  },
  { connection: redis, concurrency: 5 },
)

executionWorker.on('failed', (job, err) => {
  if (job) failRun(job.data.runId, job.data.tenantId, err.message).catch(console.error)
})

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Reemplaza cualquier ocurrencia literal de un valor de `config` (secreto o
 * no — `botToken`, `webhookUrl`, `url`, etc.) dentro de un texto de error por
 * `[redactado]`. `fireTelegram` arma la URL de destino con `botToken` en el
 * path; un error de red de bajo nivel podría en teoría ecoar esa URL en su
 * mensaje. Barata y defensiva: no asume qué formato tiene el error de cada
 * proveedor, sólo garantiza que ningún valor de config sobrevive al mensaje
 * que termina en `WorkflowRun.error`, visible por API.
 */
function redactConnectorSecrets(text: string, config: Record<string, string>): string {
  let out = text
  for (const value of Object.values(config)) {
    if (value) out = out.split(value).join('[redactado]')
  }
  return out
}

async function failRun(runId: string, tenantId: string, error: string) {
  // Condicional al lease (ADR 0004) y acotado por tenantId (invariante 1, QA
  // H2). Recuperamos la configuración de webhook antes de la actualización.
  const run = await prisma.workflowRun.findFirst({
    where: { id: runId, tenantId },
    select: {
      id: true,
      workflowId: true,
      externalId: true,
      externalType: true,
      webhookUrl: true,
      webhookSecret: true,
    }
  })

  const claim = await prisma.workflowRun.updateMany({
    where: { id: runId, tenantId, phase: { in: ['queued', 'running'] } },
    data:  { phase: 'failed', error, completedAt: new Date() },
  })

  if (claim.count > 0 && run && run.webhookUrl) {
    try {
      await notifyWebhook({ ...run, tenantId, error }, 'failed')
    } catch (e) {
      console.error(`[failRun] Error indirecto al notificar webhook fallido del run ${runId}:`, e)
    }
  }
}

async function notifyWebhook(
  run: {
    id: string
    tenantId: string
    workflowId: string
    externalId: string | null
    externalType: string | null
    webhookUrl: string | null
    webhookSecret: string | null
    error?: string | null
    haltedAtNodeId?: string | null
    parentRunId?: string | null
  },
  phase: RunPhase,
) {
  if (!run.webhookUrl) return

  const artifacts = await prisma.agentArtifact.findMany({ where: { runId: run.id } })

  try {
    await sendWebhookCallback(run.webhookUrl, run.webhookSecret ?? undefined, {
      runId:        run.id,
      workflowId:   run.workflowId,
      phase,
      externalId:   run.externalId ?? undefined,
      externalType: run.externalType ?? undefined,
      artifacts:    artifacts.map((a) => ({
        step:      a.step,
        nodeId:    a.nodeId ?? undefined,
        agentName: a.agentName,
        agentRole: a.agentRole,
        content:   a.content,
        approved:  a.approved,
      })),
      completedAt: new Date().toISOString(),
      haltedAtNodeId: run.haltedAtNodeId ?? undefined,
      parentRunId:    run.parentRunId ?? undefined,
    })
  } catch (err: any) {
    console.error(`[notifyWebhook] Falló al entregar el webhook para el run ${run.id}:`, err)

    // Acotado por tenantId (invariante 1, QA H1) y solo cuando el run ya
    // terminó en `failed` por otra causa: ahí tiene sentido anexar el detalle
    // de la falla de ENTREGA al mismo `error`, que ya existe. Si el run
    // terminó bien (`complete`, el webhook de éxito es el que no se pudo
    // entregar) o sigue `awaiting_approval`, un fallo de entrega del webhook
    // NO es una falla del run en sí — no lo pisamos con esto (dejaría un run
    // exitoso con causa de error poblada, engañoso para quien lo lea
    // después). Esta sesión no agrega un campo dedicado para "webhook no
    // entregado" (no se toca el modelo de datos): la falla queda igual
    // visible en el log de arriba.
    const currentRun = await prisma.workflowRun.findFirst({
      where:  { id: run.id, tenantId: run.tenantId },
      select: { error: true },
    })
    if (currentRun?.error) {
      const newError = `${currentRun.error} | [Webhook Error]: ${err.message}`
      await prisma.workflowRun.updateMany({
        where: { id: run.id, tenantId: run.tenantId, phase: 'failed' },
        data:  { error: newError.slice(0, 1000) },
      })
    }
  }
}

export { notifyWebhook }
