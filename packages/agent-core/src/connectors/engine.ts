import type { ResolvedConnectorInstance, ConnectorTestResult, WebhookCallbackPayload, ConnectorType } from '../types'

// ── Tipos de conector ejecutables ─────────────────────────────────────────────

/**
 * Tipos de conector que el motor sabe ejecutar hoy (ADR 0008, D2 de 1.4).
 * Vive al lado del `switch` de `fireConnector` que la implementa — antes
 * (hasta 1.4) el worker declaraba este set por su cuenta, separado de la
 * implementación real, y podían divergir en silencio. `gmail`/`notion`/
 * `google_sheets` no tienen implementación real; `whatsapp` queda afuera
 * porque `fireWhatsApp` lee claves (`phoneNumberId`/`to`) que
 * `secret-fields.ts` nunca declara (`apiUrl`/`accessToken`/`recipientPhone`)
 * — bug real señalado en 0.3 Sesión B y en el backlog 1.13, fuera de alcance
 * acá. Consumido por el pre-vuelo del worker Y por la validación de solo
 * lectura de 1.5 (`connector_type_not_executable`), para que nunca digan
 * cosas distintas sobre qué tipo se puede disparar.
 */
export const EXECUTABLE_CONNECTOR_TYPES = new Set<ConnectorType>(['telegram', 'slack', 'webhook'])

// ── Template interpolation ────────────────────────────────────────────────────

export function interpolateTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_, key: string) => vars[key.trim()] ?? '')
}

/**
 * Arma el mensaje final de un conector a partir de su `messageTemplate` y las
 * `vars` del paso (ADR 0008). Plantilla vacía (tras `.trim()`) se trata como
 * si fuera literalmente `{{artifact.content}}` — es la única función que
 * decide esa regla, así que el worker la reusa para el chequeo de "quedó sin
 * mensaje que enviar" antes de gastar el cap de 20s, y `fireConnector` la
 * vuelve a llamar para el envío real: es pura y determinística, llamarla dos
 * veces con las mismas `vars` nunca cambia el resultado.
 */
export function renderConnectorMessage(template: string, vars: Record<string, string>): string {
  const effectiveTemplate = template.trim() === '' ? '{{artifact.content}}' : template
  return interpolateTemplate(effectiveTemplate, vars)
}

// ── Connector fire ────────────────────────────────────────────────────────────

const CONNECTOR_TIMEOUT_MS = 20_000

/**
 * Fetch con cap duro de `CONNECTOR_TIMEOUT_MS` **por llamada**. A diferencia
 * del bug de patrón que ya existe en `llm/provider.ts` (ahí `clearTimeout`
 * corre en el `finally` del `fetch`, así que `res.json()/res.text()`
 * posterior queda FUERA del timeout y un servidor que gotea la respuesta sin
 * cerrarla cuelga igual pese al cap), acá el timer NO se limpia en este
 * helper: se lo devolvemos al llamador (`clear`) para que lo dispare recién
 * después de terminar de leer el cuerpo completo de la respuesta.
 */
async function abortableFetch(
  url: string,
  init: RequestInit,
): Promise<{ res: Response; clear: () => void }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), CONNECTOR_TIMEOUT_MS)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    return { res, clear: () => clearTimeout(timeout) }
  } catch (err: any) {
    clearTimeout(timeout)
    if (err?.name === 'AbortError') {
      throw new Error(`sin respuesta después de ${CONNECTOR_TIMEOUT_MS / 1000}s (timeout)`)
    }
    throw new Error(`error de red — ${err?.message ?? String(err)}`)
  }
}

/**
 * Ejecuta un conector ya resuelto (config completa descifrada — ver
 * `ResolvedConnectorInstance`). Nunca lanza: cualquier falla (de red, de
 * timeout, o de las `fireX` de abajo) vuelve como `{ status: 'error', error }`
 * — el worker (1.4/D4) es el único llamador real y decide qué hacer con el
 * fallo (`failRun` sin reintento, ver ADR 0008).
 */
export async function fireConnector(
  connector: ResolvedConnectorInstance,
  vars: Record<string, string>,
): Promise<ConnectorTestResult> {
  const message = renderConnectorMessage(connector.messageTemplate, vars)
  const timestamp = new Date().toISOString()

  try {
    switch (connector.type) {
      case 'telegram': return await fireTelegram(connector.config, message, timestamp)
      case 'slack':    return await fireSlack(connector.config, message, timestamp)
      case 'webhook':  return await fireWebhook(connector.config, message, timestamp)
      case 'whatsapp': return await fireWhatsApp(connector.config, message, timestamp)
      case 'gmail':    return await fireGmail(connector.config, message, timestamp)
      default:
        return { timestamp, status: 'error', payload: { message }, response: null, error: `Connector type ${connector.type} not implemented` }
    }
  } catch (err) {
    return {
      timestamp,
      status:   'error',
      payload:  { message },
      response: null,
      error:    err instanceof Error ? err.message : String(err),
    }
  }
}

