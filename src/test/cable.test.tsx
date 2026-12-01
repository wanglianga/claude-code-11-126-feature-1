import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { analyzePattern } from '../domain/pattern'
import {
  buildCableIdentityCheck,
  buildWideCablePanel,
  cable,
  makeRow,
  stitch,
} from '../domain/examples'
import {
  entryLabelSequence,
  exitLabelSequence,
  rootLabels,
  traceOrigin,
} from '../domain/lineage'
import { cableNotation, displaySymbol, opDisplaySymbol } from '../domain/stitches'
import {
  SessionError,
  confirmOperation,
  deriveCableProgress,
  repairSession,
  sessionView,
  startSession,
  turnRow,
  undoOperation,
} from '../domain/session'
import { setCableParams } from '../domain/edit'
import type { KnitSession, Pattern } from '../domain/types'
import { buildPatternFile, importPatternFile, parsePatternFile } from '../domain/persistence'
import { Chart } from '../components/Chart'
import { LineagePanel } from '../components/LineagePanel'

function runAll(session: KnitSession, n: number): KnitSession {
  let s = session
  for (let i = 0; i < n; i += 1) s = confirmOperation(s)
  return s
}

describe('绞花展开与消耗/产出', () => {
  it('C(2,1,前) 展开为 3 个 K 针，消耗产出均为 3，针柱按第二束→第一束换位', () => {
    const pattern = buildCableIdentityCheck()
    const analysis = analyzePattern(pattern)
    expect(analysis.valid).toBe(true)
    const row = analysis.rows[0]
    // C(2,1) = 3 个展开针 + 3 个余针 K
    expect(row.ops).toHaveLength(6)
    expect(row.consumedTotal).toBe(6)
    expect(row.producedCount).toBe(6)
    expect(row.cableNodes).toBe(1)
    const cableOps = row.ops.filter((o) => o.cable)
    expect(cableOps).toHaveLength(3)
    // 织造顺序：先第二束（bundle 2），再第一束（bundle 0、1）
    expect(cableOps.map((o) => o.cable!.bundleIndex)).toEqual([2, 0, 1])
    expect(cableOps.map((o) => o.cable!.stage)).toEqual([1, 2, 2])
    expect(cableOps.map((o) => o.consumedStart)).toEqual([2, 0, 1])
    expect(cableOps.every((o) => o.kind === 'C' && o.consume === 1 && o.produce === 1)).toBe(true)
  })

  it('身份序列：A..F 执行 C(2,1,前) 后出口为 C,A,B,D,E,F', () => {
    const analysis = analyzePattern(buildCableIdentityCheck())
    expect(exitLabelSequence(analysis.lineage, 0)).toEqual(['C', 'A', 'B', 'D', 'E', 'F'])
  })

  it('换行后从反方向接入，入口为 F,E,D,B,A,C；第五个入口可追溯到 A', () => {
    const analysis = analyzePattern(buildCableIdentityCheck())
    expect(entryLabelSequence(analysis.lineage, 1)).toEqual(['F', 'E', 'D', 'B', 'A', 'C'])
    const fifth = analysis.lineage.rows[1].entry[4]
    expect(fifth).toBeTruthy()
    expect(rootLabels(fifth.origin)).toEqual(['A'])
    expect(traceOrigin(fifth.origin)).toBe('A')
  })

  it('反面行仍按实际工作方向取束：第二行身份在反向下保持各自针柱', () => {
    const analysis = analyzePattern(buildCableIdentityCheck())
    // 第二行全 K，一对一，出口顺序与入口相同（工作方向上）
    expect(exitLabelSequence(analysis.lineage, 1)).toEqual(['F', 'E', 'D', 'B', 'A', 'C'])
  })

  it('后交叉只改变视觉上下关系，不改变身份换位结果', () => {
    const front = analyzePattern(buildCableIdentityCheck())
    const backPattern: Pattern = {
      ...buildCableIdentityCheck(),
      rows: [
        makeRow([cable(2, 1, 'back'), stitch('K'), stitch('K'), stitch('K')], 'back'),
        buildCableIdentityCheck().rows[1],
      ],
    }
    const back = analyzePattern(backPattern)
    expect(exitLabelSequence(back.lineage, 0)).toEqual(exitLabelSequence(front.lineage, 0))
    const meta = back.rows[0].ops[0].cable!
    expect(meta.cross).toBe('back')
  })

  it('绞花与并针交织：D 合并两个来源，YO 是新来源', () => {
    const analysis = analyzePattern(buildWideCablePanel())
    expect(analysis.valid).toBe(true)
    const row2 = analysis.lineage.rows[2]
    // 第 3 行：4K, YO, D, 6K —— YO 是挂针新来源，D 合并两个针柱
    const yo = row2.exit[4]
    expect(yo.origin.type).toBe('yarn-over')
    const dec = row2.exit[5]
    expect(dec.origin.type).toBe('merged')
    if (dec.origin.type === 'merged') {
      expect(dec.origin.parents).toHaveLength(2)
      expect(traceOrigin(dec.origin)).toMatch(/^\(.+\+.+\)$/)
    }
  })

  it('宽片仅中央六针绞花：边针身份不变，中央六针换位', () => {
    const analysis = analyzePattern(buildWideCablePanel())
    const exit0 = exitLabelSequence(analysis.lineage, 0)
    // 14 针：前 4 边针不动；中央 6 针 E..J（C(3,3)）→ H,I,J,E,F,G；后 4 边针不动
    expect(exit0).toEqual(['A', 'B', 'C', 'D', 'H', 'I', 'J', 'E', 'F', 'G', 'K', 'L', 'M', 'N'])
  })

  it('反面行仍按实际工作方向取束：屏幕左右不等于第一/第二束', () => {
    // 第 0 行全 K，第 1 行（WS）直接做 C(2,2,前)
    const pattern: Pattern = {
      ...buildCableIdentityCheck(),
      castOn: 4,
      rows: [
        makeRow([stitch('K'), stitch('K'), stitch('K'), stitch('K')], 'RS'),
        makeRow([cable(2, 2, 'front')], 'WS'),
      ],
    }
    const analysis = analyzePattern(pattern)
    expect(analysis.valid).toBe(true)
    // WS 入口是 RS 出口的逆序：D,C,B,A（工作顺序）
    expect(entryLabelSequence(analysis.lineage, 1)).toEqual(['D', 'C', 'B', 'A'])
    // 工作方向上第一束 = D,C；第二束 = B,A；出口顺序＝第二束再第一束
    expect(exitLabelSequence(analysis.lineage, 1)).toEqual(['B', 'A', 'D', 'C'])
    // 展开针的消耗位置：先第二束（bundle 2、3），再第一束（bundle 0、1）
    expect(analysis.rows[1].ops.map((o) => o.consumedStart)).toEqual([2, 3, 0, 1])
  })

  it('编辑旧行后，后续行的针柱身份按新结构重新推导', () => {
    const pattern = buildCableIdentityCheck()
    const before = analyzePattern(pattern)
    expect(entryLabelSequence(before.lineage, 1)[4]).toBe('A')
    // 把第 1 行的绞花拆掉换成全 K，重新分析后第 2 行入口回到自然逆序 F,E,D,C,B,A
    const edited: Pattern = {
      ...pattern,
      rows: [
        { ...pattern.rows[0], nodes: [stitch('K'), stitch('K'), stitch('K'), stitch('K'), stitch('K'), stitch('K')] },
        pattern.rows[1],
      ],
    }
    const after = analyzePattern(edited)
    expect(exitLabelSequence(after.lineage, 0)).toEqual(['A', 'B', 'C', 'D', 'E', 'F'])
    expect(entryLabelSequence(after.lineage, 1)).toEqual(['F', 'E', 'D', 'C', 'B', 'A'])
  })

  it('同一行内绞花后紧跟 D 合并：身份在换位后正确拼接，D 合并余针', () => {
    // 6 针：C(2,2,前) 消耗 4 产出 4，YO 不耗旧针产 1，D 合并最后 2 针产 1 → 6 进 6 出
    const pattern: Pattern = {
      ...buildCableIdentityCheck(),
      rows: [
        makeRow([cable(2, 2, 'front'), stitch('YO'), stitch('D')], 'cable then decrease'),
      ],
    }
    const analysis = analyzePattern(pattern)
    expect(analysis.valid).toBe(true)
    const exit = exitLabelSequence(analysis.lineage, 0)
    // 绞花出口 C,D,A,B；挂针新来源；D 合并未参与绞花的 E,F
    expect(exit).toHaveLength(6)
    expect(exit.slice(0, 4)).toEqual(['C', 'D', 'A', 'B'])
    expect(analysis.lineage.rows[0].exit[4].origin.type).toBe('yarn-over')
    expect(exit[5]).toBe('(E+F)')
    // D 操作的消耗范围落在绞花之后的两根旧针上，没有侵入绞花束
    const dOp = analysis.rows[0].ops.find((o) => o.kind === 'D')!
    expect([dOp.consumedStart, dOp.consumedEnd]).toEqual([4, 5])
  })

  it('宽片多行花样各行针数平衡，可完整跟织', () => {
    const analysis = analyzePattern(buildWideCablePanel())
    expect(analysis.valid).toBe(true)
    expect(analysis.rows.every((r) => r.consumedTotal === r.oldCount && r.producedCount === r.oldCount)).toBe(true)
    // 第 1、5 行各含一个绞花节点
    expect(analysis.rows[0].cableNodes).toBe(1)
    expect(analysis.rows[4].cableNodes).toBe(1)
  })
})

