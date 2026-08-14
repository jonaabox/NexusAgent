/**
 * Adapted from DashboardAuto's AgentsPage.
 * Key difference: all mutations go to the API (useAgentStore is API-backed).
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useAgentStore } from '../store/useAgentStore'
import type { AgentTemplate, AgentSkill } from '@nexus/agent-core'

const inputClass = 'w-full rounded-lg border border-surface-border bg-surface px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:border-brand-500 focus:outline-none'
const labelClass = 'mb-1 block text-xs font-medium text-slate-400'

const DEFAULT_PROMPT = 'Eres un agente especializado. Analizá el contexto provisto y generá una respuesta estructurada, clara y accionable. Respondé siempre en español con criterio experto en tu área.'

export function AgentsPage() {
  const {
    agents, skills, loading, skillsLoading, skillsError,
    fetchAgents, fetchSkills, createAgent, deleteAgent, createSkill, deleteSkill,
  } = useAgentStore()

  const [name,             setName]             = useState('')
  const [roleName,         setRoleName]         = useState('')
  const [systemPrompt,     setSystemPrompt]     = useState(DEFAULT_PROMPT)
  const [modelId,          setModelId]          = useState('meta/llama-3.3-70b-instruct')
  const [apiKey,           setApiKey]           = useState('')
  const [baseUrl,          setBaseUrl]          = useState('https://integrate.api.nvidia.com/v1')
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([])
  const [skillName,        setSkillName]        = useState('')
  const [skillContent,     setSkillContent]     = useState('')
  const [saving,           setSaving]           = useState(false)
  const [error,            setError]            = useState('')
  const [success,          setSuccess]          = useState('')

  const skillDropzoneRef = useRef<SkillFileDropzoneHandle>(null)

  useEffect(() => { fetchAgents(); fetchSkills() }, [])

  // Guardia global contra soltar un archivo fuera de la zona de arrastre: sin
  // esto, el navegador navega al archivo soltado y se pierde TODO lo tipeado
  // en la página (no hay router ni persistencia en `App.tsx`). El `onDrop`
  // del propio dropzone hace `stopPropagation()`, así que un drop dentro de
  // la zona nunca llega hasta acá.
  useEffect(() => {
    function preventFileNavigation(e: DragEvent) {
      // Solo frenamos el drag/drop cuando lo que se arrastra son archivos —
      // si no, este guardia global se lleva puesto gestos de edición de
      // texto normales (ej. arrastrar una selección dentro de un textarea).
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
    }
  }, [])

  // Mensaje de éxito transitorio: se limpia solo a los 2s, sin dejar un timer
  // colgado si el componente se desmonta antes (cleanup del propio efecto).
  useEffect(() => {
    if (!success) return
    const timer = setTimeout(() => setSuccess(''), 2000)
    return () => clearTimeout(timer)
  }, [success])

  // Si un skill tildado se borra desde el panel de al lado sin haber enviado
  // el formulario todavía, hay que sacarlo de la selección — si no, el POST
  // manda un id que ya no existe y el agente queda mostrando "N skills
  // asignados" sin que el worker inyecte nada (mismo modo de falla que D1,
  // reintroducido por otra puerta). Hallazgo H1 de QA en 0.1.
  useEffect(() => {
    setSelectedSkillIds((prev) => prev.filter((id) => skills.some((s) => s.id === id)))
  }, [skills])

  function toggleSkill(id: string) {
    setSelectedSkillIds((prev) => (prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]))
  }

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || !roleName.trim() || !systemPrompt.trim()) return
    setSaving(true)
    setError('')
    try {
      await createAgent({
        name,
        roleName,
        systemPrompt,
        modelId,
        modelConfig: { modelId, baseUrl, temperature: 0.3, topP: 0.7, maxTokens: 4096 },
        skillIds: selectedSkillIds,
        apiKey: apiKey || undefined,
      })
      // Los campos (incluida la selección de skills) solo se limpian acá,
      // en el bloque de éxito — si falla, el usuario no pierde lo cargado.
      setName(''); setRoleName(''); setSystemPrompt(DEFAULT_PROMPT); setApiKey('')
      setSelectedSkillIds([])
      setSuccess('Agente creado correctamente.')
    } catch (err: unknown) {
      const response = (err as { response?: { status?: number } })?.response
      if (response?.status === 400) {
        setError('Revisá el nombre, el rol, el system prompt, el modelo y la base URL: alguno no es válido.')
      } else if (!response) {
        setError('No pudimos conectar con el servidor. Revisá tu conexión y probá de nuevo.')
      } else {
        setError('Algo falló al crear el agente. Probá de nuevo en unos segundos.')
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleCreateSkill(e: React.FormEvent) {
    e.preventDefault()
    if (!skillName.trim() || !skillContent.trim()) return
    // El nombre se recorta, el contenido NO: tiene que llegar al backend
    // exactamente igual al archivo que se soltó (o a lo que el usuario tipeó).
    await createSkill(skillName.trim(), skillContent)
    setSkillName(''); setSkillContent('')
    skillDropzoneRef.current?.reset()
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

            <SkillSelector
              skills={skills}
              loading={skillsLoading}
              error={skillsError}
              selectedIds={selectedSkillIds}
              onToggle={toggleSkill}
              onClear={() => setSelectedSkillIds([])}
              onRetry={fetchSkills}
            />

            {error && <p className="text-xs text-red-400">{error}</p>}
            {success && <p className="text-xs text-emerald-400">{success}</p>}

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

          <form
            onSubmit={handleCreateSkill}
            className="mt-4 rounded-xl border border-surface-border bg-surface-card p-5 space-y-3"
          >
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Nuevo skill</h3>

            <SkillFileDropzone
              ref={skillDropzoneRef}
              skillName={skillName}
              skillContent={skillContent}
              onNameChange={setSkillName}
              onContentChange={setSkillContent}
            />

            <div>
              <label className={labelClass}>Nombre del skill</label>
              <input id="skill-name-input" value={skillName} onChange={(e) => setSkillName(e.target.value)} placeholder="Protocolo de seguimiento de leads" className={inputClass} required />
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

// ── Selector de skills del formulario "Nuevo agente" ────────────────────────

interface SkillSelectorProps {
  skills:      AgentSkill[]
  loading:     boolean
  error:       string | null
  selectedIds: string[]
  onToggle:    (id: string) => void
  onClear:     () => void
  onRetry:     () => void
}

function SkillSelector({ skills, loading, error, selectedIds, onToggle, onClear, onRetry }: SkillSelectorProps) {
  const [filter, setFilter] = useState('')

  function goToCreateSkill() {
    const input = document.getElementById('skill-name-input')
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    ;(input as HTMLInputElement | null)?.focus()
  }

  const trimmedFilter = filter.trim()
  const filteredSkills = trimmedFilter
    ? skills.filter((s) => s.name.toLowerCase().includes(trimmedFilter.toLowerCase()))
    : skills

  const n = selectedIds.length
  const showList = !loading && !error && skills.length > 0

  return (
    <fieldset>
      <legend className="mb-1 text-xs font-medium text-slate-400">Base de conocimiento para este agente (opcional)</legend>

      <div className="max-h-48 overflow-y-auto rounded-lg border border-surface-border bg-surface p-2 space-y-1">
        {loading && <p className="text-xs text-slate-500">Cargando skills…</p>}

        {!loading && error && (
          <div className="space-y-2 p-1">
            <p className="text-xs text-red-400">No pudimos cargar los skills.</p>
            <p className="text-xs text-slate-500">Podés crear el agente igual — se los vas a poder asignar después.</p>
            <button type="button" onClick={onRetry} className="text-[11px] text-slate-500 hover:text-brand-400">
              Reintentar
            </button>
          </div>
        )}

        {!loading && !error && skills.length === 0 && (
          <div className="space-y-2 p-1">
            <p className="text-xs text-slate-500">Todavía no cargaste ningún skill.</p>
            <p className="text-xs text-slate-500">Podés crear el agente sin ninguno y asignárselo después.</p>
            <button type="button" onClick={goToCreateSkill} className="text-[11px] text-slate-500 hover:text-brand-400">
              Ir a crear un skill
            </button>
          </div>
        )}

        {showList && (
          <>
            {skills.length > 8 && (
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Buscar skill…"
                aria-label="Buscar skill por nombre"
                className={`${inputClass} mb-1`}
              />
            )}

            {filteredSkills.length === 0 && (
              <p className="px-2 py-1.5 text-xs text-slate-500">Ningún skill coincide con «{trimmedFilter}».</p>
            )}

            {filteredSkills.map((skill) => {
              const checked = selectedIds.includes(skill.id)
              return (
                <label
                  key={skill.id}
                  htmlFor={`skill-${skill.id}`}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-hover cursor-pointer"
                >
                  <input
                    id={`skill-${skill.id}`}
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggle(skill.id)}
                    className="h-4 w-4 rounded border-surface-border accent-brand-500"
                  />
                  <span className={checked ? 'font-medium text-slate-200' : 'font-normal text-slate-400'}>
                    {skill.name}
                  </span>
                </label>
              )
            })}
          </>
        )}
      </div>

      {showList && (
        <div className="mt-1 flex items-center justify-between gap-2">
          <p aria-live="polite" className="text-xs text-slate-500">
            {n === 0
              ? 'Sin skills seleccionados — el agente va a usar solo su system prompt.'
              : `${n} skill${n === 1 ? '' : 's'} seleccionado${n === 1 ? '' : 's'}.`}
          </p>
          {n > 0 && (
            <button type="button" onClick={onClear} className="shrink-0 text-[11px] text-slate-500 hover:text-brand-400">
              Limpiar selección
            </button>
          )}
        </div>
      )}
    </fieldset>
  )
}

// ── Dropzone de archivo .md para el formulario "Nuevo skill" (D7) ──────────

const MAX_SKILL_FILE_BYTES = 512 * 1024 // 512 KB — es contenido para un prompt, no un documento completo

function hasValidSkillFileExtension(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return lower.endsWith('.md') || lower.endsWith('.markdown')
}

function deriveSkillNameFromFile(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.markdown')) return fileName.slice(0, fileName.length - '.markdown'.length)
  if (lower.endsWith('.md')) return fileName.slice(0, fileName.length - '.md'.length)
  return fileName
}

function formatFileSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  // Un decimal también en KB: sin esto, un archivo apenas por encima del
  // límite (ej. 512 KB + 1 byte) redondea al mismo "512 KB" que el propio
  // límite y el mensaje de error no muestra ninguna diferencia real.
  return `${(bytes / 1024).toFixed(1)} KB`
}

interface PendingSkillFile {
  content:     string
  derivedName: string
}

interface SkillFileFeedback {
  type: 'success' | 'error'
  text: string
}

interface SkillFileDropzoneProps {
  skillName:       string
  skillContent:    string
  onNameChange:    (name: string) => void
  onContentChange: (content: string) => void
}

export interface SkillFileDropzoneHandle {
  /** Limpia feedback, confirmación pendiente y cualquier lectura en curso. */
  reset: () => void
}

