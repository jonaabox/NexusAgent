import { prisma } from '../../../config/database'

// Barrido de runs colgados (ADR 0004, ítem 0.4 Sesión B).
//
// La fase del run es el lease de ejecución: un run que quedó `running` sin que
// nadie avance `updatedAt` en más de RUNNING_TIMEOUT_MS es, con altísima
// probabilidad, un proceso de worker que murió a mitad de la ejecución (el
// caso que el ADR 0002 diagnosticó y el ADR 0004 cierra). Un run que quedó
// `queued` más de QUEUED_TIMEOUT_MS es un job que ningún worker tomó nunca
// (API caída, Redis inaccesible, etc.) — un problema distinto, con un umbral
// más laxo porque un pico de cola legítimo también puede tardar.
//
// `awaiting_approval` queda deliberadamente afuera: ese run ya ejecutó todo lo
// dibujado y sólo le falta una firma — esperar a un humano ahí no es estar
// colgado. `awaiting_gate` SÍ entra al barrido, con su propio umbral de 7
// días: a diferencia de `awaiting_approval`, todavía tiene trabajo real
// pendiente aguas abajo que nadie va a ejecutar nunca si nadie decide la
// compuerta (ADR 0010) — un flujo lógico abandonado ahí sí es un "colgado".
//
// Las escrituras son `updateMany` condicionadas por fase, no un loop de
// `update` por fila: son atómicas y no les importa si otra instancia de este
// barrido (u otro proceso de API) corre en paralelo — son idempotentes por
// construcción, igual que el lease que protegen.

const RUNNING_TIMEOUT_MS = 10 * 60 * 1000  // 10 minutos sin avanzar `updatedAt`
const QUEUED_TIMEOUT_MS  = 30 * 60 * 1000  // 30 minutos sin que ningún worker lo tome
const GATE_TIMEOUT_MS    = 7 * 24 * 60 * 60 * 1000 // 7 días sin respuesta humana (ADR 0010)
const SWEEP_INTERVAL_MS  = 2 * 60 * 1000   // cada 2 minutos

const RUNNING_TIMEOUT_ERROR =
  "El run quedó en 'running' sin avanzar más de 10 minutos: es casi seguro que el proceso del worker murió a mitad de ejecución. Los artefactos ya generados quedan en este run; volvé a dispararlo."

const QUEUED_TIMEOUT_ERROR =
  "El run quedó en 'queued' más de 30 minutos sin que ningún worker lo tomara. Verificá que el proceso de la API esté corriendo y que Redis esté accesible."

const GATE_TIMEOUT_ERROR =
  "La compuerta de aprobación expiró después de 7 días sin haber recibido una respuesta humana."

async function sweepStaleRuns(): Promise<void> {
  try {
    const now = new Date()

    const runningResult = await prisma.workflowRun.updateMany({
      where: {
        phase:     'running',
        updatedAt: { lt: new Date(now.getTime() - RUNNING_TIMEOUT_MS) },
      },
      data: {
        phase:       'failed',
        error:       RUNNING_TIMEOUT_ERROR,
        completedAt: now,
      },
    })

    // `queued` no se toca nunca entre su creación y el reclamo del worker, así
    // que `createdAt` y `updatedAt` valen lo mismo para este estado — se usa
    // `updatedAt` igual, por consistencia con el resto del barrido y porque
    // `@updatedAt` ya lo mantiene sincronizado con `createdAt` mientras nadie
    // escriba la fila.
    const queuedResult = await prisma.workflowRun.updateMany({
      where: {
        phase:     'queued',
        updatedAt: { lt: new Date(now.getTime() - QUEUED_TIMEOUT_MS) },
      },
      data: {
        phase:       'failed',
        error:       QUEUED_TIMEOUT_ERROR,
        completedAt: now,
      },
    })

    const gateResult = await prisma.workflowRun.updateMany({
      where: {
        phase:     'awaiting_gate',
        updatedAt: { lt: new Date(now.getTime() - GATE_TIMEOUT_MS) },
      },
      data: {
        phase:       'failed',
        error:       GATE_TIMEOUT_ERROR,
        completedAt: now,
      },
    })

    if (runningResult.count > 0 || queuedResult.count > 0 || gateResult.count > 0) {
      console.log(
        `[stale-runs-sweeper] marcados como failed: ${runningResult.count} running, ${queuedResult.count} queued, ${gateResult.count} awaiting_gate`,
      )
    }
  } catch (err) {
    console.error('[stale-runs-sweeper] error durante el barrido', err)
  }
}

export function startStaleRunSweeper(): void {
  void sweepStaleRuns()

  const timer = setInterval(() => {
    void sweepStaleRuns()
  }, SWEEP_INTERVAL_MS)
  timer.unref()
}
