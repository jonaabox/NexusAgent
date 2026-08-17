import type {
  LLMMessage,
  LLMOptions,
  LLMResponse,
  LLMProvider,
  LLMToolDefinition,
  LLMToolCall,
  ResolvedModelConfig,
  RetryPolicy,
} from '../types'

// ── Provider errors ─────────────────────────────────────────────────────────
//
// Clasificación de fallas del proveedor (ADR 0002). `completeOnce()` clasifica
// según status HTTP / tipo de error de red y lanza siempre un `ProviderError`;
// `complete()` es el único lugar que decide si reintenta.

export type ProviderErrorKind =
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'timeout'
  | 'tool_call_limit'
  | 'bad_request'
  | 'auth'
  | 'context_overflow'

interface ProviderErrorInit {
  kind: ProviderErrorKind
  message: string
  retryable: boolean
  statusCode?: number
  retryAfterMs?: number
  attempts?: number
  elapsedMs?: number
  providerMessage?: string
}

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind
  readonly retryable: boolean
  readonly statusCode?: number
  readonly retryAfterMs?: number
  readonly attempts: number
  readonly elapsedMs: number
  readonly providerMessage?: string

  constructor(init: ProviderErrorInit) {
    super(init.message)
    this.name = 'ProviderError'
    this.kind = init.kind
    this.retryable = init.retryable
    this.statusCode = init.statusCode
    this.retryAfterMs = init.retryAfterMs
    this.attempts = init.attempts ?? 1
    this.elapsedMs = init.elapsedMs ?? 0
    this.providerMessage = init.providerMessage
  }
}

const MAX_RETRY_AFTER_MS = 30_000
// Exportado: el worker (1.4/D4) trunca la causa de fallo de un conector al
// mismo límite, para que los mensajes de `failRun` sean consistentes sin
// duplicar el número mágico.
export const PROVIDER_MESSAGE_MAX_LEN = 300
const JITTER_RATIO = 0.3 // ±30%

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 4, // 1 inicial + 3 reintentos
  baseDelayMs: 2_000, // 2s, 4s, 8s con factor 2
  deadlineMs: 240_000,
}

const REQUEST_TIMEOUT_MS = 90_000

// ── NVIDIA NIM Provider ───────────────────────────────────────────────────────

export class NvidiaProvider implements LLMProvider {
  readonly modelId: string
  private apiKey:      string
  private baseUrl:     string
  private retryPolicy: RetryPolicy

  constructor(config: ResolvedModelConfig, retryPolicy?: Partial<RetryPolicy>) {
    this.modelId     = config.modelId
    this.apiKey       = config.apiKey
    this.baseUrl      = config.baseUrl || 'https://integrate.api.nvidia.com/v1'
    this.retryPolicy  = { ...DEFAULT_RETRY_POLICY, ...retryPolicy }
  }

  async complete(
    messages: LLMMessage[],
    options?: LLMOptions,
    tools?: LLMToolDefinition[],
  ): Promise<LLMResponse> {
    const { maxAttempts, baseDelayMs, deadlineMs } = this.retryPolicy
    const baseTemperature = options?.temperature ?? 0.3
    const start = Date.now()

    // Confirmado en producción: con tools presentes, este modelo vía NVIDIA
    // NIM a veces rechaza con 500 ("This model only supports single
    // tool-calls at once!") al intentar generar varios tool_calls en un
    // mismo turno. `parallel_tool_calls: false` reduce la frecuencia pero
    // NO la elimina (parece no ser 100% respetado por el backend de NIM).
    // Con temperature baja (0.3 por default) el sampling es casi
    // determinístico, así que reintentar la MISMA request tiende a repetir
    // la MISMA generación (y volver a fallar) — confirmado en producción:
    // 4 intentos seguidos fallaron todos con el mismo request sin variar
    // temperature. Cada reintento de ESTA clase de error sube la temperature
    // para diversificar el sampling; las demás clases de error no tocan
    // temperature (el problema no es de sampling, es de red/cuota/servidor).
    let toolCallLimitRetries = 0
    let lastErr: ProviderError = new ProviderError({
      kind: 'server',
      message: 'NVIDIA NIM: fallo desconocido antes del primer intento',
      retryable: true,
    })

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const temperature = toolCallLimitRetries > 0
        ? Math.min(baseTemperature + toolCallLimitRetries * 0.2, 1.0)
        : baseTemperature

      try {
        return await this.completeOnce(messages, { ...options, temperature }, tools)
      } catch (err) {
        const provErr = err instanceof ProviderError ? err : toProviderError(err)
        lastErr = provErr

        const isLastAttempt = attempt === maxAttempts
        if (!provErr.retryable || isLastAttempt) {
          throw finalizeError(provErr, attempt, maxAttempts, Date.now() - start, deadlineMs)
        }

        let waitMs: number
        if (provErr.kind === 'tool_call_limit') {
          toolCallLimitRetries++
          waitMs = 0
        } else {
          waitMs = computeBackoff(attempt, baseDelayMs, provErr.retryAfterMs)
        }

        const elapsed = Date.now() - start
        if (elapsed + waitMs + REQUEST_TIMEOUT_MS > deadlineMs) {
          throw finalizeError(provErr, attempt, maxAttempts, elapsed, deadlineMs)
        }

        if (waitMs > 0) await sleep(waitMs)
      }
    }

