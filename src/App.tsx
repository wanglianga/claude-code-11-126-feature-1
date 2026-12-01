import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KnitSession, Pattern, PatternAnalysis } from './domain/types'
import { analyzePattern } from './domain/pattern'
import { EXAMPLE_BUILDERS, type ExampleKey } from './domain/examples'
import { clonePattern, repairSession, sessionView, startSession, SessionError } from './domain/session'
import {
  deletePattern,
  deleteSession,
  listPatterns,
  listSessions,
  readMeta,
  savePattern,
  saveSession,
  writeMeta,
  buildPatternFile,
  downloadPatternFile,
} from './domain/persistence'
import { fingerprintPattern } from './domain/pattern'
import { PatternEditor } from './components/PatternEditor'
import { ChartPreview } from './components/ChartPreview'
import { Workbench } from './components/Workbench'
import { Library } from './components/Library'
import { StitchGlyph } from './components/StitchGlyph'

type Tab = 'edit' | 'preview' | 'knit' | 'library'

interface ToastState {
  message: string
  kind: 'info' | 'error'
  key: number
}

const LAST_PATTERN_KEY = 'last-pattern-id'
const ACTIVE_SESSION_KEY = 'active-session-id'

export default function App() {
  const [tab, setTab] = useState<Tab>('edit')
  const [patterns, setPatterns] = useState<Pattern[]>([])
  const [sessions, setSessions] = useState<KnitSession[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Pattern | null>(null)
  const [dirty, setDirty] = useState(false)
  const [session, setSession] = useState<KnitSession | null>(null)
  const [previewRow, setPreviewRow] = useState(0)
  const [previewOld, setPreviewOld] = useState<number | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [booted, setBooted] = useState(false)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionRef = useRef<KnitSession | null>(null)
  sessionRef.current = session

  const notify = useCallback((message: string, kind: 'info' | 'error' = 'info') => {
    setToast({ message, kind, key: Date.now() })
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), kind === 'error' ? 5200 : 3200)
  }, [])

  const analysis = useMemo<PatternAnalysis | null>(() => (draft ? analyzePattern(draft) : null), [draft])

  // ---- boot: load workspace from IndexedDB ----
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [ps, ss] = await Promise.all([listPatterns(), listSessions()])
      if (cancelled) return
      setPatterns(ps)
      setSessions(ss)
      const lastId = await readMeta<string>(LAST_PATTERN_KEY)
      const activeId = await readMeta<string>(ACTIVE_SESSION_KEY)
      let pattern = ps.find((p) => p.id === lastId) ?? ps[0] ?? null
      if (!pattern) {
        pattern = EXAMPLE_BUILDERS.six()
        await savePattern(pattern)
        if (!cancelled) setPatterns([pattern])
      }
      if (cancelled) return
      setCurrentId(pattern.id)
      setDraft(clonePattern(pattern))
      setDirty(false)
      const activeSession = ss.find((s) => s.id === activeId && s.status !== 'archived')
      if (activeSession) {
        // 中途退出恢复：校正可能残留的绞花辅助针暂置状态。
        const repaired = repairSession(activeSession)
        setSession(repaired)
        if (repaired !== activeSession) void saveSession(repaired)
        if (activeSession.status === 'active') setTab('knit')
      }
      setBooted(true)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // ---- autosave active session ----
  useEffect(() => {
    if (!session) return
    const id = session.id
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      void saveSession(session)
      void writeMeta(ACTIVE_SESSION_KEY, id)
      setSessions((prev) => {
        const others = prev.filter((s) => s.id !== session.id)
        return [session, ...others]
      })
    }, 250)
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
    }
  }, [session])

  const persistDraft = useCallback(
    async (pattern: Pattern, options: { quiet?: boolean } = {}) => {
      await savePattern(pattern)
      setPatterns((prev) => {
        const others = prev.filter((p) => p.id !== pattern.id)
        return [pattern, ...others]
      })
      await writeMeta(LAST_PATTERN_KEY, pattern.id)
      if (!options.quiet) notify('已保存到本地 IndexedDB')
    },
    [notify],
  )

  const updateDraft = useCallback((next: Pattern) => {
    setDraft(next)
    setDirty(true)
    setPatterns((prev) => {
      const others = prev.filter((p) => p.id !== next.id)
      return [next, ...others]
    })
  }, [])

  const saveDraft = useCallback(async () => {
    if (!draft) return
    await persistDraft(draft)
    setDirty(false)
  }, [draft, persistDraft])

  const openPattern = useCallback(
    (id: string) => {
      const found = patterns.find((p) => p.id === id)
      if (!found) return
      setCurrentId(found.id)
      setDraft(clonePattern(found))
      setDirty(false)
      setPreviewRow(0)
      setPreviewOld(null)
      void writeMeta(LAST_PATTERN_KEY, found.id)
      setTab('edit')
    },
    [patterns],
  )

  const newPattern = useCallback(
    async (kind: ExampleKey) => {
      const pattern = EXAMPLE_BUILDERS[kind]()
      await savePattern(pattern)
      setPatterns((prev) => [pattern, ...prev.filter((p) => p.id !== pattern.id)])
      setCurrentId(pattern.id)
      setDraft(clonePattern(pattern))
      setDirty(false)
      setPreviewRow(0)
      await writeMeta(LAST_PATTERN_KEY, pattern.id)
      setTab('edit')
      notify(`已新建「${pattern.name}」`)
    },
    [notify],
  )

  const removePattern = useCallback(
    async (id: string) => {
      await deletePattern(id)
      const related = sessions.filter((s) => s.patternId === id)
      await Promise.all(related.map((s) => deleteSession(s.id)))
      setPatterns((prev) => prev.filter((p) => p.id !== id))
      setSessions((prev) => prev.filter((s) => s.patternId !== id))
      if (session?.patternId === id) setSession(null)
      if (currentId === id) {
        const remaining = patterns.filter((p) => p.id !== id)
        if (remaining[0]) openPattern(remaining[0].id)
        else setDraft(null)
      }
      notify('已删除花样')
    },
    [currentId, notify, openPattern, patterns, session, sessions],
  )

  const beginKnitting = useCallback(async () => {
    if (!draft) return
    if (!analysis?.valid) {
      notify('花样还有错误，修正后才能开始跟织', 'error')
      return
    }
    if (dirty) await persistDraft(draft, { quiet: true })
    try {
      const newSession = startSession(draft)
      setSession(newSession)
      await saveSession(newSession)
      await writeMeta(ACTIVE_SESSION_KEY, newSession.id)
      setTab('knit')
      notify(`已锁定版本 v${draft.revision} 并开始跟织`)
    } catch (e) {
      notify(e instanceof SessionError ? e.message : String(e), 'error')
    }
  }, [analysis?.valid, dirty, draft, notify, persistDraft])

  const resumeSession = useCallback((id: string) => {
    const found = sessions.find((s) => s.id === id)
    if (!found) return
    const repaired = repairSession(found)
    setSession(repaired)
    if (repaired !== found) void saveSession(repaired)
    void writeMeta(ACTIVE_SESSION_KEY, repaired.id)
    setTab('knit')
  }, [sessions])

  const handleSessionChange = useCallback((next: KnitSession) => {
    setSession(next)
  }, [])

  const importBundle = useCallback(
    async (newPatterns: Pattern[], newSessions: KnitSession[]) => {
      for (const p of newPatterns) await savePattern(p)
      for (const s of newSessions) await saveSession(s)
      setPatterns((prev) => [...newPatterns, ...prev])
      setSessions((prev) => [...newSessions, ...prev])
      if (newPatterns[0]) {
        setCurrentId(newPatterns[0].id)
        setDraft(clonePattern(newPatterns[0]))
        setDirty(false)
        setTab('edit')
      }
    },
    [],
  )

  const exportCurrent = useCallback(
    (pattern: Pattern) => {
      downloadPatternFile(buildPatternFile([pattern], sessions.filter((s) => s.patternId === pattern.id)), pattern.name)
      notify('已导出花样文件')
    },
    [notify, sessions],
  )

  const knitView = useMemo(() => {
    if (!session) return null
    try {
      return sessionView(session)
    } catch {
      return null
    }
  }, [session])

  if (!booted) {
    return (
      <div className="app">
        <div className="main">
          <div className="empty-state" style={{ paddingTop: 120 }}>
            正在载入本地工程…
          </div>
        </div>
      </div>
    )
  }

  const tabs: Array<{ id: Tab; label: string; hint?: string }> = [
    { id: 'edit', label: '编辑花样' },
    { id: 'preview', label: '图解预览' },
    { id: 'knit', label: '逐针跟织', hint: session ? '●' : undefined },
    { id: 'library', label: '本地库' },
  ]

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <StitchGlyph symbol="yo" size={22} />
          </div>
          <div>
            <div className="brand-title">花边工坊</div>
            <div className="brand-sub">花样编辑 · 逐针跟织</div>
          </div>
        </div>
        <div className="topbar-spacer" />
        <nav className="tabs" role="tablist" aria-label="主导航">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className="tab"
              data-testid={`tab-${t.id}`}
              onClick={() => {
                if (t.id === 'knit' && !session) {
                  if (draft) void beginKnitting()
                  else notify('先打开或新建花样', 'error')
                  return
                }
                setTab(t.id)
              }}
            >
              {t.label}
              {t.hint ? <span style={{ color: 'var(--accent)', marginLeft: 5 }}>{t.hint}</span> : null}
            </button>
          ))}
        </nav>
      </header>

      <main className="main">
        {tab === 'edit' ? (
          draft && analysis ? (
            <div className="layout-editor">
              <PatternEditor
                pattern={draft}
                analysis={analysis.rows}
                issues={analysis.issues}
                onChange={updateDraft}
                onStartKnitting={() => void beginKnitting()}
                onSave={() => void saveDraft()}
                dirty={dirty}
              />
              <div className="stack">
                <div className="panel">
                  <div className="panel-head">
                    <h2>校验与统计</h2>
                    <span className={`badge ${analysis.valid ? 'badge-ok' : 'badge-error'}`}>
                      {analysis.valid ? '全部平衡' : `${analysis.issues.filter((i) => i.severity === 'error').length} 个错误`}
                    </span>
                  </div>
                  <div className="panel-body stack">
                    <div className="comparison-bar">
                      <span>
                        展开后共 <strong>{analysis.totalExpanded}</strong> 个操作；存储针法{' '}
                        <strong>{analysis.totalStoredStitches}</strong> 个 + 重复节点{' '}
                        <strong>{analysis.totalRepeatNodes}</strong> 个 + 绞花节点{' '}
                        <strong>{analysis.totalCableNodes}</strong> 个。
                      </span>
                      <span>
                        起针 <strong>{analysis.castOn}</strong>，共 <strong>{analysis.rows.length}</strong> 行。
                      </span>
                    </div>

                    <div className="helper-text">
                      每行必须「消耗旧针数 = 上一行产出」；挂针不消耗旧针，不能掩盖此前的越界。
                      下一行旧针取上一行产出的逆序，操作按实际织造顺序保存。
                    </div>

                    {analysis.issues.length === 0 ? (
                      <div className="issue issue-ok">
                        <span className="issue-icon">✓</span>
                        <span>所有行消耗与产出平衡，可开始跟织。</span>
                      </div>
                    ) : (
                      <div className="issue-list">
                        {analysis.issues.map((issue, i) => (
                          <div key={i} className={`issue issue-${issue.severity}`}>
                            <span className="issue-icon">{issue.severity === 'error' ? '✕' : '!'}</span>
                            <div>
                              <span>{issue.message}</span>
                              <div className="issue-loc">
                                {issue.rowIndex !== null ? `第 ${issue.rowIndex + 1} 行` : '花样级'}
                                {issue.flatIndex !== undefined ? ` · 第 ${issue.flatIndex + 1} 针` : ''}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <h2>行摘要</h2>
                  </div>
                  <div className="panel-body">
                    <table className="op-table">
                      <thead>
                        <tr>
                          <th>行</th>
                          <th>面</th>
                          <th>旧针</th>
                          <th>消耗</th>
                          <th>产出</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analysis.rows.map((r) => (
                          <tr key={r.rowId} className={r.ok ? '' : 'is-overrun'}>
                            <td className="mono">第 {r.rowIndex + 1} 行</td>
                            <td>
                              <span className={`badge ${r.face === 'RS' ? 'badge-rs' : 'badge-ws'}`}>
                                {r.face === 'RS' ? '正面' : '反面'}
                              </span>
                            </td>
                            <td className="mono">{r.oldCount}</td>
                            <td className="mono" style={{ color: r.consumedTotal === r.oldCount ? 'var(--ok)' : 'var(--danger)' }}>
                              {r.consumedTotal}
                            </td>
                            <td className="mono">{r.producedCount}</td>
                            <td className="mono">{r.expandedCount}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="row" style={{ marginTop: 12 }}>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          setPreviewRow(0)
                          setTab('preview')
                        }}
                      >
                        查看图解预览 →
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="empty-state">未打开花样。请到「本地库」新建或打开一个花样。</div>
          )
        ) : null}

        {tab === 'preview' && draft && analysis ? (
          <ChartPreview
            pattern={draft}
            analysis={analysis.rows}
            lineage={analysis.lineage}
            selectedRow={Math.min(previewRow, Math.max(0, analysis.rows.length - 1))}
            onSelectRow={(idx) => {
              setPreviewRow(idx)
              setPreviewOld(null)
            }}
            selectedOld={previewOld}
            onSelectOld={(_rowIndex, workingIndex) => setPreviewOld(workingIndex)}
          />
        ) : null}

        {tab === 'knit' && session && knitView ? (
          <Workbench
            session={session}
            draftPattern={draft}
            onSessionChange={handleSessionChange}
            onError={(m) => notify(m, 'error')}
            onNotice={(m) => notify(m, 'info')}
            onOpenChartForRow={(rowIndex) => {
              setPreviewRow(rowIndex)
              setTab('preview')
            }}
          />
        ) : (
          tab === 'knit' && (
            <div className="empty-state">
              还没有进行中的跟织。到「编辑花样」点击「开始跟织」。
            </div>
          )
        )}

        {tab === 'library' ? (
          <Library
            patterns={patterns}
            sessions={sessions}
            currentPatternId={currentId}
            onOpenPattern={openPattern}
            onDeletePattern={(id) => void removePattern(id)}
            onNewPattern={(kind) => void newPattern(kind)}
            onImport={importBundle}
            onExportOne={exportCurrent}
            onError={(m) => notify(m, 'error')}
            onNotice={(m) => notify(m, 'info')}
            onResumeSession={resumeSession}
          />
        ) : null}
      </main>

      {toast ? (
        <div className={`toast ${toast.kind === 'error' ? 'toast-error' : ''}`} role="status" key={toast.key}>
          {toast.message}
        </div>
      ) : null}

      <footer style={{ textAlign: 'center', padding: '10px 0 18px', color: 'var(--ink-faint)', fontSize: 12 }}>
        花边工坊 · 本地离线存储 · 花样指纹 {draft ? fingerprintPattern(draft) : '—'}
      </footer>
    </div>
  )
}
