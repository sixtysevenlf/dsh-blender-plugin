/**
 * Browser transport and data logic for the Blender web surface.
 *
 * Composition only: each concern lives in data/*.ts; no React here and every
 * fetch folds failures into a value instead of throwing.
 */
import { createMentions, type MentionsApi } from './data/mentions.js'
import { createSelection, type SelectionApi } from './data/selection.js'
import { createSessionFallback, type SessionApi } from './data/session.js'
import { createTransport, type TransportApi } from './data/transport.js'

export * from './data/constants.js'

export interface DataApi extends TransportApi, SelectionApi, MentionsApi, SessionApi {}

export function createData(): DataApi {
  const transport = createTransport()
  return {
    ...transport,
    ...createSelection(),
    ...createMentions(transport),
    ...createSessionFallback(transport),
  }
}
