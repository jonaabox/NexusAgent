import type { LLMMessage, LLMOptions, LLMResponse, LLMProvider, LLMToolDefinition, LLMToolCall, AgentModelConfig } from '../types'

// ── NVIDIA NIM Provider ───────────────────────────────────────────────────────

export class NvidiaProvider implements LLMProvider {
  readonly modelId: string
  private apiKey:   string
  private baseUrl:  string

  constructor(config: AgentModelConfig) {
    this.modelId = config.modelId
    this.apiKey  = config.apiKey
    this.baseUrl = config.baseUrl || 'https://integrate.api.nvidia.com/v1'
  }

  async complete(
    messages: LLMMessage[],
    options?: LLMOptions,
    tools?: LLMToolDefinition[],
  ): Promise<LLMResponse> {
    // Confirmado en producción: con tools presentes, este modelo vía NVIDIA
    // NIM a veces rechaza con 500 ("This model only supports single
    // tool-calls at once!") al intentar generar varios tool_calls en un
    // mismo turno. `parallel_tool_calls: false` reduce la frecuencia pero
    // NO la elimina (parece no ser 100% respetado por el backend de NIM).
    // Con temperature baja (0.3 por default) el sampling es casi
    // determinístico, así que reintentar la MISMA request tiende a repetir
    // la MISMA generación (y volver a fallar) — confirmado en producción:
    // 4 intentos seguidos fallaron todos con el mismo request sin variar
    // temperature. Cada reintento sube la temperature para diversificar el
    // sampling y darle una chance real de generar una respuesta distinta
    // (con un solo tool call) en vez de repetir el mismo intento fallido.
    const MAX_SINGLE_TOOL_CALL_RETRIES = 3
    const baseTemperature = options?.temperature ?? 0.3
    let lastErr: unknown

    for (let attempt = 0; attempt <= MAX_SINGLE_TOOL_CALL_RETRIES; attempt++) {
      const retryTemperature = attempt === 0 ? baseTemperature : Math.min(baseTemperature + attempt * 0.2, 1.0)
      try {
        return await this.completeOnce(messages, { ...options, temperature: retryTemperature }, tools)
      } catch (err: any) {
        lastErr = err
        if (!isSingleToolCallLimitError(err) || attempt === MAX_SINGLE_TOOL_CALL_RETRIES) throw err
      }
    }
    throw lastErr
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
    const REQUEST_TIMEOUT_MS = 90_000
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
      if (err.name === 'AbortError') {
        throw new Error(`NVIDIA NIM error: sin respuesta después de ${REQUEST_TIMEOUT_MS / 1000}s (timeout)`)
      }
      throw err
    } finally {
      clearTimeout(timeout)
    }

    if (!res.ok) {
      const err = await res.text()
      throw new Error(`NVIDIA NIM error ${res.status}: ${err}`)
    }

    const data = await res.json() as {
      choices: Array<{
        message: {
          content:     string | null
          tool_calls?: LLMToolCall[]
        }
        finish_reason: string
      }>
      usage: { total_tokens: number }
    }

    const msg = data.choices[0].message

    return {
      content:     msg.content ?? '',
      totalTokens: data.usage.total_tokens,
      modelId:     this.modelId,
      tool_calls:  msg.tool_calls,
    }
  }
}

function isSingleToolCallLimitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return message.includes('only supports single tool-calls at once')
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createLLMProvider(config: AgentModelConfig): LLMProvider {
  // Future: detect provider from baseUrl or modelId prefix
  // e.g. anthropic.com → AnthropicProvider, openai.com → OpenAIProvider
  return new NvidiaProvider(config)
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