import { useEffect, useMemo, useState } from 'react'
import type { CableMeta, FlatOp, PatternLineage, RowComputation } from '../domain/types'
import {
  chartDirection,
  faceLabel,
  pathLabel,
  SYMBOL_LABEL,
  STITCH_SPEC,
  cableNotation,
  opDisplaySymbol,
} from '../domain/stitches'
import { traceOrigin } from '../domain/lineage'
import { StitchGlyph } from './StitchGlyph'

interface ChartProps {
  row: RowComputation
  /** Number of confirmed operations. Cells below are "done"; the one at this index is "current". */
  confirmed?: number
  onSelectOp?: (flatIndex: number) => void
  /** 点击下方旧针条（入口针柱）时回调，参数为本行工作顺序序号。 */
  onSelectOld?: (workingIndex: number) => void
  /** 提供身份溯源时，旧针条与产出格会标出可追溯标签（A、B、挂针…）。 */
  lineage?: PatternLineage
  maxCells?: number
}

const COLOR_DONE = '#4f7a4a'
const COLOR_CURRENT = '#b0553f'
const CABLE_UNDER = 'rgba(96, 108, 126, 0.30)'
const CABLE_FRONT_FILL = 'rgba(176, 85, 63, 0.20)'
const CABLE_BACK_FILL = 'rgba(63, 100, 125, 0.20)'

function bandTint(index: number, active: boolean): { fill: string; stroke: string } {
  if (active) return { fill: 'rgba(176, 85, 63, 0.22)', stroke: '#b0553f' }
  const palette = [
    { fill: 'rgba(181, 138, 60, 0.16)', stroke: 'rgba(181, 138, 60, 0.55)' },
    { fill: 'rgba(63, 100, 125, 0.14)', stroke: 'rgba(63, 100, 125, 0.5)' },
    { fill: 'rgba(95, 122, 90, 0.14)', stroke: 'rgba(95, 122, 90, 0.5)' },
  ]
  return palette[index % palette.length]
}

interface CableGroup {
  cableId: string
  startFlat: number
  first: number
  second: number
  cross: 'front' | 'back'
  ops: FlatOp[]
  /** 绞花消耗的旧针工作序号区间。 */
  oldStart: number
  oldEnd: number
}

/** 把连续属于同一绞花的展开针分组成交叉带。 */
function groupCables(ops: FlatOp[]): Map<number, CableGroup> {
  const groups = new Map<number, CableGroup>()
  let i = 0
  while (i < ops.length) {
    const op = ops[i]
    if (!op.cable) {
      i += 1
      continue
    }
    const meta: CableMeta = op.cable
    const start = i - meta.stepIndex
    const groupOps = ops.slice(start, start + meta.first + meta.second)
    const oldStart = start < ops.length ? Math.min(...groupOps.map((o) => o.consumedStart)) : op.consumedStart
    groups.set(start, {
      cableId: meta.cableId,
      startFlat: start,
      first: meta.first,
      second: meta.second,
      cross: meta.cross,
      ops: groupOps,
      oldStart,
      oldEnd: oldStart + meta.first + meta.second - 1,
    })
    i = start + meta.first + meta.second
  }
  return groups
}

