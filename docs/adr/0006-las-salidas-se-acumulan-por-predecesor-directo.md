# ADR 0006 — Las salidas se acumulan por predecesor directo y el artefacto guarda su nodo de origen

Fecha: 2026-08-14 · Estado: aceptada

## Decisión

Cada nodo recibe las salidas de sus **predecesores directos** dentro del subgrafo alcanzable
—los mismos pares origen→destino que ya usa `getWorkflowExecutionOrder` para contar grados de
entrada, expuestos ahora como `predecessorsByNodeId` en la variante `ok:true` del resultado— en
un único mensaje `user` con un bloque encabezado por predecesor, en el orden en que corrieron.
El origen de cada bloque se identifica por nodo, no por agente: `AgentArtifact` suma una columna
`nodeId String?` para que la trazabilidad nodo→artefacto sobreviva al fin del run.

## Alternativa descartada

Identificar el origen sólo en memoria durante el run, sin columna nueva, y derivarlo después
recalculando el orden topológico sobre la definición actual e indexando por `step`. Se descarta
porque `WorkflowDefinition` es mutable y no está versionada: editar el flujo cambia en silencio
a qué nodo apunta cada `step` de un run viejo, y dos nodos que usan el mismo agente producen
artefactos con `agentName`/`agentRole` idénticos. Una procedencia equivocada en silencio es peor
que un `NULL` explícito. También se descarta pasar cada salida como un mensaje `user` separado:
la API compatible con OpenAI lee mensajes consecutivos como turnos de diálogo y el orden entre
ellos no nombra al productor, mientras que un encabezado por bloque sí.

## Por qué hacía falta

El worker encadena con una sola variable `previousContent` (D3): con la confluencia que 1.1 ya
ordena bien (A→B, A→C, B→D, C→D), D recibía únicamente la salida de C —el paso anterior en la
lista plana— y perdía la de B, su otro predecesor real. El grafo ya distinguía las dos entradas;
el motor no.

## Consecuencia

El contenido del paso anterior deja de duplicarse dentro del JSON de `## Contexto de la tarea`
del system prompt (`previousOutput` se elimina): el mensaje `user` es el único canal de las
salidas aguas arriba, sin escapado JSON y sin pagar dos veces los mismos tokens. Un predecesor
que no produce texto —hoy un nodo `connector`, que el worker todavía no ejecuta— entra al mapa
con `content: null` y se omite del prompt; el tipo obliga a contemplar el hueco, así que 1.4
decide qué renderizar sin rediseñar el contrato. Las filas de `AgentArtifact` anteriores quedan
con `nodeId` nulo y sin backfill posible: no existe forma honesta de reconstruir qué nodo las
produjo. La acumulación es de memoria y nunca lee artefactos persistidos: no hay reanudación de
runs (ADR 0004), un re-disparo es un run nuevo.
