import type {
  CableProgress,
  FlatOp,
  KnitEvent,
  KnitEventType,
  KnitSession,
  Pattern,
  RepeatStep,
  RowComputation,
  SessionView,
} from './types'
import { analyzePattern, fingerprintPattern, rowBalances } from './pattern'
import { cableStageLabel, faceLabel, pathLabel, STITCH_SPEC } from './stitches'
import { genId, nowIso } from './util'

export class SessionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionError'
  }
}

export function clonePattern(pattern: Pattern): Pattern {
  const g = globalThis as { structuredClone?: <T>(v: T) => T }
  if (typeof g.structuredClone === 'function') {
    return g.structuredClone(pattern)
  }
  return JSON.parse(JSON.stringify(pattern)) as Pattern
}

function cloneSession(session: KnitSession): KnitSession {
  return JSON.parse(JSON.stringify(session)) as KnitSession
}

function makeEvent(
  session: KnitSession,
  type: KnitEventType,
  message: string,
  extra: Partial<Pick<KnitEvent, 'flatIndex' | 'kind' | 'path' | 'rowIndex' | 'face'>> = {},
): KnitEvent {
  return {
    id: genId('evt'),
    at: nowIso(),
    type,
    rowIndex: extra.rowIndex ?? session.rowIndex,
    face: extra.face ?? (session.rowIndex % 2 === 0 ? 'RS' : 'WS'),
    flatIndex: extra.flatIndex,
    kind: extra.kind,
    path: extra.path,
    message,
  }
}

export function startSession(pattern: Pattern, now = nowIso()): KnitSession {
  const analysis = analyzePattern(pattern)
  if (!analysis.valid) {
    throw new SessionError('花样还有错误，修正后才能开始跟织：' + analysis.issues[0].message)
  }
  const frozen = clonePattern(pattern)
  const hash = fingerprintPattern(frozen)
  const base: KnitSession = {
    id: genId('ses'),
    patternId: pattern.id,
    patternName: pattern.name,
    frozenPattern: frozen,
    frozenRevision: pattern.revision,
    frozenHash: hash,
    rowIndex: 0,
    opsConfirmed: 0,
    status: 'active',
    progress: { oldConsumed: 0, newProduced: 0, currentFlatIndex: 0, repeatCursor: [], cable: null },
    heldCable: null,
    events: [],
    startedAt: now,
    updatedAt: now,
  }
  const firstOp = analysis.rows[0]?.ops[0]
  base.events.push(
    makeEvent(
      base,
      'start',
      `开始跟织「${frozen.name}」，锁定版本 v${pattern.revision}（起针 ${analysis.castOn} 针，共 ${analysis.rows.length} 行）`,
    ),
  )
  base.progress.currentFlatIndex = 0
  base.progress.repeatCursor = firstOp ? firstOp.path : []
  return base
}

interface SessionRowView {
  analysis: ReturnType<typeof analyzePattern>
  row: RowComputation
}

export function sessionRowView(session: KnitSession): SessionRowView {
  const analysis = analyzePattern(session.frozenPattern)
  const row = analysis.rows[session.rowIndex] ?? analysis.rows[analysis.rows.length - 1]
  if (!row) throw new SessionError('冻结花样没有任何可用行')
  return { analysis, row }
}

export function confirmedOps(session: KnitSession, row: RowComputation): FlatOp[] {
  const n = Math.min(Math.max(0, session.opsConfirmed), row.ops.length)
  return row.ops.slice(0, n)
}

/** 找到某 flatIndex 所属绞花的首针 flatIndex（不属于绞花则返回 -1）。 */
export function cableStartAt(ops: FlatOp[], flatIndex: number): number {
  const op = ops[flatIndex]
  if (!op?.cable) return -1
  return flatIndex - op.cable.stepIndex
}

