import type { FastifyInstance, FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { isSecretField } from '@nexus/agent-core'
import {
  ConnectorConfigDecryptionError,
  decryptConnectorConfig,
  encryptConnectorConfig,
} from '../../utils/secrets'

// POST: config completa nueva — todas las claves se guardan (cifradas).
const CreateConnectorBody = z.object({
  type:            z.string().min(1),
  name:            z.string().min(1),
  config:          z.record(z.string()),
  messageTemplate: z.string().default(''),
  enabled:         z.boolean().default(true),
})

// PATCH: `config` es un merge por clave sobre la config YA descifrada, nunca
// un reemplazo del objeto entero (ver ADR 0003 y el mismo problema resuelto
// para `AgentTemplate.modelConfig`). Clave ausente del body => se conserva
// el valor existente. Clave con `null` => se borra. Clave con string no
// vacío => reemplaza. Clave con `''` => 400, igual que `apiKey` en
// `agents.routes.ts` (`z.string().min(1).nullable()`) — sin el `.min(1)`,
// `{ config: { botToken: '' } }` pasaba validación y pisaba el secreto
// existente con una cadena vacía, indistinguible de "no tocar" para quien
// lee el código pero un borrado real en los hechos.
const UpdateConnectorBody = z.object({
  name:            z.string().min(1).optional(),
  config:          z.record(z.string().min(1).nullable()).optional(),
  messageTemplate: z.string().optional(),
  enabled:         z.boolean().optional(),
})

const auth = (app: FastifyInstance) => ({ onRequest: [app.authenticate] })

type ConnectorRow = {
  id:              string
  tenantId:        string
  type:            string
  name:            string
  configEncrypted: unknown
  messageTemplate: string
  enabled:         boolean
  createdAt:       Date
}

/**
 * Forma pública de un conector. `config` sólo trae las claves que
 * `isSecretField` (default-deny) marca como no-secretas; el valor de un
 * campo secreto nunca sale de acá. `secretsSet` lista los nombres de las
 * claves secretas que sí tienen valor cargado, para que la UI pueda mostrar
 * "configurado" sin exponerlo.
 *
 * Si `configEncrypted` no se puede descifrar (ej. `FIELD_ENCRYPTION_KEY`
 * rotada), esta fila se degrada sola — `config: {}`, `secretsSet: []`,
 * `configReadable: false` — y se loguea a nivel error con `id`/`tenantId`,
 * nunca con el ciphertext ni ningún valor descifrado. El resto del listado
 * sigue funcionando.
 */
function toPublic(row: ConnectorRow, log: FastifyBaseLogger) {
  const config: Record<string, string> = {}
  const secretsSet: string[] = []
  let configReadable = true

  try {
    const decrypted = decryptConnectorConfig(row.configEncrypted, row.id)
    for (const [key, value] of Object.entries(decrypted)) {
      if (isSecretField(row.type, key)) {
        if (value) secretsSet.push(key)
      } else {
        config[key] = value
      }
    }
  } catch {
    configReadable = false
    log.error(
      { tag: 'connectors.decrypt.failed', connectorId: row.id, tenantId: row.tenantId },
      'No se pudo descifrar la configuración del conector',
    )
  }

  return {
    id:              row.id,
    tenantId:        row.tenantId,
    type:            row.type,
    name:            row.name,
    config,
    secretsSet,
    configReadable,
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
    return reply.send(rows.map((row) => toPublic(row, req.log)))
  })

  app.post('/connectors', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const body = CreateConnectorBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const { config, ...rest } = body.data
    const configEncrypted = encryptConnectorConfig(config)

    const row = await prisma.connectorInstance.create({
      data: { tenantId, ...rest, configEncrypted },
    })
    return reply.status(201).send(toPublic(row, req.log))
  })

  app.patch('/connectors/:id', auth(app), async (req, reply) => {
    const { tenantId } = req.user as { tenantId: string }
    const { id }       = req.params as { id: string }
    const body = UpdateConnectorBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() })

    const existing = await prisma.connectorInstance.findFirst({ where: { id, tenantId } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })

    const { config, ...rest } = body.data
    const updateData: Record<string, unknown> = { ...rest }

    if (config !== undefined) {
      let current: Record<string, string>
      try {
        current = decryptConnectorConfig(existing.configEncrypted, existing.id)
      } catch (err) {
        if (err instanceof ConnectorConfigDecryptionError) {
          req.log.error(
            { tag: 'connectors.decrypt.failed', connectorId: existing.id, tenantId },
            'No se pudo descifrar la configuración del conector para fusionar el PATCH',
          )
          return reply.status(409).send({
            error: 'la configuración no se puede descifrar; borrá el conector y volvé a crearlo',
          })
        }
        throw err
      }

      const merged = { ...current }
      for (const [key, value] of Object.entries(config)) {
        if (value === null) {
          delete merged[key]
        } else {
          merged[key] = value
        }
      }
      updateData.configEncrypted = encryptConnectorConfig(merged)
    }

    const updated = await prisma.connectorInstance.update({ where: { id }, data: updateData })
    return reply.send(toPublic(updated, req.log))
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