async function fireTelegram(config: Record<string, string>, text: string, timestamp: string): Promise<ConnectorTestResult> {
  const url = `https://api.telegram.org/bot${config['botToken']}/sendMessage`
  const payload: Record<string, unknown> = { chat_id: config['chatId'], text, parse_mode: 'Markdown' }

  const { res, clear } = await abortableFetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload),
  })
  let body: unknown
  try {
    body = await res.json()
  } finally {
    clear()
  }

  if (res.ok) return { timestamp, status: 'ok', payload, response: body, error: undefined }

  // Único reintento permitido en todo el motor de conectores (ADR 0008): un
  // 400 de Telegram garantiza que NADA se entregó, y la causa más común con
  // texto generado por un LLM y `parse_mode: 'Markdown'` activo es un
  // `*`/`_` desbalanceado ("can't parse entities"). Reintentar UNA sola vez
  // sin `parse_mode` no puede duplicar ningún mensaje porque el primer
  // intento nunca llegó a entregarse.
  const description = (body && typeof body === 'object' && 'description' in body)
    ? String((body as { description?: unknown }).description ?? '')
    : ''
  const isMarkdownParseError = res.status === 400 && /can't parse entities/i.test(description)

  if (!isMarkdownParseError) {
    return { timestamp, status: 'error', payload, response: body, error: description || `Telegram respondió ${res.status}` }
  }

  const retryPayload = { chat_id: config['chatId'], text }
  const { res: retryRes, clear: retryClear } = await abortableFetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(retryPayload),
  })
  let retryBody: unknown
  try {
    retryBody = await retryRes.json()
  } finally {
    retryClear()
  }

  return {
    timestamp,
    status:   retryRes.ok ? 'ok' : 'error',
    payload:  retryPayload,
    response: retryBody,
    error:    retryRes.ok ? undefined : `Telegram respondió ${retryRes.status} incluso sin parse_mode`,
  }
}

async function fireSlack(config: Record<string, string>, text: string, timestamp: string): Promise<ConnectorTestResult> {
  const payload = { text }
  const { res, clear } = await abortableFetch(config['webhookUrl'], {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload),
  })
  let body: string
  try {
    body = await res.text()
  } finally {
    clear()
  }
  return { timestamp, status: res.ok ? 'ok' : 'error', payload, response: body, error: res.ok ? undefined : body }
}

async function fireWebhook(config: Record<string, string>, message: string, timestamp: string): Promise<ConnectorTestResult> {
  const payload = { message, timestamp }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (config['secret']) headers['X-Nexus-Secret'] = config['secret']
  const { res, clear } = await abortableFetch(config['url'], {
    method: 'POST',
    headers,
    body:   JSON.stringify(payload),
  })
  let body: string
  try {
    body = await res.text()
  } finally {
    clear()
  }
  return { timestamp, status: res.ok ? 'ok' : 'error', payload, response: body, error: res.ok ? undefined : body }
}

// Fuera del set ejecutable de esta sesión (ADR 0008, D2 de 1.4): `fireWhatsApp`
// lee `phoneNumberId`/`to`, que `secret-fields.ts` nunca declara
// (`apiUrl`/`accessToken`/`recipientPhone`), así que hoy siempre llama a
// `.../v19.0/undefined/messages` — bug real, señalado también en el
// backlog 1.13. El pre-vuelo del worker nunca llega a invocar esta función:
// falla antes, con causa legible, sin gastar el cap de 20s. Se deja sin
// tocar (sin timeout nuevo) para no tocar código muerto en esta sesión.
async function fireWhatsApp(config: Record<string, string>, text: string, timestamp: string): Promise<ConnectorTestResult> {
  const url = `https://graph.facebook.com/v19.0/${config['phoneNumberId']}/messages`
  const payload = { messaging_product: 'whatsapp', to: config['to'], type: 'text', text: { body: text } }
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config['accessToken']}` }, body: JSON.stringify(payload) })
  const response = await res.json()
  return { timestamp, status: res.ok ? 'ok' : 'error', payload, response, error: res.ok ? undefined : String(response) }
}

async function fireGmail(_config: Record<string, string>, _message: string, timestamp: string): Promise<ConnectorTestResult> {
  // Gmail requires OAuth2 flow — placeholder for now
  return { timestamp, status: 'error', payload: {}, response: null, error: 'Gmail connector requires OAuth2 setup — coming soon' }
}

// ── Webhook callback (NexusAgent → external project) ─────────────────────────

export async function sendWebhookCallback(
  url:     string,
  secret:  string | undefined,
  payload: WebhookCallbackPayload,
): Promise<void> {
  const body = JSON.stringify(payload)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }

  if (secret) {
    // HMAC-SHA256 signature so the receiver can verify authenticity
    const encoder = new TextEncoder()
    const keyData = encoder.encode(secret)
    const msgData = encoder.encode(body)
    const key = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const sig = await crypto.subtle.sign('HMAC', key, msgData)
    headers['X-Nexus-Signature'] = Buffer.from(sig).toString('hex')
  }

  await fetch(url, { method: 'POST', headers, body })
}
