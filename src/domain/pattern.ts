import type {
  CableMeta,
  CableNode,
  FlatOp,
  Pattern,
  PatternAnalysis,
  PatternIssue,
  PatternNode,
  PatternRow,
  RepeatOccurrence,
  RepeatStep,
  RowComputation,
  RowFace,
  RowFlatten,
  StitchKind,
} from './types'
import { faceForRow, STITCH_SPEC, cableNotation } from './stitches'
import { buildPatternLineage } from './lineage'
import { hashString } from './util'

export const MAX_EXPANDED_OPS = 4000
export const MAX_REPEAT_COUNT = 99
export const MAX_DEPTH = 8

export interface FlattenResult {
  nodes: PatternNode[]
  flat: RowFlatten
  /** Structural problems (bad counts / depth / size) found before consumption checks. */
  structural: PatternIssue[]
}

interface WalkCtx {
  path: RepeatStep[]
  nextConsumed: number
  ops: FlatOp[]
  occurrences: RepeatOccurrence[]
  overflow: boolean
  storedStitches: number
  repeatNodes: number
  cableNodes: number
  maxDepth: number
  structural: PatternIssue[]
  rowIndex: number
  fatalOverflow: boolean
}

/** Count leaf stitches and repeat nodes in a node tree (the "stored" representation). */
export function countStored(nodes: PatternNode[]): { stitches: number; repeats: number; cables: number } {
  let stitches = 0
  let repeats = 0
  let cables = 0
  for (const node of nodes) {
    if (node.type === 'stitch') {
      stitches += 1
    } else if (node.type === 'cable') {
      cables += 1
    } else {
      repeats += 1
      const inner = countStored(node.children)
      stitches += inner.stitches
      repeats += inner.repeats
      cables += inner.cables
    }
  }
  return { stitches, repeats, cables }
}

export function depthOf(nodes: PatternNode[], base = 0): number {
  let depth = base
  for (const node of nodes) {
    if (node.type === 'repeat') {
      depth = Math.max(depth, depthOf(node.children, base + 1))
    }
  }
  return depth
}

/**
 * Flatten a row's node tree into working-order operations.
 *
 * Repeat counts are bounded (MAX_REPEAT_COUNT) and expanded size is bounded
 * (MAX_EXPANDED_OPS) so that a malformed pattern can never loop forever. When a
 * count is invalid we clamp it to a safe value and continue so the rest of the row
 * can still be previewed, but we record an error.
 */
export function flattenRow(row: PatternRow, rowIndex: number): FlattenResult {
  const ctx: WalkCtx = {
    path: [],
    nextConsumed: 0,
    ops: [],
    occurrences: [],
    overflow: false,
    storedStitches: 0,
    repeatNodes: 0,
    cableNodes: 0,
    maxDepth: 0,
    structural: [],
    rowIndex,
    fatalOverflow: false,
  }

  walk(row.nodes, ctx)

  return {
    nodes: row.nodes,
    structural: ctx.structural,
    flat: {
      ops: ctx.ops,
      occurrences: ctx.occurrences,
      consumedTotal: ctx.nextConsumed,
      producedTotal: ctx.ops.reduce((sum, op) => sum + op.produce, 0),
      storedStitches: ctx.storedStitches,
      repeatNodes: ctx.repeatNodes,
      cableNodes: ctx.cableNodes,
      maxDepth: ctx.maxDepth,
      overflow: ctx.overflow,
    },
  }
}

/** 绞花 a/b 参数允许的最大值（防止畸形数据撑爆展开）。 */
export const MAX_CABLE_BUNDLE = 48

function validateCable(node: CableNode, ctx: WalkCtx): { first: number; second: number } {
  let first = node.first
  let second = node.second
  const bad = (v: unknown) =>
    !Number.isFinite(v) || !Number.isInteger(v) || Number(v) < 1
  if (bad(first) || bad(second)) {
    ctx.structural.push({
      code: 'cable-invalid',
      severity: 'error',
      rowIndex: ctx.rowIndex,
      nodeId: node.id,
      message: `绞花 ${cableNotation(node.first, node.second, node.cross)} 的束针数必须是不小于 1 的整数（已各按 1 针预览）`,
    })
    first = 1
    second = 1
  }
  if (first > MAX_CABLE_BUNDLE || second > MAX_CABLE_BUNDLE) {
    ctx.structural.push({
      code: 'cable-invalid',
      severity: 'error',
      rowIndex: ctx.rowIndex,
      nodeId: node.id,
      message: `绞花单束针数超过上限 ${MAX_CABLE_BUNDLE}（已按上限预览）`,
    })
    first = Math.min(first, MAX_CABLE_BUNDLE)
    second = Math.min(second, MAX_CABLE_BUNDLE)
  }
  if (node.cross !== 'front' && node.cross !== 'back') {
    ctx.structural.push({
      code: 'cable-invalid',
      severity: 'error',
      rowIndex: ctx.rowIndex,
      nodeId: node.id,
      message: '绞花交叉方向必须是「前」或「后」（已按前交叉预览）',
    })
  }
  return { first, second }
}

