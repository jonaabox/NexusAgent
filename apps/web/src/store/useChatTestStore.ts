import { create } from 'zustand'
import { apiClient } from '../api/client'

type ChatRole = 'user' | 'assistant' | 'error'

interface RunArtifact {
  step:      number
  agentName: string
  agentRole: string
  content:   string
  approved:  boolean
}

interface ChatMessage {
  id:      string
  role:    ChatRole
  content: string
  runId?:  string
  phase?:  string
  artifacts?: RunArtifact[]
}

interface RunDetail {
  runId:       string
  phase:       string
  currentStep: number
  error:       string | null
  artifacts:   RunArtifact[]
}

const POLL_INTERVAL_MS = 1500
const TERMINAL_PHASES = new Set(['complete', 'failed'])

interface ChatTestState {
  workflowId: string | null
  messages:   ChatMessage[]
  sending:    boolean

  setWorkflowId: (id: string | null) => void
  sendMessage:   (text: string) => Promise<void>
  reset:         () => void
}

function pollRun(runId: string): Promise<RunDetail> {
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const { data } = await apiClient.get<RunDetail>(`/runs/${runId}`)
        if (TERMINAL_PHASES.has(data.phase)) {
          resolve(data)
        } else {
          setTimeout(tick, POLL_INTERVAL_MS)
        }
      } catch (err) {
        reject(err)
      }
    }
    tick()
  })
}

export const useChatTestStore = create<ChatTestState>((set, get) => ({
  workflowId: null,
  messages:   [],
  sending:    false,

  setWorkflowId: (id) => set({ workflowId: id, messages: [] }),

  sendMessage: async (text) => {
    const { workflowId, messages } = get()
    if (!workflowId || !text.trim()) return

    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))

    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: 'user', content: text }
    set((s) => ({ messages: [...s.messages, userMessage], sending: true }))

    try {
      const { data } = await apiClient.post(`/workflows/${workflowId}/test-chat`, { message: text, history })
      const run = await pollRun(data.runId)

      if (run.phase === 'complete') {
        const last = run.artifacts[run.artifacts.length - 1]
        set((s) => ({
          messages: [...s.messages, {
            id:      crypto.randomUUID(),
            role:    'assistant',
            content: last?.content ?? '(sin respuesta)',
            runId:   run.runId,
            phase:   run.phase,
            artifacts: run.artifacts,
          }],
        }))
      } else {
        set((s) => ({
          messages: [...s.messages, {
            id:      crypto.randomUUID(),
            role:    'error',
            content: run.error ?? 'El flujo falló sin detalle de error.',
            runId:   run.runId,
            phase:   run.phase,
          }],
        }))
      }
    } catch {
      set((s) => ({
        messages: [...s.messages, { id: crypto.randomUUID(), role: 'error', content: 'No se pudo ejecutar el flujo. Revisá que el backend esté corriendo.' }],
      }))
    } finally {
      set({ sending: false })
    }
  },

  reset: () => set({ messages: [] }),
}))
