# ADR 0005 — El orden de ejecución es topológico y sólo sobre lo alcanzable

Fecha: 2026-08-14 · Estado: aceptada

## Decisión

El orden de ejecución se calcula con Kahn (grados de entrada) sobre el subgrafo alcanzable
desde `orchestratorNodeId`, con desempate por índice de aparición en `wf.nodes`, y devuelve
**ids de nodo**, no de agente. Si el subgrafo alcanzable tiene un ciclo, la función no
devuelve un orden parcial: devuelve un resultado discriminado con los nodos bloqueados, y el
worker falla el run con causa legible antes de reclamar el lease y antes de gastar cuota del
proveedor.

## Alternativa descartada

DFS con post-order invertido. Se descarta porque el desempate entre hermanos queda escondido
en el orden de la pila y hay que invertir la lista al final, mientras que Kahn expone el
desempate como una regla explícita —"el nodo listo de menor índice en `nodes`"— y detecta el
ciclo por construcción: los nodos que nunca llegan a grado 0 son exactamente lo que hay que
reportar. También se descarta desempatar por posición `x`/`y` en el lienzo: arrastrar un nodo
sin tocar una sola flecha cambiaría el orden de ejecución de un flujo ya probado.

## Por qué hacía falta

El DFS actual (D2) produce `[A, B, D, C]` para A→B, A→C, B→D, C→D: D corre antes que C, uno de
sus predecesores. `visited` evita duplicar nodos pero no ordena; lo que hay hoy es un orden de
descubrimiento, no un orden topológico. El ciclo, además, se truncaba en silencio. Y devolver
ids de agente en vez de ids de nodo perdía la identidad del productor, que es la unidad real de
predecesor para 1.2 y la única forma de que un conector aparezca en la secuencia para 1.4.

## Consecuencia

Un flujo con un ciclo alcanzable desde el orquestador —incluido un lazo `A→A`— deja de
ejecutarse truncado y pasa a fallar con causa legible; un ciclo en un subgrafo **no** alcanzable
no afecta al run, porque la restricción por alcanzabilidad se aplica antes de contar grados. Los
nodos huérfanos siguen sin ejecutarse igual que hoy y la función no los reporta: eso es alcance
de 1.5. No hay cambio de schema ni migración de filas.
