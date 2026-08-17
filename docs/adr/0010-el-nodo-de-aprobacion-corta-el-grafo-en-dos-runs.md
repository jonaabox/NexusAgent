# ADR 0010 — El nodo de aprobación corta el grafo en dos runs

Fecha: 2026-08-16 · Estado: propuesta

## Decisión

Un `WorkflowNode` con `nodeType: 'approval'` es una **barrera sobre el orden topológico**, no una
pausa reanudable. Al alcanzarlo, el worker termina el run en una fase nueva y terminal —
`awaiting_gate`— con `haltedAtNodeId` = id del nodo: ningún ejecutor vuelve a tocar ese run.
`POST /hitl/gates/:runId/approve` mueve el padre `awaiting_gate → complete` con un `updateMany`
condicional (el mismo lease de ADR 0004) y, **sólo si gana esa transición**, crea un run **hijo**
—mismo `tenantId`, mismo flujo, mismo `context`, `idempotencyKey` nulo, `parentRunId`,
`startFromNodeId` y `ancestorRunIds` poblados— que recorre el **mismo** `order` de
`getWorkflowExecutionOrder` desde el índice siguiente al del nodo aprobado, conservando la
numeración global de `step`. Rechazar termina el padre en `failed` y no crea ningún hijo. Ningún
run se reanuda jamás: un "flujo lógico" pasa a poder abarcar más de un `WorkflowRun`, encadenados
por `parentRunId`.

El hijo arranca sembrando `outputsByNodeId` con **una sola consulta**: los `AgentArtifact` con
`nodeId` no nulo de todos los runs de `ancestorRunIds`, acotada por `run: { tenantId }`. La
acumulación durante el run sigue siendo 100 % en memoria (ADR 0006); esto es una siembra única al
arrancar, el mismo patrón que ya usa el chat de prueba —cada turno es un run nuevo alimentado con
lo anterior como entrada— con una diferencia que importa: ahí el historial lo manda el cliente en
`context.data`, acá lo reconstruye el motor desde `AgentArtifact.nodeId` (1.2), que es la única
fuente que sobrevive al fin del run padre.

## Alternativa descartada

**Reanudar el mismo run** desde el último artefacto, que ADR 0004 dejó abierto como posible. Se
descarta porque exige un segundo lease sobre una fila ya terminal y un punto de reentrada sin
dueño, y porque el corte en dos runs conserva intacto el invariante que hace barato todo el motor:
la fase es el lease y un re-disparo es un run nuevo.

**Cortar por cierre de dependencias** (el padre corre todo lo que no depende de la compuerta; el
hijo, sólo su descendencia). Se descarta por dos motivos, no por gusto: con dos compuertas en ramas
paralelas habría dos hijos del mismo padre y una confluencia aguas abajo se ejecutaría **dos
veces** —salidas duplicadas y conectores disparados dos veces—; y la siembra dejaría de ser
demostrablemente completa. Con barrera, la propiedad topológica alcanza como prueba: todo nodo de
índice menor al de la compuerta ya corrió, así que **todo** predecesor de **todo** nodo del tramo
del hijo está o en los artefactos de los ancestros o en la memoria del propio hijo. El precio es
que una rama paralela que no necesitaba aprobación también espera; una compuerta pausa el flujo,
no su rama.

**Copiar las salidas de los predecesores al `context` del hijo** al aprobar, en vez de leer
artefactos. Se descarta porque duplicaría contenido potencialmente enorme dentro de una columna
`Json` que se ecoa en `/hitl/pending`, en `/runs` y en el webhook, y crearía una segunda fuente de
verdad para algo que `AgentArtifact` ya persiste con su nodo de origen.

**Reusar `awaiting_approval`** como pausa intermedia. Se descarta porque ya significa otra cosa
desde ADR 0008 —terminal, con todo el trabajo hecho y sólo artefactos sin firmar— y porque el
barrido la ignora a propósito: una compuerta viviendo en esa fase sería invisible para siempre.

**Un índice único sobre `parentRunId`** como segunda barrera contra la doble aprobación. Se
descarta porque la transición condicional de fase ya la hace imposible, y porque el único caso que
va a pedir un segundo hijo del mismo padre —reintentar un tramo que murió por un 429 de NVIDIA NIM
sin volver a pedirle la firma al humano— tendría que empezar por deshacer ese índice.

## Por qué hacía falta

ADR 0008 dejó la aprobación humana **después** del envío de los conectores: hoy no existe compuerta
previa, y el propio ADR anotó que crearla "es un nodo nuevo, no un parche a este loop". Sin ella,
la única forma de que un humano revise antes de que un mensaje salga a un cliente final es no
dibujar el conector. La compuerta es además opcional por grafo: el que no la dibuja no paga nada:
ni fase nueva, ni run hijo, ni consulta extra.

## Consecuencia

`phase` es una columna `String`, no un enum de Postgres: sumar `awaiting_gate` no migra ninguna
fila. Las seis columnas nuevas de `WorkflowRun` son nullables o `default([])`: los runs existentes
quedan como runs raíz sin backfill, exactamente como quedó `AgentArtifact.nodeId` en 1.2.

`awaiting_gate` **sí** entra al barrido de runs colgados, con un umbral de 7 días y causa propia, a
diferencia de `awaiting_approval`, que sigue afuera. La asimetría no es de gusto: un run en
`awaiting_approval` ya ejecutó todo lo dibujado y sólo le falta una firma; uno en `awaiting_gate`
tiene trabajo aguas abajo que nadie va a ejecutar nunca si nadie decide. Un flujo lógico
abandonado termina, tarde pero con causa legible, en `failed` (invariante 6).

Aprobar la compuerta aprueba también los `AgentArtifact` sin firmar del padre: la firma es sobre el
tramo, no sobre cada artefacto, y así el padre nunca queda con artefactos pendientes que
`/hitl/pending` no muestra. El rechazo es definitivo: el padre queda `failed`, no hay hijo, y
volver a intentar es un run raíz nuevo. Si el **hijo** falla —429 del proveedor, conector caído—
la aprobación ya se consumió: el padre está `complete` y no hay a qué volver a aprobar; hoy la
única salida es re-disparar el flujo entero desde el principio. Es la consecuencia más cara de esta
decisión y el mejor candidato a ítem siguiente.

`WorkflowDefinition` sigue siendo mutable y sin versionar: si alguien edita el flujo entre el corte
y la aprobación, el hijo recorre el `order` **nuevo**. Si el nodo aprobado ya no existe o dejó de
ser alcanzable, el hijo falla en el pre-vuelo con causa legible en vez de ejecutar cualquier cosa.
La ruta de aprobación no chequea eso antes de crear el hijo, por la misma razón que ADR 0009 no
gatea el disparo: el chequeo no cierra ninguna carrera y el pre-vuelo del worker sigue siendo la
autoridad.

El pre-vuelo del hijo resuelve agentes y conectores **sólo del tramo que le toca**: un agente
borrado después de correr en el padre no hace fallar al hijo. Una compuerta en un run de
`test-chat` no corta nada —se saltea con una línea de log, igual que un conector— porque el chat
del panel se quedaría esperando una respuesta que ningún humano va a aprobar desde ahí. Y una
compuerta sin sucesores es legal pero inútil: la validación de 1.5 la reporta como `warning`,
porque la aprobación terminal de ADR 0008 ya cubre ese caso.
