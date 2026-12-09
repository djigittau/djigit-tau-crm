import { useState, type ReactNode } from 'react'
import { sb } from '../lib/supabase'
import { useLoad, must, State, Empty, PageHead, money, fmtDate } from '../lib/ui'
import { monthBounds } from '../lib/refs'

type Row = {
  group_id: string
  group_name: string
  branch_name: string
  student_id: string
  student_name: string
  paid_at: string
  amount: number
  share: number
}

// Сдвиг месяца 'YYYY-MM' на d месяцев.
export function shiftMonth(m: string, d: number) {
  const [y, mo] = m.split('-').map(Number)
  const t = y * 12 + (mo - 1) + d
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}

export function MonthNav({ month, setMonth }: { month: string; setMonth: (m: string) => void }) {
  return (
    <span className="month-nav">
      <button className="btn ghost sm" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Прошлый месяц">
        ◀
      </button>
      <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Месяц" style={{ width: 'auto' }} />
      <button className="btn ghost sm" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Следующий месяц">
        ▶
      </button>
    </span>
  )
}

// Расшифровка зарплаты тренера: группы → ученики, кто сколько и когда оплатил, его процент.
// Считает база (trainer_salary_detail, миграция 0039) — та же логика, что в начислениях.
export default function TrainerSalary({ id, month, setMonth, onBack, accruals }: { id: string; month: string; setMonth: (m: string) => void; onBack: () => void; accruals?: ReactNode }) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const { data, loading, error } = useLoad(async () => {
    const [rows, prof, def] = await Promise.all([
      sb.rpc('trainer_salary_detail', { p_trainer: id, p_month: monthBounds(month).d0 }).then(must),
      sb.from('profiles').select('full_name, salary_percent').eq('id', id).maybeSingle().then(must),
      sb.from('crm_settings').select('value').eq('key', 'trainer_percent').maybeSingle().then(must),
    ])
    const p = prof as { full_name: string; salary_percent: number | null } | null
    const pct = Number(p?.salary_percent ?? (def as { value: unknown } | null)?.value ?? 0)
    return { rows: rows as Row[], name: p?.full_name ?? '', pct }
  }, [id, month])

  const rows = data?.rows ?? []
  const pct = data?.pct ?? 0
  // Группы → ученики (у ученика может быть несколько оплат за месяц).
  const groups = new Map<string, { name: string; branch: string; students: Map<string, { name: string; dates: string[]; amount: number; share: number }> }>()
  for (const r of rows) {
    let g = groups.get(r.group_id)
    if (!g) groups.set(r.group_id, (g = { name: r.group_name, branch: r.branch_name, students: new Map() }))
    let s = g.students.get(r.student_id)
    if (!s) g.students.set(r.student_id, (s = { name: r.student_name, dates: [], amount: 0, share: 0 }))
    s.dates.push(fmtDate(r.paid_at))
    s.amount += Number(r.amount)
    s.share += Number(r.share)
  }
  const total = rows.reduce((t, r) => t + Number(r.share), 0)
  const payers = new Set(rows.map((r) => r.student_id)).size
  const toggle = (gid: string) =>
    setOpen((prev) => {
      const n = new Set(prev)
      if (n.has(gid)) n.delete(gid)
      else n.add(gid)
      return n
    })

  return (
    <>
      <PageHead title={data?.name || 'Тренер'} sub={`${pct}% от оплат учеников своих групп за месяц`}>
        <button className="btn ghost" onClick={onBack}>
          ← Все зарплаты
        </button>
      </PageHead>
      <div className="toolbar">
        <MonthNav month={month} setMonth={setMonth} />
      </div>
      <State loading={loading} error={error}>
        {rows.length ? (
          <>
            <div className="kpis">
              <div className="card kpi">
                <span>Оплатили</span>
                <b>{payers}</b>
              </div>
              <div className="card kpi">
                <span>Оплаты</span>
                <b>{money(total)}</b>
              </div>
              <div className="card kpi">
                <span>Зарплата {pct}%</span>
                <b>{money((total * pct) / 100)}</b>
              </div>
            </div>
            <section className="card flush">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Группа / ученик</th>
                      <th className="num">Оплатили</th>
                      <th className="num">Оплаты</th>
                      <th className="num">ЗП {pct}%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...groups.entries()].map(([gid, g]) => {
                      const st = [...g.students.values()]
                      const gs = st.reduce((t, s) => t + s.share, 0)
                      const isOpen = open.has(gid)
                      return [
                        <tr key={gid} className="grp">
                          <td>
                            <button className="link" onClick={() => toggle(gid)} aria-expanded={isOpen}>
                              {isOpen ? '▾' : '▸'} <b>{g.name}</b>
                            </button>
                            <small className="muted block">{g.branch}</small>
                          </td>
                          <td className="num">{st.length}</td>
                          <td className="num">{money(gs)}</td>
                          <td className="num">
                            <b>{money((gs * pct) / 100)}</b>
                          </td>
                        </tr>,
                        ...(isOpen
                          ? st.map((s, i) => (
                              <tr key={gid + i} className="sub">
                                <td>
                                  {s.name}
                                  <small className="muted block">{s.dates.join(', ')}</small>
                                </td>
                                <td className="num" />
                                <td className="num">
                                  {money(s.amount)}
                                  {s.share !== s.amount && <small className="muted block">доля {money(s.share)}</small>}
                                </td>
                                <td className="num">{money((s.share * pct) / 100)}</td>
                              </tr>
                            ))
                          : []),
                      ]
                    })}
                  </tbody>
                </table>
              </div>
            </section>
            <p className="muted small">
              Живой расчёт по оплатам. Цифра в «Зарплатах» обновится после «Рассчитать за месяц» (утверждённые не меняются).
            </p>
          </>
        ) : (
          <section className="card">
            <Empty text="В этом месяце оплат от учеников этого тренера нет." icon="layers" />
          </section>
        )}
      </State>
      {accruals && (
        <>
          <h3>Начисление и выплата по филиалам</h3>
          {accruals}
        </>
      )}
    </>
  )
}
