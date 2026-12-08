import { useState } from 'react'
import { sb } from '../lib/supabase'
import { useLoad, must, State, money, fmtDate } from '../lib/ui'
import { thisMonth, monthBounds } from '../lib/refs'

type Sale = {
  id: string
  created_at: string
  title: string
  amount_due: number
  manager_id: string
  manager: { full_name: string; role: string } | null
  student: { full_name: string } | null
  branch: { name: string } | null
  payments: { amount: number; kind: string }[]
}

// Главная: отдел продаж за месяц — кто кому продал, на сколько и сколько оплачено. Только продажи сотрудников с ролью «Отдел продаж».
export default function HomeSales() {
  const [month, setMonth] = useState(thisMonth())
  const { data, loading, error } = useLoad(async () => {
    const b = monthBounds(month)
    const rows = must(
      await sb
        .from('sales')
        .select('id, created_at, title, amount_due, manager_id, manager:profiles!sales_manager_id_fkey(full_name, role), student:students(full_name), branch:branches(name), payments(amount, kind)')
        .eq('status', 'active')
        .not('manager_id', 'is', null)
        .gte('created_at', b.t0)
        .lt('created_at', b.t1)
        .order('created_at'),
    ) as unknown as Sale[]
    return rows.filter((x) => x.manager?.role === 'sales')
  }, [month])
  const paid = (x: Sale) => x.payments.reduce((t, p) => t + (p.kind === 'refund' ? -1 : 1) * Number(p.amount), 0)
  const by = new Map<string, Sale[]>()
  for (const x of data ?? []) by.set(x.manager_id, [...(by.get(x.manager_id) ?? []), x])
  const people = [...by].map(([id, ss]) => ({ id, name: ss[0].manager?.full_name ?? '—', ss, sum: ss.reduce((t, x) => t + Number(x.amount_due), 0), paid: ss.reduce((t, x) => t + paid(x), 0) }))
  people.sort((a, b) => b.paid - a.paid)
  const all = data ?? []

  return (
    <section className="card">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>Отдел продаж</h3>
        <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Месяц" style={{ width: 'auto' }} />
      </div>
      <State loading={loading} error={error}>
        {people.length ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Менеджер</th>
                    <th className="num">Продаж</th>
                    <th className="num">На сумму</th>
                    <th className="num">Оплачено</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td className="num">{p.ss.length}</td>
                      <td className="num">{money(p.sum)}</td>
                      <td className="num">{money(p.paid)}</td>
                    </tr>
                  ))}
                  {people.length > 1 && (
                    <tr style={{ fontWeight: 700 }}>
                      <td>Всего</td>
                      <td className="num">{all.length}</td>
                      <td className="num">{money(all.reduce((t, x) => t + Number(x.amount_due), 0))}</td>
                      <td className="num">{money(all.reduce((t, x) => t + paid(x), 0))}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {people.map((p) => (
              <details key={p.id} style={{ marginTop: 10 }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                  {p.name} — кому продал · {p.ss.length}
                </summary>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Дата</th>
                        <th>Ученик</th>
                        <th>Филиал</th>
                        <th>Абонемент</th>
                        <th className="num">Сумма</th>
                        <th className="num">Оплачено</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.ss.map((x) => (
                        <tr key={x.id}>
                          <td>{fmtDate(x.created_at)}</td>
                          <td>{x.student?.full_name ?? '—'}</td>
                          <td>{x.branch?.name ?? '—'}</td>
                          <td>{/^\d+$/.test(x.title) ? `${x.title} занятий` : x.title}</td>
                          <td className="num">{money(x.amount_due)}</td>
                          <td className={paid(x) < Number(x.amount_due) ? 'num danger-text' : 'num'}>{money(paid(x))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            ))}
          </>
        ) : (
          <p className="muted">В этом месяце продаж отдела продаж нет.</p>
        )}
      </State>
    </section>
  )
}
