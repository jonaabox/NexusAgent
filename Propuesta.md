# Especificación Técnica: Agente Conversacional (Tool Calling) — InmueblePro × NexusAgent

> Estado: **implementado** (rama `HU006`, commit `fe080be`). Este documento describe la arquitectura tal como existe en el código y cierra con una lista de mejoras propuestas para próximas iteraciones.

---

## 1. Paradigma

El asistente del CRM no usa árboles de decisión ni máquinas de estado. El LLM (`llama-3.1-8b-instruct`, servido vía NVIDIA NIM) actúa como orquestador: recibe el mensaje del usuario y un catálogo de *tools*, y decide dinámicamente qué función del CRM ejecutar antes de redactar la respuesta final en lenguaje natural.

El LLM **nunca** toca la base de datos directamente. Todo pasa por la capa de backend de InmueblePro, que valida permisos por rol y agencia antes de ejecutar cualquier query.

---

## 2. Arquitectura real (dos monorepos)

```
┌─────────────────────────────────────────────────────────────────┐
│  InmueblePro Web  :5180  →  AiAgentsPage.tsx (ChatPanel)         │
└───────────────────────────┬─────────────────────────────────────┘
                             │ POST /api/v1/ai-chat/message (JWT)
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│  InmueblePro API  :3001  (Fastify · Prisma · PostgreSQL)         │
│                                                                   │
│  módulo ai-chat/                                                 │
│    ai-chat.routes.ts   → POST /message, GET/DELETE /history      │
│    ai-chat.service.ts  → runAgenticLoop() — loop de hasta 5      │
│                           iteraciones tool-calling                │
│    crm-tools.ts        → 6 tools + permisos por rol (ROLE_TOOLS) │
│    crm-executor.ts     → ejecuta cada tool como query Prisma     │
│                                                                   │
│  módulo nexus/  (workflows async, independiente del chat)        │
│    nexus.routes.ts     → POST /trigger/:leadId, POST /callback   │
│    nexus.service.ts    → triggerNexusWorkflow() + verificación   │
│                           HMAC-SHA256 del webhook                │
└───────────────────────────┬─────────────────────────────────────┘
                             │ Bearer NEXUS_API_KEY
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│  NexusAgent API  :3002  (Fastify · NVIDIA NIM · BullMQ)          │
│    POST /external/chat     → tool-calling síncrono (ai-chat)     │
│    POST /external/trigger  → workflow multi-agente async         │
│    Modelo: meta/llama-3.1-8b-instruct                            │
└─────────────────────────────────────────────────────────────────┘
```

Hay **dos integraciones separadas** con NexusAgent, no confundirlas:

| | `ai-chat` | `nexus` |
| --- | --- | --- |
| Uso | Chat conversacional en tiempo real | Workflows multi-agente disparados por evento o botón "Analizar con IA" |
| Endpoint NexusAgent | `POST /external/chat` | `POST /external/trigger` |
| Respuesta | Síncrona (una llamada, tool loop, respuesta) | Asíncrona — NexusAgent llama de vuelta a `POST /nexus/callback` con HMAC |
| Efecto en CRM | Solo lectura (6 tools, todas queries) | Escribe una `Interaction` tipo `NOTA` con el resultado del análisis |

---

## 3. Reglas de seguridad ya implementadas

- **Principio de menor privilegio**: `crm-tools.ts:91-96` define `ROLE_TOOLS`, un mapa rol → tools permitidas. Un `VIEWER` solo puede usar `buscar_propiedades` y `resumen_negocio`; un `AGENT` no ve `obtener_campanas`; solo `ADMIN`/`SUPER_ADMIN` tienen el catálogo completo.
- **Scoping multi-tenant**: toda query en `crm-executor.ts` filtra por `agencyId`, y para rol `AGENT` además por `agentId` (un agente solo ve sus propios leads).
- **Doble chequeo de permisos**: `isToolPermitted()` se valida tanto al construir el catálogo (`getPermittedTools`) como en el executor antes de correr la query — el LLM nunca puede forzar una tool no autorizada aunque la "alucine".
- **Webhook firmado**: el callback de workflows (`nexus.routes.ts:60-66`) verifica `X-Nexus-Signature` con HMAC-SHA256 sobre `NEXUS_WEBHOOK_SECRET`; sin firma válida, 401.
- **Historial aislado por usuario**: Redis `ai-chat:history:${userId}`, TTL 24h, tope de 30 mensajes (`ai-chat.service.ts:6-8`).

