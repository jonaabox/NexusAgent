// ── Agent ─────────────────────────────────────────────────────────────────────

export type ModelType     = 'free' | 'paid'
export type ExecutionMode = 'single' | 'workflow'

export interface AgentModelConfig {
  modelId:     string
  baseUrl:     string
  temperature: number
  topP:        number
  maxTokens:   number
}

/**
 * `AgentModelConfig` con la clave del proveedor ya descifrada. Sólo se
 * construye en el borde (worker, `/external/chat`) resolviendo
 * `AgentTemplate.apiKeyEncrypted` — nunca se persiste ni se serializa.
 * Ver ADR 0003. `createLLMProvider` exige este tipo, no `AgentModelConfig`,
 * para que pasarle una config sin resolver sea un error de compilación.
 */
export type ResolvedModelConfig = AgentModelConfig & { apiKey: string }

/** Forma pública de un agente tal como lo devuelve la API — nunca incluye la
 * clave ni su ciphertext, sólo si hay una configurada. */
export interface AgentTemplate {
  id:           string
  tenantId:     string
  name:         string
  roleName:     string
  systemPrompt: string
  modelId:      string
  modelConfig:  AgentModelConfig
  skillIds:     string[]
  hasApiKey:    boolean
  createdAt:    string
  updatedAt:    string
}

export interface AgentSkill {
  id:       string
  tenantId: string
  name:     string
  content:  string
}

// ── Workflow ──────────────────────────────────────────────────────────────────

export type WorkflowNodeType = 'agent' | 'connector' | 'approval'

export interface WorkflowNode {
  id:            string
  nodeType:      WorkflowNodeType
  agentId?:      string
  connectorId?:  string
  connectorType?: ConnectorType
  /** Sólo en `nodeType: 'approval'` — texto que ve el humano que decide (ADR 0010). Máx 500. */
  approvalMessage?: string
  x:             number
  y:             number
}

export interface WorkflowEdge {
  id:           string
  sourceNodeId: string
  targetNodeId: string
}

export interface WorkflowDefinition {
  id:                 string
  tenantId:           string
  name:               string
  orchestratorNodeId: string | null
  nodes:              WorkflowNode[]
  edges:              WorkflowEdge[]
  createdAt:          string
  updatedAt:          string
}

/**
 * Resultado discriminado de `getWorkflowExecutionOrder` — ver ADR 0005 y ADR
 * 0006. `predecessorsByNodeId` es aditivo sobre `order` (1.2): para cada
 * nodo del subgrafo alcanzable, la lista de ids de sus predecesores
 * directos —los mismos pares origen→destino, ya filtrados por
 * alcanzabilidad y deduplicados, que el algoritmo usa para contar grados de
 * entrada— ordenada por posición en `order` (el orden en que efectivamente
 * corrieron). Un nodo sin predecesores (el orquestador, o cualquier otra
 * raíz del subgrafo) tiene una entrada con array vacío, nunca ausente del
 * `Record`.
 */
export type WorkflowOrderResult =
  | { ok: true; order: string[]; predecessorsByNodeId: Record<string, string[]> }
  | { ok: false; reason: 'cycle'; blockedNodeIds: string[] }

/**
 * Los únicos tres campos que `getWorkflowExecutionOrder` lee de un
 * `WorkflowDefinition`. Acotar el parámetro a este tipo (en vez de exigir la
 * fila completa) es lo que permite reutilizar la función al validar el
 * cuerpo de `POST`/`PATCH /workflows` (ADR 0007) sin construir una fila falsa
 * ni reimplementar la detección de ciclos. `WorkflowDefinition` sigue siendo
 * asignable a `WorkflowGraph` — ningún llamador existente (worker,
 * `WorkflowsPage.tsx`) necesita cambios por esto.
 */
export type WorkflowGraph = Pick<WorkflowDefinition, 'nodes' | 'edges' | 'orchestratorNodeId'>

/**
 * Orden de ejecución topológico (Kahn) sobre el subgrafo alcanzable desde
 * `orchestratorNodeId`. Devuelve ids de NODO, no de agente — el productor es
 * la unidad real de predecesor (1.2) y la única forma de que un conector
 * aparezca en la secuencia (1.4). Ver ADR 0005; reemplaza al DFS de D2, que
 * producía un orden de descubrimiento (no topológico) y truncaba ciclos en
 * silencio.
 *
 * El desempate entre nodos con grado de entrada 0 es siempre por índice de
 * primera aparición en `wf.nodes` — nunca por el orden de iteración de un
 * `Map`/`Set` de JS, que no está garantizado y volvería el resultado no
 * determinístico.
 *
 * Un ciclo alcanzable desde el orquestador —incluido un lazo `A→A` sobre el
 * propio orquestador— no se trunca ni se ignora: se reporta como
 * `{ ok:false, reason:'cycle', blockedNodeIds }`. `blockedNodeIds` es el
 * ciclo más todo lo que depende de él aguas abajo (no el ciclo mínimo). Un
 * ciclo en un subgrafo NO alcanzable desde el orquestador no afecta el
 * resultado: la restricción de alcanzabilidad se aplica antes de contar
 * grados de entrada, no después.
 */
