# ADR 0002 — El reintento vive en la llamada al proveedor, no en el job de BullMQ

Fecha: 2026-08-13 · Estado: aceptada · Números cerrados: 2026-08-14

## Decisión

Ante un fallo del proveedor de modelos (D6, ítem 0.4), el reintento con espera
creciente y jitter ocurre alrededor de la llamada `provider.complete()`, acotado y
solo para 429, 5xx y errores de red. El job de BullMQ sigue en `attempts: 1`.
Además, al arrancar el worker se marcan `failed` los runs que quedaron en `running`
sin avanzar más allá de un umbral, porque la muerte del proceso es el caso real de
run colgado y el evento `failed` no lo cubre.

## Alternativa descartada

`attempts: 3` con `backoff` exponencial en la cola. Se descarta porque el job es el
run completo: reintentarlo re-ejecuta desde el paso 0, duplica artefactos y vuelve
a pagar cada llamada al modelo ya exitosa. Con la cuota gratuita de NVIDIA NIM, el
reintento a nivel job empeora exactamente el límite que intenta sortear.

## Consecuencia

Un 400 o 401 del proveedor falla rápido con causa legible en lugar de reintentar.
Los runs en `awaiting_approval` quedan fuera del barrido: esperar a un humano no es
estar colgado.

## Números concretos

El reintento vive dentro de `NvidiaProvider.complete()`, no en una capa alrededor de
`createLLMProvider`: es una preocupación de "hablar con el proveedor" y ponerla afuera
obligaría a duplicarla en cada llamador (hoy el worker y `/external/chat`). La política
se inyecta por constructor —`createLLMProvider(config, retryPolicy?)`— porque el
presupuesto de tiempo tolerable difiere por llamador, no por proveedor. La clasificación
viaja en un `ProviderError` con `kind`, `statusCode` y `retryable`, porque hoy el status
sólo es recuperable por regex sobre el mensaje.

- **Intentos**: 4 en total (1 inicial + 3 reintentos), un único contador.
- **Espera**: exponencial base 2 s, factor 2 → 2 s, 4 s, 8 s, con jitter ±30 %. Si el 429
  trae `Retry-After`, ese valor manda, topeado a 30 s.
- **Timeout por intento**: se mantiene en 90 s (ya existía; 45 s se confirmó corto).
- **Presupuesto total (`deadlineMs`)**: 240 s en el worker, 110 s en `/external/chat`.
  Antes de cada reintento se verifica `transcurrido + espera + 90 s ≤ deadline`; si no
  entra, se corta y se falla con la causa del último intento.

El presupuesto total es lo que acota el caso caro sin tratarlo aparte: un 429 o un 5xx
vuelven en menos de un segundo, así que los 4 intentos entran en ~15 s en los dos
llamadores; un timeout consume 90 s, así que el worker tolera 2 y `/external/chat`
ninguno —que es exactamente lo que se quiere, porque el chat es una request HTTP
sincrónica y el worker no—. El único bucle absorbe también el que ya existía para el 500
de "single tool-call": esa clase sube `temperature` y no espera, las demás esperan y no
tocan `temperature`. Anidarlos daría 4 × 4 intentos de 90 s.

## Alternativa descartada (números)

Un tope fijo de intentos sin presupuesto de reloj. Se descarta porque los mismos 4
intentos cuestan 15 s contra un 429 y 6 minutos contra un cuelgue: sólo un presupuesto de
tiempo distingue los dos casos sin ramificar la política por clase de error.
