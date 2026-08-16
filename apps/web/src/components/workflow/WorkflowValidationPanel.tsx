import { useState } from 'react'
import type { WorkflowIssue, WorkflowIssueCode } from '@nexus/agent-core'
import type { Page } from '../layout/Sidebar'
import type { UseWorkflowValidationResult } from '../../hooks/useWorkflowValidation'

// ── Diseño cerrado por ui-ux para el item 1.5 (Sesión A2) — ver informe de
// sesión y docs/BACKLOG.md. Seis estados posibles, copy literal. No rediseñar.

interface WorkflowValidationPanelProps {
  validation:    UseWorkflowValidationResult
  onNavigate?:   (page: Page) => void
  onJumpToNode?: (nodeId: string) => void
  isDirty?:      boolean
  /**
   * Deviación aditiva sobre el contrato de props de ui-ux (documentada en el
   * informe de esta sesión): sin esto, el botón "Ir al nodo"/"Ir al primer
   * nodo afectado" no puede saber si el nodo referenciado por la issue sigue
   * en la secuencia local sin guardar de `WorkflowsPage` — y el diseño exige
   * explícitamente no renderizar el botón cuando ya no está. `ChatPage` no la
   * pasa (tampoco pasa `onJumpToNode`), así que ahí el botón simplemente
   * nunca se ofrece, sin necesidad de esta prop.
   */
  nodeExists?:   (nodeId: string) => boolean
}

const AGENT_ISSUE_CODES = new Set<WorkflowIssueCode>([
  'agent_not_found', 'agent_missing_api_key', 'agent_key_undecryptable',
])
const CONNECTOR_ISSUE_CODES = new Set<WorkflowIssueCode>([
  'connector_not_found', 'connector_disabled', 'connector_type_not_executable', 'connector_config_undecryptable',
])

const ACTION_BUTTON_CLASSES =
  'shrink-0 rounded-lg border border-surface-border px-2.5 py-1 text-[11px] font-medium text-slate-400 hover:border-brand-500/40 hover:text-brand-400 transition-colors'

function severityLabel(severity: WorkflowIssue['severity']): string {
  return severity === 'error' ? 'Error' : 'Advertencia'
}

function severityPillClasses(severity: WorkflowIssue['severity']): string {
  return severity === 'error'
    ? 'border-red-500/30 bg-red-500/10 text-red-400'
    : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
}

/** Línea secundaria de una fila de issue, en el orden de prioridad del diseño. */
function secondaryLine(issue: WorkflowIssue): string | null {
  if (issue.ref?.kind === 'agent')     return `Agente: ${issue.ref.name ?? issue.ref.id}`
  if (issue.ref?.kind === 'connector') return `Conector: ${issue.ref.name ?? issue.ref.id}`
  if (issue.nodeIds.length > 0)        return `Afecta ${issue.nodeIds.length} nodo(s) del flujo`
  return null
}

