/**
 * Backfill de secretos de agente (Sesión A, ADR 0003).
 *
 * Migra `AgentTemplate.modelConfig.apiKey` (formato legado, en claro) a la
 * columna cifrada `apiKeyEncrypted`, y limpia `apiKey` de `modelConfig`.
 *
 * Uso: npx tsx prisma/backfill-agent-secrets.ts
 * Requiere: DATABASE_URL y FIELD_ENCRYPTION_KEY en el entorno (las mismas que
 * usa la API — ver apps/api/.env).
 *
 * Idempotente: correrlo dos veces no falla ni duplica nada. Una fila cuyo
 * `modelConfig` ya no tiene `apiKey` se saltea sin tocarla.
 *
 * Orden de despliegue obligatorio: parar la API → `prisma db push` (agrega
 * la columna `apiKeyEncrypted`) → arrancar la API nueva (ya rechaza `apiKey`
 * dentro de `modelConfig` con 400 por el `.strict()` de Zod) → correr este
 * script una vez.
 *
 * No loguea valores de claves, sólo cantidades.
 */
import 'dotenv/config'
import { PrismaClient, Prisma } from '@prisma/client'
import { encryptSecret } from '../src/utils/secrets'

const prisma = new PrismaClient()

async function main() {
  const agents = await prisma.agentTemplate.findMany()

  let migratedAndEncrypted = 0
  let alreadyHadColumn     = 0
  let hadNoKeyToMigrate    = 0
  let untouched            = 0
  let skippedMalformed     = 0

  for (const agent of agents) {
    const rawModelConfig = agent.modelConfig

    // `modelConfig` debería ser siempre un objeto JSON, pero un script de
    // migración de secretos no debería poder abortar a mitad de camino por
    // una fila rara (null, array, u otro shape) — la salteamos y seguimos.
    if (typeof rawModelConfig !== 'object' || rawModelConfig === null || Array.isArray(rawModelConfig)) {
      console.warn(`Fila con modelConfig no es un objeto, salteada: agentId=${agent.id}`)
      skippedMalformed++
      continue
    }

    const modelConfig = rawModelConfig as Record<string, unknown>

    if (!('apiKey' in modelConfig)) {
      untouched++
      continue
    }

    const { apiKey, ...restConfig } = modelConfig
    const rawKey = typeof apiKey === 'string' ? apiKey.trim() : ''

    const data: Prisma.AgentTemplateUpdateInput = {
      modelConfig: restConfig as Prisma.InputJsonValue,
    }

    if (!rawKey) {
      hadNoKeyToMigrate++
    } else if (agent.apiKeyEncrypted) {
      // Ya tiene la columna seteada (corrida anterior del script, o clave
      // cargada a mano desde el panel después del `db push`): no la pisamos,
      // sólo terminamos de limpiar el JSON legado.
      alreadyHadColumn++
    } else {
      data.apiKeyEncrypted = encryptSecret(rawKey)
      migratedAndEncrypted++
    }

    await prisma.agentTemplate.update({ where: { id: agent.id }, data })
  }

  console.log('Backfill de secretos de agente completado.')
  console.log(`  Filas totales:                    ${agents.length}`)
  console.log(`  Ya migradas (sin apiKey en JSON): ${untouched}`)
  console.log(`  Claves migradas y cifradas ahora: ${migratedAndEncrypted}`)
  console.log(`  Ya tenían apiKeyEncrypted seteado: ${alreadyHadColumn}`)
  console.log(`  Sin clave para migrar (JSON limpiado): ${hadNoKeyToMigrate}`)
  console.log(`  Salteadas por modelConfig malformado: ${skippedMalformed}`)
}

main()
  .catch((err) => {
    console.error('Backfill falló:', err instanceof Error ? err.message : 'error desconocido')
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
