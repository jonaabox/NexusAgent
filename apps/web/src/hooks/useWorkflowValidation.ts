import { useCallback, useEffect, useRef, useState } from 'react'
import { apiClient } from '../api/client'
import type { WorkflowIssue } from '@nexus/agent-core'

/**
 * Forma exacta de la respuesta de `GET /workflows/:id/validation` (Sesión A1,
 * item 1.5 del backlog, ADR 0009). No está exportada como tipo con nombre
 * desde `@nexus/agent-core` porque el handler de la ruta la arma inline
 * (`apps/api/.../workflows.routes.ts`) — `WorkflowIssue` sí es un tipo
 * compartido (invariante 9 de CLAUDE.md), el resto es sólo el sobre plano de
 * esa respuesta, así que se tipa acá en el borde del frontend.
 */
export interface ValidationResponse {
  workflowId:     string
  validatedAt:    string
  canTrigger:     boolean
  counts:         { error: number; warning: number }
  executionOrder: string[]
  issues:         WorkflowIssue[]
}

export type ValidationPhase = 'idle' | 'loading' | 'ready' | 'error'

export interface UseWorkflowValidationResult {
  phase:        ValidationPhase
  /** Último resultado bueno conocido — se conserva aunque un refetch falle. */
  data:         ValidationResponse | null
  /** Solo tiene valor cuando `phase === 'error'`. */
  errorMessage: string | null
  refetch:      () => void
}

/**
 * El indicador visual de "cargando" no se muestra si la respuesta llega
 * antes de esto — evita parpadeo en el caso común (el backend no llama al
 * proveedor de modelos para validar, ADR 0009, así que suele responder
 * rápido). El fetch en sí nunca se retrasa por este valor, solo el estado
 * visual `phase: 'loading'`.
 */
const LOADING_INDICATOR_DELAY_MS = 400

/**
 * Trae `GET /workflows/:id/validation` y lo mantiene sincronizado con
 * `workflowId`. `workflowId === null` no dispara fetch (`phase: 'idle'`).
 * Usa un id de request incremental (en vez de `AbortController`) para
 * ignorar la respuesta de una selección ya abandonada si el usuario cambia
 * de flujo rápido (ej. el selector de `ChatPage`) — ambos mecanismos
 * resuelven la misma condición de carrera; acá no hace falta cancelar
 * trabajo del lado del servidor, solo ignorar una respuesta tardía.
 */
export function useWorkflowValidation(workflowId: string | null): UseWorkflowValidationResult {
  const [phase, setPhase]               = useState<ValidationPhase>('idle')
  const [data, setData]                 = useState<ValidationResponse | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const requestIdRef = useRef(0)

  const runFetch = useCallback((id: string) => {
    const requestId = ++requestIdRef.current

    const loadingTimer = setTimeout(() => {
      if (requestIdRef.current !== requestId) return
      setPhase('loading')
    }, LOADING_INDICATOR_DELAY_MS)

    apiClient
      .get<ValidationResponse>(`/workflows/${id}/validation`)
      .then((res) => {
        if (requestIdRef.current !== requestId) return // selección ya abandonada
        clearTimeout(loadingTimer)
        setData(res.data)
        setErrorMessage(null)
        setPhase('ready')
      })
      .catch((err: unknown) => {
        if (requestIdRef.current !== requestId) return
        clearTimeout(loadingTimer)
        const status = (err as { response?: { status?: number } })?.response?.status
        setErrorMessage(
          status === 404
            ? 'Este flujo ya no existe.'
            : 'No pudimos verificar este flujo. Puede tener errores que no te estamos mostrando.',
        )
        setPhase('error')
        // `data` NO se toca acá a propósito: se conserva el último resultado
        // bueno conocido aunque este refetch haya fallado.
      })
  }, [])

  const refetch = useCallback(() => {
    if (workflowId) runFetch(workflowId)
  }, [workflowId, runFetch])

  useEffect(() => {
    if (!workflowId) {
      requestIdRef.current++ // invalida cualquier fetch en vuelo de la selección anterior
      setPhase('idle')
      setData(null)
      setErrorMessage(null)
      return
    }
    runFetch(workflowId)
  }, [workflowId, runFetch])

  return { phase, data, errorMessage, refetch }
}