    // Inalcanzable (el loop siempre retorna o lanza), pero TS exige un tipo de retorno.
    throw finalizeError(lastErr, maxAttempts, maxAttempts, Date.now() - start, deadlineMs)
  }

  private async completeOnce(
    messages: LLMMessage[],
    options?: LLMOptions,
    tools?: LLMToolDefinition[],
  ): Promise<LLMResponse> {
    const body: Record<string, unknown> = {
      model:       this.modelId,
      messages,
      temperature: options?.temperature ?? 0.3,
      top_p:       options?.topP ?? 0.7,
      max_tokens:  options?.maxTokens ?? 4096,
      stream:      false,
    }

    if (tools && tools.length > 0) {
      body.tools               = tools
      body.tool_choice         = 'auto'
      body.parallel_tool_calls = false
    }

    // Sin timeout, un cuelgue de red o de NVIDIA NIM deja la request colgada
    // para siempre (el caller — el loop de tool-calling de InmueblePro, o el
    // worker de ejecución de workflows — nunca recibe respuesta ni error).
    // 90s en vez de 45s: prompts largos con resultados de varias tools +
    // pedidos de análisis/reporte (promedios, ordenamientos, etc.) genuinamente
    // tardan más de 45s en un modelo 8B — se confirmó en producción que
    // 45s cortaba respuestas que NVIDIA NIM sí iba a entregar.
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

    let res: Response
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method:  'POST',
        headers: {
          'Content-Type':  'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body:   JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new ProviderError({
          kind:      'timeout',
          message:   `NVIDIA NIM: sin respuesta después de ${REQUEST_TIMEOUT_MS / 1000}s (timeout)`,
          retryable: true,
        })
      }
      throw new ProviderError({
        kind:      'network',
        message:   `NVIDIA NIM: error de red — ${err?.message ?? String(err)}`,
        retryable: true,
      })
    } finally {
      clearTimeout(timeout)
    }

    if (!res.ok) {
      throw await classifyHttpError(res)
    }

    // Defensa contra `choices: []` (o un body que no es el JSON esperado):
    // sin esto, `data.choices[0].message` tira un TypeError crudo que aborta
    // el run en vez de clasificarse como una falla reintentable del proveedor.
    let data: {
      choices: Array<{
        message: {
          content:     string | null
          tool_calls?: LLMToolCall[]
        }
        finish_reason: string
      }>
      usage: { total_tokens: number }
    }
    try {
      data = await res.json() as typeof data
    } catch (err: any) {
      throw new ProviderError({
        kind:      'server',
        message:   `NVIDIA NIM: respuesta 200 con cuerpo no-JSON — ${err?.message ?? String(err)}`,
        retryable: true,
      })
    }

    const choice = data.choices?.[0]
    if (!choice?.message) {
      throw new ProviderError({
        kind:            'server',
        message:         'NVIDIA NIM: respuesta 200 sin choices (posible sobrecarga del proveedor)',
        retryable:       true,
        providerMessage: safeJsonSlice(data),
      })
    }

    return {
      content:     choice.message.content ?? '',
      totalTokens: data.usage?.total_tokens ?? 0,
      modelId:     this.modelId,
      tool_calls:  choice.message.tool_calls,
    }
  }
}

// ── Clasificación de errores HTTP ────────────────────────────────────────────

