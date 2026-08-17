# Reporte Técnico - Desarrollo y Decisiones de Arquitectura (Ítems 1.5 a 1.11)

Este documento detalla el trabajo realizado en la plataforma **NexusAgent** correspondiente a los ítems **1.5 a 1.11** del Backlog. Se hace énfasis en las especificaciones funcionales, el diseño e implementación técnica, los fundamentos detrás de las decisiones tomadas y la estrategia de verificación y tests.

---

## Índice De Contenido

1. [1.5: Validación de Flujos (Advisoria)](#15-validacin-de-flujos-advisoria)
2. [1.6: Idempotencia en Disparador Externo](#16-idempotencia-en-disparador-externo)
3. [1.7: Webhooks en Fallos (failRun)](#17-webhooks-en-fallos-failrun)
4. [1.8: Resiliencia y Manejo de Errores en Webhooks](#18-resiliencia-y-manejo-de-errores-en-webhooks)
5. [1.9: Presupuesto de Contexto por Paso (LLM)](#19-presupuesto-de-contexto-por-paso-llm)
6. [1.10: Mapeo Seguro en HITL (Pending)](#110-mapeo-seguro-en-hitl-pending)
7. [1.11: Conflictos en Borrado de Flujos con Ejecuciones](#111-conflictos-en-borrado-de-flujos-con-ejecuciones)
8. [Estrategia de Pruebas e Inyección en Memoria](#estrategia-de-pruebas-e-inyeccin-en-memoria)

---

## 1.5: Validación de Flujos (Advisoria)

### Especificación

Proveer un catálogo dinámico de diagnósticos (errores estructurales y advertencias de optimización) a través de la ruta `GET /workflows/:id/validation` para advertir al usuario si el flujo contiene nodos huérfanos, agentes borrados o agentes sin keys de API configuradas, resolviendo problemas antes de iniciar una corrida de ejecución.

### Cómo se trabajó y Decisión Técnica

Se diseñó un esquema completamente desacoplado del proceso de guardado y de disparo (operando de forma **advisoria**, no prohibitiva):

- **Desacoplamiento de Prisma en el Core:** Se encapsuló la analizadora de grafos en `@nexus/agent-core` (`validation.ts`), de tal forma que pueda procesar la topología del grafo en memoria de forma pura. Estructuras como ciclos redundantes o flujos con nodos aislados se agrupan de modo lógico para no saturar al usuario con avisos repetitivos.
- **Integración en API:** `workflow-validation.ts` en `apps/api` extiende el validador del core cargando configuraciones de claves y existencias en la DB mediante dos consultas agrupadas por inquilino (`tenantId`).
- Esto asegura excelente performance en el hilo del servidor y garantiza que el guardado de flujos (que solo requiere validación estricta de ciclos) sea instantáneo.

---

## 1.6: Idempotencia en Disparador Externo

### Especificación

Prevenir ejecuciones redundantes y dobles cargos resultantes de reintentos rápidos de red en invocaciones cliente al endpoint de trigger externo (`POST /external/trigger`).

### Cómo se trabajó y Decisión Técnica

- **Persistencia en Base de Datos:** Se agregó la columna `idempotencyKey` a la entidad `WorkflowRun` en `schema.prisma`. Adicionalmente, se configuró un índice único compuesto en base de datos: `@@unique([tenantId, idempotencyKey])`.
- **Intercepción:** En `trigger.routes.ts`, inmediatamente al recibir la cabecera `Idempotency-Key`, se busca si hay una corrida registrada con esa clave y tenant. Si ya existe, se retorna la corrida existente sin agendar ningún job en la cola de BullMQ, manteniendo consistencia total de manera atómica.
- _Justificación:_ Utilizar la restricción única nativa en la base de datos en lugar de simples variables en caché garantiza seguridad robusta ante condiciones de carrera concurrentes.

---

## 1.7: Webhooks en Fallos (failRun)

### Especificación

Garantizar que los sistemas que disparan ejecuciones de flujos de forma asíncrona sean notificados mediante webhooks también cuando las corridas fallan, y no únicamente en ejecuciones exitosas o en pausa de aprobación.

### Cómo se trabajó y Decisión Técnica

- **Acoplamiento en Worker:** Se modificó `failRun` dentro de `execution.worker.ts` para que extraiga la configuración del flujo y del callback. Si existe un `webhookUrl` configurado, despacha la notificación a través de `notifyWebhook(run, 'failed')`.
- _Justificación:_ Las causas de fallas críticas (desborde de buffer, interrupciones, caídas de modelos) ahora viajan de forma automática a los servidores del cliente reduciendo la necesidad de polling redundante y ofreciendo feedback oportuno de fallos.

---

## 1.8: Resiliencia y Manejo de Errores en Webhooks

### Especificación

Prevenir que un endpoint de cliente lento o caído cuelgue los hilos de ejecución del worker de BullMQ, y certificar que las entregas respondan códigos exitosos.

### Cómo se trabajó y Decisión Técnica

- **Timeout y Control:** En `engine.ts` (`sendWebhookCallback`), se implementó la API nativa de `AbortController` inyectada dentro de `fetch` con un límite estricto de **15 segundos**, junto a una validación explícita de `res.ok`.
- **Seguridad contra Caídas:** Se aisló la llamada en un bloque `try/catch` robusto en `notifyWebhook` en el worker. Si la red falla o el payload es rechazado, el error es capturado y logueado en la corrida en lugar de propagar la excepción, lo cual detendría y rompería la consistencia del bucle del worker principal.

---

## 1.9: Presupuesto de Contexto por Paso (LLM)

### Especificación

Detectar cuándo el tamaño acumulado de los prompts y skills en un nodo de IA excede el límite del contexto máximo del proveedor LLM (NVIDIA NIM), reportando el problema como una excepción no reintentable y con causa legible en castellano.

### Cómo se trabajó y Decisión Técnica

- **Clasificador de Errores (`classifyHttpError`):** En `@nexus/agent-core` (`provider.ts`), se introdujo la categoría de error `context_overflow` y se expandió el barrido del error HTTP parsing. Los códigos de status `400` y `422` de NVIDIA NIM que devuelvan cadenas vinculadas a límites de tokens son interceptados.
- **Mitigación de Reintentos:** Se marca este error con `retryable: false`.
- _Justificación:_ Exceder los límites de contexto es un error permanente que jamás se solucionará reintentando (en contraste con fallas de límite de tarifas o sobrecarga de red). Evitar el backoff innecesario ahorra cuotas y devuelve respuesta instantánea guiando al usuario a reducir el volumen de sus inputs.

---

## 1.10: Mapeo Seguro en HITL (Pending)

### Especificación

Garantizar que el listado de tareas pendientes de validación humana (`GET /hitl/pending`) no filtre campos sensibles por accidente al frontend.

### Cómo se trabajó y Decisión Técnica

- **Mapeo Campo por Campo (Defensa en Profundidad):** Se eliminó el renderizado directo `r.artifacts` de Prisma en `hitl.routes.ts`. En su lugar, se adoptó el estándar de mapeo explícito de `runs.routes.ts` que selecciona únicamente `step`, `nodeId`, `agentName`, `agentRole`, `content` y `approved`.
- _Justificación:_ Alinear las interfaces de salida con políticas de "Default Deny" (lista blanca de campos) asegura que futuras columnas del modelo en DB (logs internos, metadatos, etc.) no queden accidentalmente expuestas.

---

## 1.11: Conflictos en Borrado de Flujos con Ejecuciones

### Especificación

Eliminar un flujo con ejecuciones (runs) asociadas causaba un error 500 crudo desde el backend puesto que la relación de llave foránea restringe la eliminación física sin `onDelete: Cascade`.

### Cómo se trabajó y Decisión Técnica

- **Validación Preventiva y Control de BD:** En `workflows.routes.ts` (`DELETE /workflows/:id`), se añadió un conteo preventivo contra `WorkflowRun`. Si existen ejecuciones, el endpoint aborta inmediatamente devolviendo **HTTP 409 Conflict** y un mensaje explicativo al usuario indicándole que archive o borre los runs primero.
- Se envolvió además el borrado en un `try/catch` que intercepta fallas relacionales de Prisma de código `P2003` para mayor protección.
- _Justificación:_ No utilizar cascading delete automático (`onDelete: Cascade`) es una decisión consciente para prevenir pérdidas accidentales de registros históricos de auditoría de los tenants.

---

## Estrategia de Pruebas e Inyección en Memoria

Para verificar de forma consistente estas implementaciones sin necesidad de levantar daemons externos en puertos de red ni alterar bases de datos de producción con datos basura, se desarrollaron scripts utilizando **Fastify `app.inject`**:

1.  **`test_context_overflow.ts`**: Simula respuestas 400 de NVIDIA NIM y valida que se instancien como tipo `context_overflow` sin reintento de backoff.
2.  **`test_phase1_remaining.ts`**: Lanza de manera programática la API, genera esquemas ficticios para simular artefactos pendientes y flujos vinculados a ejecuciones, y valida que:
    - `/hitl/pending` exponga únicamente la lista blanca de propiedades mapeadas en sus artefactos.
    - La eliminación del workflow asocie la integridad de la base y retorne código 409 Conflict.