/** 根据已确认针数推导当前绞花微步骤状态（不依赖持久化字段，便于恢复与纠正）。 */
export function deriveCableProgress(row: RowComputation, opsConfirmed: number): CableProgress | null {
  if (opsConfirmed >= row.ops.length) return null
  const nextOp = row.ops[opsConfirmed]
  if (!nextOp?.cable) return null
  const meta = nextOp.cable
  const startFlatIndex = opsConfirmed - meta.stepIndex
  const confirmedSteps = meta.stepIndex
  // 下一针是第二束首针（stepIndex 0）→ 还没取束；其余按已展开针数判断阶段。
  const stage = meta.stepIndex === 0 ? 0 : meta.stage === 1 ? 1 : 2
  return {
    cableId: meta.cableId,
    startFlatIndex,
    first: meta.first,
    second: meta.second,
    cross: meta.cross,
    confirmedSteps,
    stage: stage as CableProgress['stage'],
  }
}

/** 取束微步骤的事件文案。 */
function holdEventText(op: FlatOp): string {
  const meta = op.cable!
  return `绞花取束：把工作方向上连续 ${meta.first + meta.second} 针中的第一束 ${meta.first} 针滑到辅助针（${
    meta.cross === 'front' ? '置于织物前方' : '置于织物后方'
  }），第二束 ${meta.second} 针留在左针；此步不产生新针，完成后才开始织第二束`
}

export function sessionView(session: KnitSession): SessionView {
  const { analysis, row } = sessionRowView(session)
  const done = confirmedOps(session, row)
  const oldConsumed = done.reduce((sum, op) => sum + op.consume, 0)
  const newProduced = done.reduce((sum, op) => sum + op.produce, 0)
  const rowComplete = session.opsConfirmed >= row.ops.length && row.ops.length > 0
  const nextOp = rowComplete ? null : row.ops[session.opsConfirmed] ?? null
  const lastOp = done.length > 0 ? done[done.length - 1] : null
  const repeatCursor = nextOp ? nextOp.path : lastOp ? lastOp.path : (row.ops[0]?.path ?? [])
  const cable = deriveCableProgress(row, session.opsConfirmed)
  // 下一针是绞花第二束首针且还没有完成取束时，本次确认先执行「取束」；
  // 若 heldCable 已记录取束（如刷新恢复后），则直接织第二束首针。
  const isCableStart = Boolean(nextOp?.cable && nextOp.cable.stepIndex === 0)
  const alreadyHeld = isCableStart && session.heldCable?.flatIndex === nextOp!.flatIndex
  const awaitingCableHold = isCableStart && !alreadyHeld
  const stageText = nextOp?.cable
    ? awaitingCableHold
      ? holdEventText(nextOp)
      : cableStageLabel(nextOp.cable)
    : null
  const totalOps = analysis.rows.reduce((sum, r) => sum + r.ops.length, 0)
  const opsBefore = analysis.rows
    .slice(0, session.rowIndex)
    .reduce((sum, r) => sum + r.ops.length, 0)
  const progressPct =
    totalOps === 0 ? 0 : Math.round(((opsBefore + done.length) / totalOps) * 100)
  const isLastRow = session.rowIndex === analysis.rows.length - 1
  const active = session.status === 'active'
  return {
    rowIndex: session.rowIndex,
    face: row.face,
    row,
    ops: row.ops,
    opsConfirmed: done.length,
    oldCount: row.oldCount,
    oldConsumed,
    newProduced,
    remainingOld: Math.max(0, row.oldCount - oldConsumed),
    remainingOps: Math.max(0, row.ops.length - done.length),
    nextOp,
    repeatCursor,
    rowComplete,
    canTurn: active && rowComplete && !isLastRow,
    canFinish: active && rowComplete && isLastRow,
    isLastRow,
    finished: session.status === 'finished',
    progressPct,
    cable,
    awaitingCableHold,
    cableStageLabel: stageText,
  }
}

function pushEvent(session: KnitSession, event: KnitEvent): KnitSession {
  return {
    ...session,
    events: [...session.events, event],
    updatedAt: event.at,
  }
}

