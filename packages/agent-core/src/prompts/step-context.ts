// ── Mensaje `user` de un paso: acumulación de salidas por predecesor directo ──
//
// Ver ADR 0006. El mensaje `user` de cada paso es el único canal por el que
// un nodo recibe lo que produjeron sus predecesores directos en el grafo
// (D3) — el system prompt ya no lleva `previousOutput`.

/**
 * Salida de un predecesor directo, ya resuelta por el worker antes de armar
 * el mensaje del paso siguiente. `content: null` cubre un predecesor que no
 * produjo texto (hoy: un nodo `connector`, que el worker todavía no ejecuta
 * — D4/1.4). `label` ya viene resuelto (con el sufijo `· paso N` si colisiona
 * con el de otro nodo del mismo run) — este módulo no decide colisiones.
 */
export interface PredecessorOutput {
  nodeId:   string
  label:    string
  agentId?: string
  /** Sólo para predecesores sembrados desde runs ancestros (ADR 0010):
   * no están en el agentsById del pre-vuelo del run hijo,
   * de modo que el nombre y rol del agente deben viajar en el propio output. */
  agentName?: string
  agentRole?: string
  content:  string | null
  reason?:  'no_text_output' | 'not_executed'
}

const NO_PREDECESSOR_CONTENT_MESSAGE = 'Procesá el contexto provisto y completá tu tarea.'

/** Filtra los predecesores que sí produjeron texto, en el mismo orden recibido. */
function withContent(
  predecessors: PredecessorOutput[],
): Array<PredecessorOutput & { content: string }> {
  return predecessors.filter(
    (p): p is PredecessorOutput & { content: string } => p.content !== null,
  )
}

/** Bloque `### Salida de <label>` — el único formato de encabezado por
 * predecesor en todo el motor (1.2 y 1.4 comparten esta función en vez de
 * cada una definir el suyo). */
function formatPredecessorBlock(p: PredecessorOutput & { content: string }): string {
  return `### Salida de ${p.label}\n${p.content}`
}

/**
 * Arma el mensaje `user` de un paso a partir de las salidas de sus
 * predecesores directos, ya en el orden en que corrieron (el llamador es
 * responsable de ese orden — ver `predecessorsByNodeId` de
 * `getWorkflowExecutionOrder`). Los predecesores con `content: null` se
 * omiten del mensaje sin dejar placeholder: no aportan información y un
 * "este paso no produjo texto" por cada uno sería ruido en el prompt.
 *
 * `step` es el índice 0-based del paso que va a recibir este mensaje (mismo
 * significado que la variable `step` del loop del worker) — se usa solo
 * para el encabezado "paso N" cuando hay contenido que mostrar. Nota: el
 * contrato original de 1.2 no lista `step` en la firma de esta función, pero
 * el formato exacto que pide sí lo necesita (`paso ${step + 1}`); se agregó
 * como segundo parámetro por ser la interpretación más conservadora — no
 * había forma de derivar ese número a partir únicamente de `predecessors`.
 * Ver informe de la sesión de 1.2 para más detalle.
 */
export function buildStepUserMessage(predecessors: PredecessorOutput[], step: number): string {
  const withText = withContent(predecessors)

  if (withText.length === 0) return NO_PREDECESSOR_CONTENT_MESSAGE

  const blocks = withText.map(formatPredecessorBlock).join('\n\n')

  return `Continuando el flujo (paso ${step + 1}). Entradas de este paso:\n\n${blocks}\n\nAhora completá tu tarea.`
}

/**
 * Renderiza las salidas de predecesores directos para `{{artifact.content}}`
 * en la plantilla de un conector (ADR 0008, 1.4). A diferencia de
 * `buildStepUserMessage` (siempre pensada para un prompt de LLM, con
 * encabezado por bloque sin importar cuántos predecesores haya), acá la
 * salida se sustituye tal cual dentro de un mensaje humano: con UN solo
 * predecesor con texto, el contenido va verbatim, sin encabezado — anteponer
 * "### Salida de X" a un mensaje de Telegram/Slack sería ruido de plomería
 * interna, no información útil para el destinatario. Con VARIOS
 * predecesores sí hace falta distinguirlos, así que ahí se usa el mismo
 * formato de bloque que 1.2 (`formatPredecessorBlock`), no uno nuevo. Sin
 * ningún predecesor con texto, devuelve cadena vacía — el llamador decide
 * qué hacer con eso (ver `renderConnectorMessage` en `connectors/engine.ts`).
 */
export function renderPredecessorOutputs(predecessors: PredecessorOutput[]): string {
  const withText = withContent(predecessors)

  if (withText.length === 0) return ''
  if (withText.length === 1) return withText[0].content

  return withText.map(formatPredecessorBlock).join('\n\n')
}
