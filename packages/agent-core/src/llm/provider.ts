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
    const body: Record<string, unknown> = {
      model:       this.modelId,
      messages,
      temperature: options?.temperature ?? 0.3,
      top_p:       options?.topP ?? 0.7,
      max_tokens:  options?.maxTokens ?? 4096,
      stream:      false,
    }

    if (tools && tools.length > 0) {
      body.tools       = tools
      body.tool_choice = 'auto'
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    })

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