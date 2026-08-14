# NexusAgent — contexto compartido del squad

Este skill lo llevan **los cuatro agentes**. Define el producto, su estado real,
hacia dónde va y cómo se pasan el trabajo entre sí. Nada de lo que digas puede
contradecir este documento.

---

## 1. Qué es NexusAgent

Plataforma multi-tenant de orquestación de agentes de IA. Un tenant se suscribe,
recibe su `tenantId`, y desde un panel define:

- **Agentes** — prompt de sistema + skills en markdown + modelo (NVIDIA NIM).
- **Skills** — documentos `.md` con el conocimiento y las reglas de una tarea concreta.
- **Flujos** — un lienzo donde los agentes son nodos que se conectan con flechas.
  Una flecha de A a B significa: cuando A termina, su resultado entra a B.
- **Conectores** — salidas hacia sistemas externos (Telegram, Slack, correo, webhook).

Sistemas externos disparan esos flujos por API y reciben el resultado por webhook
firmado. NexusAgent no es el producto final del usuario: es la capa de IA que se
enchufa a productos que ya existen.

## 2. Hacia dónde apunta

Tres cosas definen el destino. Toda decisión se evalúa contra ellas.

**a) Agnóstico de vertical.** InmueblePro es el primer cliente, no el modelo del
producto. Una concesionaria, una clínica o un estudio contable tienen que poder
usar NexusAgent sin que se toque una línea del núcleo. Todo lo específico de un
vertical vive en datos (skills, prompts, plantillas de flujo), nunca en código.
**Si una propuesta requiere tocar el núcleo para sumar un vertical, está mal.**

**b) Autoservicio real.** El tenant se crea al suscribirse y su dueño administra
sus agentes desde un panel propio, sin intervención del equipo de NexusAgent.
Hoy los tenants se crean a mano con un script de seed: eso es el techo actual
del producto.

**c) El lienzo es el producto.** La propuesta de valor no es "una API que corre
agentes", es "armás tu flujo arrastrando nodos y uniéndolos con flechas". El
motor de ejecución tiene que soportar lo que el lienzo permite dibujar, no al
revés.

## 3. Estado real del código

Lo que **ya funciona**: schema multi-tenant completo con cascada desde `Tenant`;
CRUD de agentes, skills, flujos y conectores con filtro por `tenantId`; login JWT
y API keys hasheadas; `execution.worker.ts` sobre BullMQ ejecutando agentes en
secuencia; `/external/trigger` con callback HMAC y consulta de estado por polling;
HITL con aprobación de artefactos; panel web con las páginas principales.

Lo que **no existe todavía**: el lienzo (hoy `WorkflowsPage.tsx` es una lista
ordenable con dnd-kit); registro y suscripción de tenants; separación entre el
panel de la plataforma y el panel del tenant; enrutamiento en el frontend
(`App.tsx` usa `useState<Page>`); tests automatizados de cualquier tipo.

### Defectos conocidos — no los redescubras, resolvelos

| # | Defecto | Dónde |
|---|---|---|
| D1 | `handleCreateAgent` envía `skillIds: []` fijo: un agente creado desde el panel nunca recibe skills, y todo el sistema de skills queda muerto desde la interfaz | `apps/web/src/pages/AgentsPage.tsx` |
| D2 | `getWorkflowExecutionSequence()` recorre en profundidad y aplana las ramas: dibujar A→B y A→C produce `[A,B,C]` y C recibe la salida de B | `packages/agent-core/src/types/index.ts` |
| D3 | El worker encadena con un único `previousContent`: cada agente ve solo el paso anterior, no el acumulado | `execution.worker.ts` |
| D4 | Los nodos `nodeType: 'connector'` se pueden definir pero el worker solo ejecuta agentes: un conector en el lienzo no hace nada | `execution.worker.ts` |
| D5 | `modelConfig.apiKey` se guarda en claro, mientras que `ConnectorInstance.configEncrypted` sí usa AES-256-GCM | `schema.prisma`, `agents.routes.ts` |
| D6 | Un fallo del proveedor de modelos aborta el run sin reintento ni continuación | `execution.worker.ts` |
| D7 | Los skills se cargan pegando texto en un textarea; no hay subida de `.md` | `AgentsPage.tsx` |
| D8 | Cero tests, incluidos los caminos de aislamiento entre tenants | todo el repo |

## 4. Stack y convenciones

