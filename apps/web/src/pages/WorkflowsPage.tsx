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
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@nexus/agent-core'

// DFS from orchestratorNodeId — returns agentIds in execution order
// (mirrors agent-core's getWorkflowExecutionSequence but runs in the browser)
function getExecutionSequence(wf: WorkflowDefinition): string[] {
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

// ── Types ─────────────────────────────────────────────────────────────────────

interface SequenceItem {
  nodeId:    string
  agentId:   string
  agentName: string
  agentRole: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildSequence(wf: WorkflowDefinition, agentMap: Map<string, { name: string; roleName: string }>): SequenceItem[] {
  const agentIds = getExecutionSequence(wf)
  return agentIds.map((agentId: string) => {
    const node  = wf.nodes.find((n) => n.agentId === agentId)
    const agent = agentMap.get(agentId)
    return {
      nodeId:    node?.id ?? uuid(),
      agentId,
      agentName: agent?.name     ?? agentId,
      agentRole: agent?.roleName ?? '',
    }
  })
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
    <div ref={setNodeRef} style={style} className="flex items-center gap-3">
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

export function WorkflowsPage() {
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
    return <WorkflowEditor workflow={wf} onBack={() => setActiveId(null)} />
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

function WorkflowEditor({ workflow, onBack }: { workflow: WorkflowDefinition; onBack: () => void }) {
  const { agents, fetchAgents } = useAgentStore()
  const { updateWorkflow }      = useWorkflowStore()

  const agentMap = new Map(agents.map((a) => [a.id, { name: a.name, roleName: a.roleName }]))

  const [sequence, setSequence] = useState<SequenceItem[]>(() => buildSequence(workflow, agentMap))
  const [saving,   setSaving]   = useState(false)
  const [saved,    setSaved]    = useState(false)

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
    const { active, over } = event
    if (over && active.id !== over.id) {
      setSequence((s) => {
        const from = s.findIndex((n) => n.nodeId === active.id as string)
        const to   = s.findIndex((n) => n.nodeId === over.id   as string)
        return arrayMove(s, from, to)
      })
    }
  }

  function addAgent(agentId: string) {
    const agent = agents.find((a) => a.id === agentId)
    if (!agent) return
    setSequence((s) => [...s, {
      nodeId:    uuid(),
      agentId:   agent.id,
      agentName: agent.name,
      agentRole: agent.roleName,
    }])
  }

  function removeNode(nodeId: string) {
    setSequence((s) => s.filter((n) => n.nodeId !== nodeId))
  }

  async function save() {
    if (sequence.length === 0) return
    setSaving(true)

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

    await updateWorkflow(workflow.id, {
      nodes,
      edges,
      orchestratorNodeId: sequence[0]?.nodeId ?? null,
    })

    setSaving(false)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const usedAgentIds = new Set(sequence.map((s) => s.agentId))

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