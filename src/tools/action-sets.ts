/**
 * Public tool surface: the six tool names and the action vocabulary each tool
 * accepts. Schema descriptions and runtime validation both read these arrays,
 * so a new action cannot be added to only one side.
 */
export const TOOL_NAMES = [
  'blender_inspect',
  'blender_op',
  'blender_py',
  'blender_run',
  'blender_see',
  'blender_session',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

export const TOOL_ACTION_SETS: Record<ToolName, readonly string[]> = {
  blender_inspect: [],
  blender_op: ['plan', 'loop', 'opt', 'preset', 'help'],
  blender_py: [],
  blender_run: ['submit', 'status', 'wait', 'collect', 'cancel', 'list', 'perf', 'tune', 'help'],
  blender_see: [],
  blender_session: [
    'list',
    'status',
    'doctor',
    'attach',
    'claim',
    'detach',
    'release',
    'grant',
    'revoke',
    'grants',
    'pause',
    'resume',
    'mark_read',
    'presence',
    'heartbeat',
    'start',
    'stop',
    'txn',
    'help',
  ],
}