function IssueRow({
  issue,
  onNavigate,
  onJumpToNode,
  nodeExists,
}: {
  issue:         WorkflowIssue
  onNavigate?:   (page: Page) => void
  onJumpToNode?: (nodeId: string) => void
  nodeExists?:   (nodeId: string) => boolean
}) {
  const secondary = secondaryLine(issue)

  let actionLabel: string | null = null
  let onAction: (() => void) | null = null

  if (AGENT_ISSUE_CODES.has(issue.code) && onNavigate) {
    actionLabel = 'Ir a Agentes'
    onAction = () => onNavigate('agents')
  } else if (CONNECTOR_ISSUE_CODES.has(issue.code) && onNavigate) {
    actionLabel = 'Ir a Conectores'
    onAction = () => onNavigate('connectors')
  } else if (issue.nodeIds.length > 0 && onJumpToNode) {
    const targetNodeId = issue.nodeIds[0]
    if (!nodeExists || nodeExists(targetNodeId)) {
      actionLabel = issue.nodeIds.length > 1 ? 'Ir al primer nodo afectado' : 'Ir al nodo'
      onAction = () => onJumpToNode(targetNodeId)
    }
  }

  return (
    <li className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${severityPillClasses(issue.severity)}`}>
            {severityLabel(issue.severity)}
          </span>
          <span className="text-xs text-slate-300">{issue.message}</span>
        </div>
        {secondary && <p className="mt-0.5 text-[11px] text-slate-600">{secondary}</p>}
      </div>
      {onAction && actionLabel && (
        <button onClick={onAction} className={ACTION_BUTTON_CLASSES}>
          {actionLabel}
        </button>
      )}
    </li>
  )
}

function IssueList({
  issues,
  onNavigate,
  onJumpToNode,
  nodeExists,
}: {
  issues:        WorkflowIssue[]
  onNavigate?:   (page: Page) => void
  onJumpToNode?: (nodeId: string) => void
  nodeExists?:   (nodeId: string) => boolean
}) {
  // No se reordena — ya viene ordenado del backend (errores primero, por
  // rank). Solo se agrupa visualmente por severidad con encabezados.
  const errors   = issues.filter((i) => i.severity === 'error')
  const warnings = issues.filter((i) => i.severity === 'warning')

  return (
    <div className="mt-3 space-y-4">
      {errors.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Errores ({errors.length})
          </p>
          <ul className="mt-1 divide-y divide-surface-border">
            {errors.map((issue, i) => (
              <IssueRow key={`${issue.code}-error-${i}`} issue={issue} onNavigate={onNavigate} onJumpToNode={onJumpToNode} nodeExists={nodeExists} />
            ))}
          </ul>
        </div>
      )}
      {warnings.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Advertencias ({warnings.length})
          </p>
          <ul className="mt-1 divide-y divide-surface-border">
            {warnings.map((issue, i) => (
              <IssueRow key={`${issue.code}-warning-${i}`} issue={issue} onNavigate={onNavigate} onJumpToNode={onJumpToNode} nodeExists={nodeExists} />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function WorkflowValidationPanel({
  validation,
  onNavigate,
  onJumpToNode,
  isDirty,
  nodeExists,
}: WorkflowValidationPanelProps) {
  const [warningsExpanded, setWarningsExpanded] = useState(false)
  const { phase, data, errorMessage, refetch } = validation

  // ── Regla transversal (solo aplica cuando la usa WorkflowsPage vía isDirty) ──
  // Con cambios locales sin guardar, los resultados de la última validación
  // describen lo persistido, no lo que se ve en el editor: se degrada a una
  // nota neutra sin importar `data`, `phase` ni `errorMessage`.
  if (isDirty) {
    return (
      <div role="status" aria-live="polite" className="border-b border-surface-border bg-surface-card px-4 py-2 text-xs text-slate-500">
        Estos resultados son del último guardado — guardá para volver a chequear.
      </div>
    )
  }

  // ── Estado 1: cargando (pasados 400ms sin respuesta) ─────────────────────────
  if (phase === 'loading') {
    return (
      <div role="status" aria-live="polite" className="border-b border-surface-border bg-surface-card px-4 py-2 text-xs text-slate-500 animate-pulse">
        Verificando el flujo…
        <span className="sr-only">Verificando el estado del flujo, esperá un momento.</span>
      </div>
    )
  }

  // ── Estado 6: error de la consulta misma ──────────────────────────────────────
  if (phase === 'error') {
    const isNotFound = errorMessage === 'Este flujo ya no existe.'
    return (
      <div role="status" aria-live="polite" className="border-b border-surface-border bg-surface-card px-4 py-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-400">{errorMessage}</p>
          {isNotFound
            ? onNavigate && (
                <button onClick={() => onNavigate('workflows')} className={ACTION_BUTTON_CLASSES}>
                  Volver a Flujos
                </button>
              )
            : (
                <button onClick={refetch} className={ACTION_BUTTON_CLASSES}>
                  Reintentar
                </button>
              )}
        </div>
        <span className="sr-only">
          No se pudo verificar el flujo por un problema nuestro. No sabemos si tiene errores — no se bloqueó nada por esto.
        </span>
      </div>
    )
  }

  // Sin resultado todavía (recién montado, sin fetch resuelto aún) — nada que mostrar.
  if (!data) return null

  const isEmptyWorkflow = data.issues.length === 1 && data.issues[0].code === 'empty_workflow'

  // ── Estado 5: flujo vacío ──────────────────────────────────────────────────────
  // `WorkflowsPage` no monta este componente para este caso (ya tiene su
  // propio placeholder de secuencia vacía) — acá solo se llega a este bloque
  // cuando lo usa `ChatPage`.
  if (isEmptyWorkflow) {
    return (
      <div role="status" aria-live="polite" className="flex items-center justify-between gap-3 border-b border-surface-border bg-sky-500/10 px-4 py-2.5">
        <p className="text-xs text-sky-400">
          ◇ Este flujo todavía no tiene agentes — armalo en Flujos antes de probarlo.
        </p>
        {onNavigate && (
          <button onClick={() => onNavigate('workflows')} className="shrink-0 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-400 hover:bg-sky-500/20 transition-colors">
            Ir a Flujos
          </button>
        )}
        <span className="sr-only">
          Este flujo todavía no tiene ningún agente configurado. Andá a la sección Flujos para armarlo antes de probarlo acá.
        </span>
      </div>
    )
  }

  const { error, warning } = data.counts

  // ── Estado 2: sin problemas ────────────────────────────────────────────────────
  if (error === 0 && warning === 0) {
    return (
      <div role="status" aria-live="polite" className="flex items-center justify-between gap-3 border-b border-surface-border bg-emerald-500/10 px-4 py-2">
        <p className="text-xs text-emerald-400">✓ Sin problemas — este flujo está listo para disparar</p>
        <button onClick={refetch} className={ACTION_BUTTON_CLASSES}>
          Revisar de nuevo
        </button>
        <span className="sr-only">Validación del flujo: sin problemas encontrados. El flujo está listo para disparar.</span>
      </div>
    )
  }

  // ── Estado 3: con warnings, sin errores ───────────────────────────────────────
  if (error === 0) {
    const panelId = 'workflow-validation-warnings-detail'
    return (
      <div role="status" aria-live="polite" className="border-b border-surface-border bg-amber-500/10 px-4 py-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-amber-400">
            ! {warning} advertencia{warning !== 1 ? 's' : ''} — el flujo corre igual
          </p>
          <button
            aria-expanded={warningsExpanded}
            aria-controls={panelId}
            onClick={() => setWarningsExpanded((v) => !v)}
            className={ACTION_BUTTON_CLASSES}
          >
            {warningsExpanded ? 'Ocultar detalle' : 'Ver detalle'}
          </button>
        </div>
        <span className="sr-only">
          Validación del flujo: {warning} advertencia{warning !== 1 ? 's' : ''} encontrada{warning !== 1 ? 's' : ''}. El flujo se puede disparar igual.
        </span>
        {warningsExpanded && (
          <div id={panelId}>
            <IssueList issues={data.issues} onNavigate={onNavigate} onJumpToNode={onJumpToNode} nodeExists={nodeExists} />
          </div>
        )}
      </div>
    )
  }

  // ── Estado 4: con errores — panel siempre expandido, nunca colapsable ────────
  return (
    <div role="status" aria-live="polite" className="rounded-xl border border-red-500/30 bg-red-500/5 p-4">
      <p className="text-xs font-semibold text-red-400">
        ✕ {error} error{error !== 1 ? 'es' : ''}{warning > 0 ? ` y ${warning} advertencia${warning !== 1 ? 's' : ''}` : ''} — este flujo no va a ejecutar lo que dibujaste
      </p>
      <span className="sr-only">
        Validación del flujo: {error} error{error !== 1 ? 'es' : ''}{warning > 0 ? ` y ${warning} advertencia${warning !== 1 ? 's' : ''}` : ''} encontrados. El flujo no puede dispararse así.
      </span>
      <IssueList issues={data.issues} onNavigate={onNavigate} onJumpToNode={onJumpToNode} nodeExists={nodeExists} />
    </div>
  )
}
