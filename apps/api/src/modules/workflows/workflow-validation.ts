/**
 * Capa de validación de un flujo contra la base (ADR 0009, item 1.5 del
 * backlog): agrega, sobre `validateWorkflowGraph` (forma pura del grafo, sin
 * Prisma), los problemas que sólo se ven consultando el tenant — agente
 * borrado, agente sin clave, conector deshabilitado, conector de un tipo no
 * ejecutable. De sólo lectura: nunca llama al proveedor de modelos ni
 * dispara ningún conector, y no persiste nada — se recalcula entero en cada
 * llamada (ver `workflows.routes.ts`, `GET /workflows/:id/validation`).
 *
 * Mismo patrón que el pre-vuelo de `execution.worker.ts` (0.3/1.4): una sola
 * query `findMany` por tenant para agentes y otra para conectores — nunca
 * una query por nodo — resolviendo después cada uno en memoria. Los mensajes
 * de causa son los mismos constructores compartidos que usa el worker
 * (`describeAgentNotFound`, etc., en `@nexus/agent-core`), así que un flujo
 * con `canTrigger: false` va a fallar, si se dispara igual, con exactamente
 * el mismo texto que esta ruta ya mostró.
 */
import type { WorkflowDefinition, WorkflowIssue, ConnectorType } from '@nexus/agent-core'
import {
  validateWorkflowGraph,
  sortWorkflowIssues,
  getWorkflowExecutionOrder,
  EXECUTABLE_CONNECTOR_TYPES,
  describeAgentNotFound,
  describeAgentMissingApiKey,
  describeAgentKeyUndecryptable,
  describeConnectorNotFound,
  describeConnectorDisabled,
  describeConnectorTypeNotExecutable,
  describeConnectorConfigUndecryptable,
} from '@nexus/agent-core'
import { prisma } from '../../config/database'
import {
  resolveAgentModelConfig,
  resolveConnectorInstance,
  MissingSecretError,
  SecretDecryptionError,
  ConnectorConfigDecryptionError,
} from '../../utils/secrets'

export interface WorkflowValidationResult {
  canTrigger:     boolean
  counts:         { error: number; warning: number }
  executionOrder: string[]
  issues:         WorkflowIssue[]
}

/**
 * Valida un flujo completo: forma del grafo (agent-core) + estado real de
 * los agentes/conectores que referencia (esta capa). `wf.tenantId` no se usa
 * acá — el `tenantId` que filtra las queries es el que resolvió la ruta
 * (token/API key), nunca uno que viaje en la fila del flujo, para mantener
 * el invariante 2 aunque en la práctica siempre coincidan.
 */
