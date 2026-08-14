import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import * as argon2 from 'argon2'
import { encryptSecret } from '../src/utils/secrets'
import { env } from '../src/config/env'

const prisma = new PrismaClient()

async function main() {
  // Tenant demo
  const tenant = await prisma.tenant.upsert({
    where:  { slug: 'demo' },
    update: {},
    create: { name: 'Demo Workspace', slug: 'demo', plan: 'pro' },
  })

  // Admin user
  const passwordHash = await argon2.hash('Admin1234!')
  await prisma.user.upsert({
    where:  { tenantId_email: { tenantId: tenant.id, email: 'admin@demo.com' } },
    update: {},
    create: {
      tenantId:     tenant.id,
      email:        'admin@demo.com',
      passwordHash,
      name:         'Admin Demo',
      role:         'owner',
    },
  })

  // API key demo (raw key: nxk_demo1234567890)
  const rawKey  = 'nxk_demo1234567890'
  const keyData = new TextEncoder().encode(rawKey)
  const hash    = await crypto.subtle.digest('SHA-256', keyData)
  const keyHash = Buffer.from(hash).toString('hex')

  await prisma.apiKey.upsert({
    where:  { keyHash },
    update: {},
    create: {
      tenantId: tenant.id,
      name:     'Clave demo',
      keyHash,
      prefix:   rawKey.slice(0, 8),
      enabled:  true,
    },
  })

  // Agente de ejemplo
  await prisma.agentTemplate.create({
    data: {
      tenantId:     tenant.id,
      name:         'Agente de Seguimiento',
      roleName:     'Seguimiento de Leads',
      systemPrompt: 'Eres un agente especializado en seguimiento de leads inmobiliarios. Analizá el contexto del lead y generá un mensaje de seguimiento personalizado, cordial y profesional. Respondé siempre en español. El mensaje debe ser breve (máximo 3 párrafos) y terminar con una propuesta de acción concreta.',
      modelId:      'meta/llama-3.3-70b-instruct',
      modelConfig:  { modelId: 'meta/llama-3.3-70b-instruct', baseUrl: 'https://integrate.api.nvidia.com/v1', temperature: 0.4, topP: 0.7, maxTokens: 1024 },
      apiKeyEncrypted: env.NVIDIA_API_KEY ? encryptSecret(env.NVIDIA_API_KEY) : null,
      skillIds:     [],
    },
  })

  // Workflow de ejemplo
  await prisma.workflowDefinition.create({
    data: {
      tenantId:           tenant.id,
      name:               'Seguimiento por Inactividad',
      orchestratorNodeId: null,
      nodes:              [],
      edges:              [],
    },
  })

  console.log('✓ Seed completado')
  console.log('  Tenant:   demo')
  console.log('  Email:    admin@demo.com')
  console.log('  Password: Admin1234!')
  console.log('  API Key:  nxk_demo1234567890')
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect())