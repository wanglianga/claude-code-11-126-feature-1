/** Core domain types for the lace pattern workbench. */

/**
 * C 是逻辑针法（绞花操作）：单个 C 节点在展开时变成 a+b 个实际 K 针，
 * 但产出的身份顺序是「第二束 b 针 → 第一束 a 针」。
 */
export type StitchKind = 'K' | 'P' | 'YO' | 'D' | 'C'
export type RowFace = 'RS' | 'WS'
export type DisplaySymbol = 'knit' | 'purl' | 'yo' | 'dec' | 'cableFront' | 'cableBack'
/** 交叉的视觉上下关系：前＝第一束压在第二束上方；后＝第二束压在第一束上方。 */
export type CableCross = 'front' | 'back'

export interface StitchNode {
  type: 'stitch'
  id: string
  kind: StitchKind
}

/**
 * 绞花节点 C(a, b, cross)：从当前工作方向取连续 a+b 针，
 * 第一束 a 针暂置辅助针（前＝置于织物前方，后＝置于后方），
 * 先织第二束 b 针、再回织第一束，每针按 K 完成。
 * 消耗与产出都是 a+b，产出身份顺序为第二束在前、第一束在后。
 */
export interface CableNode {
  type: 'cable'
  id: string
  first: number
  second: number
  cross: CableCross
  label?: string
}

export interface RepeatNode {
  type: 'repeat'
  id: string
  count: number
  label?: string
  children: PatternNode[]
}

export type PatternNode = StitchNode | RepeatNode | CableNode

/** 一个展开后的 K 针若属于某个绞花，这里记录它在绞花内的角色。 */
export interface CableMeta {
  cableId: string
  first: number
  second: number
  cross: CableCross
  /** 该针在绞花 a+b 个展开针中的序号（0 起，按织造顺序：先第二束后第一束）。 */
  stepIndex: number
  /** 1＝织第二束，2＝回织第一束（取束是跟织层的额外微步骤，不产生展开针）。 */
  stage: 1 | 2
  /** 第二束内序号（stage=1）或第一束内序号（stage=2），从 0 起。 */
  withinStage: number
  /** 该针消耗的旧针在绞花 a+b 束内的序号（0 起，按工作方向）。 */
  bundleIndex: number
}

export interface PatternRow {
  id: string
  nodes: PatternNode[]
  note?: string
}

export interface Pattern {
  id: string
  name: string
  revision: number
  castOn: number
  rows: PatternRow[]
  createdAt: string
  updatedAt: string
}

/** One nested repeat level around an expanded operation. */
export interface RepeatStep {
  repeatId: string
  label?: string
  count: number
  /** 0-based index of this repetition inside the repeat node. */
  repeatIndex: number
  /** 1-based nesting depth. */
  depth: number
}

/** A single expanded stitch operation, in actual working order. */
export interface FlatOp {
  /** Stable within a row for a given pattern revision. */
  key: string
  nodeId: string
  kind: StitchKind
  flatIndex: number
  consume: number
  produce: number
  consumedStart: number
  consumedEnd: number
  path: RepeatStep[]
  /** 仅当该操作是绞花展开出的 K 针时存在。 */
  cable?: CableMeta
}

export interface RepeatOccurrence {
  repeatId: string
  label?: string
  count: number
  repeatIndex: number
  depth: number
  /** Flat index of the first operation in this repetition. */
  firstFlatIndex: number
  opCount: number
  firstConsumed: number
  consumedCount: number
  parentPath: RepeatStep[]
}

export interface RowFlatten {
  ops: FlatOp[]
  occurrences: RepeatOccurrence[]
  consumedTotal: number
  producedTotal: number
  storedStitches: number
  repeatNodes: number
  cableNodes: number
  maxDepth: number
  overflow: boolean
}

export type IssueCode =
  | 'cast-on-invalid'
  | 'no-rows'
  | 'repeat-invalid'
  | 'repeat-too-large'
  | 'too-deep'
  | 'overflow'
  | 'overrun'
  | 'remaining'
  | 'empty-row'
  | 'zero-output'
  | 'cable-invalid'

export interface PatternIssue {
  code: IssueCode
  severity: 'error' | 'warning'
  rowIndex: number | null
  flatIndex?: number
  path?: RepeatStep[]
  nodeId?: string
  message: string
}

export interface RowComputation {
  rowIndex: number
  rowId: string
  face: RowFace
  note?: string
  oldCount: number
  ops: FlatOp[]
  occurrences: RepeatOccurrence[]
  producedCount: number
  consumedTotal: number
  remainingOld: number
  /** First operation that needed more old stitches than were left. */
  overrun: {
    flatIndex: number
    path: RepeatStep[]
    kind: StitchKind
    needed: number
    available: number
  } | null
  expandedCount: number
  storedStitches: number
  repeatNodes: number
  cableNodes: number
  maxDepth: number
  overflow: boolean
  issues: PatternIssue[]
  ok: boolean
}

