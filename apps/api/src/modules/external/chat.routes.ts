/**
 * Synchronous chat endpoint — LLM proxy with tool-calling support.
 * Handles ONE LLM turn; the agentic loop (tool execution + re-calling)
 * is managed by the caller (InmueblePro ai-chat.service).
 *
 * Auth: Bearer API key
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { env } from '../../config/env'
import { createLLMProvider, ProviderError } from '@nexus/agent-core'
import type { LLMMessage, LLMToolDefinition, ResolvedModelConfig } from '@nexus/agent-core'
import { resolveAgentModelConfig, MissingSecretError, SecretDecryptionError } from '../../utils/secrets'

const ToolCallSchema = z.object({
  id:   z.string(),
  type: z.literal('function'),
  function: z.object({
    name:      z.string(),
    arguments: z.string(),
  }),
})

const MessageSchema = z.object({
  role:         z.enum(['system', 'user', 'assistant', 'tool']),
  content:      z.string(),
  tool_calls:   z.array(ToolCallSchema).optional(),
  tool_call_id: z.string().optional(),
  name:         z.string().optional(),
})

const ToolFunctionSchema = z.object({
  name:        z.string(),
  description: z.string(),
  parameters:  z.record(z.unknown()),
})

const ToolSchema = z.object({
  type:     z.literal('function'),
  function: ToolFunctionSchema,
})

const ChatBody = z.object({
  messages:     z.array(MessageSchema).min(1),
  tools:        z.array(ToolSchema).optional(),
  systemPrompt: z.string().optional(),
  agencyName:   z.string().optional(),
  // Permite al caller elegir el modelo para este turno puntual (ej: un modelo
  // chico/rápido para clasificación sin tools, uno grande para tool-calling
  // complejo) en vez de usar siempre el default del tenant/env.
  modelId:      z.string().optional(),
})

export async function chatRoutes(app: FastifyInstance) {
  app.post('/external/chat', async (req, reply) => {
    const tenant = await resolveTenant(req.headers.authorization)
    if (!tenant) return reply.status(401).send({ error: 'Invalid or missing API key' })

    const parsed = ChatBody.safeParse(req.body)
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() })

    const { messages, tools, systemPrompt, agencyName, modelId } = parsed.data

    req.log.info({
      tag:      'external.chat.received',
      tenant:   tenant.slug,
      agencyName,
      systemPrompt,
      messages,
      tools,
    }, `[/external/chat] payload from tenant=${tenant.slug}`)

    // Inject system prompt if first message isn't already system
    const llmMessages: LLMMessage[] = messages[0]?.role === 'system'
      ? (messages as LLMMessage[])
      : [
          { role: 'system', content: systemPrompt ?? buildDefaultSystemPrompt(agencyName ?? tenant.name) },
          ...(messages as LLMMessage[]),
        ]

    const defaultAgent = await prisma.agentTemplate.findFirst({
      where:   { tenantId: tenant.id },
      orderBy: { createdAt: 'asc' },
    })

    // El fallback a env.NVIDIA_API_KEY cuando el agente no tiene clave propia
    // se mantiene sin tocar en esta sesión (ADR 0003) — se revisita en 3.6/5.3.
    let baseModelConfig: ResolvedModelConfig
    try {
      baseModelConfig = defaultAgent
        ? resolveAgentModelConfig(defaultAgent, { fallbackApiKey: env.NVIDIA_API_KEY })
        : {
            modelId:     env.CHAT_MODEL_ID,
            apiKey:      env.NVIDIA_API_KEY,
            baseUrl:     env.NVIDIA_BASE_URL,
            temperature: 0.4,
            topP:        0.9,
            maxTokens:   1024,
          }
    } catch (err) {
      if (err instanceof MissingSecretError || err instanceof SecretDecryptionError) {
        return reply.status(400).send({ error: err.message })
      }
      throw err
    }

    // modelId explícito del caller > modelo del agente del tenant > default
    // (env.CHAT_MODEL_ID); baseUrl del agente > default (env.NVIDIA_BASE_URL).
    // Recuperados acá explícitamente: `resolveAgentModelConfig` es genérico y
    // no valida el shape de `modelConfig`, y una fila con shape viejo puede no
    // tener `modelId`/`baseUrl` seteados. `||` en vez de `??`: un `modelConfig`
    // legado puede tener `modelId`/`baseUrl` como string vacío, no sólo ausente.
    const resolvedModelConfig: ResolvedModelConfig = {
      ...baseModelConfig,
      modelId: modelId || baseModelConfig.modelId || env.CHAT_MODEL_ID,
      baseUrl: baseModelConfig.baseUrl || env.NVIDIA_BASE_URL,
    }

    // deadlineMs 110s: es una request HTTP sincrónica, no puede colgar tanto
    // como el worker asincrónico (ver ADR 0002).
    const provider = createLLMProvider(resolvedModelConfig, { deadlineMs: 110_000 })

    let response
    try {
      response = await provider.complete(
        llmMessages,
        {
          temperature: resolvedModelConfig.temperature,
          topP:        resolvedModelConfig.topP,
          maxTokens:   resolvedModelConfig.maxTokens,
        },
        tools as LLMToolDefinition[] | undefined,
      )
    } catch (err) {
      if (err instanceof ProviderError) {
        // Esta ruta ya usa 401 para "API key de NexusAgent inválida" (ver
        // `resolveTenant` más abajo) — un `ProviderError` de NVIDIA NIM nunca
        // puede espejar el status HTTP upstream tal cual, o un 401/403 por
        // clave de MODELO mal cargada se vuelve indistinguible de un 401 por
        // clave de NEXUSAGENT inválida, y un integrador que rota credenciales
        // o cierra sesión ante 401 toma la acción equivocada (QA H1). Único
        // caso que sí tiene sentido propagar tal cual: 429 (rate_limit) — le
        // dice al caller "esperá y reintentá vos también", con el mismo
        // `Retry-After` que ya calculamos nosotros. Todo lo demás es un fallo
        // del proveedor upstream: 502 (Bad Gateway), no el status de NIM.
        if (err.kind === 'rate_limit') {
          if (err.retryAfterMs !== undefined) {
            reply.header('Retry-After', String(Math.ceil(err.retryAfterMs / 1000)))
          }
          return reply.status(429).send({ error: err.message })
        }
        return reply.status(502).send({ error: err.message })
      }
      throw err
    }

    return reply.send({
      reply:       response.content,
      tool_calls:  response.tool_calls,
      model:       response.modelId,
      tokensUsed:  response.totalTokens,
    })
  })
}

function buildDefaultSystemPrompt(tenantName: string): string {
  return `Eres el asistente IA de ${tenantName} integrado en InmueblePro, un CRM inmobiliario para LatAm.

Tenés acceso a herramientas para consultar datos reales del CRM en tiempo real. Usá las herramientas cuando necesites información específica antes de responder.

## Reglas
- Respondé siempre en español, de forma concisa y directa
- Usá las herramientas disponibles para obtener datos actualizados antes de responder
- No inventes datos; si no tenés la información, usá una herramienta para buscarla
- Podés encadenar múltiples herramientas si la pregunta lo requiere`
}

async function resolveTenant(authHeader: string | undefined) {
  if (!authHeader?.startsWith('Bearer ')) return null
  const rawKey = authHeader.slice(7)
  const keyHash = await hashApiKey(rawKey)
  const apiKey = await prisma.apiKey.findFirst({
    where:   { keyHash, enabled: true },
    include: { tenant: true },
  })
  if (!apiKey) return null
  prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsed: new Date() } }).catch(() => {})
  return apiKey.tenant
}

async function hashApiKey(key: string): Promise<string> {
  const data = new TextEncoder().encode(key)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Buffer.from(hash).toString('hex')
}
