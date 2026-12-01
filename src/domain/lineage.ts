import type {
  FlatOp,
  Pattern,
  PatternAnalysis,
  PatternLineage,
  RowLineage,
  StitchIdentity,
  StitchOrigin,
} from './types'
import { faceForRow } from './stitches'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** 起针针柱标签：0→A，25→Z，26→A2 … */
export function castOnLabel(index: number): string {
  if (index < ALPHABET.length) return ALPHABET[index]
  return `${ALPHABET[index % ALPHABET.length]}${Math.floor(index / ALPHABET.length) + 1}`
}

function castOnIdentity(castIndex: number): StitchIdentity {
  const origin: StitchOrigin = { type: 'cast-on', label: castOnLabel(castIndex), castIndex }
  return { outputIndex: castIndex, origin, bornRow: -1, bornFlatIndex: -1, bornKind: 'K' }
}

/**
 * 逐行传播针柱身份。
 *
 * 身份数组一律按「实际工作顺序」存储：
 * - 第 0 行的入口就是起针序列 A、B、C…（起针顺序即首行工作顺序）；
 * - 每换一次行，新入口 = 上一行出口的逆序（换向从反方向接入）；
 * - 普通 K/P 一对一继承；YO 是全新来源；D 把消耗的两个来源合并；
 * - 绞花 C 的出口顺序为第二束 b 针在前、第一束 a 针在后，
 *   每个展开 K 针通过 CableMeta.bundleIndex 指回它真正消耗的束内针柱，
 *   因此不能简单按展开顺序逐个取入口针。
 */
export function buildPatternLineage(
  pattern: Pattern,
  analysis?: Pick<PatternAnalysis, 'rows'>,
): PatternLineage {
  const castOnCount = Number.isFinite(pattern.castOn) ? Math.max(0, Math.floor(pattern.castOn)) : 0
  const castOn = Array.from({ length: castOnCount }, (_, i) => castOnIdentity(i))

  const rows: RowLineage[] = []
  let prevExit: StitchIdentity[] = castOn

  pattern.rows.forEach((_row, rowIndex) => {
    const face = faceForRow(rowIndex)
    // 第 0 行从起针序列的工作方向接入；之后每行从反方向接入。
    const entry = rowIndex === 0 ? prevExit.slice() : prevExit.slice().reverse()
    const ops = analysis?.rows[rowIndex]?.ops ?? null
    const exit = ops ? deriveExit(ops, entry, rowIndex) : []
    rows.push({ rowIndex, face, entry, exit })
    prevExit = exit
  })

  return { castOn, rows }
}

/** 按一行的展开操作推导出口身份序列（工作顺序）。 */
export function deriveExit(
  ops: FlatOp[],
  entry: StitchIdentity[],
  rowIndex: number,
): StitchIdentity[] {
  const exit: StitchIdentity[] = []
  for (const op of ops) {
    if (op.kind === 'YO') {
      // 挂针：不消耗旧针，是全新的来源。
      exit.push({
        outputIndex: exit.length,
        origin: { type: 'yarn-over', rowIndex, flatIndex: op.flatIndex },
        bornRow: rowIndex,
        bornFlatIndex: op.flatIndex,
        bornKind: op.kind,
      })
      continue
    }
    if (op.kind === 'D') {
      // 并针：合并它所消耗的两个来源。
      const p1 = entry[op.consumedStart]
      const p2 = entry[op.consumedEnd]
      const parents = [p1, p2].filter(Boolean).map((id) => id.origin)
      exit.push({
        outputIndex: exit.length,
        origin: { type: 'merged', parents },
        bornRow: rowIndex,
        bornFlatIndex: op.flatIndex,
        bornKind: op.kind,
      })
      continue
    }
    // K / P / 绞花内 K：一对一，落到它实际消耗的那根入口针柱上。
    // 绞花展开针的 consumedStart 已按 bundleIndex 指向换位后的真实针柱，
    // 与展开先后顺序无关——这正是「针数相同并不能证明花样没织错」的关键。
    const source = entry[op.consumedStart]
    exit.push({
      outputIndex: exit.length,
      origin: source ? source.origin : { type: 'cast-on', label: '?', castIndex: -1 },
      bornRow: rowIndex,
      bornFlatIndex: op.flatIndex,
      bornKind: op.kind,
    })
  }
  return exit
}

/** 把来源追溯成一行紧凑文本（D 会展开成 (X+Y) 并继续向内追）。 */
export function traceOrigin(origin: StitchOrigin): string {
  if (origin.type === 'cast-on') return origin.label
  if (origin.type === 'yarn-over') return `挂针(第${origin.rowIndex + 1}行#${origin.flatIndex + 1})`
  return `(${origin.parents.map(traceOrigin).join('+')})`
}

/** 完整身份描述：最终可追到的起针标签 + 出生信息。 */
export function describeIdentity(id: StitchIdentity): string {
  const trace = traceOrigin(id.origin)
  if (id.bornRow < 0) return `起针 ${trace}`
  return `${trace}（生于第${id.bornRow + 1}行第${id.bornFlatIndex + 1}针 ${id.bornKind}）`
}

/** 列出一个身份最终追溯到的全部起针标签（D 合并可能得到多个）。 */
export function rootLabels(origin: StitchOrigin): string[] {
  if (origin.type === 'cast-on') return [origin.label]
  if (origin.type === 'yarn-over') return [traceOrigin(origin)]
  return origin.parents.flatMap(rootLabels)
}

export function entryIdentityAt(lineage: PatternLineage, rowIndex: number, workingIndex: number): StitchIdentity | null {
  const row = lineage.rows[rowIndex]
  return row?.entry[workingIndex] ?? null
}

export function exitIdentityAt(lineage: PatternLineage, rowIndex: number, workingIndex: number): StitchIdentity | null {
  const row = lineage.rows[rowIndex]
  return row?.exit[workingIndex] ?? null
}

/** 只取出口身份的标签序列，便于断言（如 C,A,B,D,E,F）。 */
export function exitLabelSequence(lineage: PatternLineage, rowIndex: number): string[] {
  return (lineage.rows[rowIndex]?.exit ?? []).map((id) => traceOrigin(id.origin))
}

export function entryLabelSequence(lineage: PatternLineage, rowIndex: number): string[] {
  return (lineage.rows[rowIndex]?.entry ?? []).map((id) => traceOrigin(id.origin))
}
