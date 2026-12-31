/** Shared types for the web slices. No runtime code, no imports from index.ts. */
import type * as React from 'react'

export type Obj = Record<string, unknown>

/** The ctx surface the web plugin uses; host-provided, so it stays structural. */
export interface WebCtx {
  config?: Obj
  get?: (name: string) => unknown
  [key: string]: unknown
}

/** One agent row rendered by the presence panel. */
export interface PresenceRow {
  sessionId: string
  sessionKind: string
  isVirtualGui: boolean
  instanceId: string
  targetId?: string
  shortId: string
  id: string
  displayName: string
  color: string
  activity: string
  lastActivityAt: number
  viewpoint: string
  observation: 'current' | 'none'
}

/** Never-throw JSON result (the web transport folds every failure into this). */
export interface FetchResult {
  ok: boolean
  status: number
  body: unknown
  error: string | null
  /** Structured host RPC failure code/details when available (port RPC). */
  errorCode?: string
  details?: Record<string, unknown>
}

export interface InputActions {
  insertText(text: string, insertion: unknown): boolean
  captureInsertion(): unknown
}

export interface FallbackInput {
  notify?: (level: string, text: string) => void
  setDraft?: (text: string) => void
  state?: unknown
}

export interface SelectionDeps {
  sessionId?: string
  inputActions?: InputActions | null
  fallbackInput?: FallbackInput | null
}

export interface ReactLike {
  createElement: typeof React.createElement
  useState: typeof React.useState
  useEffect: typeof React.useEffect
  useRef: typeof React.useRef
}