/**
 * 展开一个绞花节点为 a+b 个 K 针操作。
 * 束内针柱按工作方向编号 0..a+b-1：第一束占 0..a-1，第二束占 a..a+b-1。
 * 织造顺序是先第二束（bundle a..a+b-1）再第一束（bundle 0..a-1），
 * 所以展开操作的 consumedStart 不按先后连续递增，而是跳回束首——
 * 身份换位完全由每个 op 的 consumedStart 表达。
 */
function pushCable(node: CableNode, ctx: WalkCtx): void {
  const { first, second } = validateCable(node, ctx)
  const cross = node.cross === 'back' ? 'back' : 'front'
  ctx.cableNodes += 1
  ctx.storedStitches += 1
  const baseConsumed = ctx.nextConsumed
  const total = first + second
  let stepIndex = 0

  const pushKnit = (bundleIndex: number, stage: 1 | 2, withinStage: number) => {
    const consumedStart = baseConsumed + bundleIndex
    ctx.nextConsumed = Math.max(ctx.nextConsumed, consumedStart + 1)
    const meta: CableMeta = {
      cableId: node.id,
      first,
      second,
      cross,
      stepIndex,
      stage,
      withinStage,
      bundleIndex,
    }
    ctx.ops.push({
      key: `${node.id}@${ctx.ops.length}`,
      nodeId: node.id,
      kind: 'C',
      flatIndex: ctx.ops.length,
      consume: 1,
      produce: 1,
      consumedStart,
      consumedEnd: consumedStart,
      path: ctx.path.slice(),
      cable: meta,
    })
    stepIndex += 1
    if (ctx.ops.length > MAX_EXPANDED_OPS) {
      ctx.overflow = true
      ctx.fatalOverflow = true
    }
  }

  // 先织第二束 b 针（工作方向上靠后的 b 根）。
  for (let i = 0; i < second; i += 1) pushKnit(first + i, 1, i)
  // 再回织第一束 a 针（暂置在辅助针上的 a 根）。
  for (let i = 0; i < first; i += 1) pushKnit(i, 2, i)

  // 整个绞花逻辑上连续消耗 a+b 根旧针；修正累计值，避免回织第一束时计数倒退。
  ctx.nextConsumed = baseConsumed + total
}

function walk(nodes: PatternNode[], ctx: WalkCtx): void {
  for (const node of nodes) {
    if (node.type === 'stitch') {
      pushStitch(node.id, node.kind, ctx)
      continue
    }

    if (node.type === 'cable') {
      pushCable(node, ctx)
      continue
    }

    ctx.repeatNodes += 1
    ctx.maxDepth = Math.max(ctx.maxDepth, ctx.path.length + 1)

    let count = node.count
    if (!Number.isFinite(count) || !Number.isInteger(count) || count < 1) {
      ctx.structural.push({
        code: 'repeat-invalid',
        severity: 'error',
        rowIndex: ctx.rowIndex,
        nodeId: node.id,
        message: `重复次数 ${formatCount(node.count)} 无效，必须是不小于 1 的整数（已按 1 次预览）`,
      })
      count = 1
    } else if (count > MAX_REPEAT_COUNT) {
      ctx.structural.push({
        code: 'repeat-invalid',
        severity: 'error',
        rowIndex: ctx.rowIndex,
        nodeId: node.id,
        message: `重复次数 ${count} 超过上限 ${MAX_REPEAT_COUNT}（已按 ${MAX_REPEAT_COUNT} 次预览）`,
      })
      count = MAX_REPEAT_COUNT
    }

    if (ctx.path.length + 1 > MAX_DEPTH) {
      ctx.structural.push({
        code: 'too-deep',
        severity: 'error',
        rowIndex: ctx.rowIndex,
        nodeId: node.id,
        message: `重复嵌套超过 ${MAX_DEPTH} 层（已跳过该层内部）`,
      })
      continue
    }

    const hasEmptyChild = node.children.length === 0
    if (hasEmptyChild) {
      ctx.structural.push({
        code: 'empty-row',
        severity: 'error',
        rowIndex: ctx.rowIndex,
        nodeId: node.id,
        message: '重复段为空，不产生任何针',
      })
      continue
    }

    for (let i = 0; i < count; i += 1) {
      const step: RepeatStep = {
        repeatId: node.id,
        label: node.label,
        count,
        repeatIndex: i,
        depth: ctx.path.length + 1,
      }
      const beforeOps = ctx.ops.length
      const beforeConsumed = ctx.nextConsumed
      const parentPath = ctx.path

      const occ: RepeatOccurrence = {
        repeatId: node.id,
        label: node.label,
        count,
        repeatIndex: i,
        depth: ctx.path.length + 1,
        firstFlatIndex: beforeOps,
        opCount: 0,
        firstConsumed: beforeConsumed,
        consumedCount: 0,
        parentPath: parentPath.slice(),
      }
      ctx.occurrences.push(occ)

      ctx.path = [...parentPath, step]
      walk(node.children, ctx)
      ctx.path = parentPath

      // Update the occurrence we captured directly: nested occurrences are
      // appended after it, so indexing by length would target the wrong object.
      occ.opCount = ctx.ops.length - beforeOps
      occ.consumedCount = ctx.nextConsumed - beforeConsumed
    }
  }
}