export function getWorkflowExecutionOrder(wf: WorkflowGraph): WorkflowOrderResult {
  if (!wf.orchestratorNodeId || wf.nodes.length === 0) {
    return { ok: true, order: [], predecessorsByNodeId: {} }
  }

  // rank: índice de primera aparición en wf.nodes (si hay ids duplicados, gana el primero).
  const rank = new Map<string, number>()
  wf.nodes.forEach((n, i) => {
    if (!rank.has(n.id)) rank.set(n.id, i)
  })
  if (!rank.has(wf.orchestratorNodeId)) return { ok: true, order: [], predecessorsByNodeId: {} }

  // Alcanzabilidad: BFS iterativo (no recursivo — un DFS recursivo revienta
  // la pila con cadenas largas) desde el orquestador, siguiendo únicamente
  // aristas cuyo origen ya es alcanzable y cuyo destino existe en `rank`.
  const reachable = new Set<string>([wf.orchestratorNodeId])
  const queue: string[] = [wf.orchestratorNodeId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const edge of wf.edges) {
      if (edge.sourceNodeId !== current) continue
      if (!rank.has(edge.targetNodeId)) continue
      if (reachable.has(edge.targetNodeId)) continue
      reachable.add(edge.targetNodeId)
      queue.push(edge.targetNodeId)
    }
  }

  // deps: pares únicos src->tgt con ambos extremos alcanzables (dedupea
  // aristas paralelas — dos ids de arista distintos con el mismo par cuentan
  // una sola vez).
  const sourcesByTarget = new Map<string, Set<string>>()
  const seenPairs = new Set<string>()
  for (const edge of wf.edges) {
    if (!reachable.has(edge.sourceNodeId) || !reachable.has(edge.targetNodeId)) continue
    const pairKey = `${edge.sourceNodeId}->${edge.targetNodeId}`
    if (seenPairs.has(pairKey)) continue
    seenPairs.add(pairKey)
    if (!sourcesByTarget.has(edge.targetNodeId)) sourcesByTarget.set(edge.targetNodeId, new Set())
    sourcesByTarget.get(edge.targetNodeId)!.add(edge.sourceNodeId)
  }

  const targetsBySource = new Map<string, string[]>()
  for (const [target, sources] of sourcesByTarget) {
    for (const source of sources) {
      if (!targetsBySource.has(source)) targetsBySource.set(source, [])
      targetsBySource.get(source)!.push(target)
    }
  }

  const indegree = new Map<string, number>()
  for (const nodeId of reachable) indegree.set(nodeId, sourcesByTarget.get(nodeId)?.size ?? 0)

  const emitted = new Set<string>()
  const order: string[] = []
  for (;;) {
    // Candidato listo = alcanzable, no emitido, indegree 0. Desempate por
    // menor rank, siempre — nunca por orden de iteración del Set.
    let candidate: string | null = null
    let candidateRank = Infinity
    for (const nodeId of reachable) {
      if (emitted.has(nodeId)) continue
      if ((indegree.get(nodeId) ?? 0) !== 0) continue
      const r = rank.get(nodeId)!
      if (r < candidateRank) {
        candidateRank = r
        candidate = nodeId
      }
    }
    if (candidate === null) break

    emitted.add(candidate)
    order.push(candidate)
    for (const target of targetsBySource.get(candidate) ?? []) {
      indegree.set(target, (indegree.get(target) ?? 0) - 1)
    }
  }

  if (order.length < reachable.size) {
    const blockedNodeIds = Array.from(reachable)
      .filter((n) => !emitted.has(n))
      .sort((a, b) => rank.get(a)! - rank.get(b)!)
    return { ok: false, reason: 'cycle', blockedNodeIds }
  }

  // predecessorsByNodeId: reusa exactamente `sourcesByTarget` (los mismos
  // pares origen→destino, ya filtrados por alcanzabilidad y deduplicados,
  // que alimentan `indegree` más arriba) — no se recalcula desde `wf.edges`.
  // Cada lista se ordena por posición final en `order`, no por `rank`: el
  // contrato pide el orden en que los predecesores efectivamente corrieron.
  const orderIndex = new Map<string, number>()
  order.forEach((nodeId, i) => orderIndex.set(nodeId, i))

  const predecessorsByNodeId: Record<string, string[]> = {}
  for (const nodeId of order) {
    const sources = sourcesByTarget.get(nodeId)
    predecessorsByNodeId[nodeId] = sources
      ? Array.from(sources).sort((a, b) => orderIndex.get(a)! - orderIndex.get(b)!)
      : []
  }

  return { ok: true, order, predecessorsByNodeId }
}

