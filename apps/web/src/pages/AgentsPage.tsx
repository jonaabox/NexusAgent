/**
 * Adapted from DashboardAuto's AgentsPage.
 * Key difference: all mutations go to the API (useAgentStore is API-backed).
 */
import { useEffect, useState } from 'react'
import { useAgentStore } from '../store/useAgentStore'
import type { AgentTemplate } from '@nexus/agent-core'

const inputClass = 'w-full rounded-lg border border-surface-border bg-surface px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:border-brand-500 focus:outline-none'
const labelClass = 'mb-1 block text-xs font-medium text-slate-400'

const DEFAULT_PROMPT = 'Eres un agente especializado. Analizá el contexto provisto y generá una respuesta estructurada, clara y accionable. Respondé siempre en español con criterio experto en tu área.'

export function AgentsPage() {
  const { agents, skills, loading, fetchAgents, fetchSkills, createAgent, deleteAgent, createSkill, deleteSkill } = useAgentStore()

  const [name,         setName]         = useState('')
  const [roleName,     setRoleName]     = useState('')
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_PROMPT)
  const [modelId,      setModelId]      = useState('meta/llama-3.3-70b-instruct')
  const [apiKey,       setApiKey]       = useState('')
  const [baseUrl,      setBaseUrl]      = useState('https://integrate.api.nvidia.com/v1')
  const [skillName,    setSkillName]    = useState('')
  const [skillContent, setSkillContent] = useState('')
  const [saving,       setSaving]       = useState(false)

  useEffect(() => { fetchAgents(); fetchSkills() }, [])

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || !roleName.trim()) return
    setSaving(true)
    await createAgent({
      name,
      roleName,
      systemPrompt,
      modelId,
      modelConfig: { modelId, apiKey, baseUrl, temperature: 0.3, topP: 0.7, maxTokens: 4096 },
      skillIds: [],
    })
    setName(''); setRoleName(''); setSystemPrompt(DEFAULT_PROMPT); setApiKey('')
    setSaving(false)
  }

  async function handleCreateSkill(e: React.FormEvent) {
    e.preventDefault()
    if (!skillName.trim() || !skillContent.trim()) return
    await createSkill(skillName.trim(), skillContent.trim())
    setSkillName(''); setSkillContent('')
  }

  return (
    <div className="p-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-white">Agentes</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Definí agentes de IA especializados que ejecutarán tareas dentro de tus flujos.
        </p>
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        {/* Agent list */}
        <div>
          <h2 className="mb-4 text-sm font-semibold text-slate-300">Agentes configurados ({agents.length})</h2>
          {loading && <p className="text-xs text-slate-500">Cargando…</p>}
          <div className="space-y-3">
            {agents.map((agent) => (
              <AgentCard key={agent.id} agent={agent} onDelete={() => deleteAgent(agent.id)} />
            ))}
          </div>

          <form onSubmit={handleCreateAgent} className="mt-6 rounded-xl border border-surface-border bg-surface-card p-5 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Nuevo agente</h3>
            <div>
              <label className={labelClass}>Nombre</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Agente de seguimiento" className={inputClass} required />
            </div>
            <div>
              <label className={labelClass}>Rol / especialidad</label>
              <input value={roleName} onChange={(e) => setRoleName(e.target.value)} placeholder="Ventas, Marketing, QA…" className={inputClass} required />
            </div>
            <div>
              <label className={labelClass}>Modelo</label>
              <input value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder="meta/llama-3.3-70b-instruct" className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Base URL del proveedor</label>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>API Key del modelo <span className="text-slate-600 font-normal">(se almacena en la DB)</span></label>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="nvapi-..." autoComplete="off" className={inputClass} required />
            </div>
            <div>
              <label className={labelClass}>System prompt</label>
              <textarea value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} rows={4} className={`${inputClass} resize-none`} />
            </div>
            <button type="submit" disabled={saving} className="w-full rounded-lg bg-brand-500/20 py-2 text-xs font-semibold text-brand-400 hover:bg-brand-500/30 disabled:opacity-50">
              {saving ? 'Creando…' : '+ Crear agente'}
            </button>
          </form>
        </div>

        {/* Skills */}
        <div>
          <h2 className="mb-4 text-sm font-semibold text-slate-300">Base de conocimiento ({skills.length} skills)</h2>
          <div className="space-y-2">
            {skills.map((skill) => (
              <div key={skill.id} className="flex items-center justify-between rounded-lg border border-surface-border bg-surface-card px-3 py-2">
                <p className="text-sm text-slate-300">{skill.name}</p>
                <button onClick={() => deleteSkill(skill.id)} className="text-xs text-slate-600 hover:text-red-400">✕</button>
              </div>
            ))}
          </div>

          <form onSubmit={handleCreateSkill} className="mt-4 rounded-xl border border-surface-border bg-surface-card p-5 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Nuevo skill</h3>
            <div>
              <label className={labelClass}>Nombre del skill</label>
              <input value={skillName} onChange={(e) => setSkillName(e.target.value)} placeholder="Protocolo de seguimiento de leads" className={inputClass} required />
            </div>
            <div>
              <label className={labelClass}>Contenido</label>
              <textarea value={skillContent} onChange={(e) => setSkillContent(e.target.value)} rows={6} placeholder="Pegá aquí el documento o instrucciones…" className={`${inputClass} resize-none`} required />
            </div>
            <button type="submit" className="w-full rounded-lg border border-surface-border py-2 text-xs font-medium text-slate-400 hover:border-brand-500/40 hover:text-brand-400">
              + Agregar skill
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

function AgentCard({ agent, onDelete }: { agent: AgentTemplate; onDelete: () => void }) {
  return (
    <div className="group flex items-start justify-between rounded-xl border border-surface-border bg-surface-card p-4 hover:border-brand-500/30 transition-colors">
      <div className="min-w-0">
        <p className="font-medium text-white">{agent.name}</p>
        <span className="mt-1 inline-block rounded-full border border-brand-500/30 bg-brand-500/10 px-2 py-0.5 text-[10px] text-brand-400">
          {agent.roleName}
        </span>
        <p className="mt-2 line-clamp-2 text-xs text-slate-600">{agent.systemPrompt}</p>
      </div>
      <button onClick={onDelete} className="ml-3 shrink-0 text-xs text-slate-600 opacity-0 group-hover:opacity-100 hover:text-red-400 transition-all">✕</button>
    </div>
  )
}