import { useState } from 'react'
import type { PatternLineage, StitchIdentity } from '../domain/types'
import { describeIdentity, entryIdentityAt, traceOrigin } from '../domain/lineage'
import { faceLabel } from '../domain/stitches'

interface LineagePanelProps {
  lineage: PatternLineage
  rowIndex: number
  /** 图解里点选的入口旧针工作序号（0 起）。 */
  selectedEntry?: number | null
}

function IdentityChip({ id, active, onClick }: { id: StitchIdentity; active?: boolean; onClick?: () => void }) {
  const tag = traceOrigin(id.origin)
  return (
    <button
      type="button"
      className={`identity-chip ${active ? 'is-active' : ''}`}
      onClick={onClick}
      title={describeIdentity(id)}
    >
      {tag}
    </button>
  )
}

/**
 * 针柱身份溯源面板：
 * 展示每行入口（按工作顺序）与出口的完整身份序列，支持点选某根入口针柱追溯到起针标签。
 * 绞花换位后出口顺序会与入口不同；D 并针的身份显示为 (X+Y)。
 */
export function LineagePanel({ lineage, rowIndex, selectedEntry = null }: LineagePanelProps) {
  const row = lineage.rows[rowIndex]
  const [pick, setPick] = useState<number | null>(selectedEntry ?? null)
  if (!row) return null

  const picked = pick !== null ? entryIdentityAt(lineage, rowIndex, pick) : null

  return (
    <div className="panel" data-testid="lineage-panel">
      <div className="panel-head">
        <h2>针柱身份溯源</h2>
        <span className={`badge ${row.face === 'RS' ? 'badge-rs' : 'badge-ws'}`}>
          第 {rowIndex + 1} 行 · {faceLabel(row.face)}
        </span>
      </div>
      <div className="panel-body stack">
        <div className="helper-text">
          起针针柱按工作顺序命名 A、B、C…；换行后入口取上一行出口的<b>逆序</b>。
          K/P 一对一继承、YO 为新来源、D 合并两个来源（显示为 <code>(X+Y)</code>）、绞花只换位不改变针柱本身。
        </div>

        <div>
          <div className="lineage-caption">入口身份（本行旧针，按实际工作方向）</div>
          <div className="identity-seq" data-testid="lineage-entry">
            {row.entry.map((id, j) => (
              <IdentityChip
                key={`e-${j}`}
                id={id}
                active={pick === j}
                onClick={() => setPick(pick === j ? null : j)}
              />
            ))}
          </div>
        </div>

        <div>
          <div className="lineage-caption">出口身份（本行新针，按实际工作方向）</div>
          <div className="identity-seq" data-testid="lineage-exit">
            {row.exit.map((id, j) => (
              <IdentityChip key={`x-${j}`} id={id} onClick={() => setPick(null)} />
            ))}
          </div>
        </div>

        {picked ? (
          <div className="issue issue-info" data-testid="lineage-trace">
            <span className="issue-icon">⌁</span>
            <div>
              <div>
                入口第 {(pick ?? 0) + 1} 根旧针 → <b>{traceOrigin(picked.origin)}</b>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                {describeIdentity(picked)}
              </div>
            </div>
          </div>
        ) : null}

        <div className="helper-text">
          提示：图解里点击下方任意旧针柱，或点击绞花交叉带，都能在这里核对它「进入」与「离开」的针柱身份。
        </div>
      </div>
    </div>
  )
}

/** 供测试直接断言标签序列。 */
export function rowEntryTags(lineage: PatternLineage, rowIndex: number): string[] {
  return (lineage.rows[rowIndex]?.entry ?? []).map((id) => traceOrigin(id.origin))
}

export function rowExitTags(lineage: PatternLineage, rowIndex: number): string[] {
  return (lineage.rows[rowIndex]?.exit ?? []).map((id) => traceOrigin(id.origin))
}
