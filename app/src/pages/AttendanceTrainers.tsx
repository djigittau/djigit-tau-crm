import { useState } from 'react'
import { sb, normPhone } from '../lib/supabase'
import { useLoad, fetchAll, State, Empty } from '../lib/ui'
import { loadBranches } from '../lib/refs'

type St = 'present' | 'absent' | 'excused' | 'makeup'
type L = {
  id: string
  branch_id: string
  trainer_id: string | null
  group_id: string
  groups: { name: string } | null
  trainer: { full_name: string } | null
  attendance: { status: St; student_id: string; student: { full_name: string; parent: { phone: string | null } | null } | null }[]
}
type Agg = { lessons: number; marked: number; pres: number; abs: number; exc: number }
type Stu = { id: string; name: string; phone: string | null; pres: number; abs: number; exc: number; groups: Set<string> }
type Tr = { id: string; name: string; total: Agg; groups: Map<string, Agg & { name: string }>; students: Map<string, Stu> }

const empty = (): Agg => ({ lessons: 0, marked: 0, pres: 0, abs: 0, exc: 0 })
const marks = (a: Agg) => a.pres + a.abs + a.exc
const pct = (a: Agg) => (marks(a) ? Math.round((100 * a.pres) / marks(a)) : null)
const tone = (p: number | null) => (p === null ? 'var(--muted)' : p >= 75 ? 'var(--ok)' : p >= 55 ? 'var(--warn)' : 'var(--bad)')
const risky = (t: Tr) => [...t.students.values()].filter((s) => s.abs >= 2).sort((a, b) => b.abs - a.abs)

function addLesson(a: Agg, l: L) {
  a.lessons++
  if (l.attendance.length) a.marked++
  for (const x of l.attendance) {
    if (x.status === 'present' || x.status === 'makeup') a.pres++
    else if (x.status === 'absent') a.abs++
    else a.exc++
  }
}

function Ring({ p, size = 84 }: { p: number | null; size?: number }) {
  const c = tone(p)
  return (
    <div style={{ width: size, height: size, borderRadius: '50%', display: 'grid', placeItems: 'center', flex: 'none', background: `conic-gradient(${c} ${(p ?? 0) * 3.6}deg, var(--panel-2) 0)` }}>
      <div style={{ width: size - 20, height: size - 20, borderRadius: '50%', background: 'var(--panel)', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: size / 4, color: c }}>{p === null ? '—' : `${p}%`}</div>
    </div>
  )
}

const waLink = (s: Stu) =>
  `https://wa.me/${normPhone(s.phone ?? '')}?text=${encodeURIComponent(`Здравствуйте! Заметили, что ${s.name} пропустил(а) несколько занятий. Всё ли хорошо? Ждём на следующей тренировке 🙂`)}`

