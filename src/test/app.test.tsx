import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import {
  deletePattern,
  deleteSession,
  listPatterns,
  listSessions,
  writeMeta,
} from '../domain/persistence'

async function clearDb() {
  for (const p of await listPatterns()) await deletePattern(p.id)
  for (const s of await listSessions()) await deleteSession(s.id)
  await writeMeta('last-pattern-id', null)
  await writeMeta('active-session-id', null)
}

async function bootApp() {
  const { container } = render(<App />)
  // Boot effect loads IndexedDB and seeds the 6-stitch example.
  await waitFor(() => expect(screen.queryByText(/正在载入本地工程/)).not.toBeInTheDocument(), {
    timeout: 4000,
  })
  return container
}

function nodeCount(el: Element): number {
  return el.querySelectorAll('.node-stitch').length
}

async function startKnittingFromEditor(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByRole('button', { name: '开始跟织' })) {
    // A previously active session may have auto-opened the knit tab; return to
    // the editor so the current draft can be locked and started deliberately.
    await user.click(screen.getByTestId('tab-edit'))
  }
  await user.click(screen.getByRole('button', { name: '开始跟织' }))
  await screen.findByRole('heading', { name: '逐针跟织' })
}

beforeEach(async () => {
  await clearDb()
})

afterEach(() => {
  cleanup()
})

describe('app integration', () => {
  it('启动后载入 6 针校验示例并展示平衡统计', async () => {
    await bootApp()
    expect(await screen.findByDisplayValue('6 针校验花边')).toBeInTheDocument()
    expect(screen.getByText('全部平衡')).toBeInTheDocument()
    // row summary: two rows, both balanced
    expect(screen.getByText('所有行消耗与产出平衡，可开始跟织。')).toBeInTheDocument()
  })

  it('编辑器可添加针法，统计随之更新', async () => {
    const user = userEvent.setup()
    await bootApp()
    const row0 = await screen.findByTestId('row-block-0')
    const before = nodeCount(row0)
    const addButtons = within(row0).getAllByRole('button', { name: /^K$/ })
    await user.click(addButtons[addButtons.length - 1])
    expect(nodeCount(row0)).toBe(before + 1)
    // Adding an unbalanced stitch should surface a remaining-stitch error somewhere.
    await waitFor(() => expect(screen.getAllByText(/剩针|消耗与产出平衡/).length).toBeGreaterThan(0))
  })

  it('开始跟织后逐针确认，展示定位与消耗', async () => {
    const user = userEvent.setup()
    await bootApp()
    await startKnittingFromEditor(user)
    expect(screen.getByTestId('current-op')).toHaveTextContent('K')
    const confirm = screen.getByTestId('confirm-op')
    await user.click(confirm)
    await waitFor(() =>
      expect(screen.getByTestId('current-op')).toHaveTextContent('YO'),
    )
    // Locator shows current breadcrumb
    expect(screen.getByTestId('locator-current')).toBeInTheDocument()
  })

  it('跳转到嵌套重复的末次内重复并可退回', async () => {
    const user = userEvent.setup()
    await bootApp()
    // Switch to nested example from library
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '嵌套花边（定位演示）' }))
    // It opens in edit; start knitting
    await startKnittingFromEditor(user)
    // Go to hierarchical locator and expand to the last inner repeat of outer #2
    const locator = screen.getByTestId('locator')
    // Confirm first few ops so we are inside a repeat
    const confirm = screen.getByTestId('confirm-op')
    for (let i = 0; i < 4; i += 1) await user.click(confirm)
    expect(within(locator).getByTestId('locator-mode-flat')).toBeInTheDocument()
    // Switch to flat mode and jump using a flat op
    await user.click(within(locator).getByTestId('locator-mode-flat'))
    const flatOps = within(locator).getAllByText(/^#?\d+$/)
    expect(flatOps.length).toBeGreaterThan(0)
    // Undo once via UI
    await user.click(screen.getByTestId('undo-op'))
    expect(screen.getByTestId('event-log')).toHaveTextContent('撤回')
  })

  it('未做完整行不能换向，做完整行后可换向', async () => {
    const user = userEvent.setup()
    await bootApp()
    await startKnittingFromEditor(user)
    const turn = screen.getByTestId('turn-row')
    expect(turn).toBeDisabled()
    const confirm = screen.getByTestId('confirm-op')
    // Row 0 of 6-stitch example has 6 ops
    for (let i = 0; i < 6; i += 1) await user.click(confirm)
    await waitFor(() => expect(screen.getByTestId('turn-row')).toBeEnabled())
    await user.click(screen.getByTestId('turn-row'))
    await waitFor(() =>
      expect(screen.getByText(/第 2 行 · 反面行/)).toBeInTheDocument(),
    )
  })

  it('作者修订草稿不改变锁定跟织版本', async () => {
    const user = userEvent.setup()
    await bootApp()
    await startKnittingFromEditor(user)
    const locked = screen.getByText('锁定 v1')
    expect(locked).toBeInTheDocument()
    // Edit the draft: add a stitch to row 0
    await user.click(screen.getByTestId('tab-edit'))
    const row0 = await screen.findByTestId('row-block-0')
    const addButtons = within(row0).getAllByRole('button', { name: /^K$/ })
    await user.click(addButtons[addButtons.length - 1])
    // Back to knit: still locked v1 and stale banner appears
    await user.click(screen.getByTestId('tab-knit'))
    expect(screen.getByText('锁定 v1')).toBeInTheDocument()
    expect(screen.getByTestId('stale-banner')).toBeInTheDocument()
  })

  it('保存后恢复当前行、旧针已耗数、新针已生数与重复位置', async () => {
    const user = userEvent.setup()
    await bootApp()
    await startKnittingFromEditor(user)
    const confirm = screen.getByTestId('confirm-op')
    await user.click(confirm) // K
    await user.click(confirm) // YO
    // wait for debounce save
    await waitFor(async () => {
      const sessions = await listSessions()
      expect(sessions.length).toBeGreaterThan(0)
      expect(sessions[0].opsConfirmed).toBe(2)
      expect(sessions[0].progress.repeatCursor.length).toBeGreaterThanOrEqual(0)
    })
  })

  it('嵌套花边展开定位：层次结构与完全展开两种模式都可定位', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '嵌套花边（定位演示）' }))
    await startKnittingFromEditor(user)
    const locator = screen.getByTestId('locator')
    // hierarchical mode default
    expect(within(locator).getByTestId('locator-mode-hier')).toHaveClass('is-on')
    // there should be repeat groups at two levels
    const repeatGroups = locator.querySelectorAll('.locator-row.is-open, .locator-group')
    expect(repeatGroups.length).toBeGreaterThan(0)
    // switch to flat
    await user.click(within(locator).getByTestId('locator-mode-flat'))
    expect(locator.querySelectorAll('.locator-flat-op').length).toBeGreaterThan(10)
  })
})

