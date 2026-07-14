# Cómo integrar NexusAgent en proyectos externos

## InmueblePro (PropProRealState)

### 1. Variables de entorno en InmueblePro
```env
NEXUS_API_URL=http://localhost:3002/api/v1
NEXUS_API_KEY=nxk_xxxxxxxxxxxxxxxx
NEXUS_WEBHOOK_SECRET=tu-secret-hmac
```

### 2. Extender el Campaign Worker (BullMQ)
Archivo: `apps/api/src/modules/campaigns/campaign.worker.ts`

```typescript
import axios from 'axios'

// Cuando un job de campaña se ejecuta, además del comportamiento actual,
// disparar el workflow correspondiente en NexusAgent:
async function triggerNexusWorkflow(lead: Lead, triggerType: string) {
  const workflowMap: Record<string, string> = {
    INACTIVITY:          'wf_seguimiento_inactividad',
    CONTRACT_EXPIRY:     'wf_aviso_vencimiento',
    PROPENSITY_THRESHOLD: 'wf_lead_caliente',
  }

  const workflowId = workflowMap[triggerType]
  if (!workflowId) return

  await axios.post(`${process.env.NEXUS_API_URL}/external/trigger`, {
    workflowId,
    context: {
      entityType:  'lead',
      entityId:    lead.id,
      triggerType,
      data: {
        name:              lead.name,
        email:             lead.emailDecrypted,   // desencriptado solo para NexusAgent
        propensityScore:   lead.propensityScore,
        financialCapacity: lead.financialCapacity,
        lastInteraction:   lead.lastInteraction,
        agencyName:        lead.agency.name,
      },
    },
    webhookUrl:    `${process.env.API_URL}/api/v1/nexus/callback`,
    webhookSecret: process.env.NEXUS_WEBHOOK_SECRET,
  }, {
    headers: { Authorization: `Bearer ${process.env.NEXUS_API_KEY}` },
  })
}
```

### 3. Agregar el endpoint de callback
Archivo nuevo: `apps/api/src/modules/nexus/nexus-callback.routes.ts`

```typescript
import type { FastifyInstance } from 'fastify'
import { createHmac } from 'crypto'
import { prisma } from '../../config/database'

export async function nexusCallbackRoutes(app: FastifyInstance) {
  app.post('/nexus/callback', async (req, reply) => {
    // Verificar firma HMAC
    const signature = req.headers['x-nexus-signature'] as string
    const expected  = createHmac('sha256', process.env.NEXUS_WEBHOOK_SECRET!)
      .update(JSON.stringify(req.body))
      .digest('hex')

    if (signature !== expected) return reply.status(401).send({ error: 'Invalid signature' })

    const { runId, externalId, externalType, phase, artifacts } = req.body as any

    if (externalType === 'lead' && externalId) {
      // Registrar la ejecución del agente como una Interaction en el lead
      await prisma.interaction.create({
        data: {
          leadId:  externalId,
          type:    'NOTA',
          content: `[NexusAgent - ${phase}]\n\n${artifacts.map((a: any) => `**${a.agentName}:**\n${a.content}`).join('\n\n')}`,
          agentId: 'system',
        },
      })
    }

    return reply.send({ ok: true })
  })
}
```

### 4. HITL desde InmueblePro (opcional)
Los agentes humanos de InmueblePro pueden aprobar artefactos directamente
desde el LeadDetailPage, llamando a los endpoints de NexusAgent:

```typescript
// En LeadDetailPage.tsx — sección "Agentes de IA"
async function approveArtifact(artifactId: string, feedback: string) {
  await axios.post(
    `${NEXUS_API_URL}/hitl/${artifactId}/approve`,
    { feedback },
    { headers: { Authorization: `Bearer ${nexusJWT}` } }
  )
}
```

---

## Cualquier otro proyecto (Concesionaria, etc.)

El contrato es idéntico. Solo cambia el `context.data` con los datos del vertical:

```typescript
// Concesionaria — responder consulta de stock
await axios.post(`${NEXUS_API_URL}/external/trigger`, {
  workflowId: 'wf_respuesta_consulta_vehiculo',
  context: {
    entityType:  'inquiry',
    entityId:    inquiry.id,
    triggerType: 'NEW_INQUIRY',
    data: {
      customerName:     inquiry.name,
      customerEmail:    inquiry.email,
      vehicleInterest:  inquiry.vehicle,
      message:          inquiry.message,
      dealershipName:   'Automotriz XYZ',
    },
  },
  webhookUrl: 'https://concesionaria.com/api/nexus/callback',
}, {
  headers: { Authorization: `Bearer ${NEXUS_API_KEY}` }
})
```

---

## Flujo completo de una ejecución

```
1. Proyecto externo  →  POST /external/trigger  →  { runId: "run_abc", phase: "queued" }
2. NexusAgent API    →  BullMQ enqueue
3. Execution Worker  →  Ejecuta agentes en secuencia
4. Si HITL:          →  phase = "awaiting_approval"
                     →  POST webhookUrl { phase: "awaiting_approval", artifacts }
5. Agente humano     →  POST /hitl/:artifactId/approve
6. NexusAgent        →  phase = "complete"
                     →  POST webhookUrl { phase: "complete", artifacts }
7. Proyecto externo  →  Recibe callback, registra resultado en su propia DB
```

## Polled status (alternativa a webhook)

Si el proyecto externo no puede recibir webhooks (ej. restricciones de firewall):
```
GET /external/runs/:runId
→ { phase, currentStep, artifacts }
```