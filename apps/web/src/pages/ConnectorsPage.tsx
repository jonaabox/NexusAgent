import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'
import { isSecretField } from '@nexus/agent-core'
import type { ConnectorInstance, ConnectorType } from '@nexus/agent-core'

// ── Config field definitions per connector type ───────────────────────────────
//
// Sólo presentación acá (label, placeholder, orden). Qué campo es secreto lo
// decide `isSecretField` de `agent-core` (default-deny) — ver
// `packages/agent-core/src/connectors/secret-fields.ts`. El backend nunca
// devuelve el valor de un campo secreto: sólo confirma si está cargado vía
// `secretsSet`.

interface FieldDef {
  key:    string
  label:  string
  placeholder?: string
}

const CONNECTOR_FIELDS: Record<string, FieldDef[]> = {
  telegram:      [
    { key: 'botToken',        label: 'Bot Token',                         placeholder: '1234567890:ABCdef...' },
    { key: 'chatId',          label: 'Chat ID',                           placeholder: '-1001234567890' },
  ],
  slack:         [
    { key: 'webhookUrl',      label: 'Webhook URL',                       placeholder: 'https://hooks.slack.com/services/...' },
  ],
  whatsapp:      [
    { key: 'apiUrl',          label: 'API URL',                           placeholder: 'https://api.whatsapp.com/v1' },
    { key: 'accessToken',     label: 'Access Token' },
    { key: 'recipientPhone',  label: 'Teléfono destinatario',             placeholder: '+5491112345678' },
  ],
  webhook:       [
    { key: 'url',             label: 'URL de destino',                    placeholder: 'https://mi-app.com/webhook' },
    { key: 'secret',          label: 'Secret HMAC' },
  ],
  gmail:         [
    { key: 'accessToken',     label: 'Access Token OAuth' },
    { key: 'recipientEmail',  label: 'Email destinatario',                placeholder: 'usuario@ejemplo.com' },
  ],
  google_sheets: [
    { key: 'spreadsheetId',   label: 'Spreadsheet ID',                   placeholder: '1BxiMVs0XRA...' },
    { key: 'sheetName',       label: 'Nombre de hoja',                   placeholder: 'Hoja1' },
    { key: 'accessToken',     label: 'Access Token OAuth' },
  ],
  notion:        [
    { key: 'apiKey',          label: 'API Key',                           placeholder: 'secret_...' },
    { key: 'databaseId',      label: 'Database ID',                      placeholder: 'abc123...' },
  ],
}

const CONNECTOR_TYPES: { type: ConnectorType; label: string; icon: string }[] = [
  { type: 'telegram',      label: 'Telegram',       icon: '✈' },
  { type: 'slack',         label: 'Slack',           icon: '#' },
  { type: 'whatsapp',      label: 'WhatsApp',        icon: '◌' },
  { type: 'webhook',       label: 'Webhook',         icon: '⇢' },
  { type: 'gmail',         label: 'Gmail',           icon: '✉' },
  { type: 'google_sheets', label: 'Google Sheets',   icon: '▦' },
  { type: 'notion',        label: 'Notion',          icon: '◻' },
]

const inputClass = 'w-full rounded-lg border border-surface-border bg-surface px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:border-brand-500 focus:outline-none'
const labelClass = 'mb-1 block text-xs font-medium text-slate-400'

// ── Connector form modal ───────────────────────────────────────────────────────

interface ConnectorFormProps {
  type:       ConnectorType
  label:      string
  existing:   ConnectorInstance | null
  onSave:     (connector: ConnectorInstance) => void
  onClose:    () => void
}

