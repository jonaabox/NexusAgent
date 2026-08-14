# ADR 0003 — El secreto del modelo vive en una columna propia, fuera de `modelConfig`

Fecha: 2026-08-13 · Estado: aceptada

## Decisión

La clave del proveedor de modelos deja de vivir dentro del JSON `modelConfig` y pasa
a `AgentTemplate.apiKeyEncrypted String?`, una columna que sólo puede contener
ciphertext AES-256-GCM. `AgentModelConfig` pierde el campo `apiKey`; el proveedor
recibe `ResolvedModelConfig = AgentModelConfig & { apiKey }`, que sólo se construye
descifrando la columna, de modo que pasarle a `createLLMProvider` una config sin
resolver es un error de compilación y no una fuga.

## Alternativa descartada

Dejar el secreto adentro del JSON como `modelConfig.apiKeyEncrypted`. Se descarta
porque un PATCH que manda `modelConfig` reemplaza el objeto entero: conservar la
clave exigiría fusionar a mano en cada escritura, y convivir en la misma bolsa con
`apiKey` en claro invita a olfatear el formato ("¿esto ya está cifrado?"). Con una
columna dedicada, "no mandaste clave nueva" es simplemente no incluir el campo en
el `data` de Prisma.

## Consecuencias

Las respuestas de `/agents` nunca incluyen la clave ni su ciphertext: exponen
`hasApiKey: boolean` y nada más, así que un `FIELD_ENCRYPTION_KEY` roto no rompe el
listado de agentes, sólo hace fallar los runs con causa legible. Se acepta la
asimetría con `ConnectorInstance.configEncrypted` (`Json` con envoltorio `{ data }`),
que no se migra porque ya está cifrada en reposo; si algún día hace falta versionar
la clave de cifrado, las dos se mueven juntas a un envoltorio con versión.
