/**
 * 3.9 只读传输投影裁剪：默认保留完整可见根，任务范围快照净化子树、事件与资源。
 */
import { summarizeDeliveryGate } from '../tasks/delivery-gate.js'
import type {
  ProjectionEvent,
  ProjectionTaskNode,
  TaskProjectionSnapshot,
} from '../tasks/projection.js'
import type {
  ModelingReadDeliveryGateSummary,
  ModelingReadEvent,
  ModelingReadNode,
  ModelingReadSnapshot,
} from './host-read-transport-contract.js'

function findNode(nodes: readonly ProjectionTaskNode[], taskId: string): ProjectionTaskNode | null {
  for (const node of nodes) {
    if (node.id === taskId) return node
    const found = findNode(node.children, taskId)
    if (found) return found
  }
  return null
}
function collectNodeIds(node: ProjectionTaskNode, out: Set<string>): void {
  out.add(node.id)
  for (const child of node.children) collectNodeIds(child, out)
}
function collectNodeResources(node: ProjectionTaskNode, out: Set<string>): void {
  for (const item of node.evidence) {
    for (const stamp of item.resources) out.add(stamp.resourceId)
  }
  for (const child of node.children) collectNodeResources(child, out)
}
function summarizeRead(
  tree: readonly ProjectionTaskNode[],
  events: readonly ProjectionEvent[],
): Record<string, number> {
  const nodes: ProjectionTaskNode[] = []
  const walk = (node: ProjectionTaskNode): void => {
    nodes.push(node)
    node.children.forEach(walk)
  }
  tree.forEach(walk)
  return {
    taskCount: nodes.length,
    doneCount: nodes.filter((node) => node.done).length,
    staleDoneCount: nodes.filter((node) => node.staleDone).length,
    blockedCount: nodes.filter((node) => node.blocked).length,
    needsRecoveryCount: nodes.filter((node) => node.needsRecovery).length,
    reopenCount: events.filter((event) => event.type === 'task/reopened').length,
  }
}
function sanitizeNode(
  node: ProjectionTaskNode,
  scopedId: string,
  ids: Set<string>,
  isScopedRoot: boolean,
): ProjectionTaskNode {
  return {
    ...node,
    parentId: isScopedRoot ? null : node.parentId,
    rootId: scopedId,
    unmetChildren: node.unmetChildren.filter((id) => ids.has(id)),
    blockers: {
      ...node.blockers,
      dependsOn: node.blockers.dependsOn.filter((id) => ids.has(id)),
      unmetChildren: node.blockers.unmetChildren.filter((id) => ids.has(id)),
    },
    children: node.children.map((child) => sanitizeNode(child, scopedId, ids, false)),
  }
}
function sanitizeEvent(event: ProjectionEvent, ids: Set<string>): ProjectionEvent {
  const copy: ProjectionEvent = { ...event }
  if (Array.isArray(copy.dependsOn)) {
    copy.dependsOn = copy.dependsOn.filter(
      (value): value is string => typeof value === 'string' && ids.has(value),
    )
  }
  return copy
}
export function filterSnapshotForTask(
  snapshot: TaskProjectionSnapshot,
  taskId: string | null,
): TaskProjectionSnapshot | null {
  if (taskId === null) return snapshot
  const scopedId = snapshot.scope.taskId
  if (scopedId === null) return null
  const node = findNode(snapshot.tree, scopedId)
  if (!node) return null
  const ids = new Set<string>()
  collectNodeIds(node, ids)
  const scopedNode = sanitizeNode(node, scopedId, ids, true)
  const events = snapshot.events
    .filter((event) => event.taskId !== null && ids.has(event.taskId))
    .map((event) => sanitizeEvent(event, ids))
  const resourceIds = new Set<string>()
  collectNodeResources(scopedNode, resourceIds)
  const resourceRevisions = Object.fromEntries(
    Object.entries(snapshot.resourceRevisions).filter(([resourceId]) =>
      resourceIds.has(resourceId),
    ),
  )
  return {
    ...snapshot,
    roots: [scopedId],
    tree: [scopedNode],
    events,
    resourceRevisions,
    summary: summarizeRead([scopedNode], events),
    deliveryGate: summarizeDeliveryGate([scopedNode]),
  }
}
export function toReadSnapshot(
  snapshot: TaskProjectionSnapshot,
  taskId: string | null,
): ModelingReadSnapshot {
  const scopedTaskId = taskId === null ? null : snapshot.scope.taskId
  return {
    schemaVersion: snapshot.schemaVersion,
    scope: { taskId: scopedTaskId },
    cursor: {
      version: 1,
      seq: snapshot.cursor.seq,
      revision: snapshot.cursor.revision,
    },
    roots: snapshot.roots,
    tree: snapshot.tree as unknown as ModelingReadNode[],
    events: snapshot.events as unknown as ModelingReadEvent[],
    resourceRevisions: snapshot.resourceRevisions,
    summary: snapshot.summary,
    deliveryGate: snapshot.deliveryGate as unknown as ModelingReadDeliveryGateSummary,
  }
}
