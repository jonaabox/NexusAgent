// ── Validación de un flujo — catálogo de problemas, ver ADR 0009 ──────────────
//
// `validateWorkflowGraph` chequea únicamente la FORMA del grafo (nodos,
// aristas, orquestador) — nunca toca Prisma ni conoce agentes/conectores
// reales. La capa de `apps/api` (`workflow-validation.ts`) la usa como base y
// AGREGA los problemas que sólo se pueden ver contra la base (agente
// borrado, conector deshabilitado, clave ilegible), mezclando el resultado en
// el mismo array de `WorkflowIssue` con `sortWorkflowIssues`.
//
// Esta ruta es de sólo lectura por diseño (ADR 0009): nunca llama al
// proveedor de modelos ni dispara ningún conector, y no persiste nada.

import type { WorkflowGraph, WorkflowNode } from '../types'
import { getWorkflowExecutionOrder, describeCycle } from '../types'
import { EXECUTABLE_CONNECTOR_TYPES } from '../connectors/engine'

/**
 * Códigos estables de problema — contrato público hacia el panel y el
 * lienzo (2.5, ADR 0009): agregar códigos es aditivo, renombrarlos no. Los
 * primeros nueve los detecta `validateWorkflowGraph` (forma del grafo, sin
 * Prisma); los siete restantes los agrega `apps/api/.../workflow-validation.ts`
 * contra la base — se declaran acá igual para que el tipo sea uno solo en
 * todo el motor.
 */
export type WorkflowIssueCode =
  | 'empty_workflow' | 'cycle' | 'orchestrator_missing' | 'orchestrator_not_in_nodes' | 'approval_node_without_successors'
  | 'empty_sequence' | 'duplicate_node_id' | 'node_unreachable' | 'edge_dangling'
  | 'node_not_executable'
  | 'agent_not_found' | 'agent_missing_api_key' | 'agent_key_undecryptable'
  | 'connector_not_found' | 'connector_disabled' | 'connector_type_not_executable'
  | 'connector_config_undecryptable'

/**
 * Un problema del flujo, agregado por `(code, ref)` — no por nodo: si el
 * mismo agente borrado está referenciado por tres nodos, es UNA sola issue
 * con `nodeIds: [n1, n2, n3]` (ADR 0009). `severity` es mecánica, no de
 * gusto: `error` si disparar hoy termina el run en `failed` o ejecuta algo
 * distinto de lo dibujado; `warning` si el run corre bien y ejecuta lo
 * dibujado, pero algo que dibujaste no va a pasar.
 */
export interface WorkflowIssue {
  code:     WorkflowIssueCode
  severity: 'error' | 'warning'
  message:  string
  nodeIds:  string[]
  edgeIds?: string[]
  ref?:     { kind: 'agent' | 'connector'; id: string; name?: string }
  fix?:     string
}

// ── Mensajes de causa compartidos con el worker ────────────────────────────────
//
// Extraídos acá (mismo patrón que `describeCycle`) para que el pre-vuelo del
// worker y esta validación de sólo lectura nunca digan cosas distintas sobre
// el mismo problema. `describeEmptySequence` reemplaza el texto en inglés que
// tenía `execution.worker.ts` ("Workflow has no executable sequence...").

/**
 * Ningún nodo alcanzable desde el orquestador es ejecutable (agente sin
 * `agentId`, conector sin `connectorId`, o el orquestador mismo no está
 * definido / no existe en `nodes`). Mismo texto que usaba el worker en
 * inglés — se comparte y se traduce acá.
 */
export function describeEmptySequence(): string {
  return 'El flujo no tiene ninguna secuencia ejecutable (¿no hay orquestador definido, o ningún nodo agente o conector es alcanzable?). Revisá el lienzo antes de dispararlo.'
}

/** El nodo referencia un `agentId` que no existe (o no es de este tenant). */
export function describeAgentNotFound(agentId: string): string {
  return `El nodo apunta al agente ${agentId}, que no existe en este tenant`
}

/** El agente existe pero no tiene `apiKeyEncrypted` configurada. */
export function describeAgentMissingApiKey(agentName: string, agentId: string): string {
  return `El agente ${agentName} (${agentId}) no tiene clave de modelo configurada. Cargala en el panel de agentes.`
}

