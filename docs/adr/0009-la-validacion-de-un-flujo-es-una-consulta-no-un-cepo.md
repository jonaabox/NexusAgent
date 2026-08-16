# ADR 0009 — La validación de un flujo es una consulta, no un cepo al guardar

Fecha: 2026-08-15 · Estado: aceptada

## Decisión

`GET /workflows/:id/validation` recalcula de cero, en cada llamada y sin persistir nada, el mismo
catálogo de fallas que hoy detecta el pre-vuelo del worker (ADR 0003/0005/0008), y devuelve
`{ canTrigger, counts, issues[] }` con un `code` estable y una `severity` por problema. La regla de
severidad es mecánica, no de gusto: **`error` ⟺ disparar hoy termina el run en `failed` o ejecuta
algo distinto de lo dibujado; `warning` ⟺ el run termina bien y corre lo dibujado, pero algo que
dibujaste no va a pasar.** Guardar el flujo sigue bloqueando **sólo** por ciclo (ADR 0007) y
disparar sigue sin compuerta previa: el pre-vuelo del worker sigue siendo la autoridad, esta ruta
es su anticipación.

## Alternativa descartada

Bloquear al guardar (o al disparar) todo lo que esta ruta reporta. Se descarta porque la mitad del
catálogo depende de estado que cambia **después** de guardar —un agente al que le borran la clave,
un conector que alguien deshabilita— así que un veredicto calculado al guardar nace vencido y una
columna `lastValidation` sería una mentira cacheada; y porque bloquear el guardado convertiría al
editor en un cepo: no se podría dejar un flujo a medio armar, que es el estado normal mientras se
arma. Se descarta también gatear `POST /external/trigger` con 422: no cierra la carrera (el agente
se puede borrar después del 202), rompe el contrato de integradores que hoy sólo manejan 202/404,
y el run igual terminaría en `failed` con causa legible (invariante 6).

## Por qué hacía falta

El único modo de saber hoy si un flujo va a correr es dispararlo y esperar: el pre-vuelo tiene el
catálogo completo pero lo aplica recién dentro del job, y las fallas que no son de pre-vuelo
(plantilla de conector que rinde vacío) aparecen a mitad de run, con artefactos ya generados y
cuota del proveedor ya gastada. Validar no llama nunca al proveedor de modelos ni dispara ningún
conector: cuesta dos queries por tenant y ningún token.

## Consecuencia

Los mensajes de causa dejan de estar escritos dos veces: se extraen a constructores compartidos en
`agent-core` —igual que `describeCycle`— y el worker pasa a usarlos, junto con
`EXECUTABLE_CONNECTOR_TYPES`, que se muda al lado del `switch` de `fireConnector` que la
implementa. La ruta es advisoria por diseño: un flujo con `canTrigger: false` se puede seguir
disparando por API y va a fallar exactamente con el mensaje que la ruta ya había mostrado. No hay
cambio de schema, migración de filas ni caché. El `code` de cada problema es contrato público
hacia el panel y hacia el lienzo (2.5): agregar códigos es aditivo, renombrarlos no.
