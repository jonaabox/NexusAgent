import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { encrypt, decrypt } from '../../utils/encrypt'

const ConnectorBody = z.object({
  type:            z.string().min(1),
  name:            z.string().min(1),
  config:          z.record(z.string()),
  messageTemplate: z.string().default(''),
  enabled:         z.boolean().default(true),
})

const auth = (app: FastifyInstance) => ({ onRequest: [app.authenticate] })

function toPublic(row: {
  id: string; tenantId: string; type: string; name: string
  configEncrypted: unknown; messageTemplate: string; enabled: boolean; createdAt: Date
}) {
  let config: Record<string, string> = {}
  try {
    const stored = row.configEncrypted as { data: string }
    config = JSON.parse(decrypt(stored.data))
  } catch {}

  return {
    id:              row.id,
    tenantId:        row.tenantId,
    type:            row.type,
    name:            row.name,
    config,
    messageTemplate: row.messageTemplate,
    enabled:         row.enabled,
    createdAt:       row.createdAt,
  }
}

export async function connectorsRoutes(app: FastifyInstance) {
  app.get('/connectors', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const rows = await prisma.connectorInstance.findMany({
      where:   { tenantId },
      orderBy: { createdAt: 'asc' },
    })
    return reply.send(rows.map(toPublic))
  })

  app.post('/connectors', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const body = ConnectorBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const { config, ...rest } = body.data
    const configEncrypted = { data: encrypt(JSON.stringify(config)) }

    const row = await prisma.connectorInstance.create({
      data: { tenantId, ...rest, configEncrypted },
    })
    return reply.status(201).send(toPublic(row))
  })

  app.patch('/connectors/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }
    const body = ConnectorBody.partial().safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const existing = await prisma.connectorInstance.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    const { config, ...rest } = body.data
    const updateData: Record<string, unknown> = { ...rest }
    if (config !== undefined) {
      updateData.configEncrypted = { data: encrypt(JSON.stringify(config)) }
    }

    const updated = await prisma.connectorInstance.update({ where: { id }, data: updateData })
    return reply.send(toPublic(updated))
  })

  app.delete('/connectors/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }

    const existing = await prisma.connectorInstance.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    await prisma.connectorInstance.delete({ where: { id } })
    return reply.status(204).send()
  })
}