/** El agente tiene clave, pero el ciphertext no se pudo descifrar (rotación de `FIELD_ENCRYPTION_KEY`, dato corrupto). */
export function describeAgentKeyUndecryptable(agentName: string, agentId: string): string {
  return `No se pudo descifrar la clave del modelo del agente ${agentName} (${agentId}). Puede que FIELD_ENCRYPTION_KEY haya cambiado; volvé a cargar la clave.`
}

/** El nodo referencia un `connectorId` que no existe (o no es de este tenant). */
export function describeConnectorNotFound(connectorId: string): string {
  return `El nodo apunta al conector ${connectorId}, que no existe en este tenant`
}

/** El conector existe pero está deshabilitado. */
export function describeConnectorDisabled(connectorName: string): string {
  return `El conector "${connectorName}" está deshabilitado. Habilitalo o quitalo del flujo antes de disparar.`
}

/**
 * El conector es de un tipo que el motor todavía no sabe ejecutar
 * (`gmail`/`notion`/`google_sheets`/`whatsapp`). La lista de tipos
 * soportados se arma en vivo desde `EXECUTABLE_CONNECTOR_TYPES` — nunca un
 * literal aparte que pueda divergir del `switch` real de `fireConnector`.
 */
export function describeConnectorTypeNotExecutable(connectorName: string, connectorType: string): string {
  const supported = Array.from(EXECUTABLE_CONNECTOR_TYPES).join(', ')
  return `El conector "${connectorName}" es de tipo "${connectorType}", que este motor todavía no puede ejecutar. Tipos soportados hoy: ${supported}.`
}

/** El conector existe, está habilitado y es de un tipo ejecutable, pero `configEncrypted` no se pudo descifrar. */
export function describeConnectorConfigUndecryptable(connectorName: string): string {
  return `No se pudo descifrar la configuración del conector "${connectorName}". Puede que FIELD_ENCRYPTION_KEY haya cambiado; volvé a cargarla.`
}

/** Compuerta alcanzable que no tiene ningún sucesor: pausa el flujo sin nada que ejecutar después. */
export function describeApprovalNodeWithoutSuccessors(): string {
  return 'Estas compuertas de aprobación no tienen ningún nodo después: pausan el flujo sin nada que ejecutar al aprobarlas. La aprobación al final del flujo ya ocurre sola, sin compuerta.'
}

/** Sólo para el worker (ADR 0010): un run hijo cuyo nodo de compuerta ya no existe o dejó de ser alcanzable. */
export function describeGateNodeGone(nodeId: string): string {
  return `La compuerta de aprobación ${nodeId} ya no existe en este flujo o dejó de ser alcanzable desde el orquestador: el flujo se editó después de que se aprobó. Volvé a dispararlo desde el principio.`
}

// ── Mensajes de causa privados de la validación de forma ──────────────────────
//
// Sin consumidor fuera de este archivo: a diferencia de los de arriba, no
// tienen un `failRun` equivalente en el worker (el worker nunca distingue
// "sin orquestador" de "orquestador roto" de "nodo huérfano" — todo eso cae
// en el mismo `describeEmptySequence` o, si hay ciclo, en `describeCycle`).

function describeEmptyWorkflow(): string {
  return 'El flujo no tiene ningún nodo. Agregá al menos un agente o conector antes de dispararlo.'
}

function describeOrchestratorMissing(): string {
  return 'El flujo no tiene un nodo orquestador asignado. Elegí uno en el lienzo antes de dispararlo.'
}

function describeOrchestratorNotInNodes(orchestratorNodeId: string): string {
  return `El nodo orquestador asignado (${orchestratorNodeId}) ya no existe en el flujo. Elegí otro antes de dispararlo.`
}

function describeDuplicateNodeId(duplicateIds: string[]): string {
  return `Hay nodos con el id repetido (${duplicateIds.join(', ')}): el flujo podría ejecutar un nodo distinto del que ves dibujado. Corregí los ids antes de dispararlo.`
}

function describeNodeUnreachable(): string {
  return 'Estos nodos no son alcanzables desde el orquestador: nunca se van a ejecutar.'
}

function describeEdgeDangling(): string {
  return 'Hay conexiones que apuntan a un nodo que ya no existe en el flujo.'
}

function describeNodeNotExecutable(): string {
  return 'Estos nodos no tienen agente ni conector asignado (o su tipo no es válido): el motor los saltea en silencio.'
}

// ── Helpers de forma ────────────────────────────────────────────────────────────

