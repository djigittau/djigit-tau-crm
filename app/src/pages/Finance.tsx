import { useState } from 'react'
import { sb } from '../lib/supabase'
import { useLoad, must, fetchAll, State, PageHead, Empty, money, DateRange } from '../lib/ui'
import { loadBranches, loadMerchPays, thisPeriod, rangeBounds, withStudio, type Period } from '../lib/refs'

type Line = { branch_id: string | null; amount: number }

export async function loadFinance(period: Period) {
  const { d0, d1, t0, t1 } = rangeBounds(period)
  const [pays, exps, sal, ins, branches, merch] = await Promise.all([
    fetchAll((a, b) => sb.from('payments').select('branch_id, amount, kind, purpose').gte('paid_at', t0).lt('paid_at', t1).order('id').range(a, b)),
    sb.from('expenses').select('branch_id, amount, cat:expense_categories(name)').gte('spent_on', d0).lt('spent_on', d1).then(must),
    sb.rpc('salary_expense', { p_from: d0, p_to: d1 }).then(must),
    sb.from('employee_insurance').select('branch_id, amount').gte('paid_on', d0).lt('paid_on', d1).then(must),
    loadBranches(),
    loadMerchPays(t0, t1),
  ])
  return {
    pays: [...pays, ...merch] as unknown as (Line & { kind: string; purpose: string })[],
    exps: withStudio(exps as unknown as (Line & { cat: { name: string } | null })[], branches).rows,
    sal: sal as Line[],
    ins: ins as Line[],
    branches: withStudio(exps as unknown as Line[], branches).branches,
  }
}
const sum = (l: Line[], b?: string) => l.filter((x) => !b || x.branch_id === b).reduce((t, x) => t + Number(x.amount), 0)
export function finRow(data: Awaited<ReturnType<typeof loadFinance>>, b?: string) {
  const income = sum(data.pays.filter((p) => p.kind === 'payment'), b)
  const refunds = sum(data.pays.filter((p) => p.kind === 'refund'), b)
  const expenses = sum(data.exps, b)
  const salaries = sum(data.sal, b)
  const insurance = sum(data.ins, b)
  return { income, refunds, expenses, salaries, insurance, profit: income - refunds - expenses - salaries - insurance }
}

// Финансы месяца по реальным операциям: поступления − возвраты − расходы − начисленные зарплаты − медстраховка.
// Зарплата — начисление за месяц, а если его ещё нет — расчёт (RPC salary_expense); медстраховка — по дате оплаты полиса.
export default function Finance() {
  const [period, setPeriod] = useState(thisPeriod())
  const { data, loading, error } = useLoad(() => loadFinance(period), [period.from, period.to])
  const row = (b?: string) => (data ? finRow(data, b) : null)
  const all = row()
  const merch = sum((data?.pays ?? []).filter((p) => p.purpose === 'merch'))
  const byCat = new Map<string, number>()
  for (const e of data?.exps ?? []) byCat.set(e.cat?.name ?? '—', (byCat.get(e.cat?.name ?? '—') ?? 0) + Number(e.amount))
  const empty = all && !all.income && !all.expenses && !all.salaries && !all.insurance && !all.refunds

  return (
    <>
      <PageHead title="Финансы" sub="Поступления и расходы месяца по реальным операциям" />
      <div className="toolbar">
        <DateRange value={period} onChange={setPeriod} />
      </div>
      <State loading={loading} error={error}>
        {all && !empty ? (
          <>
            <div className="kpis">
              <div className="card kpi">
                <span>Поступления</span>
                <b>{money(all.income)}</b>
                {merch > 0 && <small className="muted">в том числе мерч {money(merch)}</small>}
              </div>
              <div className="card kpi">
                <span>Расходы всего</span>
                <b>{money(all.refunds + all.expenses + all.salaries + all.insurance)}</b>
              </div>
              <div className={'card kpi' + (all.profit < 0 ? ' neg' : '')}>
                <span>Прибыль</span>
                <b>{money(all.profit)}</b>
              </div>
            </div>
            <div className="grid-2">
              <section className="card">
                <h3>Расходы по статьям</h3>
                <table>
                  <tbody>
                    <tr>
                      <td>Зарплаты (% тренеров и оклады)</td>
                      <td className="num">{money(all.salaries)}</td>
                    </tr>
                    <tr>
                      <td>Медицинская страховка</td>
                      <td className="num">{money(all.insurance)}</td>
                    </tr>
                    {all.refunds > 0 && (
                      <tr>
                        <td>Возвраты клиентам</td>
                        <td className="num">{money(all.refunds)}</td>
                      </tr>
                    )}
                    {[...byCat].sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                      <tr key={k}>
                        <td>{k}</td>
                        <td className="num">{money(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              {(data?.branches.length ?? 0) > 1 && (
                <section className="card">
                  <h3>По филиалам</h3>
                  <table>
                    <thead>
                      <tr>
                        <th />
                        <th className="num">Поступления</th>
                        <th className="num">Расходы</th>
                        <th className="num">Прибыль</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data!.branches.map((b) => {
                        const r = row(b.id)!
                        return (
                          <tr key={b.id}>
                            <td>{b.name}</td>
                            <td className="num">{money(r.income)}</td>
                            <td className="num">{money(r.refunds + r.expenses + r.salaries + r.insurance)}</td>
                            <td className={'num' + (r.profit < 0 ? ' danger-text' : '')}>{money(r.profit)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </section>
              )}
            </div>
          </>
        ) : (
          <section className="card">
            <Empty text="За этот месяц операций нет" icon="layers" />
          </section>
        )}
      </State>
    </>
  )
}
