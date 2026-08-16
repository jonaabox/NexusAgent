/**
 * Capa de política sobre `utils/encrypt.ts` (la primitiva AES-256-GCM) para el
 * secreto del modelo de un agente. Ver ADR 0003.
 *
 * `AgentTemplate.apiKeyEncrypted` es la única fuente de la clave del proveedor
 * de modelos; `modelConfig` nunca la contiene. `resolveAgentModelConfig` es el
 * único lugar que combina ambas cosas en un `ResolvedModelConfig` para pasarle
 * a `createLLMProvider`.
 *
 * Ninguna función de este módulo loguea ni serializa el plaintext de la clave
 * en ningún error, ni lo devuelve dentro de un mensaje de error.
 */
import type { AgentModelConfig, ResolvedModelConfig, ResolvedConnectorInstance, ConnectorType } from '@nexus/agent-core'
import { decrypt, encrypt } from './encrypt'

/** Fila mínima necesaria para resolver la config de modelo de un agente. */
export interface AgentSecretSource {
  id:              string
  name:            string
  modelConfig:     unknown
  apiKeyEncrypted: string | null
}

export class MissingSecretError extends Error {
  readonly subject: string
  constructor(subject: string) {
    super(`No hay clave de modelo configurada para ${subject}`)
    this.name = 'MissingSecretError'
    this.subject = subject
  }
}

export class SecretDecryptionError extends Error {
  readonly subject: string
  constructor(subject: string) {
    super(`No se pudo descifrar la clave de modelo de ${subject}`)
    this.name = 'SecretDecryptionError'
    this.subject = subject
  }
}

/** Cifra un secreto en claro para guardarlo en una columna `*Encrypted`. */
export function encryptSecret(plaintext: string): string {
  return encrypt(plaintext)
}

/**
 * Descifra un ciphertext previamente generado con `encryptSecret`.
 * `subject` es sólo para el mensaje de error (ej: "agent Foo (cuid)") — nunca
 * se incluye el ciphertext ni el plaintext en el error.
 */
export function decryptSecret(ciphertext: string, subject: string): string {
  try {
    return decrypt(ciphertext)
  } catch {
    throw new SecretDecryptionError(subject)
  }
}

/**
 * Arma el `ResolvedModelConfig` de un agente: `modelConfig` (sin secreto) +
 * la clave descifrada de `apiKeyEncrypted`.
 *
 * `opts.fallbackApiKey` es exclusivamente para el caso puntual de
 * `/external/chat`, que hoy cae a `env.NVIDIA_API_KEY` cuando el agente no
 * tiene clave propia (decisión de producto que se mantiene sin tocar en esta
 * sesión — se revisita en 3.6/5.3). Si no hay clave propia ni fallback, o el
 * fallback es una cadena vacía, se considera ausente.
 */
export function resolveAgentModelConfig(
  agent: AgentSecretSource,
  opts?: { fallbackApiKey?: string },
): ResolvedModelConfig {
  const subject = `agente ${agent.name} (${agent.id})`
  const modelConfig = agent.modelConfig as AgentModelConfig

  const apiKey = agent.apiKeyEncrypted
    ? decryptSecret(agent.apiKeyEncrypted, subject)
    : (opts?.fallbackApiKey || undefined)

  if (!apiKey) throw new MissingSecretError(subject)

  return { ...modelConfig, apiKey }
}

// ── Conectores ────────────────────────────────────────────────────────────────
//
// `ConnectorInstance.configEncrypted` ya viaja cifrada en reposo desde antes
// de esta sesión (ver ADR 0003, "Consecuencias" — no se migra a columna
// propia). Estas funciones son la única forma de leer o escribir ese campo:
// nadie en `connectors.routes.ts` debería llamar a `encrypt`/`decrypt` de
// `./encrypt` directamente sobre `configEncrypted`.

/**
 * Envoltorio persistido en `ConnectorInstance.configEncrypted`. Lleva un
 * índice de string explícito (además de `data`) para que el objeto sea
 * asignable al campo `Json` de Prisma sin perder el tipado de `data` — una
 * interfaz sin índice no satisface `InputJsonObject` aunque coincida
 * estructuralmente.
 */
interface EncryptedConnectorConfig {
  data: string
  [key: string]: string
}

export class ConnectorConfigDecryptionError extends Error {
  readonly connectorId: string
  constructor(connectorId: string) {
    super(`No se pudo descifrar la configuración del conector ${connectorId}`)
    this.name = 'ConnectorConfigDecryptionError'
    this.connectorId = connectorId
  }
}

/** Cifra la config completa de un conector para guardarla en `configEncrypted`. */
export function encryptConnectorConfig(config: Record<string, string>): EncryptedConnectorConfig {
  return { data: encrypt(JSON.stringify(config)) }
}

/**
 * Descifra `configEncrypted`. Lanza `ConnectorConfigDecryptionError` si el
 * ciphertext es ilegible (clave de cifrado rotada, dato corrupto o con una
 * forma inesperada) — nunca devuelve un objeto parcial ni loguea el
 * ciphertext ni el plaintext.
 */
export function decryptConnectorConfig(
  configEncrypted: unknown,
  connectorId: string,
): Record<string, string> {
  try {
    const stored = configEncrypted as EncryptedConnectorConfig
    if (!stored || typeof stored.data !== 'string') throw new Error('malformed envelope')
    const parsed: unknown = JSON.parse(decrypt(stored.data))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('malformed config')
    }
    return parsed as Record<string, string>
  } catch {
    throw new ConnectorConfigDecryptionError(connectorId)
  }
}

/** Fila mínima necesaria para resolver un `ResolvedConnectorInstance` (1.4). */
export interface ConnectorSecretSource {
  id:              string
  tenantId:        string
  type:            string
  name:            string
  configEncrypted: unknown
  messageTemplate: string
  enabled:         boolean
}

/**
 * Arma el `ResolvedConnectorInstance` de un conector: descifra
 * `configEncrypted` (la config completa, incluidos los campos secretos — a
 * diferencia del agente, un conector no tiene columna de secreto separada,
 * ver ADR 0003 "Consecuencias") y arma el objeto que `fireConnector` exige.
 * Espejo exacto de `resolveAgentModelConfig` para el mismo pre-vuelo del
 * worker (ADR 0008, D2 de 1.4): si el ciphertext es ilegible, propaga
 * `ConnectorConfigDecryptionError` (lanzada por `decryptConnectorConfig`)
 * en vez de devolver una config parcial.
 */
export function resolveConnectorInstance(row: ConnectorSecretSource): ResolvedConnectorInstance {
  const config = decryptConnectorConfig(row.configEncrypted, row.id)
  return {
    id:              row.id,
    tenantId:        row.tenantId,
    type:            row.type as ConnectorType,
    name:            row.name,
    config,
    messageTemplate: row.messageTemplate,
    enabled:         row.enabled,
  }
}
