import { create } from 'zustand'
import { apiClient } from '../api/client'
import type { WorkflowDefinition } from '@nexus/agent-core'

interface WorkflowState {
  workflows: WorkflowDefinition[]
  loading:   boolean

  fetchWorkflows:   () => Promise<void>
  createWorkflow:   (name: string) => Promise<WorkflowDefinition>
  updateWorkflow:   (id: string, patch: Partial<WorkflowDefinition>) => Promise<void>
  deleteWorkflow:   (id: string) => Promise<void>
}

export const useWorkflowStore = create<WorkflowState>((set) => ({
  workflows: [],
  loading:   false,

  fetchWorkflows: async () => {
    set({ loading: true })
    const { data } = await apiClient.get('/workflows')
    set({ workflows: data, loading: false })
  },

  createWorkflow: async (name) => {
    const { data } = await apiClient.post('/workflows', {
      name,
      orchestratorNodeId: null,
      nodes: [],
      edges: [],
    })
    set((s) => ({ workflows: [...s.workflows, data] }))
    return data
  },

  updateWorkflow: async (id, patch) => {
    const { data } = await apiClient.patch(`/workflows/${id}`, patch)
    set((s) => ({ workflows: s.workflows.map((w) => w.id === id ? data : w) }))
  },

  deleteWorkflow: async (id) => {
    await apiClient.delete(`/workflows/${id}`)
    set((s) => ({ workflows: s.workflows.filter((w) => w.id !== id) }))
  },
}))