describe('绞花校验', () => {
  it('非法束针数报 cable-invalid，并钳制为可预览值', () => {
    const base = buildCableIdentityCheck()
    const bad = setCableParams(base, base.rows[0].id, base.rows[0].nodes[0].id, { first: 0 })
    expect(bad.error).toBeTruthy()
    const huge = setCableParams(base, base.rows[0].id, base.rows[0].nodes[0].id, { first: 99 })
    expect(huge.error).toBeTruthy()
  })

  it('可用旧针不足时整行报 overrun（绞花按连续 a+b 针占用）', () => {
    const pattern: Pattern = {
      ...buildCableIdentityCheck(),
      castOn: 4,
    }
    const analysis = analyzePattern(pattern)
    expect(analysis.valid).toBe(false)
    expect(analysis.rows[0].issues.some((i) => i.code === 'overrun' || i.code === 'remaining')).toBe(true)
  })

  it('绞花符号：前/后交叉显示不同符号，普通 K 不受影响', () => {
    const analysis = analyzePattern(buildCableIdentityCheck())
    const cableOp = analysis.rows[0].ops.find((o) => o.cable)!
    expect(opDisplaySymbol('RS', cableOp)).toBe('cableFront')
    expect(displaySymbol('RS', 'K')).toBe('knit')
    expect(cableNotation(2, 1, 'front')).toBe('C(2,1,前)')
    expect(cableNotation(2, 2, 'back')).toBe('C(2,2,后)')
  })
})