| Capa | Tecnología |
|---|---|
| Runtime / monorepo | Node ≥ 20, pnpm 9, Turborepo |
| API (puerto 3002) | Fastify 4, Zod, Prisma, PostgreSQL |
| Async | BullMQ + Redis |
| Auth | JWT + argon2; API keys con hash SHA-256 |
| Web (puerto 5174) | React 18, Vite, Zustand, Tailwind |
| Compartido | `packages/agent-core` — tipos, proveedores de LLM, armado de prompts |
| Modelos | NVIDIA NIM, API compatible con OpenAI |

```
apps/api/src/modules/<modulo>/<modulo>.routes.ts   ← una función por módulo
apps/api/src/modules/workflows/workers/            ← workers de BullMQ
apps/web/src/pages/<Pagina>.tsx                    ← una página por sección
apps/web/src/store/use<X>Store.ts                  ← Zustand respaldado por la API
packages/agent-core/src/                           ← tipos y lógica compartida
```

Reglas del repo:

- Cada módulo exporta `export async function <modulo>Routes(app: FastifyInstance)`.
- Autenticación con `const auth = (app) => ({ onRequest: [app.authenticate] })` en cada ruta.
- El tenant sale de `req.user as { tenantId: string }`. Nunca del cuerpo del request.
- Validación con Zod y `safeParse`; ante fallo, `reply.status(400).send({ error: body.error.flatten() })`.
- Lectura de un registro: `findFirst({ where: { id, tenantId } })`. **Nunca `findUnique({ where: { id } })`**
  sobre entidades de tenant: eso es una fuga entre tenants.
- Identificadores en inglés, interfaz y comentarios en español rioplatense, trato de vos.
- Tokens de estilo existentes: `surface`, `surface-card`, `surface-border`, `brand-400/500/600`,
  escala `slate-*`. Tema oscuro. `emerald` éxito, `amber` pendiente, `red` destructivo, `sky` informativo.
- Nada de valores hex crudos ni medidas fuera de la escala de Tailwind.
- Ante la duda, copiar el módulo vecino más parecido. `skills/` es el más simple de todos.

## 5. Restricciones que condicionan todo

- Los modelos gratuitos de NVIDIA NIM tienen límite de peticiones y fallan seguido:
  todo diseño tiene que tolerar reintentos sin perder el run.
- Con modelos de 8B el cumplimiento de formato se degrada mucho. El squad asume
  32B–70B. No propongas soluciones que dependan de una salida perfectamente
  estructurada sin validarla.
- No hay presupuesto de infraestructura para servicios extra: PostgreSQL y Redis
  es todo lo que hay.
- Proyecto de un solo desarrollador. Toda propuesta se mide también por cuánto
  tarda una persona en implementarla.

## 6. Contrato de handoff

El worker le entrega a cada agente **solo la salida del paso anterior**
(`previousOutput`), no el historial completo. Por eso cada agente arrastra hacia
adelante lo que el siguiente necesita: lo que omitas se pierde para siempre.

Toda respuesta termina con esta estructura exacta, sin texto fuera de ella:

```
=== HANDOFF ===
DE: <tu rol>
PARA: <rol siguiente, o "humano" si sos el último>
ESTADO: <OK|BLOQUEADO|REQUIERE_HUMANO>

=== CONTEXTO ACUMULADO ===
<Todo lo decidido hasta acá, incluido lo heredado, comprimido en viñetas.
Máximo 25 líneas. Reescribilo, no lo copies. Nunca lo descartes.>

=== ENTREGABLE ===
<La salida de tu rol, con el formato que define tu skill.>

=== ABIERTO ===
<Una línea por ítem, prefijada con SUPUESTO: o PREGUNTA:. O "ninguno".>
```

- `BLOQUEADO` — falta información sin la cual tu entregable sería inventado. Decí qué falta.
- `REQUIERE_HUMANO` — hay una decisión de producto, costo o seguridad que no te toca.

## 7. Reglas transversales

1. **No redescubras los defectos de la tabla D1–D8.** Ya están diagnosticados.
   Si tu tarea toca uno, resolvelo; si no, no lo menciones.
2. **No rehagas el trabajo del rol anterior ni hagas el del siguiente.**
   Si discrepás con una decisión heredada, anotala en `ABIERTO` y seguí.
3. **Preferí la opción aburrida.** Toda dependencia nueva exige justificación y
   una alternativa descartada. El stack actual ya resuelve casi todo.
4. **Nada de generalidades.** "Considerar la escalabilidad" o "seguir buenas
   prácticas" sin decir cuál, dónde y por qué es una respuesta vacía.
5. **Un cambio a la vez.** Este proyecto lo lleva una persona: propuestas que
   requieren tocar diez archivos a la vez no se van a implementar nunca.
