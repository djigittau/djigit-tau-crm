import { useState } from 'react'
import { sb } from '../lib/supabase'
import { useLoad, fetchAll, State, Empty } from '../lib/ui'
import { loadBranches } from '../lib/refs'

type L = {
  id: string
  branch_id: string
  trainer_id: string | null
  groups: { name: string } | null
  trainer: { full_name: string } | null
  attendance: { status: 'present' | 'absent' | 'excused' | 'makeup' }[]
}
type Agg = { lessons: number; marked: number; pres: number; abs: number; exc: number }
const empty = (): Agg => ({ lessons: 0, marked: 0, pres: 0, abs: 0, exc: 0 })
const add = (a: Agg, l: L) => {
  a.lessons++
  if (l.attendance.length) a.marked++
  for (const x of l.attendance) {
    if (x.status === 'present' || x.status === 'makeup') a.pres++
    else if (x.status === 'absent') a.abs++
    else a.exc++
  }
}
const marks = (a: Agg) => a.pres + a.abs + a.exc
const pct = (a: Agg) => (marks(a) ? Math.round((100 * a.pres) / marks(a)) : null)
const tone = (p: number) => (p >= 75 ? 'var(--ok)' : p >= 55 ? 'var(--warn)' : 'var(--bad)')

// Сводка отметок посещаемости по тренерам: кто отмечает занятия и как ходят ученики. Права — те же, что у занятий (RLS).
export default function AttendanceTrainers() {
  const [days, setDays] = useState(30)
  const [branch, setBranch] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const { data, loading, error } = useLoad(async () => {
    const from = new Date(Date.now() - days * 864e5).toISOString()
    const now = new Date().toISOString()
    const [lessons, branches] = await Promise.all([
      fetchAll<L>((a, b) =>
        sb
          .from('lessons')
          .select('id, branch_id, trainer_id, groups(name), trainer:profiles!lessons_trainer_id_fkey(full_name), attendance(status)')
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

  const lessons = (data?.lessons ?? []).filter((l) => !branch || l.branch_id === branch)
  const by = new Map<string, { name: string; total: Agg; groups: Map<string, Agg> }>()
  const all = empty()
  for (const l of lessons) {
    const key = l.trainer_id ?? '—'
    const t = by.get(key) ?? { name: l.trainer?.full_name ?? 'Без тренера', total: empty(), groups: new Map() }
    by.set(key, t)
    add(t.total, l)
    add(all, l)
    const g = l.groups?.name ?? '—'
    const ga = t.groups.get(g) ?? empty()
    t.groups.set(g, ga)
    add(ga, l)
  }
  const rows = [...by.entries()].sort((a, b) => b[1].total.lessons - a[1].total.lessons)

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
      </div>
      <State loading={loading} error={error}>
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
        <section className="card flush">
          {rows.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Тренер</th>
                    <th className="num">Занятий</th>
                    <th className="num">Отмечено</th>
                    <th className="num">Был</th>
                    <th className="num">Не был</th>
                    <th className="num">Уваж.</th>
                    <th style={{ minWidth: 190 }}>Посещаемость</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([id, t]) => (
                    <TrainerRows key={id} t={t} open={open === id} toggle={() => setOpen(open === id ? null : id)} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="Проведённых занятий за период нет" icon="check" />
          )}
        </section>
        <p className="muted" style={{ fontSize: 12.5 }}>
          Нажмите на тренера, чтобы увидеть его группы. Полоса: зелёная от 75%, жёлтая от 55%, красная ниже. «Был» включает отработку.
        </p>
      </State>
    </>
  )
}

function Cells({ a }: { a: Agg }) {
  const p = pct(a)
  return (
    <>
      <td className="num">{a.lessons}</td>
      <td className="num">{a.marked}</td>
      <td className="num">{a.pres}</td>
      <td className="num">{a.abs}</td>
      <td className="num">{a.exc}</td>
      <td>
        {p === null ? (
          <span className="muted">{a.lessons ? 'нет отметок' : '—'}</span>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, height: 8, background: 'var(--panel-2)', borderRadius: 6, overflow: 'hidden', minWidth: 80 }}>
              <i style={{ display: 'block', height: '100%', width: `${p}%`, background: tone(p), borderRadius: 6 }} />
            </div>
            <b style={{ width: 42, textAlign: 'right' }}>{p}%</b>
          </div>
        )}
      </td>
    </>
  )
}

function TrainerRows({ t, open, toggle }: { t: { name: string; total: Agg; groups: Map<string, Agg> }; open: boolean; toggle: () => void }) {
  const miss = t.total.lessons - t.total.marked
  return (
    <>
      <tr onClick={toggle} style={{ cursor: 'pointer' }}>
        <td>
          <span style={{ color: 'var(--gold-hi)', marginRight: 6 }}>{open ? '▾' : '▸'}</span>
          <b>{t.name}</b>
          {t.total.marked === 0 ? <span className="badge bad">не отмечает</span> : miss >= 3 && <span className="badge bad">{miss} без отметки</span>}
        </td>
        <Cells a={t.total} />
      </tr>
      {open &&
        [...t.groups.entries()]
          .sort((a, b) => b[1].lessons - a[1].lessons)
          .map(([g, a]) => (
            <tr key={g} className="dimmed">
              <td style={{ paddingLeft: 36 }}>{g}</td>
              <Cells a={a} />
            </tr>
          ))}
    </>
  )
}
