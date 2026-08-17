/**
 * Execution logs — adapted from DashboardAuto's LogsPage.
 * Shows all workflow runs across the tenant.
 */
import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'

interface RunLog {
  id:           string
  workflowId:   string
  workflowName: string
  phase:        string
  externalId:   string | null
  externalType: string | null
  currentStep:  number
  error:        string | null
  createdAt:    string
  completedAt:  string | null
}

const phaseBadge: Record<string, string> = {
  queued:              'bg-slate-500/20 text-slate-400',
  running:             'bg-sky-500/20 text-sky-400',
  awaiting_approval:   'bg-amber-500/20 text-amber-400',
  awaiting_gate:       'bg-purple-500/20 text-purple-400',
  complete:            'bg-emerald-500/20 text-emerald-400',
  failed:              'bg-red-500/20 text-red-400',
}

export function LogsPage() {
  const [runs,    setRuns]    = useState<RunLog[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    apiClient.get('/runs').then(({ data }) => setRuns(data)).catch(() => {}).finally(() => setLoading(false))
  }, [])

  return (
    <div className="p-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-white">Logs de ejecución</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Historial de todos los workflows ejecutados en este workspace.
        </p>
      </div>

      {loading && <p className="text-xs text-slate-500">Cargando…</p>}

      {!loading && runs.length === 0 && (
        <div className="rounded-xl border border-dashed border-surface-border py-16 text-center">
          <p className="text-sm text-slate-600">Sin ejecuciones todavía. Los logs aparecerán aquí cuando los proyectos externos disparen workflows.</p>
        </div>
      )}

      <div className="rounded-xl border border-surface-border bg-surface-card divide-y divide-surface-border overflow-hidden">
        {runs.map((run) => (
          <div key={run.id} className="flex items-start gap-4 px-4 py-3">
            <div className="shrink-0 pt-0.5">
              <p className="font-mono text-[10px] text-slate-600">{new Date(run.createdAt).toLocaleString('es-ES')}</p>
            </div>
            <span className={`shrink-0 mt-0.5 rounded-full px-2 py-0.5 text-[10px] font-medium ${phaseBadge[run.phase] ?? 'text-slate-500'}`}>
              {run.phase}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-slate-200">{run.workflowName}</p>
              {run.externalId && (
                <p className="text-xs text-slate-600">{run.externalType}: {run.externalId}</p>
              )}
              {run.error && <p className="text-xs text-red-400">{run.error}</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}