function refreshProgress(session: KnitSession): KnitSession {
  const { row } = sessionRowView(session)
  const done = confirmedOps(session, row)
  const nextOp = row.ops[session.opsConfirmed]
  const last = done[done.length - 1]
  return {
    ...session,
    progress: {
      oldConsumed: done.reduce((sum, op) => sum + op.consume, 0),
      newProduced: done.reduce((sum, op) => sum + op.produce, 0),
      currentFlatIndex: Math.min(session.opsConfirmed, row.ops.length),
      repeatCursor: nextOp ? nextOp.path : last ? last.path : [],
      cable: deriveCableProgress(row, session.opsConfirmed),
    },
  }
}

function opLocator(row: RowComputation, op: FlatOp): string {
  const path = pathLabel(op.path)
  const consume =
    op.consume === 0
      ? '不消耗旧针'
      : op.consumedStart === op.consumedEnd
        ? `旧针 #${op.consumedStart + 1}`
        : `旧针 #${op.consumedStart + 1}–#${op.consumedEnd + 1}`
  const name = op.cable ? `绞花针 ${op.kind}（${cableStageLabel(op.cable)}）` : `${STITCH_SPEC[op.kind].name} ${op.kind}`
  return `${faceLabel(row.face)} · 第 ${op.flatIndex + 1}/${row.ops.length} 针 · ${name} · ${path} · ${consume}`
}

export function confirmOperation(session: KnitSession): KnitSession {
  if (session.status !== 'active') {
    throw new SessionError(
      session.status === 'finished' ? '本次跟织已完成，如需修改请先「重新打开」' : '归档的跟织只能查看',
    )
  }
  const { row } = sessionRowView(session)
  const op = row.ops[session.opsConfirmed]
  if (!op) throw new SessionError('本行所有操作都已完成，请换向进入下一行')

  // 绞花是可展开的取束 → 织第二束 → 回织第一束操作：
  // 遇到绞花首针时，第一次确认只做「取束」，不推进针数、不产出；
  // 未完成全部 a+b 针前，不能把整条绞花标记为已织。
  if (op.cable && op.cable.stepIndex === 0 && session.heldCable?.flatIndex !== op.flatIndex) {
    // 取束前核对针数：辅助针要一次拿走连续 a+b 根，可用旧针不足时直接拦截，
    // 不允许在缺束状态下开始绞花（正常情况下校验已禁止这种花样开始跟织，这里是防御性兜底）。
    const need = op.cable.first + op.cable.second
    const used = confirmedOps(session, row).reduce((sum, o) => sum + o.consume, 0)
    const available = row.oldCount - used
    if (need > available) {
      throw new SessionError(
        `辅助针缺束：绞花需要从当前工作方向连续取 ${need} 针，但可用旧针只剩 ${Math.max(0, available)} 根`,
      )
    }
    const held: KnitSession = refreshProgress({
      ...cloneSession(session),
      heldCable: { cableId: op.nodeId, flatIndex: op.flatIndex },
    })
    const event = makeEvent(held, 'confirm', holdEventText(op), {
      flatIndex: op.flatIndex,
      kind: op.kind,
      path: op.path,
    })
    return pushEvent(held, event)
  }

  const advancingHeld = session.heldCable?.flatIndex === op.flatIndex
  const next: KnitSession = {
    ...cloneSession(session),
    opsConfirmed: session.opsConfirmed + 1,
    // 取束后的第一针落下，取束状态即解除。
    heldCable: advancingHeld ? null : session.heldCable,
  }
  const refreshed = refreshProgress(next)
  const view = sessionView(refreshed)
  const after = view.nextOp
  const tail = after
    ? after.cable
      ? `下一针：${cableStageLabel(after.cable)}`
      : `下一针：${STITCH_SPEC[after.kind].name} ${after.kind} · ${pathLabel(after.path)}`
    : `本行 ${row.ops.length} 针全部完成，可换向`
  const event = makeEvent(refreshed, 'confirm', `完成 ${opLocator(row, op)}。${tail}`, {
    flatIndex: op.flatIndex,
    kind: op.kind,
    path: op.path,
  })
  return pushEvent(refreshed, event)
}

export function undoOperation(session: KnitSession): KnitSession {
  if (session.status !== 'active') throw new SessionError('当前跟织不可撤回')
  const { row } = sessionRowView(session)

  // 优先处理「取束」撤销：光标停在绞花首针且辅助针仍暂置着第一束时，
  // 这次撤回只取消取束（它本就没有推进针数），不退到上一针。
  const pendingOp = row.ops[session.opsConfirmed]
  if (
    pendingOp?.cable?.stepIndex === 0 &&
    session.heldCable?.flatIndex === pendingOp.flatIndex
  ) {
    const withoutHold: KnitSession = refreshProgress({
      ...cloneSession(session),
      heldCable: null,
    })
    const event = makeEvent(
      withoutHold,
      'undo',
      `撤销绞花取束：辅助针上的第一束 ${pendingOp.cable.first} 针退回左针，恢复到绞花开始前`,
      { flatIndex: pendingOp.flatIndex, kind: 'C', path: pendingOp.path },
    )
    return pushEvent(withoutHold, event)
  }

  if (session.opsConfirmed <= 0) {
    throw new SessionError('本行还没有可退回的操作；如需回到上一行，请用「退回上一行」')
  }
  const op = row.ops[session.opsConfirmed - 1]
  // 撤回第二束首针时，第一束仍在辅助针上：恢复暂置状态，需要再撤一次才会取消取束。
  const restoreHold =
    op.cable?.stepIndex === 0
      ? { cableId: op.nodeId, flatIndex: op.flatIndex }
      : session.heldCable
  const next: KnitSession = {
    ...cloneSession(session),
    opsConfirmed: session.opsConfirmed - 1,
    heldCable: restoreHold,
  }
  const refreshed = refreshProgress(next)
  const view = sessionView(refreshed)
  const tail = view.nextOp
    ? view.nextOp.cable
      ? `光标回到绞花：${cableStageLabel(view.nextOp.cable)}`
      : `光标回到第 ${view.nextOp.flatIndex + 1} 针 · ${pathLabel(view.nextOp.path)}`
    : ''
  const event = makeEvent(
    refreshed,
    'undo',
    `退回 ${opLocator(row, op)}；该针的旧针消耗与新针产出已撤销。${tail}`,
    { flatIndex: op.flatIndex, kind: op.kind, path: op.path },
  )
  return pushEvent(refreshed, event)
}

export function turnRow(session: KnitSession): KnitSession {
  if (session.status !== 'active') throw new SessionError('当前跟织不可换向')
  const { analysis, row } = sessionRowView(session)
  if (session.opsConfirmed < row.ops.length) {
    throw new SessionError(
      `本行还差 ${row.ops.length - session.opsConfirmed} 针未完成，未做完整行不能换向`,
    )
  }
  if (!rowBalances(row)) {
    throw new SessionError('本行消耗与旧针数不平衡，不能换向')
  }
  if (session.rowIndex >= analysis.rows.length - 1) {
    throw new SessionError('已经是最后一行，请用「完成作品」结束')
  }
  const nextRow = analysis.rows[session.rowIndex + 1]
  const next: KnitSession = {
    ...cloneSession(session),
    rowIndex: session.rowIndex + 1,
    opsConfirmed: 0,
    heldCable: null,
  }
  const refreshed = refreshProgress(next)
  const event = makeEvent(
    refreshed,
    'turn',
    `换向进入第 ${nextRow.rowIndex + 1} 行（${faceLabel(nextRow.face)}），旧针序列取上一行产出的逆序，共 ${nextRow.oldCount} 根旧针，需完成 ${nextRow.ops.length} 个操作`,
    { rowIndex: nextRow.rowIndex, face: nextRow.face },
  )
  return pushEvent(refreshed, event)
}