describe('跟织：绞花微步骤状态机', () => {
  it('取束是独立微步骤：不推进针数、不产出，未完成不能标记整条', () => {
    const session = startSession(buildCableIdentityCheck())
    // 第 1 行第一个操作就是 C(2,1) 的首针
    let view = sessionView(session)
    expect(view.awaitingCableHold).toBe(true)
    expect(view.cableStageLabel).toContain('取束')

    const held = confirmOperation(session)
    view = sessionView(held)
    // 取束不推进 opsConfirmed / 旧针消耗 / 新针产出
    expect(held.opsConfirmed).toBe(0)
    expect(view.oldConsumed).toBe(0)
    expect(view.newProduced).toBe(0)
    expect(held.heldCable).not.toBeNull()
    expect(view.awaitingCableHold).toBe(false)
    expect(held.events[held.events.length - 1].message).toContain('绞花取束')
    // 仍然停在绞花首针，但这次确认会真正织针
    expect(view.nextOp?.cable?.stepIndex).toBe(0)
  })

  it('取束 → 织第二束 b 针 → 回织第一束 a 针，逐针推进且可撤回', () => {
    let s = startSession(buildCableIdentityCheck())
    s = confirmOperation(s) // 取束（不推进）
    expect(s.opsConfirmed).toBe(0)
    s = confirmOperation(s) // 第二束第 1 针（也是最后 1 针，b=1）
    expect(s.opsConfirmed).toBe(1)
    let v = sessionView(s)
    expect(v.cable?.stage).toBe(2)
    s = confirmOperation(s) // 第一束第 1 针
    expect(s.opsConfirmed).toBe(2)
    s = confirmOperation(s) // 第一束第 2 针 → 绞花完成
    expect(s.opsConfirmed).toBe(3)
    v = sessionView(s)
    expect(v.cable).toBeNull()
    expect(v.oldConsumed).toBe(3)
    expect(v.newProduced).toBe(3)

    // 撤回最后一针回到回织第一束阶段
    s = undoOperation(s)
    expect(s.opsConfirmed).toBe(2)
    expect(sessionView(s).cable?.stage).toBe(2)
    // 再撤回两针：回织第一束的两针；撤回到第二束首针后辅助针恢复持束
    s = undoOperation(s)
    s = undoOperation(s)
    expect(s.opsConfirmed).toBe(0)
    expect(s.heldCable).not.toBeNull()
    expect(sessionView(s).awaitingCableHold).toBe(false)
    // 再撤一次才释放辅助针、取消取束
    s = undoOperation(s)
    expect(s.opsConfirmed).toBe(0)
    expect(s.heldCable).toBeNull()
    expect(s.events[s.events.length - 1].message).toContain('撤销绞花取束')
    expect(sessionView(s).awaitingCableHold).toBe(true)
  })

  it('辅助针缺束时拒绝取束', () => {
    // startSession 会因花样不平衡而拒绝，直接构造冻结会话测防御逻辑：
    const frozen = buildCableIdentityCheck()
    const s0 = startSession(frozen)
    // 手动把旧针预算改小：通过冻结花样 castOn 不影响已展开 ops，
    // 用一个消耗超过可用针的场景验证（第 1 行需要 6 针，模拟只剩 2 针）
    const tampered: KnitSession = {
      ...s0,
      frozenPattern: { ...frozen, castOn: 2 },
    }
    expect(() => confirmOperation(tampered)).toThrow(SessionError)
    expect(() => confirmOperation(tampered)).toThrow(/辅助针缺束|缺针/)
  })

  it('绞花未完成不能换向；整条完成后与普通针一样继续', () => {
    let s = startSession(buildCableIdentityCheck())
    s = confirmOperation(s) // 取束
    s = confirmOperation(s) // 织 1 针（b=1 完成）
    // 行未完成不能换向
    expect(() => turnRow(s)).toThrow(SessionError)
    // 完成整行
    const total = sessionView(s).ops.length
    s = runAll(s, total - s.opsConfirmed)
    const v = sessionView(s)
    expect(v.rowComplete).toBe(true)
    expect(v.canTurn).toBe(true)
  })

  it('中途退出恢复：heldCable 持久化，恢复后直接织第二束首针而不重复取束', () => {
    let s = startSession(buildCableIdentityCheck())
    s = confirmOperation(s) // 取束
    // 模拟刷新：JSON 往返后 heldCable 仍在
    const restored = JSON.parse(JSON.stringify(s)) as KnitSession
    const repaired = repairSession(restored)
    expect(repaired.heldCable).toEqual(s.heldCable)
    const v = sessionView(repaired)
    expect(v.awaitingCableHold).toBe(false)
    // 下一次确认直接织针，opsConfirmed 推进
    const advanced = confirmOperation(repaired)
    expect(advanced.opsConfirmed).toBe(1)
    expect(advanced.heldCable).toBeNull()
  })

  it('恢复时 heldCable 与当前针位不一致会被 repair 清除并记录事件', () => {
    const s = startSession(buildCableIdentityCheck())
    const held = confirmOperation(s) // 取束
    // 模拟异常：指针已经推进但 heldCable 残留
    const corrupted: KnitSession = {
      ...JSON.parse(JSON.stringify(held)) as KnitSession,
      opsConfirmed: 2,
    }
    const repaired = repairSession(corrupted)
    expect(repaired.heldCable).toBeNull()
    expect(repaired.events.some((e) => e.type === 'repair')).toBe(true)
    expect(sessionView(repaired).awaitingCableHold).toBe(false)
  })

  it('deriveCableProgress 正确报告当前绞花阶段', () => {
    let s = startSession(buildCableIdentityCheck())
    const row = sessionView(s).row
    expect(deriveCableProgress(row, 0)?.stage).toBe(0)
    s = confirmOperation(s) // 取束
    s = confirmOperation(s) // 织第二束 1 针 → 光标到第一束首针
    const v = sessionView(s)
    const progress = deriveCableProgress(v.row, s.opsConfirmed)
    expect(progress?.stage).toBe(2)
    expect(progress?.confirmedSteps).toBe(1)
  })
})