function ConnectorForm({ type, label, existing, onSave, onClose }: ConnectorFormProps) {
  const fields = CONNECTOR_FIELDS[type] ?? []

  const [name,     setName]     = useState(existing?.name ?? label)
  const [template, setTemplate] = useState(existing?.messageTemplate ?? '{{artifact.content}}')
  const [enabled,  setEnabled]  = useState(existing?.enabled ?? true)
  // Los campos secretos nunca vienen precargados desde el backend (sólo
  // `secretsSet` confirma si tienen valor) — arrancan en blanco siempre.
  // Los no-secretos sí se precargan con lo que devolvió `/connectors`.
  const [config,   setConfig]   = useState<Record<string, string>>(
    () => {
      if (!existing) return {}
      return Object.fromEntries(
        fields
          .filter((f) => !isSecretField(type, f.key))
          .map((f) => [f.key, existing.config[f.key] ?? '']),
      )
    }
  )
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')

  function setField(key: string, value: string) {
    setConfig((c) => ({ ...c, [key]: value }))
  }

  /**
   * Al editar (PATCH), un campo dejado en blanco — secreto o no — significa
   * "conservar el valor existente": se omite del payload en vez de mandar
   * `''`, porque el backend rechaza con 400 un string vacío dentro de
   * `config` en el PATCH (mismo criterio que `apiKey` en `agents.routes.ts`:
   * ausente conserva, `null` borra, `''` es inválido). Al crear (POST) sí se
   * mandan los campos no-secretos aunque estén vacíos — todavía no hay nada
   * que conservar y el schema de creación no exige `.min(1)` por campo.
   */
  function buildConfigPayload(): Record<string, string> {
    const payload: Record<string, string> = {}
    for (const field of fields) {
      const value = config[field.key] ?? ''
      if (value.trim() !== '') {
        payload[field.key] = value
      } else if (!existing && !isSecretField(type, field.key)) {
        payload[field.key] = value
      }
    }
    return payload
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      let res
      const configPayload = buildConfigPayload()
      if (existing) {
        res = await apiClient.patch(`/connectors/${existing.id}`, { name, config: configPayload, messageTemplate: template, enabled })
      } else {
        res = await apiClient.post('/connectors', { type, name, config: configPayload, messageTemplate: template, enabled })
      }
      onSave(res.data)
    } catch (err: unknown) {
      const message = (err as { response?: { status?: number } })?.response?.status === 409
        ? 'La configuración guardada no se puede descifrar; borrá el conector y volvé a crearlo.'
        : 'Error al guardar. Verificá los campos.'
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-md rounded-2xl border border-surface-border bg-surface-card shadow-xl">
        <div className="flex items-center justify-between border-b border-surface-border px-5 py-4">
          <h2 className="text-sm font-semibold text-white">
            {existing ? 'Editar' : 'Configurar'} — {label}
          </h2>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300">✕</button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label className={labelClass}>Nombre del conector</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
              required
            />
          </div>

          {fields.map((field) => {
            const secret = isSecretField(type, field.key)
            const isSet  = secret && !!existing?.secretsSet.includes(field.key)
            return (
              <div key={field.key}>
                <label className={labelClass}>
                  {field.label}
                  {isSet && <span className="ml-1.5 font-normal text-emerald-500">— configurado</span>}
                </label>
                <input
                  type={secret ? 'password' : 'text'}
                  value={config[field.key] ?? ''}
                  onChange={(e) => setField(field.key, e.target.value)}
                  placeholder={isSet ? 'Dejalo vacío para conservarlo' : field.placeholder}
                  className={inputClass}
                  autoComplete="off"
                />
              </div>
            )
          })}

          <div>
            <label className={labelClass}>
              Plantilla de mensaje{' '}
              <span className="font-normal text-slate-600">— usa {'{{artifact.content}}'} para el contenido</span>
            </label>
            <textarea
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              rows={3}
              className={`${inputClass} resize-none`}
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              id="enabled"
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-surface-border accent-brand-500"
            />
            <label htmlFor="enabled" className="text-xs text-slate-400">Conector activo</label>
          </div>

          {error && <p className="text-xs text-red-400">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 rounded-lg border border-surface-border py-2 text-xs text-slate-400 hover:border-brand-500/40 hover:text-slate-300"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 rounded-lg bg-brand-500 py-2 text-xs font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
            >
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function ConnectorsPage() {
  const [connectors, setConnectors] = useState<ConnectorInstance[]>([])
  const [modal, setModal] = useState<{ type: ConnectorType; label: string; existing: ConnectorInstance | null } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  useEffect(() => {
    apiClient.get('/connectors')
      .then(({ data }) => setConnectors(data))
      .catch(() => {})
  }, [])

  function handleSave(connector: ConnectorInstance) {
    setConnectors((prev) => {
      const idx = prev.findIndex((c) => c.id === connector.id)
      return idx >= 0
        ? prev.map((c) => (c.id === connector.id ? connector : c))
        : [...prev, connector]
    })
    setModal(null)
  }

  async function handleDelete(id: string) {
    setDeleting(id)
    await apiClient.delete(`/connectors/${id}`).catch(() => {})
    setConnectors((prev) => prev.filter((c) => c.id !== id))
    setDeleting(null)
  }

  return (
    <div className="p-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-white">Conectores</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Configurá canales de salida para enviar artefactos aprobados. Las credenciales se encriptan en la base de datos.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {CONNECTOR_TYPES.map((ct) => {
          const instances = connectors.filter((c) => c.type === ct.type)
          const hasInstances = instances.length > 0

          return (
            <div key={ct.type} className="rounded-xl border border-surface-border bg-surface-card p-5">
              <div className="mb-3 flex items-center gap-3">
                <span className="text-xl">{ct.icon}</span>
                <span className="font-medium text-white">{ct.label}</span>
                {hasInstances && (
                  <span className="ml-auto rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400">
                    {instances.length} activo{instances.length !== 1 ? 's' : ''}
                  </span>
                )}
              </div>

              {/* Existing instances */}
              {instances.map((inst) => (
                <div
                  key={inst.id}
                  className="mb-2 flex items-center justify-between rounded-lg border border-surface-border bg-surface px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-300">{inst.name}</p>
                    <p className="text-[10px] text-slate-600">
                      {inst.enabled ? 'Activo' : 'Desactivado'}
                      {!inst.configReadable && (
                        <span className="ml-1.5 text-red-400">— configuración no legible</span>
                      )}
                    </p>
                  </div>
                  <div className="ml-2 flex shrink-0 gap-1">
                    <button
                      onClick={() => setModal({ type: ct.type, label: ct.label, existing: inst })}
                      className="rounded px-2 py-0.5 text-[10px] text-slate-500 hover:text-brand-400"
                    >
                      Editar
                    </button>
                    <button
                      onClick={() => handleDelete(inst.id)}
                      disabled={deleting === inst.id}
                      className="rounded px-2 py-0.5 text-[10px] text-slate-600 hover:text-red-400 disabled:opacity-40"
                    >
                      {deleting === inst.id ? '…' : '✕'}
                    </button>
                  </div>
                </div>
              ))}

              <button
                onClick={() => setModal({ type: ct.type, label: ct.label, existing: null })}
                className="mt-1 w-full rounded-lg border border-surface-border py-1.5 text-xs text-slate-400 hover:border-brand-500/40 hover:text-brand-400 transition-colors"
              >
                + Agregar {ct.label}
              </button>
            </div>
          )
        })}
      </div>

      {modal && (
        <ConnectorForm
          type={modal.type}
          label={modal.label}
          existing={modal.existing}
          onSave={handleSave}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  )
}