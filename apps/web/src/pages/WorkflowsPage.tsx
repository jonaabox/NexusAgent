import { useEffect, useState } from 'react'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable'
import { v4 as uuid } from 'uuid'
import { useWorkflowStore } from '../store/useWorkflowStore'
import { useAgentStore }    from '../store/useAgentStore'
import { useWorkflowValidation } from '../hooks/useWorkflowValidation'
import { WorkflowValidationPanel } from '../components/workflow/WorkflowValidationPanel'
import type { Page } from '../components/layout/Sidebar'
import { getWorkflowExecutionOrder } from '@nexus/agent-core'
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@nexus/agent-core'

// ── Types ─────────────────────────────────────────────────────────────────────

interface SequenceItem {
  nodeId:    string
  agentId:   string
  agentName: string
  agentRole: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

interface BuiltSequence {
  items:    SequenceItem[]
  hasCycle: boolean
}

/**
 * Deriva la secuencia de agentes a mostrar en el editor a partir del orden
 * topológico real (ADR 0005). Si el flujo tiene un ciclo alcanzable desde el
 * orquestador, no se arma ninguna secuencia parcial: `hasCycle: true` es la
 * única señal, y el editor bloquea la edición y el guardado (ver 1.1 en
 * `docs/BACKLOG.md`) — reparar el ciclo es alcance de 1.3/2.2.
 */
function buildSequence(wf: WorkflowDefinition, agentMap: Map<string, { name: string; roleName: string }>): BuiltSequence {
  const result = getWorkflowExecutionOrder(wf)
  if (!result.ok) return { items: [], hasCycle: true }

  const nodesById = new Map(wf.nodes.map((n) => [n.id, n]))
  const items = result.order
    .map((nodeId) => nodesById.get(nodeId))
    .filter((n): n is WorkflowNode => !!n && n.nodeType === 'agent' && !!n.agentId)
    .map((node) => {
      const agent = agentMap.get(node.agentId!)
      return {
        nodeId:    node.id,
        agentId:   node.agentId!,
        agentName: agent?.name     ?? node.agentId!,
        agentRole: agent?.roleName ?? '',
      }
    })

  return { items, hasCycle: false }
}

// ── Sortable node card ─────────────────────────────────────────────────────────

function SortableNode({
  item,
  index,
  isOrchestrator,
  onRemove,
}: {
  item:           SequenceItem
  index:          number
  isOrchestrator: boolean
  onRemove:       () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.nodeId })

  const style: React.CSSProperties = {
    transform:  transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    transition,
    opacity:    isDragging ? 0.5 : 1,
    zIndex:     isDragging ? 50 : undefined,
  }

  return (
    <div
      ref={setNodeRef}
      id={`workflow-node-${item.nodeId}`}
      tabIndex={-1}
      style={style}
      className="flex items-center gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 rounded-xl"
    >
      {/* Step connector */}
      {index > 0 && (
        <div className="absolute -top-3 left-6 h-3 w-px bg-surface-border" />
      )}

      <div
        className={`relative flex flex-1 items-center gap-3 rounded-xl border p-4 transition-colors ${
          isOrchestrator
            ? 'border-amber-500/50 bg-amber-500/5'
            : 'border-surface-border bg-surface-card'
        }`}
      >
        {/* Drag handle */}
        <button
          {...attributes}
          {...listeners}
          className="cursor-grab touch-none text-slate-600 hover:text-slate-400 active:cursor-grabbing"
        >
          ⠿
        </button>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-500/20 text-[10px] font-bold text-brand-400">
              {index + 1}
            </span>
            <span className="truncate font-medium text-white">{item.agentName}</span>
          </div>
          <span className="mt-0.5 text-xs text-slate-500">{item.agentRole}</span>
        </div>

        {isOrchestrator && (
          <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-400">
            Orquestador
          </span>
        )}

        <button
          onClick={onRemove}
          className="ml-1 shrink-0 text-xs text-slate-600 hover:text-red-400 transition-colors"
        >
          ✕
        </button>
      </div>
    </div>
  )
}

// ── Workflow list page ─────────────────────────────────────────────────────────