/**
 * Mensaje de causa compartido para un ciclo detectado por
 * `getWorkflowExecutionOrder` (`blockedNodeIds`) — usado tanto al guardar
 * (ADR 0007) como al ejecutar (worker), para que los dos lugares muestren
 * exactamente el mismo texto. Resuelve singular/plural, pero no afirma
 * auto-dependencia salvo que sea literal: `blockedNodeIds` es el ciclo real
 * MÁS todo lo que cuelga de él aguas abajo (ADR 0005), así que con más de un
 * id no todos "dependen de sí mismos" — un flujo A→B con un self-loop
 * agregado en A dejaría a B bloqueado por depender de A, no de sí mismo.
 * Con un solo id sí es exacto (un self-loop puro). No se calcula el ciclo
 * mínimo (Tarjan/SCC): fuera de alcance de ADR 0005.
 */
export function describeCycle(blockedNodeIds: string[]): string {
  if (blockedNodeIds.length === 1) {
    return `El nodo ${blockedNodeIds[0]} depende de sí mismo y nunca podría ejecutarse. Corregí las conexiones antes de volver a dispararlo.`
  }
  return `Los nodos ${blockedNodeIds.join(', ')} forman parte de un ciclo (o dependen de uno) y nunca podrían ejecutarse. Corregí las conexiones antes de volver a dispararlo.`
}

// ── Workflow Run (execution instance) ────────────────────────────────────────

/**
 * `awaiting_gate` es terminal — el run llegó a un nodo `approval` y ningún
 * ejecutor lo vuelve a tocar; la continuación, si se aprueba, es un run hijo.
 */
export type RunPhase = 'queued' | 'running' | 'awaiting_approval' | 'awaiting_gate' | 'complete' | 'failed'

export interface WorkflowRun {
  id:            string
  tenantId:      string
  workflowId:    string
  externalId?:   string   // entity ID in the caller system (e.g. lead ID in InmueblePro)
  externalType?: string   // "lead" | "deal" | "inquiry" | etc.
  context:       WorkflowContext
  webhookUrl?:   string
  phase:         RunPhase
  currentStep:   number
  error?:        string
  createdAt:     string
  completedAt?:  string
  artifacts:     AgentArtifact[]

  // ── Encadenamiento por compuerta de aprobación (ADR 0010) ──
  parentRunId?:    string
  ancestorRunIds:  string[]
  startFromNodeId?: string
  haltedAtNodeId?:  string
  gateDecidedBy?:   string
  gateFeedback?:    string
}

export interface WorkflowContext {
  entityType?: string
  entityId?:   string
  triggerType?: string
  data:        Record<string, unknown>
}

export interface AgentArtifact {
  id:           string
  runId:        string
  /** Id del `WorkflowNode` que produjo este artefacto (ADR 0006). `null` en
   * artefactos anteriores a 1.2 — no hay backfill posible. */
  nodeId:       string | null
  agentId:      string
  agentName:    string
  agentRole:    string
  step:         number
  content:      string
  approved:     boolean
  feedback?:    string
  approvedBy?:  string
  approvedAt?:  string
  chatMessages: ArtifactChatMessage[]
  createdAt:    string
}

export interface ArtifactChatMessage {
  role:      'user' | 'assistant'
  content:   string
  createdAt: string
}

// ── Connectors ────────────────────────────────────────────────────────────────

export type ConnectorType =
  | 'telegram'
  | 'gmail'
  | 'google_sheets'
  | 'whatsapp'
  | 'webhook'
  | 'slack'
  | 'notion'

/**
 * Forma pública de un conector tal como la devuelve la API. `config` sólo
 * trae las claves que `isSecretField` (ver `connectors/secret-fields.ts`)
 * marca como no-secretas; el valor de cualquier campo secreto nunca viaja
 * en esta forma. `secretsSet` lista los nombres de las claves secretas que
 * sí tienen un valor cargado, para que la UI pueda mostrar "configurado"
 * sin exponerlo. `configReadable` es `false` cuando `configEncrypted` no se
 * pudo descifrar (ej. `FIELD_ENCRYPTION_KEY` rotada) — en ese caso `config`
 * y `secretsSet` vienen vacíos en vez de tumbar el resto del listado.
 */
