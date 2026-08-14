/**
 * Adapts DashboardAuto's useAgentStore to be API-backed instead of localStorage-only.
 * Zustand acts as a local cache; truth lives in NexusAgent's DB.
 */
import { create } from 'zustand'
import { apiClient } from '../api/client'
import type { AgentTemplate, AgentSkill } from '@nexus/agent-core'

// El body de crear/editar agente no tiene `hasApiKey` (es derivado, sólo lo
// devuelve la API) y en cambio tiene `apiKey`, que no es parte de
// `AgentTemplate` — vive como campo de primer nivel del body, nunca dentro
// de `modelConfig` (ver ADR 0003).
type AgentDraft = Omit<AgentTemplate, 'id' | 'tenantId' | 'createdAt' | 'updatedAt' | 'hasApiKey'> & {
  apiKey?: string
}
// En el PATCH, `apiKey` es tri-estado: ausente conserva la clave existente,
// `null` la borra, string la reemplaza.
type AgentPatch = Partial<Omit<AgentTemplate, 'id' | 'tenantId' | 'createdAt' | 'updatedAt' | 'hasApiKey'>> & {
  apiKey?: string | null
}

interface AgentState {
  agents:       AgentTemplate[]
  skills:       AgentSkill[]
  loading:      boolean
  skillsLoading: boolean
  skillsError:  string | null

  fetchAgents:   () => Promise<void>
  fetchSkills:   () => Promise<void>
  createAgent:   (data: AgentDraft) => Promise<AgentTemplate>
  updateAgent:   (id: string, patch: AgentPatch) => Promise<void>
  deleteAgent:   (id: string) => Promise<void>
  createSkill:   (name: string, content: string) => Promise<AgentSkill>
  deleteSkill:   (id: string) => Promise<void>
  getAgentSkills:(agentId: string) => AgentSkill[]
}

export const useAgentStore = create<AgentState>((set, get) => ({
  agents:        [],
  skills:        [],
  loading:       false,
  skillsLoading: false,
  skillsError:   null,

  fetchAgents: async () => {
    set({ loading: true })
    const { data } = await apiClient.get('/agents')
    set({ agents: data, loading: false })
  },

  fetchSkills: async () => {
    set({ skillsLoading: true, skillsError: null })
    try {
      const { data } = await apiClient.get('/skills')
      set({ skills: data })
    } catch {
      set({ skillsError: 'No pudimos cargar los skills.' })
    } finally {
      set({ skillsLoading: false })
    }
  },

  createAgent: async (draft) => {
    const { data } = await apiClient.post('/agents', draft)
    set((s) => ({ agents: [...s.agents, data] }))
    return data
  },

  updateAgent: async (id, patch) => {
    const { data } = await apiClient.patch(`/agents/${id}`, patch)
    set((s) => ({ agents: s.agents.map((a) => a.id === id ? data : a) }))
  },

  deleteAgent: async (id) => {
    await apiClient.delete(`/agents/${id}`)
    set((s) => ({ agents: s.agents.filter((a) => a.id !== id) }))
  },

  createSkill: async (name, content) => {
    const { data } = await apiClient.post('/skills', { name, content })
    set((s) => ({ skills: [...s.skills, data] }))
    return data
  },

  deleteSkill: async (id) => {
    await apiClient.delete(`/skills/${id}`)
    set((s) => ({ skills: s.skills.filter((sk) => sk.id !== id) }))
  },

  getAgentSkills: (agentId) => {
    const { agents, skills } = get()
    const agent = agents.find((a) => a.id === agentId)
    if (!agent) return []
    return skills.filter((sk) => agent.skillIds.includes(sk.id))
  },
}))