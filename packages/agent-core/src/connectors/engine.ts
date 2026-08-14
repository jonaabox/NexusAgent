import type { ResolvedConnectorInstance, ConnectorTestResult, WebhookCallbackPayload } from '../types'

// ── Template interpolation ────────────────────────────────────────────────────

export function interpolateTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_, key: string) => vars[key.trim()] ?? '')
}

// ── Connector fire ────────────────────────────────────────────────────────────

/**
 * Ejecuta un conector ya resuelto (config completa descifrada — ver
 * `ResolvedConnectorInstance`). Sin llamador real todavía: se conecta desde
 * el worker en 1.4 (defecto D4). No le agregues lógica de ejecución nueva
 * en esta sesión, sólo la firma de tipo quedó preparada para recibir el
 * conector resuelto en vez de la fila cruda de la API.
 */
export async function fireConnector(
  connector: ResolvedConnectorInstance,
  vars: Record<string, string>,
): Promise<ConnectorTestResult> {
  const message = interpolateTemplate(connector.messageTemplate, vars)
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
  const payload = { chat_id: config['chatId'], text, parse_mode: 'Markdown' }
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const response = await res.json()
  return { timestamp, status: res.ok ? 'ok' : 'error', payload, response, error: res.ok ? undefined : String(response) }
}

async function fireSlack(config: Record<string, string>, text: string, timestamp: string): Promise<ConnectorTestResult> {
  const payload = { text }
  const res = await fetch(config['webhookUrl'], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const response = await res.text()
  return { timestamp, status: res.ok ? 'ok' : 'error', payload, response, error: res.ok ? undefined : response }
}

async function fireWebhook(config: Record<string, string>, message: string, timestamp: string): Promise<ConnectorTestResult> {
  const payload = { message, timestamp }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (config['secret']) headers['X-Nexus-Secret'] = config['secret']
  const res = await fetch(config['url'], { method: 'POST', headers, body: JSON.stringify(payload) })
  const response = await res.text()
  return { timestamp, status: res.ok ? 'ok' : 'error', payload, response, error: res.ok ? undefined : response }
}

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