export interface ConnectorInstance {
  id:              string
  tenantId:        string
  type:            ConnectorType
  name:            string
  config:          Record<string, string>
  secretsSet:      string[]
  configReadable:  boolean
  messageTemplate: string
  enabled:         boolean
  createdAt:       string
}

/**
 * Un conector con su config completa ya descifrada (incluye los campos
 * secretos). Sólo se construye en el borde, resolviendo
 * `ConnectorInstance.configEncrypted` — nunca se persiste ni se serializa
 * en una respuesta de API. `fireConnector` exige este tipo, no
 * `ConnectorInstance`, para que ejecutar un conector con la forma pública
 * (sin secretos) sea un error de compilación y no una fuga.
 *
 * Sin consumidor todavía: el llamador real se agrega en 1.4 (ejecución de
 * nodos `connector` en el worker, ver defecto D4).
 */
export interface ResolvedConnectorInstance {
  id:              string
  tenantId:        string
  type:            ConnectorType
  name:            string
  config:          Record<string, string>
  messageTemplate: string
  enabled:         boolean
}

export interface ConnectorTestResult {
  timestamp: string
  status:    'ok' | 'error'
  payload:   Record<string, unknown>
  response:  unknown
  error?:    string
}

// ── Template variables available in connector message templates ───────────────

export const TEMPLATE_VARS = [
  { key: '{{run.id}}',             label: 'ID de ejecución' },
  { key: '{{context.entityId}}',   label: 'ID entidad externa (lead, deal, etc.)' },
  { key: '{{context.entityType}}', label: 'Tipo de entidad' },
  { key: '{{artifact.content}}',   label: 'Respuesta del agente (Markdown)' },
  { key: '{{agent.name}}',         label: 'Nombre del agente' },
  { key: '{{agent.role}}',         label: 'Rol del agente' },
  { key: '{{workflow.name}}',      label: 'Nombre del flujo' },
]

// ── LLM Provider abstraction ──────────────────────────────────────────────────

export interface LLMMessage {
  role:       'system' | 'user' | 'assistant' | 'tool'
  content:    string
  tool_calls?: LLMToolCall[]
  tool_call_id?: string
  name?:      string
}

export interface LLMOptions {
  temperature?: number
  maxTokens?:   number
  topP?:        number
}

export interface LLMToolDefinition {
  type: 'function'
  function: {
    name:        string
    description: string
    parameters:  Record<string, unknown>
  }
}

export interface LLMToolCall {
  id:   string
  type: 'function'
  function: {
    name:      string
    arguments: string  // JSON string
  }
}

export interface LLMResponse {
  content:     string
  totalTokens: number
  modelId:     string
  tool_calls?: LLMToolCall[]
}

export interface LLMProvider {
  readonly modelId: string
  complete(
    messages: LLMMessage[],
    options?: LLMOptions,
    tools?: LLMToolDefinition[],
  ): Promise<LLMResponse>
}

/**
 * Política de reintento ante fallas del proveedor de modelos. Se inyecta por
 * constructor en `createLLMProvider` porque el presupuesto de tiempo tolerable
 * difiere por llamador (worker asincrónico vs. request HTTP sincrónica), no
 * por proveedor. Ver ADR 0002.
 */
export interface RetryPolicy {
  /** Intentos totales, incluido el inicial. 4 = 1 inicial + 3 reintentos. */
  maxAttempts: number
  /** Base del backoff exponencial (factor 2) antes de aplicar jitter. */
  baseDelayMs: number
  /** Presupuesto total de reloj para toda la llamada, reintentos incluidos. */
  deadlineMs: number
}

// ── External trigger payload (what InmueblePro / other projects send) ─────────

export interface ExternalTriggerPayload {
  workflowId:    string
  context:       WorkflowContext
  webhookUrl?:   string
  webhookSecret?: string
}

export interface ExternalTriggerResponse {
  runId:   string
  phase:   RunPhase
  message: string
}

// ── Webhook callback payload (what NexusAgent sends back to InmueblePro) ──────

export interface WebhookCallbackPayload {
  runId:        string
  workflowId:   string
  phase:        RunPhase
  externalId?:  string
  externalType?: string
  artifacts:    Array<{
    step:      number
    nodeId?:   string
    agentName: string
    agentRole: string
    content:   string
    approved:  boolean
  }>
  completedAt: string
  haltedAtNodeId?: string
  parentRunId?:   string
}