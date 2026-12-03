/**
 * Public tool surface: the six tool names and the action vocabulary each tool
 * accepts. The declaration lives in contracts/source/tools.json and is
 * projected to shared/protocol/tool-surface.generated.ts, so a new action
 * cannot be added to only one side.
 */
import {
  TOOL_ACTION_SETS as GENERATED_TOOL_ACTION_SETS,
  TOOL_NAMES as GENERATED_TOOL_NAMES,
  type ToolName,
} from '#shared/protocol/tool-surface.generated.js'

export const TOOL_NAMES = GENERATED_TOOL_NAMES

export type { ToolName }

export const TOOL_ACTION_SETS: Record<ToolName, readonly string[]> = GENERATED_TOOL_ACTION_SETS