export interface PatternAnalysis {
  rows: RowComputation[]
  issues: PatternIssue[]
  valid: boolean
  totalExpanded: number
  totalStoredStitches: number
  totalRepeatNodes: number
  totalCableNodes: number
  castOn: number
  /** 针柱身份溯源（即使花样有错也尽力推导，错误行的出口可能为空）。 */
  lineage: PatternLineage
}

export type SessionStatus = 'active' | 'finished' | 'archived'

// ---------------- 针柱身份溯源（lineage） ----------------

/**
 * 一个针柱（stitch post）的来源。
 * - cast-on：起针针柱，label 为起针顺序标签（如 A、B、C…）
 * - yarn-over：挂针新产生的来源
 * - merged：D 并针合并的两个来源
 */
export type StitchOrigin =
  | { type: 'cast-on'; label: string; castIndex: number }
  | { type: 'yarn-over'; rowIndex: number; flatIndex: number }
  | { type: 'merged'; parents: StitchOrigin[] }

/** 一个新针目的完整身份：来源 + 它落在哪一行第几个产出上。 */
export interface StitchIdentity {
  /** 本行产出序号（0 起，按工作顺序）。 */
  outputIndex: number
  /** 直接来源（D 的来源为 merged，可继续向内追溯）。 */
  origin: StitchOrigin
  /** 产生该针目的行（0 起）；起针行为 -1。 */
  bornRow: number
  /** 产生该针目的操作 flatIndex；起针为 -1。 */
  bornFlatIndex: number
  /** 产生该针目的针法。 */
  bornKind: StitchKind
}

/** 一行的身份表：产出顺序的完整身份数组。 */
export interface RowLineage {
  rowIndex: number
  face: RowFace
  /** 本行入口旧针身份（按工作顺序），等于上一行产出的逆序。 */
  entry: StitchIdentity[]
  /** 本行产出身份（按工作顺序），绞花处第二束排在第一束之前。 */
  exit: StitchIdentity[]
}

export interface PatternLineage {
  /** 起针身份，按起针顺序（也是第 0 行逆序前的物理顺序）。 */
  castOn: StitchIdentity[]
  rows: RowLineage[]
}

/** 跟织时一个绞花的微步骤进度（取束 / 织第二束 / 回织第一束）。 */
export interface CableProgress {
  cableId: string
  /** 该绞花首个展开 K 针在 row.ops 中的 flatIndex。 */
  startFlatIndex: number
  first: number
  second: number
  cross: CableCross
  /** 已确认的展开针数（含取束那一步对应的针位推进，0..a+b）。 */
  confirmedSteps: number
  /** 0＝尚未取束，1＝已取束正在织第二束，2＝正在回织第一束，3＝整条完成。 */
  stage: 0 | 1 | 2 | 3
}

export interface SessionProgress {
  oldConsumed: number
  newProduced: number
  currentFlatIndex: number
  repeatCursor: RepeatStep[]
  /** 当前进行中的绞花；不在绞花内或绞花已完成时为 null。 */
  cable: CableProgress | null
}

export type KnitEventType =
  | 'start'
  | 'confirm'
  | 'undo'
  | 'turn'
  | 'turnBack'
  | 'finish'
  | 'reopen'
  | 'repair'
  | 'freeze'
  | 'archive'

export interface KnitEvent {
  id: string
  at: string
  type: KnitEventType
  rowIndex: number
  face: RowFace
  flatIndex?: number
  kind?: StitchKind
  path?: RepeatStep[]
  message: string
}

export interface KnitSession {
  id: string
  patternId: string
  patternName: string
  frozenPattern: Pattern
  frozenRevision: number
  frozenHash: string
  rowIndex: number
  opsConfirmed: number
  status: SessionStatus
  progress: SessionProgress
  /**
   * 已完成「取束」但尚未织第二束首针的绞花。
   * 取束不推进 opsConfirmed，所以单独持久化；恢复后下一次确认直接织针而不是重复取束。
   */
  heldCable: { cableId: string; flatIndex: number } | null
  events: KnitEvent[]
  startedAt: string
  updatedAt: string
}

export interface SessionView {
  rowIndex: number
  face: RowFace
  row: RowComputation
  ops: FlatOp[]
  opsConfirmed: number
  oldCount: number
  oldConsumed: number
  newProduced: number
  remainingOld: number
  remainingOps: number
  nextOp: FlatOp | null
  repeatCursor: RepeatStep[]
  rowComplete: boolean
  canTurn: boolean
  canFinish: boolean
  isLastRow: boolean
  finished: boolean
  progressPct: number
  /** 当前绞花微步骤状态（null 表示当前不在绞花内）。 */
  cable: CableProgress | null
  /** 下一次确认是绞花取束（辅助针暂置第一束），还不能织第二束。 */
  awaitingCableHold: boolean
  /** 当前操作若属于绞花，给出人可读阶段说明。 */
  cableStageLabel: string | null
}