export async function validateWorkflow(
  wf: WorkflowDefinition,
  tenantId: string,
): Promise<WorkflowValidationResult> {
  const graphIssues = validateWorkflowGraph(wf)

  // El `order` alcanzable decide si hace falta consultar la base: con flujo
  // vacío, ciclo, sin orquestador válido o orquestador roto, `order` viene
  // vacío y no hay nada alcanzable que resolver contra Prisma — ni una query
  // extra (ADR 0009: "cuesta dos queries por tenant", no siempre las dos).
  const orderResult = getWorkflowExecutionOrder(wf)
  const executionOrder = orderResult.ok ? orderResult.order : []

  if (executionOrder.length === 0) {
    const issues = sortWorkflowIssues(graphIssues, wf)
    return {
      canTrigger: issues.every((i) => i.severity !== 'error'),
      counts:     countBySeverity(issues),
      executionOrder,
      issues,
    }
  }

  const nodesById = new Map(wf.nodes.map((n) => [n.id, n]))
  const reachableNodes = executionOrder
    .map((id) => nodesById.get(id))
    .filter((n): n is NonNullable<typeof n> => !!n)

  // Ids únicos de agente/conector alcanzables, con la lista de nodos que
  // apuntan a cada uno — agregación por `(code, ref)`, no por nodo (ADR
  // 0009): si tres nodos alcanzables apuntan al mismo agente borrado, es UNA
  // sola issue con los tres `nodeIds`.
  const agentNodeIdsByAgentId     = new Map<string, string[]>()
  const connectorNodeIdsByConnectorId = new Map<string, string[]>()
  for (const node of reachableNodes) {
    if (node.nodeType === 'agent' && node.agentId) {
      const list = agentNodeIdsByAgentId.get(node.agentId) ?? []
      list.push(node.id)
      agentNodeIdsByAgentId.set(node.agentId, list)
    } else if (node.nodeType === 'connector' && node.connectorId) {
      const list = connectorNodeIdsByConnectorId.get(node.connectorId) ?? []
      list.push(node.id)
      connectorNodeIdsByConnectorId.set(node.connectorId, list)
    }
  }

  const extraIssues: WorkflowIssue[] = []

  if (agentNodeIdsByAgentId.size > 0) {
    const agents = await prisma.agentTemplate.findMany({
      where: { id: { in: Array.from(agentNodeIdsByAgentId.keys()) }, tenantId },
    })
    const agentsById = new Map(agents.map((a) => [a.id, a]))

    for (const [agentId, nodeIds] of agentNodeIdsByAgentId) {
      const agent = agentsById.get(agentId)
      if (!agent) {
        extraIssues.push({
          code:     'agent_not_found',
          severity: 'error',
          message:  describeAgentNotFound(agentId),
          nodeIds,
          ref:      { kind: 'agent', id: agentId },
        })
        continue
      }

      try {
        resolveAgentModelConfig(agent)
      } catch (err) {
        if (err instanceof MissingSecretError) {
          extraIssues.push({
            code:     'agent_missing_api_key',
            severity: 'error',
            message:  describeAgentMissingApiKey(agent.name, agent.id),
            nodeIds,
            ref:      { kind: 'agent', id: agentId, name: agent.name },
          })
        } else if (err instanceof SecretDecryptionError) {
          extraIssues.push({
            code:     'agent_key_undecryptable',
            severity: 'error',
            message:  describeAgentKeyUndecryptable(agent.name, agent.id),
            nodeIds,
            ref:      { kind: 'agent', id: agentId, name: agent.name },
          })
        } else {
          throw err
        }
      }
    }
  }

  if (connectorNodeIdsByConnectorId.size > 0) {
    const connectors = await prisma.connectorInstance.findMany({
      where: { id: { in: Array.from(connectorNodeIdsByConnectorId.keys()) }, tenantId },
    })
    const connectorsById = new Map(connectors.map((c) => [c.id, c]))

    for (const [connectorId, nodeIds] of connectorNodeIdsByConnectorId) {
      const connector = connectorsById.get(connectorId)
      if (!connector) {
        extraIssues.push({
          code:     'connector_not_found',
          severity: 'error',
          message:  describeConnectorNotFound(connectorId),
          nodeIds,
          ref:      { kind: 'connector', id: connectorId },
        })
        continue
      }

      // Mismo orden de precedencia que el pre-vuelo del worker (D2 de 1.4):
      // no encontrado > deshabilitado > tipo no ejecutable > config
      // ilegible. Cada conector aporta a lo sumo UNA issue de este bloque.
      if (!connector.enabled) {
        extraIssues.push({
          code:     'connector_disabled',
          severity: 'error',
          message:  describeConnectorDisabled(connector.name),
          nodeIds,
          ref:      { kind: 'connector', id: connectorId, name: connector.name },
        })
        continue
      }

      if (!EXECUTABLE_CONNECTOR_TYPES.has(connector.type as ConnectorType)) {
        extraIssues.push({
          code:     'connector_type_not_executable',
          severity: 'error',
          message:  describeConnectorTypeNotExecutable(connector.name, connector.type),
          nodeIds,
          ref:      { kind: 'connector', id: connectorId, name: connector.name },
        })
        continue
      }

      try {
        resolveConnectorInstance(connector)
      } catch (err) {
        if (err instanceof ConnectorConfigDecryptionError) {
          extraIssues.push({
            code:     'connector_config_undecryptable',
            severity: 'error',
            message:  describeConnectorConfigUndecryptable(connector.name),
            nodeIds,
            ref:      { kind: 'connector', id: connectorId, name: connector.name },
          })
        } else {
          throw err
        }
      }
    }
  }

  const issues = sortWorkflowIssues([...graphIssues, ...extraIssues], wf)
  return {
    canTrigger: issues.every((i) => i.severity !== 'error'),
    counts:     countBySeverity(issues),
    executionOrder,
    issues,
  }
}

function countBySeverity(issues: WorkflowIssue[]): { error: number; warning: number } {
  let error = 0
  let warning = 0
  for (const issue of issues) {
    if (issue.severity === 'error') error++
    else warning++
  }
  return { error, warning }
}