// Посещаемость по тренерам: карточки с итогами, по клику — группы тренера и ученики с пропусками. Права — RLS занятий.
export default function AttendanceTrainers() {
  const [days, setDays] = useState(30)
  const [branch, setBranch] = useState('')
  const [sort, setSort] = useState<'risk' | 'low' | 'unmarked'>('risk')
  const [sel, setSel] = useState<string | null>(null)
  const { data, loading, error } = useLoad(async () => {
    const from = new Date(Date.now() - days * 864e5).toISOString()
    const now = new Date().toISOString()
    const [lessons, branches] = await Promise.all([
      fetchAll<L>((a, b) =>
        sb
          .from('lessons')
          .select('id, branch_id, trainer_id, group_id, groups(name), trainer:profiles!lessons_trainer_id_fkey(full_name), attendance(status, student_id, student:students(full_name, parent:parents(phone)))')
          .gte('starts_at', from)
          .lt('starts_at', now)
          .neq('status', 'cancelled')
          .order('starts_at')
          .order('id')
          .range(a, b),
      ),
      loadBranches(),
    ])
    return { lessons, branches }
  }, [days])

  const all = empty()
  const by = new Map<string, Tr>()
  for (const l of (data?.lessons ?? []).filter((x) => !branch || x.branch_id === branch)) {
    const id = l.trainer_id ?? '—'
    const t = by.get(id) ?? { id, name: l.trainer?.full_name ?? 'Без тренера', total: empty(), groups: new Map(), students: new Map() }
    by.set(id, t)
    addLesson(t.total, l)
    addLesson(all, l)
    const g = t.groups.get(l.group_id) ?? { ...empty(), name: l.groups?.name ?? '—' }
    t.groups.set(l.group_id, g)
    addLesson(g, l)
    for (const x of l.attendance) {
      const s = t.students.get(x.student_id) ?? { id: x.student_id, name: x.student?.full_name ?? '—', phone: x.student?.parent?.phone ?? null, pres: 0, abs: 0, exc: 0, groups: new Set<string>() }
      t.students.set(x.student_id, s)
      s.groups.add(l.groups?.name ?? '—')
      if (x.status === 'present' || x.status === 'makeup') s.pres++
      else if (x.status === 'absent') s.abs++
      else s.exc++
    }
  }
  const list = [...by.values()].sort((a, b) =>
    sort === 'risk' ? risky(b).length - risky(a).length : sort === 'low' ? (pct(a.total) ?? 101) - (pct(b.total) ?? 101) : b.total.lessons - b.total.marked - (a.total.lessons - a.total.marked),
  )
  const cur = sel ? by.get(sel) : undefined

  return (
    <>
      <div className="toolbar" style={{ marginBottom: 14 }}>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Период">
          <option value={7}>Последние 7 дней</option>
          <option value={30}>Последние 30 дней</option>
          <option value={90}>Последние 90 дней</option>
        </select>
        {(data?.branches.length ?? 0) > 1 && (
          <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Филиал">
            <option value="">Все филиалы</option>
            {data?.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        {!cur && (
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Сортировка">
            <option value="risk">Сначала: больше пропускающих</option>
            <option value="low">Сначала: ниже посещаемость</option>
            <option value="unmarked">Сначала: не отмечено занятий</option>
          </select>
        )}
      </div>
      <State loading={loading} error={error}>
        {cur ? <Detail t={cur} back={() => setSel(null)} /> : (
          <>
            <div className="kpis" style={{ marginBottom: 14 }}>
              <div className="card kpi">
                <span>Занятий проведено</span>
                <b>{all.lessons}</b>
              </div>
              <div className="card kpi">
                <span>Отмечено тренерами</span>
                <b>{all.lessons ? Math.round((100 * all.marked) / all.lessons) : 0}%</b>
                <small className="muted">
                  {all.marked} из {all.lessons} занятий
                </small>
              </div>
              <div className="card kpi">
                <span>Посещаемость учеников</span>
                <b>{pct(all) ?? '—'}%</b>
                <small className="muted">
                  {all.pres} из {marks(all)} отметок
                </small>
              </div>
              <div className={'card kpi' + (all.lessons > all.marked ? ' neg' : '')}>
                <span>Без отметки</span>
                <b>{all.lessons - all.marked}</b>
                <small className="muted">занятий не отмечено</small>
              </div>
            </div>
            {list.length ? (
              <div className="tr-grid">
                {list.map((t) => {
                  const r = risky(t)
                  const miss = t.total.lessons - t.total.marked
                  return (
                    <button key={t.id} className="card tr-card" onClick={() => setSel(t.id)}>
                      <div className="tr-top">
                        <Ring p={pct(t.total)} />
                        <div>
                          <b>{t.name}</b>
                          <small className="muted block">посещаемость за {days} дн.</small>
                        </div>
                      </div>
                      <div className="tr-row">
                        <span>Учеников приходило</span>
                        <b>{t.students.size}</b>
                      </div>
                      <div className="tr-row">
                        <span>Занятий отмечено</span>
                        <b className={miss ? 'danger-text' : ''}>
                          {t.total.marked} из {t.total.lessons}
                        </b>
                      </div>
                      <div className="tr-row">
                        <span>Был / не был</span>
                        <b>
                          {t.total.pres} / {t.total.abs + t.total.exc}
                        </b>
                      </div>
                      {r.length ? (
                        <div className="tr-risk">
                          <small>Пропустили 2+ раза — {r.length}</small>
                          <div>
                            {r.slice(0, 4).map((s) => (
                              <span key={s.id} className="chip-bad">
                                {s.name} <em>{s.abs}</em>
                              </span>
                            ))}
                            {r.length > 4 && <span className="muted"> и ещё {r.length - 4}</span>}
                          </div>
                        </div>
                      ) : (
                        <div className="tr-ok">Систематических пропусков нет</div>
                      )}
                    </button>
                  )
                })}
              </div>
            ) : (
              <section className="card">
                <Empty text="Проведённых занятий за период нет" icon="check" />
              </section>
            )}
            <p className="muted" style={{ fontSize: 12.5 }}>
              Нажмите на тренера — откроются его группы и ученики с пропусками. «Был» включает отработку, «не был» — и уважительные.
            </p>
          </>
        )}
      </State>
    </>
  )
}

function Detail({ t, back }: { t: Tr; back: () => void }) {
  const groups = [...t.groups.values()].sort((a, b) => b.lessons - a.lessons)
  const students = [...t.students.values()].sort((a, b) => b.abs - a.abs || a.name.localeCompare(b.name))
  const p = pct(t.total)
  return (
    <>
      <button className="btn ghost" onClick={back} style={{ marginBottom: 14 }}>
        ← Все тренеры
      </button>
      <section className="card" style={{ marginBottom: 14 }}>
        <div className="tr-top">
          <Ring p={p} size={96} />
          <div>
            <h2 style={{ margin: 0 }}>{t.name}</h2>
            <span className="muted">
              Занятий {t.total.lessons}, отмечено {t.total.marked} · учеников {t.students.size}
            </span>
          </div>
        </div>
      </section>
      <h3>Группы</h3>
      <section className="card flush" style={{ marginBottom: 14 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Группа</th>
                <th className="num">Занятий</th>
                <th className="num">Отмечено</th>
                <th className="num">Был</th>
                <th className="num">Не был</th>
                <th className="num">Уваж.</th>
                <th className="num">Посещаемость</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.name + g.lessons}>
                  <td>
                    <b>{g.name}</b>
                  </td>
                  <td className="num">{g.lessons}</td>
                  <td className={'num' + (g.marked < g.lessons ? ' danger-text' : '')}>{g.marked}</td>
                  <td className="num">{g.pres}</td>
                  <td className="num">{g.abs}</td>
                  <td className="num">{g.exc}</td>
                  <td className="num" style={{ color: tone(pct(g)), fontWeight: 700 }}>
                    {pct(g) === null ? 'не отмечено' : `${pct(g)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <h3>Ученики</h3>
      <section className="card flush">
        {students.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Ученик</th>
                  <th>Группа</th>
                  <th className="num">Был</th>
                  <th className="num">Не был</th>
                  <th className="num">Уваж.</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {students.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <b>{s.name}</b>
                      {s.abs >= 2 && <span className="badge bad">пропускает</span>}
                    </td>
                    <td className="muted">{[...s.groups].join(', ')}</td>
                    <td className="num">{s.pres}</td>
                    <td className={'num' + (s.abs >= 2 ? ' danger-text' : '')}>{s.abs}</td>
                    <td className="num">{s.exc}</td>
                    <td className="act">
                      {s.abs >= 2 && normPhone(s.phone ?? '').length >= 11 && (
                        <a className="btn sm ghost" href={waLink(s)} target="_blank" rel="noreferrer">
                          Написать родителям
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="Отметок учеников за период нет" icon="check" />
        )}
      </section>
    </>
  )
}
