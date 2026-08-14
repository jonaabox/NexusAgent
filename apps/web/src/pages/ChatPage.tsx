import { useEffect, useState } from 'react'
import { useWorkflowStore } from '../store/useWorkflowStore'
import { useChatTestStore } from '../store/useChatTestStore'

export function ChatPage() {
  const workflows      = useWorkflowStore((s) => s.workflows)
  const fetchWorkflows  = useWorkflowStore((s) => s.fetchWorkflows)

  const workflowId    = useChatTestStore((s) => s.workflowId)
  const messages       = useChatTestStore((s) => s.messages)
  const sending         = useChatTestStore((s) => s.sending)
  const setWorkflowId  = useChatTestStore((s) => s.setWorkflowId)
  const sendMessage     = useChatTestStore((s) => s.sendMessage)

  const [input, setInput]           = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)

  useEffect(() => { fetchWorkflows() }, [fetchWorkflows])

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!input.trim() || sending || !workflowId) return
    sendMessage(input)
    setInput('')
  }

  return (
    <div className="flex h-screen flex-col p-8">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-white">Chat de prueba</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Elegí un flujo y conversá con él para probarlo — cada mensaje corre el motor de ejecución real.
          </p>
        </div>
        <select
          value={workflowId ?? ''}
          onChange={(e) => setWorkflowId(e.target.value || null)}
          className="rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-sm text-slate-200 focus:border-brand-500 focus:outline-none"
        >
          <option value="">Seleccionar flujo…</option>
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>{w.name}</option>
          ))}
        </select>
      </div>

      <div className="flex-1 overflow-y-auto rounded-xl border border-surface-border bg-surface-card p-4">
        {!workflowId && (
          <div className="flex h-full items-center justify-center text-center">
            <p className="text-sm text-slate-600">Elegí un flujo arriba para empezar a probarlo.</p>
          </div>
        )}

        {workflowId && messages.length === 0 && (
          <div className="flex h-full items-center justify-center text-center">
            <p className="text-sm text-slate-600">Escribí un mensaje para disparar el flujo.</p>
          </div>
        )}

        <div className="space-y-3">
          {messages.map((m) => (
            <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[75%] rounded-xl px-4 py-2.5 text-sm ${
                  m.role === 'user'
                    ? 'bg-brand-500 text-white'
                    : m.role === 'error'
                    ? 'border border-red-500/30 bg-red-500/10 text-red-300'
                    : 'bg-surface text-slate-200'
                }`}
              >
                <p className="whitespace-pre-wrap">{m.content}</p>
                {m.artifacts && m.artifacts.length > 1 && (
                  <button
                    onClick={() => setExpandedId(expandedId === m.id ? null : m.id)}
                    className="mt-2 text-[11px] font-medium text-brand-400 hover:text-brand-300"
                  >
                    {expandedId === m.id ? 'Ocultar pasos' : `Ver pasos (${m.artifacts.length})`}
                  </button>
                )}
                {expandedId === m.id && m.artifacts && (
                  <div className="mt-2 space-y-2 border-t border-surface-border pt-2">
                    {m.artifacts.map((a) => (
                      <div key={a.step} className="text-xs">
                        <p className="font-semibold text-slate-400">{a.step + 1}. {a.agentName} <span className="font-normal text-slate-600">({a.agentRole})</span></p>
                        <p className="whitespace-pre-wrap text-slate-500">{a.content}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex justify-start">
              <div className="rounded-xl bg-surface px-4 py-2.5 text-sm text-slate-500">escribiendo…</div>
            </div>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={!workflowId || sending}
          placeholder={workflowId ? 'Escribí un mensaje…' : 'Elegí un flujo primero'}
          className="flex-1 rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:border-brand-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!workflowId || sending || !input.trim()}
          className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
        >
          Enviar
        </button>
      </form>
    </div>
  )
}
