# ADR 0001 — Sin capa de servicios generalizada

Fecha: 2026-08-13 · Estado: aceptada

## Decisión

No se introduce un `<modulo>.service.ts` por convención. Se extrae un servicio solo
cuando lo gana: dos o más llamadores, o lógica que cruza un borde (cola, cifrado,
proveedor de modelos), o un error de dominio tipado que la ruta traduce a un código
HTTP. Mientras un handler sea "token → `safeParse` → una consulta Prisma → `reply`",
vive entero en `<modulo>.routes.ts`.

## Alternativa descartada

Capa de servicios completa en los doce módulos, con la ruta reducida a transporte.
Se descarta porque hoy los handlers CRUD no tienen lógica de negocio que separar:
la API entera son 1141 líneas y `skills`, `agents` y `workflows` son el mismo
boilerplate de cuatro líneas. La capa duplicaría la cantidad de archivos y el
indireccionamiento sin mover una sola regla de negocio, contra el invariante 10.

## Precedente y señal de revisión

`apps/api/src/modules/workflows/services/run-workflow.service.ts` es la forma
correcta y ya existente: lo comparten `external/trigger.routes.ts` y
`workflows/chat-test.routes.ts`, y expone `WorkflowNotFoundError` para que la ruta
elija el 404. Se revisita esta decisión cuando aparezca el dolor concreto: un
tercer llamador de la misma regla, o un handler que pase de ~40 líneas por lógica
propia y no por validación.
