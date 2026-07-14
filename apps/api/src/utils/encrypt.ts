import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'
import { env } from '../config/env'

const KEY = Buffer.from(env.FIELD_ENCRYPTION_KEY, 'hex') // 32 bytes (64 hex chars)

export function encrypt(plaintext: string): string {
  const iv      = randomBytes(12)
  const cipher  = createCipheriv('aes-256-gcm', KEY, iv)
  const enc     = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag     = cipher.getAuthTag()
  return `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`
}

export function decrypt(ciphertext: string): string {
  const [ivB64, tagB64, dataB64] = ciphertext.split(':')
  const iv      = Buffer.from(ivB64,   'base64')
  const tag     = Buffer.from(tagB64,  'base64')
  const data    = Buffer.from(dataB64, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', KEY, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}