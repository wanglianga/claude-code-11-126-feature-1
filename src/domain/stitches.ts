import type {
  CableCross,
  CableMeta,
  CableNode,
  DisplaySymbol,
  FlatOp,
  PatternNode,
  RepeatStep,
  RowFace,
  StitchKind,
} from './types'

export const STITCH_SPEC: Record<StitchKind, { consume: number; produce: number; name: string }> = {
  K: { consume: 1, produce: 1, name: '下针' },
  P: { consume: 1, produce: 1, name: '上针' },
  YO: { consume: 0, produce: 1, name: '挂针' },
  D: { consume: 2, produce: 1, name: '右并针' },
  // 绞花在展开层是 a+b 个 K 针，单针消耗/产出都是 1；整体换位由 CableMeta 表达。
  C: { consume: 1, produce: 1, name: '绞花针' },
}

export const STITCH_KINDS: StitchKind[] = ['K', 'P', 'YO', 'D']

export const STITCH_LABEL: Record<StitchKind, string> = {
  K: 'K 下针',
  P: 'P 上针',
  YO: 'YO 挂针',
  D: 'D 右并针',
  C: 'C 绞花',
}

export const CABLE_CROSS_LABEL: Record<CableCross, string> = {
  front: '前',
  back: '后',
}

/** 绞花的规范写法，如 C(2,1,前)。 */
export function cableNotation(first: number, second: number, cross: CableCross): string {
  return `C(${first},${second},${CABLE_CROSS_LABEL[cross]})`
}

export function cableNodeLabel(node: CableNode): string {
  return cableNotation(node.first, node.second, node.cross)
}

export function cableMetaLabel(meta: CableMeta): string {
  return cableNotation(meta.first, meta.second, meta.cross)
}

/** 绞花微步骤的人可读阶段名（展开针只可能处于织第二束/回织第一束阶段）。 */
export function cableStageLabel(meta: CableMeta): string {
  const base = cableMetaLabel(meta)
  if (meta.stage === 1)
    return `${base} · 织第二束：第 ${meta.withinStage + 1}/${meta.second} 针（K）`
  return `${base} · 回织第一束：第 ${meta.withinStage + 1}/${meta.first} 针（K）`
}

/** Face of a row: rows are stored in working order; row 0 is a right side row. */
export function faceForRow(rowIndex: number): RowFace {
  return rowIndex % 2 === 0 ? 'RS' : 'WS'
}

export function faceLabel(face: RowFace): string {
  return face === 'RS' ? '正面行' : '反面行'
}

/**
 * The symbol shown when viewing a row from the right side.
 * A purl worked on a wrong-side row reads as a knit from the front, and vice versa.
 * Knit/purl are the only stitches that flip; YO and D keep their familiar symbol.
 * 绞花展开出的 K 针用交叉符号（cableFront/cableBack），不再是普通下针符号。
 */
export function displaySymbol(face: RowFace, kind: StitchKind): DisplaySymbol {
  if (kind === 'K') return face === 'RS' ? 'knit' : 'purl'
  if (kind === 'P') return face === 'RS' ? 'purl' : 'knit'
  if (kind === 'YO') return 'yo'
  if (kind === 'C') return 'cableFront'
  return 'dec'
}

/** 展开操作的图解符号：绞花内的 K 针显示交叉带符号。 */
export function opDisplaySymbol(face: RowFace, op: FlatOp): DisplaySymbol {
  if (op.cable) return op.cable.cross === 'front' ? 'cableFront' : 'cableBack'
  return displaySymbol(face, op.kind)
}

export const SYMBOL_LABEL: Record<DisplaySymbol, string> = {
  knit: '下针符号',
  purl: '上针符号',
  yo: '挂针符号',
  dec: '并针符号',
  cableFront: '绞花符号（前交叉）',
  cableBack: '绞花符号（后交叉）',
}

/**
 * Direction a row is read in on the chart.
 * Right side rows are read right→left, wrong side rows left→right.
 */
export function chartDirection(face: RowFace): 'rtl' | 'ltr' {
  return face === 'RS' ? 'rtl' : 'ltr'
}

export type ChartOrder = 'workspace' | 'row'

/**
 * Chart columns for the row.
 *  - 'workspace': columns always run opposite to the stored order so that
 *    column 0 is the reader's starting point for this row. This keeps the
 *    on-screen layout stable (the knitter always starts at the left edge of
 *    the canvas) while the reading-direction badge and the painted arrows show
 *    whether that means right-to-left or left-to-right.
 *  - 'row': columns run along the physical row, so right side rows read
 *    left→right on screen from their stored beginning (true "from the right").
 */
export function chartColumns(ops: FlatOp[], face: RowFace, order: ChartOrder): FlatOp[] {
  if (order === 'workspace') {
    return face === 'RS' ? [...ops].reverse() : [...ops]
  }
  // Physical-row layout: stored order always starts at the work's left edge in
  // our coordinate system, so a right-side row reads from its stored END.
  return ops
}

export function consumeLabel(op: FlatOp): string {
  if (op.consume === 0) return '不消耗旧针'
  if (op.consumedStart === op.consumedEnd) return `消耗旧针 #${op.consumedStart + 1}`
  return `消耗旧针 #${op.consumedStart + 1}–#${op.consumedEnd + 1}`
}

export function pathLabel(path: RepeatStep[]): string {
  if (path.length === 0) return '顶层'
  return path
    .map((step) => {
      const name = step.label ? `${step.label}` : '重复'
      return `${name} 第${step.repeatIndex + 1}/${step.count}次`
    })
    .join(' › ')
}

export function opInstruction(op: FlatOp): string {
  return STITCH_SPEC[op.kind].name + ` ${op.kind}`
}

/** Human summary of a node tree, e.g. "K, [YO, D]×2, K". */
export function summarizeNodes(nodes: PatternNode[]): string {
  return nodes.map(summarizeNode).join(' ')
}

export function summarizeNode(node: PatternNode): string {
  if (node.type === 'stitch') return node.kind
  if (node.type === 'cable') return cableNodeLabel(node)
  const label = node.label ? `${node.label}:` : ''
  return `${label}[${summarizeNodes(node.children)}]×${node.count}`
}

/** A short locator for a repeat step path used in status banners. */
export function compactPath(path: RepeatStep[]): string {
  if (path.length === 0) return '行内顶层'
  return path
    .map((s) => `第${s.repeatIndex + 1}/${s.count}次${s.label ? ` ${s.label}` : ''}`)
    .join(' → ')
}

/** Definition of each stitch used in the legend and editor. */
export const STITCH_LEGEND = STITCH_KINDS.map((kind) => ({
  kind,
  ...STITCH_SPEC[kind],
  label: STITCH_LABEL[kind],
}))
