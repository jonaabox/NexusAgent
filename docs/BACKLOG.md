# Backlog de NexusAgent

El camino desde el estado actual hasta un producto que un tenant pueda contratar
y usar solo. Cada ítem tiene un responsable dentro del squad y un criterio de
terminado verificable.

Usalo de dos formas: como orden de trabajo tuyo, y como fuente de los
requerimientos que le pasás al flujo (`data.titulo` + `data.descripcion`).

---

## Fase 0 — Destrabar lo que ya está construido

Trabajo chico sobre cosas que ya existen pero no se pueden usar. Es la fase con
mejor relación entre esfuerzo y valor: sin esto, el producto no se puede demostrar.

**Orden de trabajo real: 0.3 → 0.4 → 0.1 → 0.2** (no el orden numérico). 0.3 es
el único ítem con migración de filas existentes, y 0.1 fabrica más filas en
claro para migrar mientras espera — cuanto más tarda, más crece el costo. 0.1
y 0.2 son UI aditiva sin migración, así que pueden esperar; entre ellos sí hay
dependencia (0.2 sin 0.1 deja skills subidos que nadie puede enganchar a un
agente). 0.3 y 0.4 tocan `execution.worker.ts` — conviene encadenarlos en la
misma sesión de trabajo sobre el worker. Ver `docs/adr/0001`, `docs/adr/0002`
y `docs/adr/0003`. 0.5 es independiente y de baja prioridad: no bloquea nada,
se puede intercalar en cualquier momento.

