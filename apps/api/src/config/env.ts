import { z } from 'zod'

const schema = z.object({
  DATABASE_URL:             z.string().url(),
  REDIS_URL:                z.string().url(),
  JWT_SECRET:               z.string().min(32),
  JWT_EXPIRES_IN:           z.string().default('15m'),
  REFRESH_TOKEN_EXPIRES_IN: z.string().default('7d'),
  FIELD_ENCRYPTION_KEY:     z.string().length(64),
  PORT:                     z.coerce.number().default(3002),
  API_PREFIX:               z.string().default('/api/v1'),
  CORS_ORIGIN:              z.string().default('http://localhost:5174'),
  NVIDIA_BASE_URL:          z.string().url().default('https://integrate.api.nvidia.com/v1'),
  NVIDIA_API_KEY:           z.string().default(''),
  DEFAULT_MODEL_ID:         z.string().default('meta/llama-3.3-70b-instruct'),
  CHAT_MODEL_ID:            z.string().default('meta/llama-3.1-8b-instruct'),
  WEBHOOK_SIGNING_SECRET:   z.string().min(8),
})

const parsed = schema.safeParse(process.env)

if (!parsed.success) {
  console.error('❌ Invalid environment variables:')
  console.error(parsed.error.flatten().fieldErrors)
  process.exit(1)
}

export const env = parsed.data