describe('绞花图解组件', () => {
  it('交叉带作为整体渲染，不为每针画独立小梯形，点击后高亮进入/离开针柱', async () => {
    const user = userEvent.setup()
    const analysis = analyzePattern(buildCableIdentityCheck())
    const row = analysis.rows[0]
    const { container } = render(
      <Chart row={row} lineage={analysis.lineage} />,
    )
    // 一条绞花对应一个交叉带组
    const band = container.querySelector('[data-testid="cable-band-0"]')
    expect(band).toBeTruthy()
    // 点击前没有高亮
    expect(container.querySelector('[data-cable-highlight="true"]')).toBeNull()
    await user.click(band as Element)
    // 点击后：绞花消耗的 3 个旧针柱 + 3 个产出格被高亮
    const highlighted = container.querySelectorAll('[data-cable-highlight="true"]')
    expect(highlighted.length).toBe(6)
    // 再次点击取消
    await user.click(band as Element)
    expect(container.querySelector('[data-cable-highlight="true"]')).toBeNull()
  })

  it('身份面板展示入口/出口完整序列，点选第五入口追溯到 A', async () => {
    const user = userEvent.setup()
    const analysis = analyzePattern(buildCableIdentityCheck())
    render(<LineagePanel lineage={analysis.lineage} rowIndex={1} />)
    const entry = screen.getByTestId('lineage-entry')
    const chips = entry.querySelectorAll('.identity-chip')
    expect([...chips].map((c) => c.textContent)).toEqual(['F', 'E', 'D', 'B', 'A', 'C'])
    await user.click(chips[4])
    const trace = screen.getByTestId('lineage-trace')
    expect(trace.textContent).toContain('A')
  })
})