async function classifyHttpError(res: Response): Promise<ProviderError> {
  const status   = res.status
  const bodyText = await res.text().catch(() => '')
  const providerMessage = bodyText.slice(0, PROVIDER_MESSAGE_MAX_LEN)

  if (status === 429) {
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
    return new ProviderError({
      kind:            'rate_limit',
      message:         `NVIDIA NIM error 429: límite de peticiones alcanzado`,
      retryable:       true,
      statusCode:      status,
      retryAfterMs,
      providerMessage,
    })
  }

  if (status >= 500 && status <= 599 && bodyText.includes('only supports single tool-calls at once')) {
    return new ProviderError({
      kind:            'tool_call_limit',
      message:         `NVIDIA NIM error ${status}: el modelo pidió varios tool calls en el mismo turno`,
      retryable:       true,
      statusCode:      status,
      providerMessage,
    })
  }

  if ((status >= 500 && status <= 599) || status === 408) {
    return new ProviderError({
      kind:            'server',
      message:         `NVIDIA NIM error ${status}: falla del lado del proveedor`,
      retryable:       true,
      statusCode:      status,
      providerMessage,
    })
  }

  if (status === 401 || status === 403) {
    return new ProviderError({
      kind:            'auth',
      message:         `NVIDIA NIM error ${status}: autenticación rechazada`,
      retryable:       false,
      statusCode:      status,
      providerMessage,
    })
  }

  if (status === 400 || status === 404 || status === 422) {
    const isContextOverflow =
      providerMessage.toLowerCase().includes('context length') ||
      providerMessage.toLowerCase().includes('context window') ||
      providerMessage.toLowerCase().includes('maximum context') ||
      providerMessage.toLowerCase().includes('context_length_exceeded') ||
      providerMessage.toLowerCase().includes('too many tokens') ||
      (providerMessage.toLowerCase().includes('requested') &&
        providerMessage.toLowerCase().includes('tokens') &&
        providerMessage.toLowerCase().includes('max_tokens'));

    if (isContextOverflow) {
      return new ProviderError({
        kind:            'context_overflow',
        message:         `NVIDIA NIM error ${status}: ventana de contexto excedida`,
        retryable:       false,
        statusCode:      status,
        providerMessage,
      })
    }

    return new ProviderError({
      kind:            'bad_request',
      message:         `NVIDIA NIM error ${status}: pedido inválido`,
      retryable:       false,
      statusCode:      status,
      providerMessage,
    })
  }

  // Código no cubierto explícitamente por el contrato (ADR 0002). Interpretación
  // conservadora: no reintentable — preferimos fallar rápido y legible a gastar
  // cuota reintentando un status que el contrato no clasificó como transitorio.
  return new ProviderError({
    kind:            'bad_request',
    message:         `NVIDIA NIM error ${status}: respuesta inesperada del proveedor`,
    retryable:       false,
    statusCode:      status,
    providerMessage,
  })
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
  }
  const dateMs = Date.parse(header)
  if (!Number.isNaN(dateMs)) {
    const diffMs = dateMs - Date.now()
    if (diffMs > 0) return Math.min(diffMs, MAX_RETRY_AFTER_MS)
  }
  return undefined
}

function toProviderError(err: unknown): ProviderError {
  // Cualquier excepción no clasificada (no debería pasar en uso normal, pero
  // cubre el caso de que `completeOnce` cambie y algo se escape sin envolver).
  const message = err instanceof Error ? err.message : String(err)
  return new ProviderError({
    kind:      'network',
    message:   `NVIDIA NIM: error no clasificado — ${message}`,
    retryable: true,
  })
}

// ── Backoff ───────────────────────────────────────────────────────────────────

function computeBackoff(attempt: number, baseDelayMs: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined) return retryAfterMs
  const raw = baseDelayMs * Math.pow(2, attempt - 1) // intento 1 → base, 2 → x2, 3 → x4
  const jitterFactor = 1 + (Math.random() * 2 - 1) * JITTER_RATIO // entre 0.7 y 1.3
  return Math.round(raw * jitterFactor)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function safeJsonSlice(data: unknown): string {
  try {
    return JSON.stringify(data).slice(0, PROVIDER_MESSAGE_MAX_LEN)
  } catch {
    return ''
  }
}

// ── Mensaje de causa final (para `failRun` / respuesta de error) ───────────────

function finalizeError(
  err: ProviderError,
  attempts: number,
  maxAttempts: number,
  elapsedMs: number,
  deadlineMs: number,
): ProviderError {
  return new ProviderError({
    kind:            err.kind,
    retryable:       err.retryable,
    statusCode:      err.statusCode,
    retryAfterMs:    err.retryAfterMs,
    providerMessage: err.providerMessage,
    attempts,
    elapsedMs,
    message:         describeFailure(err, attempts, maxAttempts, elapsedMs, deadlineMs),
  })
}