export function turnBackRow(session: KnitSession): KnitSession {
  if (session.status !== 'active') throw new SessionError('当前跟织不可退回上一行')
  if (session.opsConfirmed > 0) {
    throw new SessionError('本行已有操作，先把本行退回到行首才能退回上一行')
  }
  if (session.rowIndex <= 0) throw new SessionError('已经是第一行')
  const { analysis } = sessionRowView(session)
  const prev = analysis.rows[session.rowIndex - 1]
  const next: KnitSession = {
    ...cloneSession(session),
    rowIndex: session.rowIndex - 1,
    opsConfirmed: prev.ops.length,
    heldCable: null,
  }
  const refreshed = refreshProgress(next)
  const event = makeEvent(
    refreshed,
    'turnBack',
    `退回第 ${prev.rowIndex + 1} 行（${faceLabel(prev.face)}）行尾进行纠正；该行需重新确认后才能再次换向`,
    { rowIndex: prev.rowIndex, face: prev.face },
  )
  return pushEvent(refreshed, event)
}

export function finishSession(session: KnitSession, note?: string): KnitSession {
  if (session.status !== 'active') throw new SessionError('当前跟织不能标记完成')
  const { analysis, row } = sessionRowView(session)
  const isLast = session.rowIndex === analysis.rows.length - 1
  if (!isLast) throw new SessionError('还没到最后一行，不能标记完成')
  if (session.opsConfirmed < row.ops.length) {
    throw new SessionError(`最后一行还差 ${row.ops.length - session.opsConfirmed} 针未完成`)
  }
  const next: KnitSession = { ...cloneSession(session), status: 'finished' }
  const event = makeEvent(
    next,
    'finish',
    `完成作品「${session.patternName}」（冻结版本 v${session.frozenRevision}）${note ? '：' + note : ''}`,
    { rowIndex: session.rowIndex },
  )
  return pushEvent(next, event)
}

export function reopenSession(session: KnitSession): KnitSession {
  if (session.status !== 'finished') throw new SessionError('只有已完成的跟织可以重新打开')
  const next: KnitSession = { ...cloneSession(session), status: 'active' }
  return pushEvent(
    next,
    makeEvent(next, 'reopen', '重新打开已完成的跟织，可继续纠正或标记完成'),
  )
}

export function archiveSession(session: KnitSession): KnitSession {
  if (session.status === 'archived') return session
  const next: KnitSession = { ...cloneSession(session), status: 'archived' }
  return pushEvent(next, makeEvent(next, 'archive', '归档本次跟织（只读）'))
}

/** Occurrence path for an explicit flat position, used by locator previews. */
export function repeatPathAt(row: RowComputation, flatIndex: number): RepeatStep[] {
  const op = row.ops[flatIndex]
  return op ? op.path : []
}

export function isSessionFrozenStale(session: KnitSession, draft: Pattern): boolean {
  if (draft.id !== session.patternId) return false
  return fingerprintPattern(draft) !== session.frozenHash
}

/**
 * 中途退出再恢复时校正绞花暂置状态：heldCable 必须正好指向当前光标处的绞花首针。
 * 不一致（旧版本数据、异常中断）时清除残留暂置并记录 repair 事件，
 * 让织作者重新执行取束，而不是在辅助针缺束的情况下继续织。
 */
export function repairSession(session: KnitSession): KnitSession {
  if (!session.heldCable) return session
  const { row } = sessionRowView(session)
  const op = row.ops[session.opsConfirmed]
  const valid = op?.cable?.stepIndex === 0 && session.heldCable.flatIndex === op.flatIndex
  if (valid) return session
  const repaired: KnitSession = { ...cloneSession(session), heldCable: null }
  return pushEvent(
    repaired,
    makeEvent(repaired, 'repair', '恢复时发现绞花辅助针暂置状态与当前针位不一致，已清除残留状态；请重新取束后再织'),
  )
}