describe('绞花持久化', () => {
  it('绞花花样与 heldCable 会话可导出再导入，身份换位保持不变', () => {
    const pattern = buildCableIdentityCheck()
    let session = startSession(pattern)
    session = confirmOperation(session) // 取束，heldCable 非空
    const file = buildPatternFile([pattern], [session])
    const parsed = parsePatternFile(JSON.stringify(file))
    expect(parsed.errors).toHaveLength(0)
    const imported = importPatternFile(parsed.value!)
    const restoredPattern = imported.patterns[0]
    const restoredSession = imported.sessions[0]
    expect(restoredPattern.rows[0].nodes[0].type).toBe('cable')
    if (restoredPattern.rows[0].nodes[0].type === 'cable') {
      expect(restoredPattern.rows[0].nodes[0]).toMatchObject({ first: 2, second: 1, cross: 'front' })
    }
    expect(restoredSession.heldCable).toEqual(session.heldCable)
    // 导入后的花样重新分析，身份换位断言保持
    const reAnalysis = analyzePattern(restoredPattern)
    expect(exitLabelSequence(reAnalysis.lineage, 0)).toEqual(['C', 'A', 'B', 'D', 'E', 'F'])
  })

  it('拒绝非法绞花参数的文件', () => {
    const bad = JSON.stringify({
      format: 'lace-pattern-file',
      version: 1,
      patterns: [
        {
          name: 'bad-cable',
          castOn: 4,
          rows: [
            {
              nodes: [
                { type: 'cable', id: 'cb1', first: 0, second: 2, cross: 'front' },
                { type: 'stitch', id: 'k1', kind: 'K' },
              ],
            },
          ],
        },
      ],
    })
    const parsed = parsePatternFile(bad)
    expect(parsed.errors.some((e) => e.includes('绞花'))).toBe(true)
  })

  it('heldCable 通过 IndexedDB 保存后可原样恢复', async () => {
    const { deleteSession, listSessions, saveSession } = await import('../domain/persistence')
    for (const s of await listSessions()) await deleteSession(s.id)
    let session = startSession(buildCableIdentityCheck())
    session = confirmOperation(session) // 取束
    expect(session.heldCable).not.toBeNull()
    await saveSession(session)
    const restored = (await listSessions()).find((s) => s.id === session.id)
    expect(restored?.heldCable).toEqual(session.heldCable)
    // 取束后进度里记录的绞花阶段为 0（待织第二束首针），往返后保持一致
    expect(restored?.progress.cable?.stage).toBe(0)
    expect(restored?.progress.oldConsumed).toBe(0)
    expect(restored?.progress.newProduced).toBe(0)
  })
})
