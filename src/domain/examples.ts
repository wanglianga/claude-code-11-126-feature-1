import type { CableCross, Pattern, PatternNode, PatternRow, StitchKind } from './types'
import { genId, nowIso } from './util'

export function stitch(kind: StitchKind): PatternNode {
  return { type: 'stitch', id: genId('st'), kind }
}

export function repeat(count: number, children: PatternNode[], label?: string): PatternNode {
  return { type: 'repeat', id: genId('rp'), count, label, children }
}

export function cable(first: number, second: number, cross: CableCross = 'front', label?: string): PatternNode {
  return { type: 'cable', id: genId('cb'), first, second, cross, label }
}

export function makeRow(nodes: PatternNode[], note?: string): PatternRow {
  return { id: genId('row'), nodes, note }
}

/**
 * Example 1 — the 6-stitch check row:
 *   K, [YO, D] ×2, K  → consumes 1 + 2×2 + 1 = 6, produces 1 + 2×1 + 1 = 6.
 */
export function buildSixStitchCheck(): Pattern {
  return {
    id: genId('pat'),
    name: '6 针校验花边',
    revision: 1,
    castOn: 6,
    rows: [
      makeRow(
        [stitch('K'), repeat(2, [stitch('YO'), stitch('D')], '花眼'), stitch('K')],
        '第 1 行：K，[YO,D]×2，K —— 消耗 6、产出 6',
      ),
      makeRow(
        [stitch('P'), stitch('K'), stitch('YO'), stitch('K'), stitch('D'), stitch('K')],
        '第 2 行：P,K,YO,K,D,K —— 消耗 6、产出 6',
      ),
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
}

/**
 * Example 2 — nested lace border used for the locator demo.
 *
 * Row 0: K, [ A ×2 ] , K   where A = K, [YO,D]×3, P
 *   A consumes 1 + 3×2 + 1 = 8, and since each YO is balanced by a D,
 *   A produces 1 + 3×2 + 1 = 8. Row 0 = 1 + 2×8 + 1 = 18 (consume = produce).
 *
 * Row 1: P, [ B ×2 ] , P   where B = P, [D,YO]×3, K
 *   B consumes 1 + 3×2 + 1 = 8 and produces 8. Row 1 = 18 (consume = produce).
 *
 * The inner repeat appears 6 times per row (outer ×2 · inner ×3), so the
 * locator can jump to the last inner repetition (外层 #2 › 内层 #3) and step back.
 */
export function buildNestedLace(): Pattern {
  const outerA = repeat(
    2,
    [stitch('K'), repeat(3, [stitch('YO'), stitch('D')], '内层花眼'), stitch('P')],
    '外层花边 A',
  )
  const outerB = repeat(
    2,
    [stitch('P'), repeat(3, [stitch('D'), stitch('YO')], '内层回花'), stitch('K')],
    '外层花边 B',
  )
  return {
    id: genId('pat'),
    name: '嵌套花边（定位演示）',
    revision: 1,
    castOn: 18,
    rows: [
      makeRow(
        [stitch('K'), outerA, stitch('K')],
        '第 1 行：K，外层 A×2（每段含内层花眼×3），K —— 消耗 18、产出 18',
      ),
      makeRow(
        [stitch('P'), outerB, stitch('P')],
        '第 2 行：P，外层 B×2（每段含内层回花×3），P —— 消耗 18、产出 18',
      ),
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
}

export function buildBlankPattern(): Pattern {
  return {
    id: genId('pat'),
    name: '未命名花边',
    revision: 1,
    castOn: 8,
    rows: [makeRow([stitch('K'), stitch('K')], '第 1 行')],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
}

/**
 * Example 3 — 六针身份换位校验。
 *
 * 起针身份 A B C D E F（工作顺序）。第 1 行先做 C(2,1,前)：
 * 第一束 A、B 暂置辅助针，先织第二束 C，再回织 A、B，余针 D、E、F 照常织 K。
 * 出口身份顺序必须是 C、A、B、D、E、F——针数仍是 6，但针柱换位了。
 * 第 2 行从反方向接入，入口顺序为 F、E、D、B、A、C。
 */
export function buildCableIdentityCheck(): Pattern {
  return {
    id: genId('pat'),
    name: '六针绞花换位校验',
    revision: 1,
    castOn: 6,
    rows: [
      makeRow(
        [cable(2, 1, 'front', '绞花'), stitch('K'), stitch('K'), stitch('K')],
        '第 1 行：C(2,1,前) 后织余针 —— 出口身份 C,A,B,D,E,F（消耗 6、产出 6）',
      ),
      makeRow(
        [stitch('K'), stitch('K'), stitch('K'), stitch('K'), stitch('K'), stitch('K')],
        '第 2 行：反面从反方向接入，入口身份 F,E,D,B,A,C，全 K —— 消耗 6、产出 6',
      ),
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
}

/**
 * Example 4 — 宽片仅中央六针绞花的多行花样（14 针宽，两侧各 4 针边针）。
 *
 * 第 1 行 RS：4K，C(3,3,前)，4K —— 仅中央 6 针 E..J 换位成 H,I,J,E,F,G，边针不动
 * 第 2 行 WS：14P（边针与绞花束都按实际工作方向取束）
 * 第 3 行 RS：4K，YO，D，8K —— 绞花之后再做挂针+并针，检验换位与合并交织时的身份拆分/拼接
 * 第 4 行 WS：14K
 * 第 5 行 RS：4K，C(3,3,后)，4K —— 后交叉，视觉上下关系与第 1 行相反
 */
export function buildWideCablePanel(): Pattern {
  const sideFour = [stitch('K'), stitch('K'), stitch('K'), stitch('K')]
  return {
    id: genId('pat'),
    name: '宽片中央六针绞花（多行）',
    revision: 1,
    castOn: 14,
    rows: [
      makeRow(
        [...sideFour, cable(3, 3, 'front', '中央六针绞花'), ...sideFour],
        '第 1 行：4K，C(3,3,前)，4K —— 仅中央 6 针换位，两侧边针身份不变',
      ),
      makeRow(
        Array.from({ length: 14 }, () => stitch('P')),
        '第 2 行：反面 14P，按实际工作方向取束',
      ),
      makeRow(
        [...sideFour, stitch('YO'), stitch('D'), ...Array.from({ length: 8 }, () => stitch('K'))],
        '第 3 行：4K，YO，D，8K —— 绞花后并针合并两个来源，挂针补回针数',
      ),
      makeRow(Array.from({ length: 14 }, () => stitch('K')), '第 4 行：反面 14K'),
      makeRow(
        [...sideFour, cable(3, 3, 'back', '中央六针绞花'), ...sideFour],
        '第 5 行：4K，C(3,3,后)，4K —— 后交叉，压叠关系相反',
      ),
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
}

export const EXAMPLE_BUILDERS = {
  six: buildSixStitchCheck,
  nested: buildNestedLace,
  cable: buildCableIdentityCheck,
  wide: buildWideCablePanel,
  blank: buildBlankPattern,
} as const

export type ExampleKey = keyof typeof EXAMPLE_BUILDERS
