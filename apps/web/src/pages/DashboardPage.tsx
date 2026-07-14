import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'

interface Stats {
  totalAgents:    number
  totalWorkflows: number
  runsToday:      number
  pendingHitl:    number
  successRate:    number
}

export function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null)

  useEffect(() => {
    apiClient.get('/dashboard/stats').then(({ data }) => setStats(data)).catch(() => {})
  }, [])

  const cards = stats ? [
    { label: 'Agentes configurados', value: stats.totalAgents,    color: 'text-brand-400' },
    { label: 'Flujos de trabajo',    value: stats.totalWorkflows,  color: 'text-emerald-400' },
    { label: 'Ejecuciones hoy',      value: stats.runsToday,       color: 'text-sky-400' },
    { label: 'Pendientes de aprob.', value: stats.pendingHitl,     color: 'text-amber-400' },
  ] : []

  return (
    <div className="p-8">
      <div className="mb-8">
        <h1 className="text-xl font-bold text-white">Dashboard</h1>
        <p className="mt-0.5 text-sm text-slate-500">Resumen de actividad del orquestador.</p>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl border border-surface-border bg-surface-card p-5">
            <p className="text-xs text-slate-500">{c.label}</p>
            <p className={`mt-2 text-3xl font-bold ${c.color}`}>{c.value}</p>
          </div>
        ))}
      </div>

      <div className="mt-8 rounded-xl border border-surface-border bg-surface-card p-6">
        <h2 className="mb-4 text-sm font-semibold text-slate-300">Cómo integrar NexusAgent en tu proyecto</h2>
        <pre className="overflow-x-auto rounded-lg bg-surface p-4 text-[12px] text-slate-400">
{`// En InmueblePro — apps/api/src/modules/campaigns/campaign.worker.ts

import axios from 'axios'

// Cuando un trigger de campaña se activa (INACTIVITY, CONTRACT_EXPIRY, etc.)
async function onCampaignTrigger(lead, triggerType) {
  await axios.post('https://nexusagent.com/api/v1/external/trigger', {
    workflowId: 'wf_followup_inmobiliaria',   // ID del workflow en NexusAgent
    context: {
      entityType:  'lead',
      entityId:    lead.id,
      triggerType,
      data: {
        name:              lead.name,
        propensityScore:   lead.propensityScore,
        financialCapacity: lead.financialCapacity,
        lastInteraction:   lead.lastInteraction,
      },
    },
    webhookUrl:    'https://inmueble-pro.com/api/v1/nexus/callback',
    webhookSecret: process.env.NEXUS_WEBHOOK_SECRET,
  }, {
    headers: { Authorization: \`Bearer \${process.env.NEXUS_API_KEY}\` }
  })
}`}
        </pre>
      </div>
    </div>
  )
}