---

## 4. Ciclo de vida del tool calling (implementación real)

1. `ai-chat.routes.ts` recibe `POST /message`, arma el contexto del usuario (rol, agencia) y llama a `runAgenticLoop()`.
2. `runAgenticLoop()` arma el array `messages` (system prompt + últimos 20 turnos de historial + mensaje nuevo) y entra en un loop de hasta `MAX_TOOL_ITERATIONS = 5`.
3. Cada iteración llama a `callNexusOneTurn()` → `POST {NEXUS_API_URL}/external/chat` con `messages` + `tools` permitidas para el rol.
4. Si la respuesta trae `tool_calls`, se ejecutan **todas en paralelo** (`Promise.all`) vía `executeTool()`, y los resultados se anexan al historial con `role: "tool"` antes de volver a llamar al LLM.
5. Si no hay `tool_calls`, se devuelve `res.reply` como respuesta final.
6. Si se agotan las 5 iteraciones sin resolución, se devuelve un mensaje de error amigable en vez de loopear indefinidamente.

## 5. Catálogo de tools actual

| Tool | Descripción | Roles con acceso |
| --- | --- | --- |
| `buscar_leads` | Filtra leads por nombre, etapa, score, fuente | SUPER_ADMIN, ADMIN, AGENT |
| `buscar_propiedades` | Filtra inventario por zona, tipo, precio | todos |
| `obtener_pipeline` | Estadísticas de etapas + valor total de deals | SUPER_ADMIN, ADMIN, AGENT |
| `obtener_campanas` | Lista campañas de marketing | SUPER_ADMIN, ADMIN |
| `detalle_lead` | Perfil completo: interacciones, deals, score | SUPER_ADMIN, ADMIN, AGENT |
| `resumen_negocio` | KPIs ejecutivos + facturación del mes | todos |

Definiciones JSON Schema completas en `apps/api/src/modules/ai-chat/crm-tools.ts`.

## 6. Frontend

`apps/web/src/pages/ai-agents/AiAgentsPage.tsx` — página "Agentes IA" con sidebar de catálogo. Solo el agente `assistant` (Asistente CRM) está activo hoy; el resto (`Tasador IA`, `Analista de Mercado`, `Calificador de Leads`, `Redactor de Anuncios`, `Predictor de Cierre`, `Asistente Geográfico`, `Asesor de Negociación`) están marcados `locked`/`beta` como catálogo de producto para planes Pro/Enterprise — es la hoja de ruta comercial del proyecto, no código pendiente por sí sola.

---

## 7. Mejoras propuestas (para iterar)

Puntos que **no** están cubiertos hoy y valdría la pena discutir cuáles priorizar:

1. **Streaming de respuesta**: hoy el usuario espera la respuesta completa (`fetch` bloqueante); NexusAgent/NVIDIA NIM soportan streaming — se podría pasar a SSE o chunked response para mejorar la UX en respuestas largas.
2. **Manejo de error de parseo de argumentos**: en `ai-chat.service.ts:68` un `JSON.parse` fallido de argumentos del LLM se traga en un `catch {}` silencioso (`toolArgs = {}`) en vez de devolver el error al modelo para que se autocorrija.
3. **Rate limiting específico del chat**: el rate-limit global es 200 req/min por IP; llamadas a un LLM externo son mucho más costosas que un CRUD — podría convenir un límite propio por usuario para `/ai-chat/message`.
4. **Auditoría de tool calls**: `AuditLog` registra mutaciones, pero las tools del agente (aunque hoy son solo lectura) no dejan rastro de qué consultó cada usuario vía IA — relevante si en el futuro se agregan tools que escriben datos.
5. **Tools de escritura**: todo el catálogo actual es de solo lectura. Si se quiere que el agente pueda, por ejemplo, mover un deal de etapa o crear una interacción, hace falta definir confirmación explícita del usuario antes de ejecutar (el LLM no debería mutar datos sin un "sí" humano).
6. **Tests**: no hay tests automatizados para `runAgenticLoop`, `crm-executor` ni el mapeo de permisos por rol — es lógica de seguridad (quién puede ver qué) y se beneficiaría de cobertura.
7. **Próximo agente a activar**: de la lista `locked/beta` en `AiAgentsPage`, ¿cuál sigue? `Redactor de Anuncios` ya está en `beta` visualmente — es candidato natural para ser el segundo agente real.

---

¿Por cuál de estos puntos empezamos?