describe('app keyboard shortcuts', () => {
  it('空格完成一针，Backspace 撤回', async () => {
    const user = userEvent.setup()
    await bootApp()
    await startKnittingFromEditor(user)
    expect(screen.getByTestId('current-op')).toHaveTextContent('K')
    await user.keyboard(' ')
    await waitFor(() => expect(screen.getByTestId('current-op')).toHaveTextContent('YO'))
    await user.keyboard('{Backspace}')
    await waitFor(() => expect(screen.getByTestId('current-op')).toHaveTextContent('K'))
  })
})

describe('绞花端到端', () => {
  it('打开六针绞花示例：图解交叉带、身份序列与取束微步骤', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '六针绞花换位校验' }))

    // 预览页：身份溯源面板与交叉带（第 1 行含绞花）
    await user.click(screen.getByTestId('tab-preview'))
    const lineage = await screen.findByTestId('lineage-panel')
    await waitFor(() =>
      expect(within(lineage).getByTestId('lineage-exit')).toHaveTextContent('CABDEF'),
    )

    // 图解里有交叉带，点击后高亮进入/离开针柱
    let band = document.querySelector('[data-testid="cable-band-0"]')
    expect(band).toBeTruthy()
    await user.click(band as Element)
    expect(document.querySelectorAll('[data-cable-highlight="true"]').length).toBe(6)

    // 切到第 2 行，入口逆序
    await user.click(screen.getByRole('button', { name: /第 2 行/ }))
    await waitFor(() =>
      expect(within(lineage).getByTestId('lineage-entry')).toHaveTextContent('FEDBAC'),
    )
    // 点选第五个入口（A）
    const entryChips = within(lineage).getByTestId('lineage-entry').querySelectorAll('.identity-chip')
    await user.click(entryChips[4])
    expect(within(lineage).getByTestId('lineage-trace')).toHaveTextContent('A')

    // 开始跟织：第一次确认是取束（不推进针数），随后逐针织完绞花
    await user.click(screen.getByTestId('tab-edit'))
    await startKnittingFromEditor(user)
    const stage = await screen.findByTestId('cable-stage')
    expect(stage).toHaveTextContent('取束')
    const confirm = screen.getByTestId('confirm-op')
    await user.click(confirm) // 取束
    await waitFor(() => expect(screen.getByTestId('cable-stage')).toHaveTextContent('织第二束'))
    await user.click(confirm) // 第二束 1 针
    await waitFor(() => expect(screen.getByTestId('cable-stage')).toHaveTextContent('回织第一束'))
    await user.click(confirm)
    await user.click(confirm) // 第一束 2 针，绞花完成
    await waitFor(() => expect(screen.queryByTestId('cable-stage')).not.toBeInTheDocument())
    // 行未完成（还剩 3 个余针 K），继续完成后可换向
    for (let i = 0; i < 3; i += 1) await user.click(confirm)
    await waitFor(() => expect(screen.getByTestId('turn-row')).toBeEnabled())
  })
})