| # | Ítem | Rol | Listo cuando |
|---|---|---|---|
| 0.1 ✅ | **Hecho.** Selector múltiple de skills en el formulario de agente (D1). Checkboxes nativos con 6 estados (cargando, error con reintento, vacío, con/sin selección, búsqueda si hay >8 skills), poda automática de la selección si un skill se borra desde el panel de al lado, validación de `skillIds` contra la DB por tenant en `POST`/`PATCH /agents` (400 si algún id no existe o no es del tenant), badge `hasApiKey` en `AgentCard` | UI/UX → Dev → QA | Un agente creado desde el panel llega al worker con sus skills cargadas en el prompt — verificado end-to-end con un skill de contenido reconocible llegando al system prompt real |
| 0.2 ✅ | **Hecho.** Subida de archivos `.md` para skills, con arrastre (D7). Aditivo al textarea existente; zona de arrastre con checkbox de estados (reposo/drag-over/leyendo/éxito/error), confirmación antes de pisar contenido ya tipeado, límite de 512 KB, guardia global contra navegar el browser al soltar fuera de la zona | UI/UX → Dev → QA | Se sube un `.md`, el nombre se completa solo (si estaba vacío) y el contenido queda byte a byte igual al archivo — verificado con saltos de línea finales y CRLF |
| 0.3 ✅ | **Hecho.** Módulo de secretos de agente (D5). Contrato cerrado en `docs/adr/0003-el-secreto-del-modelo-en-columna-propia.md`: columna propia `AgentTemplate.apiKeyEncrypted` (no adentro de `modelConfig`); backfill idempotente aparte de `db push`; PATCH tri-estado (ausente conserva, `null` borra, `''` es 400); las respuestas de `/agents` nunca incluyen la clave, solo `hasApiKey`; conectores devuelven únicamente los campos no secretos declarados en `secret-fields.ts` (default-deny) más `secretsSet`; el `catch {}` de `connectors.routes.ts` se reemplaza por degradación por fila (`configReadable: false`) en GET y 409 en PATCH; el worker hace un pre-vuelo que resuelve y descifra todos los agentes de la secuencia antes de pasar a `running`, y si falla marca el run `failed` con causa legible sin gastar cuota del proveedor. Dos sesiones: **A** el secreto del modelo (schema, backfill, `secrets.ts`, worker, agents.routes, chat.routes), **B** conectores (`secret-fields.ts`, connectors.routes, ConnectorsPage). El fallback de `/external/chat` a `env.NVIDIA_API_KEY` cuando el agente no tiene clave propia **se mantiene sin tocar** — se revisita en 3.6/5.3, no es parte de 0.3 | Arquitecto → Dev → QA | Ninguna clave de modelo ni de conector en claro en la base, en logs de Prisma ni en ninguna respuesta de API; las existentes migradas; criterios verificables listados en el informe del architect |
| 0.5 | `AgentTemplate.modelId` está duplicado dentro de `modelConfig.modelId` y pueden divergir | Arquitecto → Dev | Un solo lugar de verdad para el modelo del agente, con migración de las filas existentes |
| 0.6 | Manejo de error consistente en el resto de `AgentsPage`: `fetchAgents` no tiene `try/catch` (un 500 deja "Cargando…" para siempre), el formulario "Nuevo skill" no tiene manejo de error en crear/borrar, el mensaje de éxito/error del formulario de agente pueden convivir si un error llega dentro de los 2s del mensaje de éxito, y un `.md` de ~500KB puede fallar el `POST /skills` (límite de Fastify) sin ningún mensaje visible. Incluye deuda de accesibilidad fina del dropzone de 0.2 (foco tras cerrar la fila de confirmación, `tabIndex` del input de archivo oculto) y el caso raro de un archivo llamado literalmente `.md`. Hallazgo de QA en 0.1 y 0.2 | UI/UX → Dev | Cualquier fallo de red en `AgentsPage` deja un mensaje visible y la interfaz operable, nunca un estado de carga colgado |
| 0.4 ✅ | **Hecho.** Reintento con espera creciente ante fallo del proveedor (D6). Contrato cerrado en `docs/adr/0002-reintento-en-el-proveedor-no-en-el-job.md` (números) y `docs/adr/0004-la-fase-del-run-es-el-lease.md`: reintento dentro de `NvidiaProvider.complete()` vía `ProviderError` tipado (`kind`/`retryable`/`statusCode`), 4 intentos con backoff 2s/4s/8s ±30% jitter, `Retry-After` manda topeado a 30s, timeout de 90s por intento sin cambio, presupuesto total 240s en el worker y 110s en `/external/chat`; 400/401 fallan rápido sin reintento. Hallazgo del architect que amplía el alcance real: sin lease, BullMQ ya re-ejecutaba runs huérfanos desde el paso 0 por su detección de stall — se cierra con escrituras condicionales sobre `phase` (reclamo, avance de paso y `failRun` todos `updateMany` con `where` que exige la fase esperada). Requiere columna nueva `WorkflowRun.updatedAt`. Barrido en `stale-runs.sweeper.ts`: al arrancar y cada 2 min, `running` sin avanzar hace 10 min → `failed`; `queued` sin tomar hace 30 min → `failed`; `awaiting_approval` excluido. Dos sesiones: **A** reintento en el proveedor (`provider.ts`, tipos, `chat.routes.ts`, `execution.worker.ts`), **B** lease y barrido (`schema.prisma`, `execution.worker.ts`, `stale-runs.sweeper.ts` nuevo, `main.ts`) | Arquitecto → Dev → QA | Cortando la red o matando el proceso del worker a mitad de un run, el run termina en `failed` con causa legible, nunca colgado en `running`, y nunca se re-ejecuta duplicando artefactos ni cuota del proveedor |

## Fase 1 — Motor de ejecución a la altura del lienzo

El lienzo va a dejar dibujar cosas que el motor hoy no sabe ejecutar. Esto va
antes que el lienzo, no después.