/** Un nodo `agent` necesita `agentId`, uno `connector` necesita `connectorId`.
 * Cualquier otro `nodeType` (dato corrupto, versión vieja) no es ejecutable. */
function isExecutableNode(node: WorkflowNode): boolean {
  if (node.nodeType === 'agent')     return !!node.agentId
  if (node.nodeType === 'connector') return !!node.connectorId
  if (node.nodeType === 'approval')  return true   // no referencia nada: es una compuerta (ADR 0010)
  return false
}

/** Ids de nodo que aparecen más de una vez en `wf.nodes` — un `Set`/contador
 * simple, sin tocar `getWorkflowExecutionOrder` (que ya resuelve duplicados
 * quedándose con el primero para `rank`, divergencia real frente al `Map`
 * que arma `nodesById` acá y en el worker, que se queda con el último). */
function findDuplicateNodeIds(nodes: WorkflowNode[]): string[] {
  const counts = new Map<string, number>()
  for (const n of nodes) counts.set(n.id, (counts.get(n.id) ?? 0) + 1)
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
}

/** Aristas cuyo `sourceNodeId` o `targetNodeId` no existe en `wf.nodes`. */
function findDanglingEdgeIds(wf: WorkflowGraph): string[] {
  const nodeIdSet = new Set(wf.nodes.map((n) => n.id))
  return wf.edges
    .filter((e) => !nodeIdSet.has(e.sourceNodeId) || !nodeIdSet.has(e.targetNodeId))
    .map((e) => e.id)
}

/**
 * Orden final del catálogo (ADR 0009): errores primero, después warnings;
 * dentro de cada grupo, por índice de primera aparición en `wf.nodes` (mismo
 * desempate determinístico que ya usa Kahn en `getWorkflowExecutionOrder`).
 * Una issue sin `nodeIds` (ej. `empty_workflow`, `orchestrator_missing`) va
 * primera dentro de su grupo de severidad. Exportada porque
 * `apps/api/.../workflow-validation.ts` mezcla sus propias issues (agente
 * borrado, conector deshabilitado) con las de acá y necesita el MISMO
 * criterio de orden, no uno propio que pueda divergir.
 */
export function sortWorkflowIssues(issues: WorkflowIssue[], wf: WorkflowGraph): WorkflowIssue[] {
  const indexById = new Map<string, number>()
  wf.nodes.forEach((n, i) => {
    if (!indexById.has(n.id)) indexById.set(n.id, i)
  })

  const rankOf = (issue: WorkflowIssue): number => {
    if (issue.nodeIds.length === 0) return -1
    let min = Infinity
    for (const id of issue.nodeIds) {
      const idx = indexById.get(id)
      if (idx !== undefined && idx < min) min = idx
    }
    return min === Infinity ? -1 : min
  }

  return [...issues].sort((a, b) => {
    const severityA = a.severity === 'error' ? 0 : 1
    const severityB = b.severity === 'error' ? 0 : 1
    if (severityA !== severityB) return severityA - severityB
    return rankOf(a) - rankOf(b)
  })
}

/**
 * Valida únicamente la FORMA de un flujo — sin Prisma, sin conocer agentes
 * ni conectores reales (ADR 0009). Reutiliza `getWorkflowExecutionOrder`
 * (ADR 0005) para todo lo de alcanzabilidad: el `order` que devuelve ES el
 * conjunto alcanzable, así que un nodo de `wf.nodes` que no aparece ahí (y el
 * flujo no tiene ciclo) es huérfano.
 *
 * Reglas de severidad y supresión (ADR 0009, ver también el informe de
 * sesión de 1.5):
 * - `empty_workflow` (0 nodos): única issue, suprime todo lo demás.
 * - `cycle`: única issue, suprime todo lo demás — con ciclo la
 *   alcanzabilidad es indecidible.
 * - `orchestrator_missing`/`orchestrator_not_in_nodes`: error; cuando pasa
 *   esto, `node_unreachable` y `empty_sequence` se suprimen (serían
 *   redundantes, listarían todo) — se logra de forma natural: sin
 *   orquestador válido, `getWorkflowExecutionOrder` devuelve `order: []`, así
 *   que no hay nada alcanzable sobre lo que calcular esos dos.
 * - `empty_sequence`: hay orquestador válido pero NINGÚN nodo alcanzable es
 *   ejecutable — error, y en ese caso NO se emite además `node_not_executable`
 *   (serían las mismas issues con severidad distinta).
 * - `duplicate_node_id`: error, siempre que haya ids repetidos en `wf.nodes`
 *   (no depende de alcanzabilidad).
 * - `node_unreachable`: warning, nodos de `wf.nodes` fuera del `order`.
 * - `edge_dangling`: warning, aristas con un extremo que no existe en
 *   `wf.nodes` (no depende de alcanzabilidad ni de orquestador).
 * - `node_not_executable`: warning, nodo alcanzable pero sin `agentId`/
 *   `connectorId` (o `nodeType` inválido) — el worker ya lo filtra en
 *   silencio hoy, esto lo hace visible.
 */
