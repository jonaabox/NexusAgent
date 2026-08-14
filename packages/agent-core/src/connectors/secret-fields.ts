import type { ConnectorType } from '../types'

/**
 * Quién decide qué campo de la config de un conector es secreto vive acá,
 * no en el frontend (antes era el flag `secret: true` de `CONNECTOR_FIELDS`
 * en `ConnectorsPage.tsx`). La API usa `isSecretField` para decidir qué
 * claves de `config` puede devolver en claro y cuáles sólo puede confirmar
 * que existen (`secretsSet`).
 *
 * `isSecretField` es **default-deny**: un tipo de conector o una clave que
 * no aparecen acá se tratan como secretos. Sumar un campo nuevo a un
 * conector existente sin declararlo acá lo oculta por defecto — hay que
 * declararlo explícitamente como no-secreto para que salga en `config`.
 */
interface ConnectorFieldSpec {
  key:    string
  secret: boolean
}

const CONNECTOR_FIELD_SPECS: Record<ConnectorType, ConnectorFieldSpec[]> = {
  telegram: [
    { key: 'botToken', secret: true },
    { key: 'chatId',   secret: false },
  ],
  slack: [
    { key: 'webhookUrl', secret: true },
  ],
  whatsapp: [
    { key: 'apiUrl',         secret: false },
    { key: 'accessToken',    secret: true },
    { key: 'recipientPhone', secret: false },
  ],
  webhook: [
    { key: 'url',    secret: false },
    { key: 'secret', secret: true },
  ],
  gmail: [
    { key: 'accessToken',    secret: true },
    { key: 'recipientEmail', secret: false },
  ],
  google_sheets: [
    { key: 'spreadsheetId', secret: false },
    { key: 'sheetName',     secret: false },
    { key: 'accessToken',   secret: true },
  ],
  notion: [
    { key: 'apiKey',     secret: true },
    { key: 'databaseId', secret: false },
  ],
}

/** Sólo las claves secretas por tipo — nunca se llenan con el valor. */
export const CONNECTOR_SECRET_FIELDS: Record<ConnectorType, string[]> = Object.fromEntries(
  (Object.keys(CONNECTOR_FIELD_SPECS) as ConnectorType[]).map((type) => [
    type,
    CONNECTOR_FIELD_SPECS[type].filter((f) => f.secret).map((f) => f.key),
  ]),
) as Record<ConnectorType, string[]>

/**
 * Default-deny: si el tipo de conector no está declarado, o la clave no
 * está declarada para ese tipo, se trata como secreto (no sale en la
 * respuesta pública). Sólo devuelve `false` para una clave explícitamente
 * marcada `secret: false` en `CONNECTOR_FIELD_SPECS`.
 */
export function isSecretField(type: string, key: string): boolean {
  const specs = CONNECTOR_FIELD_SPECS[type as ConnectorType]
  if (!specs) return true
  const spec = specs.find((f) => f.key === key)
  if (!spec) return true
  return spec.secret
}