| # | Ítem | Rol | Listo cuando |
|---|---|---|---|
| 1.1 ✅ | **Hecho.** Orden topológico en lugar del recorrido en profundidad (D2). Contrato cerrado en `docs/adr/0005-el-orden-de-ejecucion-es-topologico-sobre-lo-alcanzable.md`: Kahn sobre el subgrafo alcanzable desde `orchestratorNodeId`, desempate por índice en `wf.nodes`, devuelve **ids de nodo** (no de agente) vía `getWorkflowExecutionOrder()` — reemplaza `getWorkflowExecutionSequence()`, que se borra junto con su clon duplicado en `WorkflowsPage.tsx`. Un ciclo alcanzable (incluido `A→A`) no trunca en silencio: la función devuelve `{ok:false, reason:'cycle', blockedNodeIds}` y el worker falla el run con causa legible antes de gastar cuota, antes del pre-vuelo de 0.3 y antes del lease de 0.4 | Arquitecto → Dev → QA | Un flujo A→B, A→C, B→D, C→D ejecuta cada nodo después de todos sus predecesores; un flujo con ciclo alcanzable falla rápido con causa legible en vez de ejecutar truncado |
| 1.2 ✅ | **Hecho.** Acumulación de salidas por predecesor: cada nodo recibe lo de todos los que le apuntan (D3). Contrato cerrado en `docs/adr/0006-las-salidas-se-acumulan-por-predecesor-directo.md`: `AgentArtifact.nodeId` nuevo (nullable, sin backfill) para persistir qué nodo produjo cada artefacto; los predecesores directos salen de `getWorkflowExecutionOrder` (nuevo campo `predecessorsByNodeId`, aditivo sobre 1.1); un único mensaje `user` con un bloque encabezado por predecesor, en el orden en que corrieron; se elimina `previousOutput` del system prompt (hoy duplicaba el texto del paso anterior escapado en JSON). Acumulación 100% en memoria durante el run — nunca lee artefactos persistidos, no hay reanudación de runs (ADR 0004) | Arquitecto → Dev → QA | D recibe las salidas de B y C, identificadas por agente de origen; un flujo lineal simple se comporta igual que hoy salvo la duplicación de `previousOutput`, que desaparece |
| 1.3 ✅ | **Hecho.** Detección de ciclos al guardar el flujo. Contrato cerrado en `docs/adr/0007-guardar-un-flujo-bloquea-solo-por-ciclo.md`: reutiliza `getWorkflowExecutionOrder` de 1.1 (acotada a `WorkflowGraph = Pick<nodes,edges,orchestratorNodeId>`, sin reimplementar la detección), en `POST` siempre y en `PATCH` solo si toca `nodes`/`edges`/`orchestratorNodeId`, fusionando con lo persistido. 400 con `{error, code:'workflow_cycle', blockedNodeIds}`. Solo el ciclo bloquea — nodos huérfanos, orquestador inexistente en `nodes`, aristas colgando de nodos borrados siguen guardándose sin chirriar, es alcance de 1.5. Incluye el `try/catch` que le falta a `save()` en `WorkflowsPage.tsx` (sin eso, el 400 nuevo deja el botón colgado en "Guardando…") | Arquitecto → Dev → QA | Guardar A→B→A devuelve 400 con el ciclo señalado; un flujo sin ciclo (incluida la confluencia de 1.1/1.2) se guarda igual que siempre |
| 1.4 ✅ | **Hecho.** Ejecución de nodos conector (D4). Contrato cerrado en `docs/adr/0008-los-conectores-se-ejecutan-en-linea-sin-reintento.md`: el loop del worker pasa a iterar todo el orden topológico (agentes y conectores intercalados), con pre-vuelo de conectores igual que el de agentes (0.3) antes del lease; set ejecutable esta sesión: telegram/slack/webhook; sin reintento salvo Telegram por `parse_mode` (un 400 garantiza que nada se entregó); cap de 20s por llamada; HITL pasa a ser terminal (`awaiting_approval` solo si queda artefacto sin aprobar, `complete` si no); `updatedAt` se refresca justo antes de cada envío, cerrando la restricción heredada de 0.4 por construcción. Conectores envían sin esperar aprobación humana previa (decisión confirmada por el usuario, el rediseño de eso es 1.12) | Arquitecto → Dev → QA | Un nodo Telegram al final de un flujo entrega el mensaje, y su fallo no borra los artefactos ya generados — verificado con servidor falso real, no solo lectura de código |
| 1.5 | Validación de un flujo antes de ejecutarlo: nodos huérfanos, agentes borrados, agentes sin clave. Contrato cerrado en `docs/adr/0009-la-validacion-de-un-flujo-es-una-consulta-no-un-cepo.md`: `GET /workflows/:id/validation`, recalcula de cero en cada llamada, sin persistir nada — no bloquea guardado (sigue siendo solo por ciclo, ADR 0007) ni disparo (advisoria, el pre-vuelo del worker sigue siendo la autoridad). Severidad mecánica: `error` si el run fallaría o ejecutaría algo distinto de lo dibujado, `warning` si corre igual pero algo dibujado no va a pasar. Agrupa por `(code, ref)` en vez de por nodo, y suprime issues redundantes (ciclo o flujo vacío no listan además huérfanos). Dos sesiones: **A1** backend (`agent-core/src/workflows/validation.ts` nuevo sin Prisma, `apps/api/.../workflow-validation.ts` nuevo con las 2 queries de tenant, ruta nueva, mensajes de causa compartidos con el worker), **A2** UI (`ui-ux` diseña sobre el contrato de A1). El ítem 1.15 (plantillas de conector) queda aparte, mismo catálogo pero analizador propio | Arquitecto → UI/UX → Dev | El panel muestra los problemas antes del disparo, no un error a mitad del run |
| 1.6 | Clave de idempotencia en `POST /external/trigger` | Arquitecto → Dev | Dos disparos externos idénticos (mismo `Idempotency-Key`) no crean dos runs — hoy no hay protección contra el doble disparo del mismo flujo |
| 1.7 | `failRun` no notifica el webhook del caller externo — `execution.worker.ts` llama a `notifyWebhook` cuando un run pasa a `awaiting_approval` pero no cuando pasa a `failed`, aunque `sendWebhookCallback` ya soporta esa fase. Hallazgo de QA en 0.4 | Arquitecto → Dev | Un flujo disparado por `POST /external/trigger` con `webhookUrl` que termina `failed` notifica igual que uno que termina bien, con la causa legible incluida |
| 1.8 | `sendWebhookCallback` no chequea `res.ok` ni tiene timeout — un webhook que responde 500, o un endpoint caído, se descarta en silencio (o cuelga) sin dejar rastro en el run. Distinto de 1.7 (que es "no se intenta notificar"): acá se intenta y falla sin que nadie se entere. Hallazgo de QA en 0.4 | Arquitecto → Dev | Una entrega de webhook fallida queda registrada en el run (no silenciosa) y no puede colgar la ejecución |
| 1.9 | Presupuesto de contexto por paso: un flujo con varias confluencias (habilitadas por 1.1/1.2) puede armar un prompt más grande que la ventana del modelo. Hoy eso llega como un 400 de NVIDIA NIM clasificado `bad_request` no reintentable, con una causa engañosa ("revisá modelId y maxTokens") que no menciona el desborde real. Hallazgo del architect en 1.2 | Arquitecto → Dev | Un prompt que excede el presupuesto de contexto falla con causa legible que nombra el desborde, o se trunca con marca explícita — decidido, no accidental |
| 1.10 | `/hitl/pending` devuelve `artifacts: r.artifacts` como spread crudo de Prisma en vez de un mapeo explícito campo por campo (a diferencia de `runs.routes.ts`). Hoy es inofensivo porque `AgentArtifact` no tiene ninguna columna sensible, pero es el mismo patrón de riesgo que causó la fuga de secretos de 0.3 — cualquier columna nueva se filtra sola. Hallazgo de QA en 1.2 | Dev | `/hitl/pending` mapea artefactos campo por campo, igual que `runs.routes.ts` |
| 1.11 | `DELETE /workflows/:id` devuelve 500 crudo (no hay `onDelete: Cascade` en la relación con `WorkflowRun`) cuando el flujo tiene runs asociados. Hallazgo de QA en 1.2, preexistente | Dev | Borrar un flujo con runs devuelve 409 con mensaje claro, no un 500 |
| 1.12 | Compuerta de aprobación **previa** al envío. ADR 0008 deja la aprobación humana como paso terminal del run: un nodo conector dispara en línea, así que el mensaje sale antes de que nadie lo apruebe — el encabezado de `hitl.routes.ts` ("approve before they're sent via connectors") describe algo que el motor no hace. Hallazgo del architect en 1.4 | Arquitecto → UI/UX → Dev | Un flujo puede exigir aprobación humana antes de que un conector envíe, dibujándolo en el lienzo, sin reanudar runs (ADR 0004) |
| 1.13 | Tipos de conector no ejecutables: `fireWhatsApp` lee `phoneNumberId`/`to` pero `secret-fields.ts` sólo declara `apiUrl`/`accessToken`/`recipientPhone`, así que un conector de WhatsApp creado desde el panel llama a `.../v19.0/undefined/messages`; `gmail` devuelve error fijo y `notion`/`google_sheets` ni siquiera están en el `switch` de `fireConnector`. ADR 0008 los deja fuera del set ejecutable con causa legible en el pre-vuelo. Hallazgo del architect en 1.4 (ya señalado en 0.3 Sesión B) | Arquitecto → Dev → QA | Cada tipo declarado en `secret-fields.ts` o se ejecuta con el mismo contrato de claves que declara, o no se puede elegir en el panel |
| 1.14 | No existe `POST /connectors/:id/test`: `ConnectorInstance.lastTest` está en el schema y nunca se escribe, y hasta 1.4 `fireConnector` no tenía ningún llamador. Probar una credencial de Telegram exige disparar un flujo entero y gastar cuota del modelo. Hallazgo del architect en 1.4 | UI/UX → Dev | Se prueban las credenciales de un conector desde el panel, sin ejecutar un flujo, y el resultado queda en `lastTest` |
| 1.15 | Validación de plantillas de conector al guardar (extiende 1.5): un `{{variable}}` mal escrito rinde cadena vacía en silencio, y un conector cuyos predecesores directos son todos conectores tiene `{{artifact.content}}` vacío **siempre** (ADR 0006: predecesores directos, no transitivos) — las dos cosas se detectan estáticamente. Además `NodeSchema` de `workflows.routes.ts` descarta `connectorType` (Zod hace strip de claves no declaradas), así que ese campo de `WorkflowNode` nunca se persiste y nadie puede confiar en él. Hallazgo del architect en 1.4 | Arquitecto → Dev | El panel avisa antes del disparo que un conector nunca va a tener contenido que enviar, o que su plantilla usa una variable inexistente |

