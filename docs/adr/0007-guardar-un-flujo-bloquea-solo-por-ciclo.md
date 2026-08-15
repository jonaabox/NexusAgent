# ADR 0007 — Guardar un flujo bloquea sólo por ciclo, y con la misma función que ejecuta

Fecha: 2026-08-15 · Estado: aceptada

## Decisión

`POST /workflows` y `PATCH /workflows/:id` validan el grafo con la **misma**
`getWorkflowExecutionOrder` que usa el worker (ADR 0005) —sin reimplementar la detección de
ciclos— y responden `400 { error, code: 'workflow_cycle', blockedNodeIds }` cuando devuelve
`{ok:false}`. Un `PATCH` parcial se valida sobre la fusión del cuerpo con la fila persistida, y
sólo si toca `nodes`, `edges` u `orchestratorNodeId`. El ciclo es lo **único** que bloquea el
guardado: nodos huérfanos, orquestador que no existe en `nodes`, aristas colgando de nodos
borrados y agentes inexistentes se siguen pudiendo guardar y son alcance de 1.5.

## Alternativa descartada

Exigir que todo `PATCH` que toque el grafo mande las tres claves completas, y validar siempre
(incluido un `PATCH` que sólo cambia `name`). Se descarta porque un flujo que ya tiene un ciclo
persistido quedaría imposible de renombrar o de reparar por partes —la validación pasaría de
barrera contra grafos nuevos rotos a cepo sobre los viejos— y porque el cuerpo ya distingue
"clave ausente" de `null` (verificado: `.partial()` descarta los `.default([])`), así que la
fusión con lo persistido no necesita un contrato nuevo. También se descarta que la respuesta
resuelva nombres de agente: agrega una query por tenant para datos que el panel ya tiene en
memoria, y los ids son lo que el lienzo (2.2) va a resaltar.

## Por qué hacía falta

Hoy la única defensa contra un ciclo es de tiempo de ejecución: se guarda un flujo roto sin un
chequeo y el usuario se entera recién cuando lo dispara y el run falla. La forma del cuerpo de la
ruta es exactamente `nodes`/`edges`/`orchestratorNodeId`, los tres únicos campos que la función
lee, así que reutilizarla cuesta acotar su parámetro a ese trío (`WorkflowGraph`) en vez de
escribir un segundo detector que puede divergir del primero.

## Consecuencia

La validación al guardar y la de ejecutar comparten predicado exacto: no hay flujo que guarde y
falle por ciclo al dispararse, ni al revés, y comparten los mismos puntos ciegos (un ciclo en un
subgrafo no alcanzable pasa en los dos lados). El chequeo del worker **no** se saca: sigue siendo
la autoridad, porque el seed, las filas anteriores a este ADR y una carrera entre dos ediciones
simultáneas escriben sin pasar por la ruta. No hay cambio de schema, migración de filas ni caché:
el grafo se revalida entero en cada guardado y en cada disparo.
