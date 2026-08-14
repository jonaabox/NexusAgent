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

export type WorkflowNodeType = 'agent' | 'connector'

export interface WorkflowNode {
  id:            string
  nodeType:      WorkflowNodeType
  agentId?:      string
  connectorId?:  string
  connectorType?: ConnectorType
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

/** DFS from the orchestrator — returns agent IDs in execution order. */
export function getWorkflowExecutionSequence(wf: WorkflowDefinition): string[] {
  if (!wf.orchestratorNodeId || wf.nodes.length === 0) return []
  const visited  = new Set<string>()
  const agentIds: string[] = []

  function dfs(nodeId: string) {
    if (visited.has(nodeId)) return
    visited.add(nodeId)
    const node = wf.nodes.find((n) => n.id === nodeId)
    if (!node) return
    if (node.nodeType === 'agent' && node.agentId) agentIds.push(node.agentId)
    wf.edges.filter((e) => e.sourceNodeId === nodeId).forEach((e) => dfs(e.targetNodeId))
  }

  dfs(wf.orchestratorNodeId)
  return agentIds
}

// ── Workflow Run (execution instance) ────────────────────────────────────────

export type RunPhase = 'queued' | 'running' | 'awaiting_approval' | 'complete' | 'failed'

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
    agentName: string
    agentRole: string
    content:   string
    approved:  boolean
  }>
  completedAt: string
}