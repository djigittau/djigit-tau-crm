import { useState } from 'react'
import { sb, normPhone } from '../lib/supabase'
import { useLoad, fetchAll, State, Empty, TZ } from '../lib/ui'
import { loadBranches, today } from '../lib/refs'

type St = 'present' | 'absent' | 'excused' | 'makeup'
type L = {
  id: string
  branch_id: string
  trainer_id: string | null
  group_id: string
  starts_at: string
  groups: { name: string } | null
  trainer: { full_name: string } | null
  attendance: { status: St; student_id: string; student: { full_name: string; parent: { phone: string | null } | null } | null }[]
}
type Agg = { lessons: number; marked: number; pres: number; abs: number; exc: number }
type Stu = { id: string; name: string; phone: string | null; pres: number; abs: number; exc: number; groups: Set<string> }
type GL = { id: string; at: string; marks: Map<string, St> }
type Member = { id: string; name: string; phone: string | null }
type GAgg = Agg & { id: string; name: string; list: GL[] }
type Tr = { id: string; name: string; total: Agg; groups: Map<string, GAgg>; students: Map<string, Stu> }

// дата YYYY-MM-DD со сдвигом на n дней (по календарю, без часовых поясов)
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const short = (d: string) => d.split('-').reverse().slice(0, 2).join('.')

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
  const [to, setTo] = useState(today())
  const [from, setFrom] = useState(shift(today(), -29))
  const [branch, setBranch] = useState('')
  const [sort, setSort] = useState<'risk' | 'low' | 'unmarked'>('risk')
  const [sel, setSel] = useState<string | null>(null)
  const [grp, setGrp] = useState<string | null>(null)
  const { data, loading, error } = useLoad(async () => {
    // сутки по Алматы (UTC+5); будущие занятия не считаем
    const fromIso = new Date(`${from}T00:00:00+05:00`).toISOString()
    const now = new Date(Math.min(Date.now(), Date.parse(`${to}T24:00:00+05:00`))).toISOString()
    const [lessons, branches, mem] = await Promise.all([
      fetchAll<L>((a, b) =>
        sb
          .from('lessons')
          .select('id, branch_id, trainer_id, group_id, starts_at, groups(name), trainer:profiles!lessons_trainer_id_fkey(full_name), attendance(status, student_id, student:students(full_name, parent:parents(phone)))')
          .gte('starts_at', fromIso)
          .lt('starts_at', now)
          .neq('status', 'cancelled')
          .order('starts_at')
          .order('id')
          .range(a, b),
      ),
      loadBranches(),
      fetchAll<{ group_id: string; student_id: string; student: { full_name: string; status: string; parent: { phone: string | null } | null } | null }>((a, b) =>
        sb.from('group_members').select('group_id, student_id, student:students(full_name, status, parent:parents(phone))').is('left_at', null).order('id').range(a, b),
      ),
    ])
    const members = new Map<string, Member[]>()
    for (const m of mem.filter((x) => x.student?.status !== 'frozen')) members.set(m.group_id, [...(members.get(m.group_id) ?? []), { id: m.student_id, name: m.student?.full_name ?? '—', phone: m.student?.parent?.phone ?? null }])
    return { lessons, branches, members }
  }, [from, to])

  const all = empty()
  const by = new Map<string, Tr>()
  for (const l of (data?.lessons ?? []).filter((x) => !branch || x.branch_id === branch)) {
    const id = l.trainer_id ?? '—'
    const t = by.get(id) ?? { id, name: l.trainer?.full_name ?? 'Без тренера', total: empty(), groups: new Map(), students: new Map() }
    by.set(id, t)
    addLesson(t.total, l)
    addLesson(all, l)
    const g = t.groups.get(l.group_id) ?? { ...empty(), id: l.group_id, name: l.groups?.name ?? '—', list: [] }
    t.groups.set(l.group_id, g)
    addLesson(g, l)
    g.list.push({ id: l.id, at: l.starts_at, marks: new Map(l.attendance.map((x) => [x.student_id, x.status])) })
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
        <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label="С даты" style={{ width: 'auto' }} />
        <input type="date" value={to} min={from} max={today()} onChange={(e) => e.target.value && setTo(e.target.value)} aria-label="По дату" style={{ width: 'auto' }} />
        <div className="seg">
          {[7, 30, 90].map((n) => (
            <button
              key={n}
              className={to === today() && from === shift(today(), 1 - n) ? 'on' : ''}
              onClick={() => {
                setTo(today())
                setFrom(shift(today(), 1 - n))
              }}
            >
              {n} дн
            </button>
          ))}
        </div>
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
        {cur && grp && cur.groups.get(grp) ? (
          <GroupView g={cur.groups.get(grp)!} trainer={cur.name} members={data?.members.get(grp) ?? []} t={cur} back={() => setGrp(null)} />
        ) : cur ? (
          <Detail t={cur} back={() => setSel(null)} open={setGrp} />
        ) : (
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
                    <button key={t.id} className="card tr-card" onClick={() => { setSel(t.id); setGrp(null) }}>
                      <div className="tr-top">
                        <Ring p={pct(t.total)} />
                        <div>
                          <b>{t.name}</b>
                          <small className="muted block">посещаемость {short(from)}–{short(to)}</small>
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

function Detail({ t, back, open }: { t: Tr; back: () => void; open: (id: string) => void }) {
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
      <p className="muted" style={{ margin: '-6px 0 8px', fontSize: 12.5 }}>Нажмите на группу — увидите, кто был и не был на каждом занятии.</p>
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
                <tr key={g.id} onClick={() => open(g.id)} style={{ cursor: 'pointer' }}>
                  <td>
                    <span style={{ color: 'var(--gold-hi)', marginRight: 6 }}>▸</span>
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

const MARK_LABEL: Record<St, [string, string]> = { present: ['Был', 'var(--ok)'], makeup: ['Отр', 'var(--ok)'], absent: ['Не был', 'var(--bad)'], excused: ['Уваж', 'var(--warn)'] }
const dayHm = (t: string) =>
  new Date(t).toLocaleString('ru-RU', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })

// Страница группы: ученики (состав группы + все, у кого есть отметки) и отметка на каждом занятии периода.
function GroupView({ g, trainer, members, t, back }: { g: GAgg; trainer: string; members: Member[]; t: Tr; back: () => void }) {
  const lessons = [...g.list].sort((a, b) => a.at.localeCompare(b.at))
  const roster = new Map<string, Member>(members.map((m) => [m.id, m]))
  for (const l of lessons) for (const id of l.marks.keys()) if (!roster.has(id)) roster.set(id, { id, name: t.students.get(id)?.name ?? '—', phone: t.students.get(id)?.phone ?? null })
  const rows = [...roster.values()]
    .map((m) => {
      const ms = lessons.map((l) => l.marks.get(m.id))
      const pres = ms.filter((x) => x === 'present' || x === 'makeup').length
      const abs = ms.filter((x) => x === 'absent').length
      const exc = ms.filter((x) => x === 'excused').length
      return { m, ms, pres, abs, exc }
    })
    .sort((a, b) => b.abs - a.abs || a.m.name.localeCompare(b.m.name))
  const p = pct(g)
  return (
    <>
      <button className="btn ghost" onClick={back} style={{ marginBottom: 14 }}>
        ← {trainer}
      </button>
      <section className="card" style={{ marginBottom: 14 }}>
        <div className="tr-top">
          <Ring p={p} size={84} />
          <div>
            <h2 style={{ margin: 0 }}>{g.name}</h2>
            <span className="muted">
              Тренер {trainer} · занятий {g.lessons}, отмечено {g.marked} · учеников {rows.length}
            </span>
          </div>
        </div>
      </section>
      <section className="card flush">
        {rows.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Ученик</th>
                  {lessons.map((l) => (
                    <th key={l.id} className="num" style={{ whiteSpace: 'nowrap', color: l.marks.size ? undefined : 'var(--bad)' }}>
                      {dayHm(l.at)}
                    </th>
                  ))}
                  <th className="num">Был</th>
                  <th className="num">Не был</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ m, ms, pres, abs }) => (
                  <tr key={m.id}>
                    <td>
                      <b>{m.name}</b>
                      {abs >= 2 && <span className="badge bad">пропускает</span>}
                    </td>
                    {ms.map((x, i) => (
                      <td key={i} className="num" style={{ color: x ? MARK_LABEL[x][1] : 'var(--muted)', fontWeight: 600 }}>
                        {x ? MARK_LABEL[x][0] : '·'}
                      </td>
                    ))}
                    <td className="num">{pres}</td>
                    <td className={'num' + (abs >= 2 ? ' danger-text' : '')}>{abs}</td>
                    <td className="act">
                      {abs >= 2 && normPhone(m.phone ?? '').length >= 11 && (
                        <a className="btn sm ghost" href={waLink({ ...(t.students.get(m.id) ?? { id: m.id, pres, abs, exc: 0, groups: new Set<string>() }), name: m.name, phone: m.phone })} target="_blank" rel="noreferrer">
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
          <Empty text="В группе нет учеников" icon="check" />
        )}
      </section>
      <p className="muted" style={{ fontSize: 12.5 }}>
        · — нет отметки. Красная дата — занятие, на котором тренер никого не отметил.
      </p>
    </>
  )
}