export function Chart({
  row,
  confirmed = 0,
  onSelectOp,
  onSelectOld,
  lineage,
  maxCells = 900,
}: ChartProps) {
  const ops = row.ops
  const face = row.face
  const dir = chartDirection(face)
  const n = row.oldCount
  const m = ops.length
  const truncated = m > maxCells
  const shownOps = truncated ? ops.slice(0, maxCells) : ops
  const [selectedCable, setSelectedCable] = useState<number | null>(null)

  const cableGroups = useMemo(() => groupCables(ops), [ops])
  const cableByFlat = useMemo(() => {
    const map = new Map<number, CableGroup>()
    for (const group of cableGroups.values()) {
      for (const op of group.ops) map.set(op.flatIndex, group)
    }
    return map
  }, [cableGroups])

  // 切换行时清空交叉带选中态，避免把上一行的高亮带到新行。
  useEffect(() => {
    setSelectedCable(null)
  }, [row.rowId])

  const cellW = m > 60 || n > 60 ? 32 : m > 30 || n > 30 ? 40 : 50
  const pad = 26
  const innerW = Math.max(n, m, 1) * cellW
  const width = innerW + pad * 2
  const outStep = m > 0 ? innerW / m : cellW
  const oldStep = n > 0 ? innerW / n : cellW

  const marginTop = 52
  const outH = cellW
  const yOut = marginTop
  const yBand = yOut + outH
  const bandH = 40
  const yOld = yBand + bandH
  const oldH = Math.max(34, cellW - 8)
  const yBottom = yOld + oldH
  const height = yBottom + 40

  // Physical column for an old-stitch working index. RS works right-to-left.
  const oldPhys = (j: number) => (dir === 'rtl' ? n - 1 - j : j)
  const outPhys = (i: number) => (dir === 'rtl' ? m - 1 - i : i)
  const oldXc = (j: number) => pad + (oldPhys(j) + 0.5) * oldStep
  const outXc = (i: number) => pad + (outPhys(i) + 0.5) * outStep

  const gapX = (workingIndex: number) => {
    if (n === 0) return pad + innerW / 2
    const j = workingIndex
    if (dir === 'rtl') return pad + (n - j) * oldStep
    return pad + j * oldStep
  }

  const arrowY = marginTop - 24
  const arrowPath =
    dir === 'rtl'
      ? `M${pad + innerW - 6} ${arrowY} L${pad + 6} ${arrowY}`
      : `M${pad + 6} ${arrowY} L${pad + innerW - 6} ${arrowY}`
  const arrowHead =
    dir === 'rtl'
      ? `M${pad + 6} ${arrowY} L${pad + 17} ${arrowY - 6} L${pad + 17} ${arrowY + 6} Z`
      : `M${pad + innerW - 6} ${arrowY} L${pad + innerW - 17} ${arrowY - 6} L${pad + innerW - 17} ${arrowY + 6} Z`

  const entryLabels = lineage?.rows[row.rowIndex]?.entry
  const exitLabels = lineage?.rows[row.rowIndex]?.exit
  const labelOf = (seq: { origin: Parameters<typeof traceOrigin>[0] }[] | undefined, idx: number): string | null => {
    const id = seq?.[idx]
    return id ? traceOrigin(id.origin) : null
  }

  if (m === 0) {
    return <div className="empty-state">这一行还没有任何操作。</div>
  }

  // 绞花带的高亮集合：选中的绞花进入/离开的全部针柱。
  const highlightOld = new Set<number>()
  const highlightOut = new Set<number>()
  const selectedGroup = selectedCable !== null ? cableGroups.get(selectedCable) ?? null : null
  if (selectedGroup) {
    for (let j = selectedGroup.oldStart; j <= selectedGroup.oldEnd; j += 1) highlightOld.add(j)
    for (let i = selectedGroup.startFlat; i < selectedGroup.startFlat + selectedGroup.first + selectedGroup.second; i += 1) {
      highlightOut.add(i)
    }
  }

  /** 一条束带的四边形：旧针侧（下）若干列 → 产出侧（上）若干列。 */
  const bandPath = (oldFrom: number, oldTo: number, outFrom: number, outTo: number) => {
    const x1 = outXc(outFrom) - Math.min(outStep, cellW) / 2 + 3
    const x2 = outXc(outTo) + Math.min(outStep, cellW) / 2 - 3
    const x3 = oldXc(oldTo) + oldStep / 2 - 3
    const x4 = oldXc(oldFrom) - oldStep / 2 + 3
    const xs = [x1, x2, x3, x4]
    const left = Math.min(...xs)
    const right = Math.max(...xs)
    return {
      d: `M${x1} ${yBand} L${x2} ${yBand} L${x3} ${yOld} L${x4} ${yOld} Z`,
      left,
      right,
    }
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`第 ${row.rowIndex + 1} 行 ${faceLabel(face)} 图解，${dir === 'rtl' ? '从右往左' : '从左往右'}读，共 ${m} 个操作`}
      style={{ display: 'block' }}
    >
      <defs>
        <marker id="chartArrow" markerWidth="4" markerHeight="4" refX="2" refY="2" orient="auto">
          <path d="M0,0 L4,2 L0,4 Z" fill="#8a7d70" />
        </marker>
      </defs>

      {/* Reading-direction arrow + label */}
      <g>
        <path d={arrowPath} stroke="#8a7d70" strokeWidth={1.4} strokeDasharray="3 4" fill="none" />
        <path d={arrowHead} fill="#8a7d70" />
        <text
          x={width / 2}
          y={marginTop - 30}
          textAnchor="middle"
          fontSize={12}
          fill="#6f6459"
          fontFamily="var(--mono)"
        >
          {faceLabel(face)} · {dir === 'rtl' ? '从右往左读 ←' : '从左往右读 →'}
        </text>
      </g>

      {/* Old-stitch strip (bottom) */}
      <g>
        {Array.from({ length: n }).map((_, j) => {
          const x = oldXc(j) - oldStep / 2 + 2
          const consumedByDone = j < doneConsumedMax(shownOps, confirmed)
          const inCurrent = currentOldRange(shownOps, confirmed)
          const isCurrentRange = inCurrent && j >= inCurrent[0] && j <= inCurrent[1]
          const isCableHighlight = highlightOld.has(j)
          const fill = isCableHighlight
            ? 'rgba(176,85,63,0.22)'
            : isCurrentRange
              ? 'rgba(176,85,63,0.18)'
              : consumedByDone
                ? 'rgba(79,122,74,0.13)'
                : '#fbf6ec'
          const tag = labelOf(entryLabels, j)
          return (
            <g
              key={`old-${j}`}
              onClick={onSelectOld ? () => onSelectOld(j) : undefined}
              style={onSelectOld ? { cursor: 'pointer' } : undefined}
            >
              <title>
                {`入口旧针 #${j + 1}（工作顺序）${tag ? `，身份追溯：${tag}` : ''}`}
              </title>
              <rect
                x={x}
                y={yOld}
                width={oldStep - 4}
                height={oldH}
                rx={5}
                fill={fill}
                stroke={isCableHighlight ? '#b0553f' : isCurrentRange ? '#b0553f' : '#cdbfa8'}
                strokeWidth={isCableHighlight ? 2 : isCurrentRange ? 1.6 : 1}
                data-testid={`old-cell-${j}`}
                data-cable-highlight={isCableHighlight ? 'true' : undefined}
              />
              <text
                x={x + (oldStep - 4) / 2}
                y={yOld + oldH / 2 + (tag ? 0 : 4)}
                textAnchor="middle"
                fontSize={Math.max(9, cellW * 0.24)}
                fill={isCableHighlight ? '#7c3726' : '#5a4f45'}
                fontFamily="var(--mono)"
              >
                #{j + 1}
              </text>
              {tag ? (
                <text
                  x={x + (oldStep - 4) / 2}
                  y={yOld + oldH - 5}
                  textAnchor="middle"
                  fontSize={Math.max(8, cellW * 0.2)}
                  fill="#8a5a2b"
                  fontWeight={700}
                  fontFamily="var(--mono)"
                >
                  {tag.length > 6 ? '…' : tag}
                </text>
              ) : null}
            </g>
          )
        })}
      </g>

      {/* Consumption bands */}
      <g>
        {shownOps.map((op, i) => {
          const active = i === confirmed
          const done = i < confirmed
          const tint = bandTint(i, active)
          const xOut = outXc(i)
          const halfOut = Math.min(outStep, cellW) / 2 - 3
          const group = cableByFlat.get(op.flatIndex)

          // 绞花针不画独立小梯形：整条绞花统一画成交叉带，避免 a+b 个互不相关的方块。
          if (group) {
            // 只在该绞花第一针处绘制一次整条交叉带。
            if (op.flatIndex !== group.startFlat) return null
            const g = group
            const isSelected = selectedCable === g.startFlat
            const a = g.first
            const b = g.second
            const base = g.oldStart
            // 第一束旧针 base..base+a-1 → 产出列 start+a .. start+a+b-1（回织第一束）
            const bandA = bandPath(base, base + a - 1, g.startFlat + b, g.startFlat + a + b - 1)
            // 第二束旧针 base+a..base+a+b-1 → 产出列 start .. start+b-1（先织第二束）
            const bandB = bandPath(base + a, base + a + b - 1, g.startFlat, g.startFlat + b - 1)
            const frontFill = g.cross === 'front' ? CABLE_FRONT_FILL : CABLE_BACK_FILL
            // 前交叉：第一束 A 压在 B 上方；后交叉：B 压在 A 上方。
            const under = g.cross === 'front' ? bandB : bandA
            const over = g.cross === 'front' ? bandA : bandB
            const midX = (bandA.left + bandA.right) / 2
            return (
              <g
                key={`cable-${g.cableId}`}
                opacity={done ? 0.55 : 1}
                onClick={() => setSelectedCable(isSelected ? null : g.startFlat)}
                style={{ cursor: 'pointer' }}
                data-testid={`cable-band-${g.startFlat}`}
              >
                <title>
                  {`${cableNotation(a, b, g.cross)}：第一束 ${a} 针暂置辅助针，先织第二束 ${b} 针再回织第一束；` +
                    `点击高亮它进入的旧针 #${base + 1}–#${base + a + b} 与离开的新针第 ${g.startFlat + 1}–${g.startFlat + a + b} 针`}
                </title>
                {/* 被压在下方的束：虚线描边 */}
                <path d={under.d} fill={CABLE_UNDER} stroke="#6c7686" strokeWidth={1.2} strokeDasharray="5 4" />
                {/* 压在上方的束：实心带 */}
                <path
                  d={over.d}
                  fill={frontFill}
                  stroke={isSelected ? COLOR_CURRENT : g.cross === 'front' ? '#b0553f' : '#3f647d'}
                  strokeWidth={isSelected ? 2.4 : 1.6}
                />
                <text
                  x={midX}
                  y={(yBand + yOld) / 2 + 3}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={700}
                  fill="#5a4f45"
                  fontFamily="var(--mono)"
                >
                  {cableNotation(a, b, g.cross)}
                </text>
              </g>
            )
          }

          if (op.consume === 0) {
            const gx = gapX(op.consumedStart)
            return (
              <g key={`band-${op.flatIndex}`} opacity={done ? 0.5 : 1}>
                <path
                  d={`M${xOut - halfOut} ${yBand} L${xOut + halfOut} ${yBand} L${gx + 2} ${yOld} L${gx - 2} ${yOld} Z`}
                  fill="none"
                  stroke={active ? COLOR_CURRENT : '#b9a98f'}
                  strokeWidth={active ? 1.8 : 1.1}
                  strokeDasharray="4 3"
                />
                <circle cx={gx} cy={yOld - 6} r={3.5} fill={active ? COLOR_CURRENT : '#c9bda6'} />
              </g>
            )
          }
          const p1 = oldXc(op.consumedStart)
          const p2 = oldXc(op.consumedEnd)
          const left = Math.min(p1, p2) - oldStep / 2 + 3
          const right = Math.max(p1, p2) + oldStep / 2 - 3
          return (
            <g key={`band-${op.flatIndex}`} opacity={done ? 0.42 : 1}>
              <path
                d={`M${xOut - halfOut} ${yBand} L${xOut + halfOut} ${yBand} L${right} ${yOld} L${left} ${yOld} Z`}
                fill={tint.fill}
                stroke={tint.stroke}
                strokeWidth={active ? 1.8 : 1}
              />
              {op.consume > 1 ? (
                <text
                  x={(left + right) / 2}
                  y={yBand + bandH / 2 + 4}
                  textAnchor="middle"
                  fontSize={10}
                  fill={active ? '#7c3726' : '#6f6459'}
                  fontFamily="var(--mono)"
                >
                  ×{op.consume}
                </text>
              ) : null}
            </g>
          )
        })}
      </g>

      {/* Output strip (top) */}
      <g>
        {shownOps.map((op, i) => {
          const active = i === confirmed
          const done = i < confirmed
          const symbol = opDisplaySymbol(face, op)
          const x = outXc(i) - Math.min(outStep, cellW) / 2 + 2
          const w = Math.min(outStep, cellW) - 4
          const headerH = Math.max(12, cellW * 0.32)
          const glyphSize = Math.min(w - 8, outH - headerH - 6)
          const kindLabel = op.cable ? 'C' : op.kind
          const isCableHighlight = highlightOut.has(op.flatIndex)
          const exitTag = labelOf(exitLabels, op.flatIndex)
          return (
            <g
              key={`out-${op.flatIndex}`}
              onClick={onSelectOp ? () => onSelectOp(op.flatIndex) : undefined}
              style={onSelectOp ? { cursor: 'pointer' } : undefined}
            >
              <title>
                {`第 ${op.flatIndex + 1} 针：${op.cable ? cableNotation(op.cable.first, op.cable.second, op.cable.cross) + ' 内 K 针' : STITCH_SPEC[op.kind].name + ' ' + op.kind}` +
                  `（${SYMBOL_LABEL[symbol]}，${pathLabel(op.path)}，` +
                  `${op.consume === 0 ? '不消耗旧针' : `消耗旧针 #${op.consumedStart + 1}${op.consumedEnd > op.consumedStart ? `–#${op.consumedEnd + 1}` : ''}`}` +
                  `${exitTag ? `，出口身份：${exitTag}` : ''}）`}
              </title>
              <rect
                x={x}
                y={yOut}
                width={w}
                height={outH}
                rx={7}
                fill={
                  isCableHighlight
                    ? 'rgba(176,85,63,0.16)'
                    : active
                      ? 'rgba(176,85,63,0.1)'
                      : done
                        ? 'rgba(79,122,74,0.08)'
                        : '#fffefb'
                }
                stroke={isCableHighlight ? COLOR_CURRENT : active ? COLOR_CURRENT : done ? COLOR_DONE : '#cdbfa8'}
                strokeWidth={isCableHighlight ? 2.2 : active ? 2.2 : 1}
                data-testid={`out-cell-${op.flatIndex}`}
                data-cable-highlight={isCableHighlight ? 'true' : undefined}
              />
              <rect
                x={x + 1}
                y={yOut + 1}
                width={w - 2}
                height={headerH}
                rx={6}
                fill={
                  active || isCableHighlight
                    ? 'rgba(176,85,63,0.18)'
                    : done
                      ? 'rgba(79,122,74,0.16)'
                      : 'rgba(205,191,168,0.28)'
                }
              />
              <text
                x={x + w / 2}
                y={yOut + headerH - Math.max(1, headerH * 0.18)}
                textAnchor="middle"
                fontSize={Math.max(8, Math.min(headerH * 0.66, w * 0.4))}
                fill={active || isCableHighlight ? '#7c3726' : done ? COLOR_DONE : '#5a4f45'}
                fontFamily="var(--mono)"
                fontWeight={700}
              >
                {op.flatIndex + 1}
                {w > 32 ? ` ${kindLabel}` : ''}
              </text>
              <g transform={`translate(${x + w / 2 - glyphSize / 2}, ${yOut + headerH + 2})`}>
                <StitchGlyph symbol={symbol} size={glyphSize} />
              </g>
              {exitTag ? (
                <text
                  x={x + w - 3}
                  y={yOut + headerH + 11}
                  textAnchor="end"
                  fontSize={9}
                  fill="#8a5a2b"
                  fontWeight={700}
                  fontFamily="var(--mono)"
                >
                  {exitTag.length > 6 ? '…' : exitTag}
                </text>
              ) : null}
              {done ? (
                <text x={x + w - 4} y={yOut + headerH + 11} textAnchor="end" fontSize={10} fill={COLOR_DONE} fontWeight={700}>
                  ✓
                </text>
              ) : null}
            </g>
          )
        })}
      </g>

      {/* Captions */}
      <text x={pad} y={yOut - 10} fontSize={11} fill="#8a7d70" fontFamily="var(--mono)">
        产出的新针（每格一次操作，编号＝本行第几针；棕色小字＝出口身份）
      </text>
      <text x={pad} y={yBottom + 18} fontSize={11} fill="#8a7d70" fontFamily="var(--mono)">
        旧针序列（进入本行 {n} 针，按工作顺序编号 {dir === 'rtl' ? '#1 在最右' : '#1 在最左'}；点击针柱可追溯身份）
      </text>

      {truncated ? (
        <text x={pad} y={height - 4} fontSize={11} fill="#a83327" fontFamily="var(--mono)">
          操作过多，仅显示前 {maxCells} 个，共 {m} 个
        </text>
      ) : null}
    </svg>
  )
}

function doneConsumedMax(ops: RowComputation['ops'], confirmed: number): number {
  let max = 0
  for (let i = 0; i < confirmed && i < ops.length; i += 1) {
    if (ops[i].consume > 0) max = Math.max(max, ops[i].consumedEnd + 1)
  }
  return max
}

function currentOldRange(ops: RowComputation['ops'], confirmed: number): [number, number] | null {
  const op = ops[confirmed]
  if (!op || op.consume === 0) return null
  return [op.consumedStart, op.consumedEnd]
}