/**
 * Arma la frase de "cuántos intentos, cuánto tiempo, por qué se cortó" que
 * antecede al detalle de cada `kind`. Tres razones de corte, no dos: un error
 * no reintentable corta siempre en el primer intento (no es un caso de reloj);
 * un error reintentable puede cortar por agotar `maxAttempts` (caso normal) o
 * por quedarse sin presupuesto de `deadlineMs` antes del intento N — ese
 * segundo caso pasa igual con 1 intento que con 2 o 3, y sin esta distinción
 * el mensaje suena a "se agotaron los reintentos" cuando en realidad la
 * política permitía más y se cortó por reloj (QA H3).
 */
function buildAttemptsInfo(
  err: ProviderError,
  attempts: number,
  maxAttempts: number,
  elapsedMs: number,
  deadlineMs: number,
): string {
  const elapsedSec = Math.round(elapsedMs / 1000)

  if (!err.retryable) {
    return `en el primer intento (error no reintentable)`
  }

  if (attempts < maxAttempts) {
    const deadlineSec = Math.round(deadlineMs / 1000)
    return attempts > 1
      ? `tras ${attempts} de ${maxAttempts} intentos posibles en ~${elapsedSec}s — cortado por el `
        + `presupuesto de tiempo de la operación (${deadlineSec}s), no por agotar los reintentos`
      : `en el primer intento — cortado por el presupuesto de tiempo de la operación `
        + `(${deadlineSec}s) antes de poder reintentar`
  }

  return `tras ${attempts} intentos en ~${elapsedSec}s`
}

function describeFailure(
  err: ProviderError,
  attempts: number,
  maxAttempts: number,
  elapsedMs: number,
  deadlineMs: number,
): string {
  const attemptsInfo = buildAttemptsInfo(err, attempts, maxAttempts, elapsedMs, deadlineMs)

  switch (err.kind) {
    case 'rate_limit':
      return `NVIDIA NIM rechazó la petición por límite de peticiones (429) ${attemptsInfo}. `
        + `Es la cuota gratuita de NVIDIA NIM, no un error de configuración del agente: `
        + `esperá unos minutos y reintentá.`
    case 'server':
      return `NVIDIA NIM devolvió un error del servidor (${err.statusCode ?? 's/d'}) ${attemptsInfo}. `
        + `Es una falla del lado del proveedor, no de la configuración del agente.`
        + (err.providerMessage ? ` Detalle del proveedor: ${err.providerMessage}` : '')
    case 'timeout':
      return `NVIDIA NIM no respondió dentro del tiempo límite ${attemptsInfo}. `
        + `Probá acortar el prompt o bajar maxTokens en la configuración del agente.`
    case 'network':
      return `No se pudo establecer conexión con NVIDIA NIM ${attemptsInfo}. `
        + `Revisá la conectividad de red y el baseUrl configurado en el agente.`
    case 'auth':
      return `NVIDIA NIM rechazó la autenticación (${err.statusCode ?? 's/d'}) ${attemptsInfo}. `
        + `Volvé a cargar la clave del modelo en el panel de agentes.`
    case 'bad_request':
      return `NVIDIA NIM rechazó el pedido (${err.statusCode ?? 's/d'}) ${attemptsInfo}. `
        + `Revisá el modelId y maxTokens configurados en el agente.`
        + (err.providerMessage ? ` Detalle del proveedor: ${err.providerMessage}` : '')
    case 'context_overflow':
      return `El prompt e historial de este paso excede el límite de tokens (contexto) del modelo ${attemptsInfo}. `
        + `Probá removiendo habilidades (skills) o acortando el input inicial. `
        + (err.providerMessage ? `Detalle del proveedor: ${err.providerMessage}` : '')
    case 'tool_call_limit':
      return `El modelo insistió en pedir varias herramientas a la vez ${attemptsInfo}: `
        + `este modelo no soporta múltiples tool calls por turno vía NVIDIA NIM.`
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createLLMProvider(config: ResolvedModelConfig, retryPolicy?: Partial<RetryPolicy>): LLMProvider {
  // Future: detect provider from baseUrl or modelId prefix
  // e.g. anthropic.com → AnthropicProvider, openai.com → OpenAIProvider
  return new NvidiaProvider(config, retryPolicy)
}

// ── Context builder: injects skills + workflow context into system prompt ──────

export function buildSystemPrompt(
  basePrompt: string,
  skills: Array<{ name: string; content: string }>,
  context: Record<string, unknown>,
): string {
  const skillsSection = skills.length > 0
    ? `\n\n## Conocimiento disponible\n${skills.map((s) => `### ${s.name}\n${s.content}`).join('\n\n')}`
    : ''

  const contextSection = Object.keys(context).length > 0
    ? `\n\n## Contexto de la tarea\n${JSON.stringify(context, null, 2)}`
    : ''

  return `${basePrompt}${skillsSection}${contextSection}`
}