export function WorkflowsPage({ onNavigate }: { onNavigate: (page: Page) => void }) {
  const { workflows, loading, fetchWorkflows, createWorkflow, deleteWorkflow } = useWorkflowStore()
  const [activeId, setActiveId] = useState<string | null>(null)

  useEffect(() => { fetchWorkflows() }, [])

  async function handleCreate() {
    const wf = await createWorkflow(`Flujo ${workflows.length + 1}`)
    setActiveId(wf.id)
  }

  if (activeId) {
    const wf = workflows.find((w) => w.id === activeId)
    if (!wf) { setActiveId(null); return null }
    return <WorkflowEditor workflow={wf} onBack={() => setActiveId(null)} onNavigate={onNavigate} />
  }

  return (
    <div className="p-8">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-white">Flujos de Trabajo</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Diseñá pipelines de agentes. Cada flujo puede ser disparado por proyectos externos.
          </p>
        </div>
        <button
          onClick={handleCreate}
          className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600"
        >
          + Nuevo flujo
        </button>
      </div>

      {loading && <p className="text-xs text-slate-500">Cargando…</p>}

      {!loading && workflows.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-surface-border py-20 text-center">
          <p className="text-4xl text-slate-700">⇢</p>
          <p className="mt-3 text-sm font-medium text-slate-500">No hay flujos todavía</p>
          <button
            onClick={handleCreate}
            className="mt-4 rounded-lg bg-brand-500/20 px-5 py-2 text-sm font-medium text-brand-400 hover:bg-brand-500/30"
          >
            + Crear primer flujo
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {workflows.map((wf) => (
          <div
            key={wf.id}
            className="group flex flex-col gap-3 rounded-xl border border-surface-border bg-surface-card p-4 hover:border-brand-500/40 transition-colors"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-medium text-white">{wf.name}</p>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  {wf.nodes.length} nodo{wf.nodes.length !== 1 ? 's' : ''} · {wf.edges.length} conexión{wf.edges.length !== 1 ? 'es' : ''}
                </p>
                <p className="mt-1 font-mono text-[9px] text-slate-700">ID: {wf.id}</p>
              </div>
              <button
                onClick={(e) => { e.stopPropagation(); deleteWorkflow(wf.id) }}
                className="shrink-0 text-xs text-slate-600 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-all"
              >✕</button>
            </div>
            {wf.orchestratorNodeId && (
              <span className="w-fit rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-400">
                Orquestador asignado
              </span>
            )}
            <button
              onClick={() => setActiveId(wf.id)}
              className="w-full rounded-lg border border-surface-border py-2 text-xs font-medium text-slate-400 hover:border-brand-500/40 hover:text-brand-400 transition-colors"
            >
              Abrir editor →
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Workflow editor ────────────────────────────────────────────────────────────

function WorkflowEditor({
  workflow,
  onBack,
  onNavigate,
}: {
  workflow:   WorkflowDefinition
  onBack:     () => void
  onNavigate: (page: Page) => void
}) {
  const { agents, fetchAgents } = useAgentStore()
  const { updateWorkflow }      = useWorkflowStore()
  const validation = useWorkflowValidation(workflow.id)

  const agentMap = new Map(agents.map((a) => [a.id, { name: a.name, roleName: a.roleName }]))

  const [built] = useState<BuiltSequence>(() => buildSequence(workflow, agentMap))
  const hasCycle = built.hasCycle

  const [sequence, setSequence] = useState<SequenceItem[]>(built.items)
  const [saving,   setSaving]   = useState(false)
  const [saved,    setSaved]    = useState(false)
  const [saveError, setSaveError] = useState('')
  // `true` desde cualquier edición local (agregar/quitar/reordenar) hasta que
  // `save()` resuelve OK — mientras es `true`, el panel de validación se
  // degrada a una nota neutra: los resultados de la última llamada describen
  // lo persistido, no lo que se ve ahora en el editor.
  const [isDirty, setIsDirty] = useState(false)

  useEffect(() => { fetchAgents() }, [])

  // Re-sync sequence when agent names are loaded
  useEffect(() => {
    if (agents.length > 0) {
      setSequence((prev) =>
        prev.map((item) => {
          const agent = agents.find((a) => a.id === item.agentId)
          return agent ? { ...item, agentName: agent.name, agentRole: agent.roleName } : item
        })
      )
    }
  }, [agents])

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))

  function handleDragEnd(event: DragEndEvent) {
    if (hasCycle) return
    const { active, over } = event
    if (over && active.id !== over.id) {
      setSequence((s) => {
        const from = s.findIndex((n) => n.nodeId === active.id as string)
        const to   = s.findIndex((n) => n.nodeId === over.id   as string)
        return arrayMove(s, from, to)
      })
      setIsDirty(true)
    }
  }

  function addAgent(agentId: string) {
    if (hasCycle) return
    const agent = agents.find((a) => a.id === agentId)
    if (!agent) return
    setSequence((s) => [...s, {
      nodeId:    uuid(),
      agentId:   agent.id,
      agentName: agent.name,
      agentRole: agent.roleName,
    }])
    setIsDirty(true)
  }

  function removeNode(nodeId: string) {
    if (hasCycle) return
    setSequence((s) => s.filter((n) => n.nodeId !== nodeId))
    setIsDirty(true)
  }

  /** Mueve foco real (no solo `scrollIntoView`) al nodo de la secuencia local
   * — el navegador hace scroll-into-view solo al enfocar un elemento con
   * `tabIndex={-1}` (patrón estándar de skip-link). */
  function jumpToNode(nodeId: string) {
    const el = document.getElementById(`workflow-node-${nodeId}`)
    el?.focus()
  }

  /** Si el nodo referenciado por una issue ya no está en la secuencia local
   * (se borró sin guardar), el panel no ofrece el botón "Ir al nodo". */
  function nodeExists(nodeId: string): boolean {
    return sequence.some((item) => item.nodeId === nodeId)
  }

  async function save() {
    // Defensa en profundidad: la UI ya oculta el editor y el botón de
    // guardar cuando hay un ciclo, pero nunca dejamos que este flujo llegue
    // a `updateWorkflow` con una secuencia vacía por un ciclo — eso borraría
    // el grafo completo del flujo al guardar.
    if (hasCycle || sequence.length === 0) return
    setSaving(true)
    setSaveError('')

    const nodes: WorkflowNode[] = sequence.map((item, i) => ({
      id:       item.nodeId,
      nodeType: 'agent',
      agentId:  item.agentId,
      x:        i * 240,
      y:        0,
    }))

    const edges: WorkflowEdge[] = sequence.slice(0, -1).map((item, i) => ({
      id:           uuid(),
      sourceNodeId: item.nodeId,
      targetNodeId: sequence[i + 1].nodeId,
    }))

    try {
      await updateWorkflow(workflow.id, {
        nodes,
        edges,
        orchestratorNodeId: sequence[0]?.nodeId ?? null,
      })
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
      setIsDirty(false)
      validation.refetch()
    } catch (err: unknown) {
      // El 400 de ciclo (ADR 0007) ya trae el mensaje armado por
      // `describeCycle` en el backend — se muestra tal cual. Cualquier otro
      // error (red caída, 500, etc.) usa un mensaje genérico.
      const response = (err as { response?: { status?: number; data?: { error?: string; code?: string } } })?.response
      if (response?.data?.code === 'workflow_cycle' && response.data.error) {
        setSaveError(response.data.error)
      } else if (!response) {
        setSaveError('No pudimos conectar con el servidor. Revisá tu conexión y probá de nuevo.')
      } else {
        setSaveError('No se pudo guardar el flujo. Probá de nuevo en unos segundos.')
      }
    } finally {
      setSaving(false)
    }
  }

  const usedAgentIds = new Set(sequence.map((s) => s.agentId))

  // Un flujo con un ciclo alcanzable desde el orquestador no se puede editar
  // desde este armador de secuencia lineal: no hay una secuencia válida que
  // mostrar, y guardar sobre eso borraría el grafo real. La reparación del
  // ciclo es alcance de 1.3/2.2 (lienzo), no de este editor.
  if (hasCycle) {
    return (
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-surface-border bg-surface-card px-4 py-2.5">
          <button onClick={onBack} className="text-xs text-slate-500 hover:text-slate-300 transition-colors">
            ← Flujos
          </button>
          <span className="text-slate-700">/</span>
          <span className="text-sm font-semibold text-white">{workflow.name}</span>
          <span className="ml-auto font-mono text-[10px] text-slate-600">ID: {workflow.id}</span>
        </header>
        <div className="flex flex-1 items-center justify-center p-8">
          <div className="max-w-md rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-center">
            <p className="text-sm font-medium text-amber-400">
              Este flujo tiene un ciclo y no se puede ejecutar ni editar desde acá.
            </p>
            <p className="mt-2 text-xs text-slate-500">
              Corregí las conexiones del flujo antes de volver a intentarlo.
            </p>
          </div>
        </div>
      </div>
    )
  }

  // El flujo persistido (última validación buena conocida) no tiene ningún
  // agente/conector: es el mismo caso que ya cubre el placeholder de
  // secuencia vacía de más abajo, así que el panel no se duplica para él
  // mientras no haya ediciones locales sin guardar.
  const isEmptyPersistedValidation =
    validation.data?.issues.length === 1 && validation.data.issues[0].code === 'empty_workflow'

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <header className="flex shrink-0 items-center gap-3 border-b border-surface-border bg-surface-card px-4 py-2.5">
        <button onClick={onBack} className="text-xs text-slate-500 hover:text-slate-300 transition-colors">
          ← Flujos
        </button>
        <span className="text-slate-700">/</span>
        <span className="text-sm font-semibold text-white">{workflow.name}</span>
        <span className="ml-auto font-mono text-[10px] text-slate-600">ID: {workflow.id}</span>
        <button
          onClick={save}
          disabled={saving || sequence.length === 0}
          className="rounded-lg bg-brand-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-600 disabled:opacity-40 transition-colors"
        >
          {saving ? 'Guardando…' : saved ? '✓ Guardado' : 'Guardar flujo'}
        </button>
      </header>

      {/* Panel de validación (item 1.5): no se monta para el caso "flujo vacío"
          mientras no hay ediciones locales sin guardar — ya existe el
          placeholder correcto para eso más abajo, no se duplica. Con
          ediciones locales sin guardar, se muestra igual para dar la nota de
          "guardá para volver a chequear" (isDirty tiene prioridad interna). */}
      {(isDirty || !isEmptyPersistedValidation) && (
        <WorkflowValidationPanel
          validation={validation}
          onNavigate={onNavigate}
          onJumpToNode={jumpToNode}
          isDirty={isDirty}
          nodeExists={nodeExists}
        />
      )}

      {saveError && (
        <div className="shrink-0 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-400">
          {saveError}
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Left panel: available agents */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-surface-border bg-surface p-4">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
            Agentes disponibles
          </p>
          {agents.length === 0 && (
            <p className="text-xs text-slate-600">Sin agentes. Creá uno en la sección Agentes.</p>
          )}
          <div className="space-y-2 overflow-y-auto">
            {agents.map((agent) => (
              <button
                key={agent.id}
                onClick={() => addAgent(agent.id)}
                className="group w-full rounded-lg border border-surface-border bg-surface-card p-3 text-left hover:border-brand-500/40 transition-colors"
              >
                <p className="text-xs font-medium text-white group-hover:text-brand-400 transition-colors">
                  {agent.name}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-600">{agent.roleName}</p>
                {usedAgentIds.has(agent.id) && (
                  <span className="mt-1 inline-block text-[9px] text-brand-500">En el flujo</span>
                )}
              </button>
            ))}
          </div>
        </aside>

        {/* Center: sequence builder */}
        <main className="flex flex-1 flex-col overflow-y-auto p-6">
          <div className="mb-4 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Secuencia de ejecución
            </p>
            {sequence.length > 0 && (
              <span className="text-[10px] text-slate-600">
                {sequence.length} paso{sequence.length !== 1 ? 's' : ''} · arrastrá para reordenar
              </span>
            )}
          </div>

          {sequence.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-surface-border py-16 text-center">
              <p className="text-3xl text-slate-700">⇢</p>
              <p className="mt-3 text-sm text-slate-500">Hacé clic en un agente para agregarlo al flujo</p>
              <p className="mt-1 text-xs text-slate-700">
                El primer agente se convierte automáticamente en el orquestador
              </p>
            </div>
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={sequence.map((s) => s.nodeId)} strategy={verticalListSortingStrategy}>
                <div className="relative space-y-3">
                  {sequence.map((item, index) => (
                    <SortableNode
                      key={item.nodeId}
                      item={item}
                      index={index}
                      isOrchestrator={index === 0}
                      onRemove={() => removeNode(item.nodeId)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          )}
        </main>

        {/* Right info panel */}
        <aside className="hidden w-56 shrink-0 border-l border-surface-border bg-surface p-4 xl:flex xl:flex-col">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Info</p>
          <div className="space-y-3 text-xs text-slate-500">
            <p>El <span className="text-amber-400">orquestador</span> es siempre el primer paso de la secuencia.</p>
            <p>Cada agente recibe como contexto la salida del paso anterior.</p>
            <p>Al guardar, las conexiones se regeneran automáticamente entre pasos consecutivos.</p>
            <div className="mt-4 rounded-lg border border-surface-border bg-surface-card p-3">
              <p className="mb-1 text-[10px] font-semibold text-slate-400">ID para trigger externo</p>
              <p className="break-all font-mono text-[9px] text-brand-400">{workflow.id}</p>
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}