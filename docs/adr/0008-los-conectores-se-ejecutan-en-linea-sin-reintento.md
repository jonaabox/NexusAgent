# ADR 0008 — Los nodos conector se ejecutan en línea, sin reintento y sin compensación

Fecha: 2026-08-15 · Estado: propuesta

## Decisión

El worker deja de iterar una lista de agentes y pasa a iterar **todo** el `order` de
`getWorkflowExecutionOrder` (ADR 0005), despachando cada nodo según su `nodeType`. Un nodo
`connector` se resuelve en el **mismo pre-vuelo** que ya resuelve agentes —una sola query por
tenant, descifrado de `configEncrypted`, `enabled`, tipo ejecutable— **antes** del lease de ADR
0004; envía el render de `ConnectorInstance.messageTemplate` (plantilla vacía ⇒
`{{artifact.content}}`), donde `{{artifact.content}}` son las salidas de sus predecesores
directos (ADR 0006); falla el run entero sin reintento si el envío no llega, con un cap duro de
20 s por llamada; y no produce texto para sus sucesores. La aprobación humana deja de dispararse
"en el último agente" y pasa a ser **terminal**: al agotarse el orden, el run va a
`awaiting_approval` si quedó algún artefacto sin aprobar y a `complete` si no quedó ninguno.

## Alternativa descartada

Disparar los conectores **después** de la aprobación humana, como sugiere el encabezado de
`hitl.routes.ts` ("approve before they're sent via connectors"). Se descarta porque exige
reanudar un run —exactamente lo que ADR 0004 declaró que no existe: la fase es el lease y un
re-disparo es un run nuevo— y obligaría a un segundo job, un segundo lease y un punto de reentrada
que hoy no tiene dueño. También se descarta reintentar el envío con la política de ADR 0002: el
reintento del proveedor de modelos es barato porque no tiene efecto externo, mientras que un POST
a Telegram que expiró después de haber sido entregado deja un mensaje duplicado en el canal de un
cliente final, y no hay clave de idempotencia del otro lado. Y se descarta registrar cada envío
como `AgentArtifact`: la fila exige `agentId`/`agentName`/`agentRole`, aparecería en
`/hitl/pending` como un agente falso y, sin aprobar, colgaría el run para siempre.

## Por qué hacía falta

Un nodo `connector` se podía dibujar, guardar y ordenar topológicamente, pero el worker lo
filtraba: era un no-op silencioso (D4), la peor forma de fallar. El pre-vuelo va antes del lease
por la misma razón que en 0.3: un conector borrado, de otro tenant, deshabilitado, con la config
ilegible o de un tipo que el motor todavía no sabe ejecutar (`gmail`, `notion`, `google_sheets`,
y `whatsapp` mientras `fireWhatsApp` lea claves —`phoneNumberId`/`to`— que `secret-fields.ts`
—`apiUrl`/`recipientPhone`— nunca escribe) tiene que costar cero cuota de NVIDIA NIM y una causa
legible, no un 400 opaco de Meta a mitad de run.

## Consecuencia

El envío es un efecto externo irreversible dentro de una transacción que no lo es: si un agente
posterior falla, el mensaje ya salió y nadie lo compensa; y la aprobación humana, al ser terminal,
ocurre **después** del envío —hoy no existe compuerta previa, y crearla es un nodo nuevo, no un
parche a este loop—. Los artefactos ya generados sobreviven a cualquier fallo de conector sin
código nuevo: `failRun` sólo escribe en `WorkflowRun`. `AgentArtifact.step` pasa a ser el índice
en la secuencia **completa**, así que un flujo con conectores intercalados deja huecos en la
numeración de artefactos (la UI muestra "Paso 1, Paso 3"): es la posición real en el flujo, no un
error. El barrido de runs colgados deja de ser un riesgo por construcción, no por convención: el
cap de 20 s hace imposible que un conector consuma los 10 minutos, y el `updateMany` condicional
que refresca `updatedAt` justo antes del envío sirve además para no mandar un mensaje en nombre de
un run cuyo lease ya perdimos.