## Fase 2 — El lienzo

La propuesta de valor del producto. `WorkflowNode` ya tiene `x`/`y` y
`WorkflowEdge` ya tiene origen y destino: el modelo de datos no cambia.

| # | Ítem | Rol | Listo cuando |
|---|---|---|---|
| 2.1 | Lienzo con nodos arrastrables que persisten su posición | UI/UX → Dev | Se mueve un nodo, se recarga la página y quedó donde estaba |
| 2.2 | Conexión por flechas entre nodos, y borrado de una flecha | UI/UX → Dev | Se conectan dos agentes con el mouse y el flujo ejecuta en ese orden |
| 2.3 | Nodos agente y nodos conector visualmente distintos, con el orquestador marcado | UI/UX → Dev | Se distinguen sin leer el texto y sin depender solo del color |
| 2.4 | Alternativa por teclado para agregar y conectar nodos | UI/UX → Dev → QA | El flujo completo se arma sin usar el mouse |
| 2.5 | Estado de ejecución sobre el lienzo en vivo | UI/UX → Dev | Durante un run se ve qué nodo corre, cuál terminó y cuál falló |

## Fase 3 — Autoservicio del tenant

Sin esto no hay negocio: hoy dar de alta un cliente es correr un script a mano.

| # | Ítem | Rol | Listo cuando |
|---|---|---|---|
| 3.1 | Registro y alta de tenant: `tenantId`, usuario `owner`, primera API key (A3) | Arquitecto → UI/UX → Dev → QA | Alguien se registra desde cero y llega a su panel sin intervención manual |
| 3.2 | Enrutamiento real en el frontend, reemplazando `useState<Page>` | Arquitecto → Dev | Las secciones tienen URL propia, el botón atrás funciona y una URL se puede compartir |
| 3.3 | Separación entre panel de plataforma y panel de tenant (A4) | Arquitecto → UI/UX → Dev | Un `owner` de tenant no ve ni puede alcanzar nada de la plataforma |
| 3.4 | Primer uso guiado: del tenant vacío al primer flujo ejecutado | UI/UX → Dev | Un usuario nuevo ejecuta su primer flujo sin leer documentación |
| 3.5 | Gestión de API keys desde el panel: crear, nombrar, revocar, ver último uso | UI/UX → Dev → QA | La clave en crudo se muestra una sola vez y nunca vuelve a ser recuperable |
| 3.6 | Límites por plan (`free`, `pro`, `enterprise`) sobre runs, agentes y flujos | Arquitecto → Dev → QA | Al llegar al límite se rechaza con mensaje claro, sin romper los runs en curso |
| 3.7 | Autorización por rol dentro del tenant: `/agents` y `/connectors` hoy solo chequean `auth(app)` (token válido), sin mirar el rol. Un `member` puede reemplazar o borrar la clave de un agente o las credenciales de un conector, no solo un `owner`. Hallazgo de QA en 0.3, dos veces (Sesión A y B) | Arquitecto → Dev → QA | Un `member` sin permiso de escritura sobre secretos recibe 403, documentado qué rol puede qué |

