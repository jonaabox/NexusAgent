# ADR 0004 — La fase del run es el lease de ejecución

Fecha: 2026-08-14 · Estado: aceptada

## Decisión

El worker reclama un run con una escritura condicional —`updateMany({ where: { id,
tenantId, phase: 'queued' }, data: { phase: 'running' } })`— y si el reclamo devuelve
`count === 0` sale sin tocar nada. El avance de paso y `failRun` son igual de
condicionales. La columna `phase` es el lease: un solo ejecutor por run, garantizado por
la base y no por la cola.

## Alternativa descartada

`maxStalledCount: 0` en las opciones del worker. Se descarta porque apaga la detección de
stall entera, incluido el caso legítimo, y deja la corrección colgando de un flag de la
librería en vez de un invariante en la base. El lease en `phase` protege además contra el
doble disparo por otras vías —dos instancias de la API, un reintento manual, el barrido
de runs colgados— sin coordinación ni lock distribuido.

## Por qué hacía falta

Con los defaults de BullMQ (`lockDuration` 30 s, `stalledInterval` 30 s,
`maxStalledCount` 1), si el proceso muere a mitad de un run el job se re-entrega y
re-ejecuta desde el paso 0, duplicando artefactos y volviendo a pagar cada llamada al
modelo ya exitosa. Es exactamente lo que el ADR 0002 rechazó a nivel de job, ocurriendo
igual por la vía implícita del stall: sin este lease, "el job sigue en `attempts: 1`" era
falso. También es lo que evita que el barrido de runs colgados marque `failed` un run que
después revive a `awaiting_approval`.

## Consecuencia

Un run huérfano queda en `running` hasta que el barrido lo cierra (≤ 12 min) en lugar de
re-ejecutarse solo: se elige el fallo visible y barato sobre la recuperación cara y
duplicada. Retomar un run desde el último artefacto es posible sobre este lease, pero es
otra decisión y hoy no hay caso que la pida.