function pushStitch(nodeId: string, kind: StitchKind, ctx: WalkCtx): void {
  const spec = STITCH_SPEC[kind]
  if (spec.consume === 0) {
    // YO always produces. Record it even if the row has already overrun earlier;
    // overrun is detected at the actual consuming operation, never masked by YO.
    ctx.storedStitches += 1
    ctx.ops.push({
      key: `${nodeId}@${ctx.ops.length}`,
      nodeId,
      kind,
      flatIndex: ctx.ops.length,
      consume: 0,
      produce: spec.produce,
      consumedStart: ctx.nextConsumed,
      consumedEnd: ctx.nextConsumed,
      path: ctx.path.slice(),
    })
    return
  }

  const start = ctx.nextConsumed
  ctx.nextConsumed += spec.consume
  ctx.storedStitches += 1
  ctx.ops.push({
    key: `${nodeId}@${ctx.ops.length}`,
    nodeId,
    kind,
    flatIndex: ctx.ops.length,
    consume: spec.consume,
    produce: spec.produce,
    consumedStart: start,
    consumedEnd: ctx.nextConsumed - 1,
    path: ctx.path.slice(),
  })

  if (ctx.ops.length > MAX_EXPANDED_OPS) {
    ctx.overflow = true
    ctx.fatalOverflow = true
  }
}

function formatCount(count: number): string {
  if (Number.isNaN(count)) return 'NaN'
  return String(count)
}

/**
 * Analyze a whole pattern: stitch-count bookkeeping for every row, plus the
 * require/consume/remaining checks against each row's incoming old-stitch count.
 *
 * Invariant enforced per row: sum of consumed old stitches must equal the
 * previous row's produced count (or cast-on for row 0). Under-consumption and
 * over-consumption are both errors.
 */
export function analyzePattern(pattern: Pattern): PatternAnalysis {
  const issues: PatternIssue[] = []
  const rows: RowComputation[] = []

  const castOn = pattern.castOn
  if (!Number.isInteger(castOn) || castOn < 1) {
    issues.push({
      code: 'cast-on-invalid',
      severity: 'error',
      rowIndex: null,
      message: `起针数 ${castOn} 无效，必须是正整数`,
    })
  }

  if (pattern.rows.length === 0) {
    issues.push({
      code: 'no-rows',
      severity: 'error',
      rowIndex: null,
      message: '花样还没有任何行',
    })
  }

  let oldCount = Number.isFinite(castOn) && castOn > 0 ? Math.floor(castOn) : 0

  pattern.rows.forEach((row, rowIndex) => {
    const face: RowFace = faceForRow(rowIndex)
    const result = flattenRow(row, rowIndex)
    const computed = computeRow(pattern, row, rowIndex, face, oldCount, result)
    rows.push(computed)
    issues.push(...computed.issues)
    // The next row works the OUTWARD count as old stitches; if this row is
    // invalid, keep the nominal produced count so later diagnostics stay sane.
    oldCount = computed.producedCount
  })

  let totalExpanded = 0
  let totalStoredStitches = 0
  let totalRepeatNodes = 0
  let totalCableNodes = 0
  for (const row of rows) {
    totalExpanded += row.expandedCount
    totalStoredStitches += row.storedStitches
    totalRepeatNodes += row.repeatNodes
    totalCableNodes += row.cableNodes
  }

  const valid = issues.every((issue) => issue.severity !== 'error')
  const lineage = buildPatternLineage(pattern, { rows })
  return {
    rows,
    issues,
    valid,
    totalExpanded,
    totalStoredStitches,
    totalRepeatNodes,
    totalCableNodes,
    castOn,
    lineage,
  }
}