## Fase 4 — Muchos verticales, un solo núcleo

El requerimiento de fondo: que InmueblePro sea un cliente, no el molde.

| # | Ítem | Rol | Listo cuando |
|---|---|---|---|
| 4.1 | Contrato de contexto agnóstico y su validación por tenant (A5) | Arquitecto → Dev | Un vertical nuevo se integra sin tocar `packages/agent-core` ni el worker |
| 4.2 | Campo `type` en `AgentSkill` (`base`, `rol`, `proyecto`) y filtrado en el panel | Arquitecto → UI/UX → Dev | Un skill de rol se reutiliza entre tenants sin arrastrar contexto ajeno |
| 4.3 | Plantillas de flujo por vertical, clonables a un tenant nuevo | Arquitecto → UI/UX → Dev | Un tenant arranca con flujos que funcionan, no con un lienzo vacío |
| 4.4 | Segundo vertical de verdad, distinto de inmobiliaria, como prueba del punto 4.1 | Arquitecto → Dev → QA | Queda integrado sin un solo cambio en el núcleo |

## Fase 5 — Listo para producción

| # | Ítem | Rol | Listo cuando |
|---|---|---|---|
| 5.1 | Tests de aislamiento entre tenants sobre todas las rutas (D8) | QA → Dev | Cada ruta tiene su caso "tenant A pide recurso de tenant B" y devuelve 404 |
| 5.2 | Tests del motor de ejecución: orden, ramas, ciclos, fallos | QA → Dev | Las Fases 1 y 2 no se pueden romper sin que falle un test |
| 5.3 | Límite de peticiones propio para las rutas que llaman al modelo | Arquitecto → Dev | Un tenant no puede agotar la cuota del proveedor para todos los demás |
| 5.4 | El barrido de runs colgados (0.4) da un diagnóstico falso ("verificá que la API esté corriendo y Redis accesible") cuando la causa real es backlog de cola: con `concurrency: 5` y hasta ~182s por paso en el peor caso del reintento, una ráfaga de disparos dejaría corriendo el temporizador `queued` de los últimos ítems mientras siguen genuinamente en cola. Hallazgo de QA en 0.4 | Arquitecto → Dev | Un run matado por el barrido en fase `queued` distingue "nadie lo tomó" de "la cola estaba saturada" en su causa |
| 5.5 | Registro de auditoría de ejecuciones y aprobaciones | Arquitecto → Dev | Se puede responder quién disparó qué y quién aprobó qué |
| 5.8 | `pnpm build`/`tsc --noEmit` de `apps/api` falla de punta a punta desde antes de la Fase 0: falta `declare module 'fastify'` para el decorador `app.authenticate` (afecta todo módulo que usa `req.user`), dos versiones de `ioredis` conviviendo en el lockfile, y varios `as WorkflowDefinition`/`as WorkflowNode[]` sin pasar por `unknown` en `execution.worker.ts`. `tsx` no lo sufre así que nunca bloqueó el desarrollo, pero cada sesión de `dev` tiene que re-verificar que no es una regresión suya — señalado de forma independiente en las sesiones de 0.3, 0.4 y 0.1 | Dev | `pnpm build` en `apps/api` termina en 0 errores |
| 5.6 | Observabilidad de runs: duración, tasa de error por agente, costo por tenant | UI/UX → Dev | Se detecta un agente que falla seguido sin leer registros a mano |
| 5.7 | Versionado del ciphertext de secretos (`v1:iv:tag:data`) para poder rotar `FIELD_ENCRYPTION_KEY` sin recargar todas las claves a mano | Arquitecto → Dev | Rotar la clave de cifrado no exige que cada tenant vuelva a cargar sus API keys y credenciales de conector |

---

## Cómo elegir qué sigue

Fases 0 y 1 son secuenciales y no negociables, **ambas antes de tocar la Fase 2**:
la 0 destraba lo construido y la 1 corrige el motor para que soporte lo que el
lienzo va a dejar dibujar (ramas, confluencias, ciclos) — construir la UI antes
invita a dibujar justo lo que el motor todavía ejecuta mal. De la 2 en adelante
hay margen. Con 0 y 1 completas, si el objetivo próximo es **mostrar el producto**,
seguí con la Fase 2. Si es **conseguir el primer cliente pago**, saltá a la 3.