const SkillFileDropzone = forwardRef<SkillFileDropzoneHandle, SkillFileDropzoneProps>(function SkillFileDropzone(
  { skillName, skillContent, onNameChange, onContentChange },
  ref,
) {
  const [isDragOver,      setIsDragOver]      = useState(false)
  const [readingFileName, setReadingFileName] = useState<string | null>(null)
  const [pendingFile,     setPendingFile]     = useState<PendingSkillFile | null>(null)
  const [feedback,        setFeedback]        = useState<SkillFileFeedback | null>(null)
  const [multiFileNotice, setMultiFileNotice] = useState<string | null>(null)

  const dragCounterRef    = useRef(0)
  const readingTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fileInputRef      = useRef<HTMLInputElement>(null)
  const confirmButtonRef  = useRef<HTMLButtonElement>(null)
  // Contador de generación: cada intento de procesar archivo(s) lo
  // incrementa. Si para cuando termina (o falla) una lectura async la
  // generación ya cambió, es porque el usuario soltó/eligió otro archivo
  // mientras tanto — descartamos el resultado viejo en vez de aplicarlo
  // sobre un estado que ya no le corresponde.
  const readGenerationRef = useRef(0)

  // Referencias a los valores actuales de los campos: el `FileReader` es
  // asincrónico y para cuando `onload` dispara, los props recibidos al
  // llamar `readSkillFile` pueden estar desactualizados si el usuario tipeó
  // mientras tanto. Usamos refs para decidir con el valor más reciente.
  const skillNameRef    = useRef(skillName)
  const skillContentRef = useRef(skillContent)
  useEffect(() => { skillNameRef.current = skillName }, [skillName])
  useEffect(() => { skillContentRef.current = skillContent }, [skillContent])

  // Mensajes transitorios: se limpian solos a los 2s (mismo patrón que el de
  // `AgentsPage` arriba). Los errores no llevan timer — persisten hasta el
  // próximo intento de archivo.
  useEffect(() => {
    if (!feedback || feedback.type !== 'success') return
    const timer = setTimeout(() => setFeedback(null), 2000)
    return () => clearTimeout(timer)
  }, [feedback])

  useEffect(() => {
    if (!multiFileNotice) return
    const timer = setTimeout(() => setMultiFileNotice(null), 2000)
    return () => clearTimeout(timer)
  }, [multiFileNotice])

  // Limpieza del timer de "Leyendo…" si el componente se desmonta con una
  // lectura en curso — evita un setState sobre un componente desmontado.
  useEffect(() => {
    return () => {
      if (readingTimerRef.current) clearTimeout(readingTimerRef.current)
    }
  }, [])

  // Foco programático al botón "Reemplazar contenido" cuando aparece la fila
  // de confirmación de reemplazo.
  useEffect(() => {
    if (pendingFile) confirmButtonRef.current?.focus()
  }, [pendingFile])

  useImperativeHandle(ref, () => ({
    reset() {
      // Invalida cualquier lectura en curso: si el `FileReader` todavía no
      // terminó, su `onload`/`onerror` va a comparar esta generación contra
      // la nueva y no va a tocar un formulario que el padre ya vació.
      readGenerationRef.current += 1
      if (readingTimerRef.current) { clearTimeout(readingTimerRef.current); readingTimerRef.current = null }
      setReadingFileName(null)
      setPendingFile(null)
      setFeedback(null)
      setMultiFileNotice(null)
    },
  }), [])

  function buildSuccessText(nameWasEmpty: boolean, derivedName: string): string {
    return nameWasEmpty
      ? `Cargamos «${derivedName}» en el nombre y el contenido del skill.`
      : `Cargamos el contenido de «${derivedName}». Dejamos el nombre que ya habías escrito.`
  }

  function readSkillFile(file: File, extraCount: number, generation: number) {
    setPendingFile(null)
    // Solo mostramos "Leyendo…" si la lectura tarda más de 400ms, para no
    // hacer parpadear el mensaje en archivos chicos que leen al instante.
    readingTimerRef.current = setTimeout(() => setReadingFileName(file.name), 400)

    const reader = new FileReader()

    reader.onload = () => {
      // Lectura obsoleta (el usuario ya arrancó otra) — no aplicamos nada.
      if (generation !== readGenerationRef.current) return
      if (readingTimerRef.current) { clearTimeout(readingTimerRef.current); readingTimerRef.current = null }
      setReadingFileName(null)

      // Sin .trim() ni transformación alguna: el contenido tiene que quedar
      // exactamente igual al archivo original.
      const content = typeof reader.result === 'string' ? reader.result : ''

      // Un archivo de solo espacios/saltos de línea no tiene bytes en cero,
      // pero para el formulario es lo mismo que un archivo vacío: si lo
      // dejamos pasar como "éxito", el submit hace `return` en silencio
      // porque `skillContent.trim()` da `''` (mismo síntoma que un archivo
      // vacío, pero sin ningún aviso).
      if (content.trim() === '') {
        setFeedback({
          type: 'error',
          text: `«${file.name}» está vacío. Elegí un archivo con contenido o escribí el skill a mano.`,
        })
        return
      }

      if (extraCount > 0) {
        setMultiFileNotice(`Soltaste ${extraCount + 1} archivos — usamos solo «${file.name}».`)
      }

      const derivedName = deriveSkillNameFromFile(file.name)
      const nameWasEmpty = skillNameRef.current.trim() === ''

      if (skillContentRef.current === '') {
        if (nameWasEmpty) onNameChange(derivedName)
        onContentChange(content)
        setFeedback({ type: 'success', text: buildSuccessText(nameWasEmpty, derivedName) })
      } else {
        // Ya había contenido escrito: no lo pisamos directo, pedimos
        // confirmación — y tampoco tocamos el nombre todavía: si el usuario
        // cancela, el formulario tiene que quedar exactamente como estaba.
        // No guardamos acá si el nombre estaba vacío: se reevalúa recién al
        // confirmar, por si el usuario tipeó un nombre mientras la fila de
        // confirmación estaba abierta (N1 de QA en 0.2).
        setPendingFile({ content, derivedName })
        setFeedback(null)
      }
    }

    reader.onerror = () => {
      if (generation !== readGenerationRef.current) return
      if (readingTimerRef.current) { clearTimeout(readingTimerRef.current); readingTimerRef.current = null }
      setReadingFileName(null)
      setFeedback({
        type: 'error',
        text: `No pudimos leer «${file.name}». Cerrá el archivo si lo tenés abierto en otro programa y probá de nuevo, o pegá el contenido a mano.`,
      })
    }

    reader.readAsText(file)
  }

  function processFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return
    const file = fileList[0]
    const extraCount = fileList.length - 1

    // Cualquier intento nuevo invalida una lectura anterior todavía en
    // vuelo y limpia el indicador de "Leyendo…" si había uno armado.
    readGenerationRef.current += 1
    if (readingTimerRef.current) { clearTimeout(readingTimerRef.current); readingTimerRef.current = null }
    setReadingFileName(null)

    if (!hasValidSkillFileExtension(file.name)) {
      setPendingFile(null)
      setFeedback({
        type: 'error',
        text: `«${file.name}» no es un archivo .md. Elegí un archivo Markdown o pegá el contenido en el campo de abajo.`,
      })
      return
    }

    if (file.size === 0) {
      setPendingFile(null)
      setFeedback({ type: 'error', text: `«${file.name}» está vacío. Elegí un archivo con contenido o escribí el skill a mano.` })
      return
    }

    if (file.size > MAX_SKILL_FILE_BYTES) {
      setPendingFile(null)
      setFeedback({
        type: 'error',
        text: `«${file.name}» pesa ${formatFileSize(file.size)} y el máximo es 512 KB — es contenido para el prompt de un agente, no un documento completo. Recortalo o dividilo en varios skills.`,
      })
      return
    }

    readSkillFile(file, extraCount, readGenerationRef.current)
  }

  function handleDragEnter(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    dragCounterRef.current += 1
    if (e.dataTransfer.types.includes('Files')) setIsDragOver(true)
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    if (e.dataTransfer.types.includes('Files')) setIsDragOver(true)
  }

  function handleDragLeave() {
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1)
    if (dragCounterRef.current === 0) setIsDragOver(false)
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current = 0
    setIsDragOver(false)
    processFiles(e.dataTransfer.files)
  }

  function handleFileInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    processFiles(e.target.files)
    // Si no reseteamos el value, elegir el mismo archivo dos veces seguidas
    // no dispara `onChange` la segunda vez.
    e.target.value = ''
  }

  function confirmReplaceContent() {
    if (!pendingFile) return
    // Reevaluamos si el nombre está vacío recién ACÁ, al momento de
    // confirmar — no con el valor congelado cuando se soltó el archivo. Si
    // no, un nombre tipeado mientras la fila de confirmación estaba abierta
    // se pierde sin aviso al confirmar (N1 de QA en 0.2).
    const nameIsEmpty = skillNameRef.current.trim() === ''
    if (nameIsEmpty) onNameChange(pendingFile.derivedName)
    onContentChange(pendingFile.content)
    setFeedback({ type: 'success', text: buildSuccessText(nameIsEmpty, pendingFile.derivedName) })
    setPendingFile(null)
  }

  function cancelReplaceContent() {
    setPendingFile(null)
  }

  return (
    <div>
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-lg border border-dashed px-4 py-4 text-center ${
          isDragOver ? 'border-brand-500 bg-brand-500/5' : 'border-surface-border bg-surface'
        }`}
      >
        <p aria-hidden="true" className={`text-xl ${isDragOver ? 'text-brand-400' : 'text-slate-600'}`}>⇧</p>

        {readingFileName ? (
          <p className="text-xs text-slate-400">Leyendo «{readingFileName}»…</p>
        ) : isDragOver ? (
          <p className="text-xs text-slate-300">Soltá el archivo para cargarlo</p>
        ) : (
          <>
            <p className="text-xs text-slate-400">Arrastrá un archivo .md acá</p>
            <p className="text-xs text-slate-400">
              o{' '}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-brand-400 underline underline-offset-2 hover:text-brand-500"
              >
                elegí un archivo
              </button>
            </p>
          </>
        )}

        <p className="mt-1 text-[11px] text-slate-600">Formato Markdown (.md), hasta 512 KB.</p>

        <input
          type="file"
          accept=".md,.markdown"
          className="sr-only"
          ref={fileInputRef}
          onChange={handleFileInputChange}
        />
      </div>

      {multiFileNotice && (
        <p aria-live="polite" className="mt-2 text-[11px] text-sky-400">{multiFileNotice}</p>
      )}

      {pendingFile && (
        <div className="mt-2 flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-400 sm:flex-row sm:items-center sm:justify-between">
          <p>Ya tenés contenido escrito abajo. ¿Lo reemplazamos por el de «{pendingFile.derivedName}»?</p>
          <div className="flex shrink-0 gap-2">
            <button
              ref={confirmButtonRef}
              type="button"
              onClick={confirmReplaceContent}
              className="rounded-md bg-brand-500/20 px-2 py-1 font-semibold text-brand-400 hover:bg-brand-500/30"
            >
              Reemplazar contenido
            </button>
            <button
              type="button"
              onClick={cancelReplaceContent}
              className="rounded-md border border-surface-border px-2 py-1 text-slate-400 hover:border-brand-500/40 hover:text-brand-400"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {feedback?.type === 'success' && (
        <p aria-live="polite" className="mt-2 text-[11px] text-emerald-400">{feedback.text}</p>
      )}
      {feedback?.type === 'error' && (
        <p role="alert" className="mt-2 text-[11px] text-red-400">{feedback.text}</p>
      )}
    </div>
  )
})

function AgentCard({ agent, onDelete }: { agent: AgentTemplate; onDelete: () => void }) {
  const skillCount = agent.skillIds.length
  return (
    <div className="group flex items-start justify-between rounded-xl border border-surface-border bg-surface-card p-4 hover:border-brand-500/30 transition-colors">
      <div className="min-w-0">
        <p className="font-medium text-white">{agent.name}</p>
        <div className="mt-1 flex items-center gap-2 flex-wrap">
          <span className="rounded-full border border-brand-500/30 bg-brand-500/10 px-2 py-0.5 text-[10px] text-brand-400">
            {agent.roleName}
          </span>
          {agent.hasApiKey ? (
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400">
              Con clave
            </span>
          ) : (
            <span
              title="Este agente no tiene una clave de API propia cargada — los flujos que lo usen van a fallar hasta que se le cargue una."
              className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-400"
            >
              Sin clave
            </span>
          )}
        </div>
        <p className="mt-2 line-clamp-2 text-xs text-slate-600">{agent.systemPrompt}</p>
        <p className="mt-1 text-xs text-slate-600">
          {skillCount === 0
            ? 'Sin skills asignados'
            : `${skillCount} skill${skillCount === 1 ? '' : 's'} asignado${skillCount === 1 ? '' : 's'}`}
        </p>
      </div>
      <button onClick={onDelete} className="ml-3 shrink-0 text-xs text-slate-600 opacity-0 group-hover:opacity-100 hover:text-red-400 transition-all">✕</button>
    </div>
  )
}
