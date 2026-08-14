# NexusAgent

Plataforma multi-tenant de orquestación de agentes de IA. Un tenant se suscribe,
recibe su `tenantId`, y desde un panel define **agentes** (prompt + skills `.md` +
modelo), los conecta en un **lienzo** donde las flechas indican que la salida de
un nodo entra al siguiente, y los expone a sistemas externos por API. NexusAgent
no es el producto final del usuario: es la capa de IA que se enchufa a productos
que ya existen.

## Invariantes del producto — no negociables

1. **Aislamiento por tenant.** Toda consulta sobre entidades de tenant filtra por
   `tenantId`. Lectura de un registro: `findFirst({ where: { id, tenantId } })`.
   Un `findUnique({ where: { id } })` sobre una entidad de tenant es una fuga
   entre clientes, no un detalle de estilo.
2. **El `tenantId` sale del token o de la API key resuelta por `keyHash`.**
   Nunca del cuerpo ni de los parámetros del request.
3. **Núcleo agnóstico de vertical.** InmueblePro es el primer cliente, no el
   molde. Sumar un vertical nuevo no puede requerir tocar `packages/agent-core`
   ni el worker. Lo específico vive en datos: skills, prompts, plantillas de flujo.
4. **El lienzo manda.** El motor de ejecución soporta lo que el lienzo permite
   dibujar, no al revés. Ramas, confluencias y ciclos son problema del motor.
5. **Secretos cifrados y nunca recuperables.** API keys con hash SHA-256,
   credenciales de conector con AES-256-GCM. Ninguna clave sale en una respuesta
   de API ni en un registro.
6. **Ningún run queda colgado.** El proveedor de modelos gratuito falla seguido:
   todo run termina en `complete` o en `failed` con causa legible.
7. **Validación con Zod en el borde**, con error tipado. Cero `catch {}` vacíos.
8. **El proveedor de modelos vive detrás de `createLLMProvider`.** Nada de SDKs
   propietarios: la independencia del proveedor es una decisión de producto.
9. **Los tipos compartidos viven en `packages/agent-core/src/types/`**, no
   duplicados entre API y web.
10. **Una sola persona mantiene esto.** Toda dependencia nueva es deuda
    permanente y exige justificación explícita.

## Stack

Node ≥ 20 · pnpm 9 · Turborepo. API en Fastify 4 + Zod + Prisma + PostgreSQL
(puerto 3002). Async con BullMQ + Redis. Auth con JWT + argon2. Web en React 18
+ Vite + Zustand + Tailwind (puerto 5174). Modelos por NVIDIA NIM, API compatible
con OpenAI.

```
apps/api/src/modules/<modulo>/<modulo>.routes.ts   export async function <modulo>Routes(app)
apps/api/src/modules/workflows/workers/            workers de BullMQ
apps/api/prisma/                                   schema.prisma, seed.ts
apps/web/src/pages/<Pagina>.tsx                    una página por sección
apps/web/src/store/use<X>Store.ts                  Zustand respaldado por apiClient
packages/agent-core/src/                           tipos, proveedores de LLM, prompts
```

Convenciones: `const auth = (app) => ({ onRequest: [app.authenticate] })` en cada
ruta. Validación con `safeParse` y `reply.status(400).send({ error: body.error.flatten() })`.
Identificadores en inglés, interfaz y comentarios en español rioplatense, trato
de vos. Tokens de estilo: `surface`, `surface-card`, `surface-border`,
`brand-400/500/600`, escala `slate-*`, tema oscuro; `emerald` éxito, `amber`
pendiente, `red` destructivo, `sky` informativo. Cero hex crudos. Ante la duda,
copiar `apps/api/src/modules/skills/` que es el módulo más simple.

## Glosario

| Término | Significa |
|---|---|
| Tenant | Espacio de trabajo aislado. Raíz de toda la jerarquía de datos. |
| Agent template | Definición reutilizable de un agente: rol, prompt, modelo, `skillIds`. |
| Skill | Documento markdown inyectado en el prompt de sistema del agente. |
| Workflow definition | El plano: `nodes`, `edges`, `orchestratorNodeId`. No se ejecuta solo. |
| Workflow run | Una instancia de ejecución, con su propio `context` y `phase`. |
| Artifact | Salida de un agente dentro de un run. Puede requerir aprobación. |
| HITL | Pausa del flujo esperando aprobación humana. |
| Connector | Salida hacia un sistema externo: Telegram, Slack, correo, webhook. |

## Defectos abiertos

Están diagnosticados. No los redescubras: resolvelos si tu tarea los toca.

| # | Defecto | Dónde |
|---|---|---|
| D2 | `getWorkflowExecutionSequence()` recorre en profundidad; con A→B, A→C, B→D, C→D puede ejecutar D antes que su predecesor C (el orden no es topológico, aunque no duplica nodos) | `packages/agent-core/src/types/index.ts` |
| D3 | El worker encadena con un único `previousContent`: cada agente ve solo el paso anterior | `execution.worker.ts` |
| D4 | Los nodos `nodeType: 'connector'` se pueden definir pero el worker solo ejecuta agentes | `execution.worker.ts` |
| D8 | Cero tests, incluidos los caminos de aislamiento entre tenants | todo el repo |

## Restricciones

Los modelos gratuitos de NVIDIA NIM tienen límite de peticiones y cortan seguido.
No hay presupuesto de infraestructura más allá de PostgreSQL y Redis. No existe
registro de tenants: hoy se crean con `prisma/seed.ts` a mano. `App.tsx` no tiene
enrutador, usa `useState<Page>`.

El backlog priorizado está en `docs/BACKLOG.md`.