function computeRow(
  _pattern: Pattern,
  row: PatternRow,
  rowIndex: number,
  face: RowFace,
  oldCount: number,
  result: FlattenResult,
): RowComputation {
  const issues: PatternIssue[] = [...result.structural]

  if (result.flat.overflow) {
    issues.push({
      code: 'overflow',
      severity: 'error',
      rowIndex,
      message: `展开后操作数超过上限 ${MAX_EXPANDED_OPS}，请减少重复次数或嵌套层数`,
    })
  }

  if (result.flat.ops.length === 0) {
    issues.push({
      code: 'empty-row',
      severity: 'error',
      rowIndex,
      message: '这一行没有任何操作',
    })
  }

  if (result.flat.ops.length > 0 && result.flat.producedTotal === 0) {
    issues.push({
      code: 'zero-output',
      severity: 'error',
      rowIndex,
      message: '这一行不产生新针，下一行将无针可织',
    })
  }

  if (issues.length === 0 || result.structural.length === 0) {
    // consumption check still runs against clamped counts so overruns are visible
  }

  const overrun = findOverrun(result.flat.ops, oldCount)
  if (overrun) {
    issues.push({
      code: 'overrun',
      severity: 'error',
      rowIndex,
      flatIndex: overrun.flatIndex,
      path: overrun.path,
      message:
        `缺针：第 ${overrun.flatIndex + 1} 个操作 ${overrun.kind} 需要 ${overrun.needed} 根旧针，` +
        `但上一行只提供 ${oldCount} 根，此时只剩 ${overrun.available} 根（挂针不消耗旧针，无法弥补）`,
    })
  } else if (
    !result.flat.overflow &&
    result.structural.length === 0 &&
    result.flat.consumedTotal < oldCount
  ) {
    issues.push({
      code: 'remaining',
      severity: 'error',
      rowIndex,
      message: `剩针：本行只消耗 ${result.flat.consumedTotal} 根旧针，还差 ${oldCount - result.flat.consumedTotal} 根没有处理`,
    })
  }

  const remainingOld = Math.max(0, oldCount - result.flat.consumedTotal)

  return {
    rowIndex,
    rowId: row.id,
    face,
    note: row.note,
    oldCount,
    ops: result.flat.ops,
    occurrences: result.flat.occurrences,
    producedCount: result.flat.producedTotal,
    consumedTotal: result.flat.consumedTotal,
    remainingOld,
    overrun,
    expandedCount: result.flat.ops.length,
    storedStitches: result.flat.storedStitches,
    repeatNodes: result.flat.repeatNodes,
    cableNodes: result.flat.cableNodes,
    maxDepth: result.flat.maxDepth,
    overflow: result.flat.overflow,
    issues,
    ok: issues.every((issue) => issue.severity !== 'error'),
  }
}

/** Find the first consuming op that exceeds the row's old-stitch budget. */
export function findOverrun(
  ops: FlatOp[],
  oldCount: number,
): RowComputation['overrun'] {
  let consumed = 0
  for (const op of ops) {
    if (op.consume === 0) continue
    const available = oldCount - consumed
    if (op.consume > available) {
      return {
        flatIndex: op.flatIndex,
        path: op.path,
        kind: op.kind,
        needed: op.consume,
        available: Math.max(0, available),
      }
    }
    consumed += op.consume
  }
  return null
}

/** True when the row as a whole balances. Used by the guided session to gate turning. */
export function rowBalances(row: RowComputation): boolean {
  return row.consumedTotal === row.oldCount && !row.overrun
}

/** Convenience row-level helper for a single row given its incoming old-stitch count. */
export function computeSingleRow(
  row: PatternRow,
  rowIndex: number,
  oldCount: number,
): RowComputation {
  const face = faceForRow(rowIndex)
  const fakePattern: Pattern = {
    id: 'local',
    name: 'local',
    revision: 0,
    castOn: oldCount,
    rows: [row],
    createdAt: '',
    updatedAt: '',
  }
  return computeRow(fakePattern, row, rowIndex, face, oldCount, flattenRow(row, rowIndex))
}

export function fingerprintPattern(pattern: Pattern): string {
  // Only the knitting instructions matter for freeze staleness: cast-on plus the
  // row node trees. Names, notes and revision counters are metadata and must not
  // make a locked session look outdated.
  return hashString(
    JSON.stringify({
      castOn: pattern.castOn,
      rows: pattern.rows.map((row) => row.nodes),
    }),
  )
}
