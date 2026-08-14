import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { encryptSecret } from '../../utils/secrets'

// `modelConfig` nunca contiene la clave del proveedor (ver ADR 0003) — `.strict()`
// hace que un `apiKey` colado ahí adentro sea 400, no un valor ignorado en silencio.
const ModelConfigBody = z.object({
  modelId:     z.string().min(1),
  baseUrl:     z.string().min(1),
  temperature: z.number(),
  topP:        z.number(),
  maxTokens:   z.number(),
}).strict()

const AgentFields = z.object({
  name:         z.string().min(1),
  roleName:     z.string().min(1),
  systemPrompt: z.string().min(1),
  modelId:      z.string().min(1),
  modelConfig:  ModelConfigBody,
  skillIds:     z.array(z.string()).default([]),
})

// POST: `apiKey` es opcional (un agente puede crearse sin clave todavía).
const CreateAgentBody = AgentFields.extend({
  apiKey: z.string().min(1).optional(),
})

// PATCH: tri-estado. Ausente => conserva la clave existente. `null` => la
// borra. String no vacío => la reemplaza (se cifra antes de guardar). `''`
// cae en 400 por el `.min(1)`.
const UpdateAgentBody = AgentFields.partial().extend({
  apiKey: z.string().min(1).nullable().optional(),
})

const auth = (app: FastifyInstance) => ({ onRequest: [app.authenticate] })

type AgentRow = {
  id:              string
  tenantId:        string
  name:            string
  roleName:        string
  systemPrompt:    string
  modelId:         string
  modelConfig:     Prisma.JsonValue
  skillIds:        string[]
  apiKeyEncrypted: string | null
  createdAt:       Date
  updatedAt:       Date
}

/**
 * Reconstruye `modelConfig` quedándose sólo con el shape público
 * (`modelId`, `baseUrl`, `temperature`, `topP`, `maxTokens`), descartando
 * cualquier otra propiedad que el JSON tenga adentro. No confía en que el
 * backfill ya corrió: una fila legado puede seguir teniendo `apiKey` en
 * claro ahí adentro, y esto la saca sin importar el estado de la migración.
 */
function sanitizeModelConfig(modelConfig: Prisma.JsonValue) {
  const raw = (modelConfig && typeof modelConfig === 'object' && !Array.isArray(modelConfig))
    ? modelConfig as Record<string, unknown>
    : {}
  return {
    modelId:     typeof raw.modelId     === 'string' ? raw.modelId     : '',
    baseUrl:     typeof raw.baseUrl     === 'string' ? raw.baseUrl     : '',
    temperature: typeof raw.temperature === 'number' ? raw.temperature : 0,
    topP:        typeof raw.topP        === 'number' ? raw.topP        : 0,
    maxTokens:   typeof raw.maxTokens   === 'number' ? raw.maxTokens   : 0,
  }
}

/** Nunca incluye `apiKeyEncrypted` ni la clave — sólo si hay una configurada. */
function toPublicAgent(agent: AgentRow) {
  const { apiKeyEncrypted, modelConfig, ...rest } = agent
  return { ...rest, modelConfig: sanitizeModelConfig(modelConfig), hasApiKey: !!apiKeyEncrypted }
}

/**
 * Antes de guardar, confirma que cada id en `skillIds` exista y pertenezca
 * al tenant — sin esto, un agente puede quedar con ids que nunca resuelven a
 * un skill real (borrado, tipeado a mano, o de otro tenant), y el worker los
 * ignora en silencio al armar el prompt. Devuelve la lista de ids inválidos;
 * vacía significa que todos son válidos. `skillIds` vacío no dispara query.
 */
async function findInvalidSkillIds(tenantId: string, skillIds: string[]): Promise<string[]> {
  if (skillIds.length === 0) return []
  const found = await prisma.agentSkill.findMany({
    where:  { id: { in: skillIds }, tenantId },
    select: { id: true },
  })
  const foundIds = new Set(found.map((s) => s.id))
  return [...new Set(skillIds)].filter((id) => !foundIds.has(id))
}

export async function agentsRoutes(app: FastifyInstance) {
  app.get('/agents', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const agents = await prisma.agentTemplate.findMany({
      where:   { tenantId },
      orderBy: { createdAt: 'asc' },
    })
    return reply.send(agents.map(toPublicAgent))
  })

  app.post('/agents', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const body = CreateAgentBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const { apiKey, ...fields } = body.data

    const invalidSkillIds = await findInvalidSkillIds(tenantId, fields.skillIds)
    if (invalidSkillIds.length > 0) {
      return reply.status(400).send({ error: `skillIds inválidos: ${invalidSkillIds.join(', ')}` })
    }

    const agent = await prisma.agentTemplate.create({
      data: {
        tenantId,
        ...fields,
        apiKeyEncrypted: apiKey ? encryptSecret(apiKey) : null,
      },
    })
    return reply.status(201).send(toPublicAgent(agent))
  })

  app.patch('/agents/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }
    const body = UpdateAgentBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const existing = await prisma.agentTemplate.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    const { apiKey, ...fields } = body.data

    if (fields.skillIds !== undefined) {
      const invalidSkillIds = await findInvalidSkillIds(tenantId, fields.skillIds)
      if (invalidSkillIds.length > 0) {
        return reply.status(400).send({ error: `skillIds inválidos: ${invalidSkillIds.join(', ')}` })
      }
    }

    const data: Prisma.AgentTemplateUpdateInput = { ...fields }
    if (apiKey === null) {
      data.apiKeyEncrypted = null
    } else if (apiKey !== undefined) {
      data.apiKeyEncrypted = encryptSecret(apiKey)
    }
    // apiKey === undefined: no tocamos el campo, se conserva lo existente.

    const updated = await prisma.agentTemplate.update({ where: { id }, data })
    return reply.send(toPublicAgent(updated))
  })

  app.delete('/agents/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }

    const existing = await prisma.agentTemplate.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    await prisma.agentTemplate.delete({ where: { id } })
    return reply.status(204).send()
  })
}
