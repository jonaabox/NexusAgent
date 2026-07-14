/**
 * HITL (Human-in-the-Loop) approval queue.
 * Human agents see pending AI artifacts and approve or reject them.
 * This page can also be embedded in InmueblePro's LeadDetailPage via iframe
 * or via a shared API call.
 */
import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'

interface PendingRun {
  runId:        string
  workflowName: string
  externalId:   string | null
  externalType: string | null
  context:      Record<string, unknown>
  artifacts:    Array<{
    id:        string
    step:      number
    agentName: string
    agentRole: string
    content:   string
    approved:  boolean
  }>
  createdAt: string
}

export function HitlPage() {
  const [runs,     setRuns]     = useState<PendingRun[]>([])
  const [loading,  setLoading]  = useState(true)
  const [feedback, setFeedback] = useState<Record<string, string>>({})

  async function load() {
    setLoading(true)
    const { data } = await apiClient.get('/hitl/pending')
    setRuns(data)
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function approve(artifactId: string) {
    await apiClient.post(`/hitl/${artifactId}/approve`, { feedback: feedback[artifactId] })
    load()
  }

  async function reject(artifactId: string) {
    await apiClient.post(`/hitl/${artifactId}/reject`, { feedback: feedback[artifactId] })
    load()
  }

  return (
    <div className="p-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-white">Cola de Aprobación</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Artefactos generados por agentes que requieren revisión humana antes de enviarse.
        </p>
      </div>

      {loading && <p className="text-sm text-slate-500">Cargando…</p>}

      {!loading && runs.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-surface-border py-20 text-center">
          <p className="text-3xl text-slate-700">◎</p>
          <p className="mt-3 text-sm font-medium text-slate-500">Sin aprobaciones pendientes</p>
        </div>
      )}

      <div className="space-y-6">
        {runs.map((run) => (
          <div key={run.runId} className="rounded-xl border border-surface-border bg-surface-card p-5">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <p className="font-semibold text-white">{run.workflowName}</p>
                {run.externalId && (
                  <p className="mt-0.5 text-xs text-slate-500">
                    {run.externalType ?? 'Entidad'}: <span className="text-slate-400">{run.externalId}</span>
                  </p>
                )}
              </div>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-400">
                Esperando aprobación
              </span>
            </div>

            {run.artifacts.map((artifact) => (
              <div key={artifact.id} className="mb-4 rounded-lg border border-surface-border bg-surface p-4">
                <div className="mb-2 flex items-center gap-2">
                  <span className="text-xs font-medium text-brand-400">{artifact.agentName}</span>
                  <span className="text-[10px] text-slate-600">·</span>
                  <span className="text-[10px] text-slate-600">{artifact.agentRole}</span>
                  <span className="ml-auto text-[10px] text-slate-600">Paso {artifact.step + 1}</span>
                </div>
                <pre className="whitespace-pre-wrap text-sm text-slate-300">{artifact.content}</pre>

                <div className="mt-3 space-y-2">
                  <textarea
                    placeholder="Feedback opcional…"
                    value={feedback[artifact.id] ?? ''}
                    onChange={(e) => setFeedback((f) => ({ ...f, [artifact.id]: e.target.value }))}
                    rows={2}
                    className="w-full resize-none rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-xs text-slate-300 placeholder-slate-600 focus:border-brand-500 focus:outline-none"
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={() => approve(artifact.id)}
                      className="flex-1 rounded-lg bg-brand-500/20 py-1.5 text-xs font-medium text-brand-400 hover:bg-brand-500/30"
                    >
                      Aprobar y enviar
                    </button>
                    <button
                      onClick={() => reject(artifact.id)}
                      className="flex-1 rounded-lg border border-red-500/30 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/10"
                    >
                      Rechazar
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}