export function validateWorkflowGraph(wf: WorkflowGraph): WorkflowIssue[] {
  if (wf.nodes.length === 0) {
    return [{
      code:     'empty_workflow',
      severity: 'error',
      message:  describeEmptyWorkflow(),
      nodeIds:  [],
    }]
  }

  const orderResult = getWorkflowExecutionOrder(wf)
  if (!orderResult.ok) {
    return [{
      code:     'cycle',
      severity: 'error',
      message:  describeCycle(orderResult.blockedNodeIds),
      nodeIds:  orderResult.blockedNodeIds,
    }]
  }

  const issues: WorkflowIssue[] = []
  const nodesById = new Map(wf.nodes.map((n) => [n.id, n]))

  const duplicateIds = findDuplicateNodeIds(wf.nodes)
  if (duplicateIds.length > 0) {
    issues.push({
      code:     'duplicate_node_id',
      severity: 'error',
      message:  describeDuplicateNodeId(duplicateIds),
      nodeIds:  duplicateIds,
    })
  }

  let orchestratorProblem = false
  if (!wf.orchestratorNodeId) {
    issues.push({
      code:     'orchestrator_missing',
      severity: 'error',
      message:  describeOrchestratorMissing(),
      nodeIds:  [],
    })
    orchestratorProblem = true
  } else if (!nodesById.has(wf.orchestratorNodeId)) {
    issues.push({
      code:     'orchestrator_not_in_nodes',
      severity: 'error',
      message:  describeOrchestratorNotInNodes(wf.orchestratorNodeId),
      nodeIds:  [wf.orchestratorNodeId],
    })
    orchestratorProblem = true
  }

  if (!orchestratorProblem) {
    const reachableSet = new Set(orderResult.order)
    const unreachableIds = Array.from(
      new Set(wf.nodes.filter((n) => !reachableSet.has(n.id)).map((n) => n.id)),
    )
    if (unreachableIds.length > 0) {
      issues.push({
        code:     'node_unreachable',
        severity: 'warning',
        message:  describeNodeUnreachable(),
        nodeIds:  unreachableIds,
      })
    }

    const notExecutableIds = orderResult.order.filter((id) => {
      const node = nodesById.get(id)
      return node ? !isExecutableNode(node) : false
    })

    if (orderResult.order.length > 0 && notExecutableIds.length === orderResult.order.length) {
      // Ningún nodo alcanzable sirve: es el mismo caso que hoy hace fallar
      // al worker con `describeEmptySequence` — no se agrega además
      // `node_not_executable` para los mismos nodos con otra severidad.
      issues.push({
        code:     'empty_sequence',
        severity: 'error',
        message:  describeEmptySequence(),
        nodeIds:  [...orderResult.order],
      })
    } else if (notExecutableIds.length > 0) {
      issues.push({
        code:     'node_not_executable',
        severity: 'warning',
        message:  describeNodeNotExecutable(),
        nodeIds:  notExecutableIds,
      })
    }

    const withSuccessors = new Set(wf.edges.filter(e => nodesById.has(e.targetNodeId)).map(e => e.sourceNodeId))
    const danglingGates = orderResult.order.filter(id => nodesById.get(id)?.nodeType === 'approval' && !withSuccessors.has(id))
    if (danglingGates.length > 0) {
      issues.push({ code: 'approval_node_without_successors', severity: 'warning', message: describeApprovalNodeWithoutSuccessors(), nodeIds: danglingGates })
    }
  }

  const danglingEdgeIds = findDanglingEdgeIds(wf)
  if (danglingEdgeIds.length > 0) {
    issues.push({
      code:     'edge_dangling',
      severity: 'warning',
      message:  describeEdgeDangling(),
      nodeIds:  [],
      edgeIds:  danglingEdgeIds,
    })
  }

  return sortWorkflowIssues(issues, wf)
}
