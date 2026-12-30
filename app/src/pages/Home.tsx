import { useState } from 'react'
import { Link } from 'react-router-dom'
import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, fetchAll, State, PageHead, Empty, fmtDateTime, fmtDate, money, DateRange, Modal, Field, act } from '../lib/ui'
import HomeToday from './HomeToday'
import HomeSales from './HomeSales'
import { monthBounds, thisPeriod, thisMonth, monthName, loadBranches, loadMerchPays } from '../lib/refs'
import { Gazyri, loadPlans, type Plan } from './Reminders'
import MorningBrief from './MorningBrief'
import WeekRace from './WeekRace'
import { KPI } from './Trials'

type OpenShift = { id: string; started_at: string; profiles: { full_name: string } | null; branches: { name: string } | null }

// Главная директора и управляющего: только реальные данные из базы, в пределах видимых филиалов.
export default function Home() {
  const me = useMe()
  const { data, loading, error } = useLoad(async () => {
    const count = async (t: string, f?: (q: any) => any) => {
      let q = sb.from(t).select('*', { count: 'exact', head: true })
      if (f) q = f(q)
      const r = await q
      if (r.error) throw r.error
      return r.count ?? 0
    }
    const [branches, staff, students, groups, open] = await Promise.all([
      count('branches', (q) => q.eq('is_active', true)),
      count('profiles', (q) => q.eq('status', 'active')),
      count('students', (q) => q.eq('status', 'active')),
      count('groups', (q) => q.eq('status', 'active')),
      sb
        .from('shifts')
        .select('id, started_at, profiles!shifts_profile_id_fkey(full_name), branches(name)')
        .is('ended_at', null)
        .order('started_at')
        .then(must),
    ])
    return { branches, staff, students, groups, open: (open ?? []) as unknown as OpenShift[] }
  }, [])

  return (
    <>
      <PageHead title={`Здравствуйте, ${me.full_name.split(' ')[0]}`} sub={new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Almaty' })} />
      {me.role === 'director' && <MorningBrief />}
      {me.role === 'director' && <StudioPlan />}
      {me.role === 'director' && <MonthMoney students={data?.students} />}
      <HomeToday />
      <div className="grid-2">
        <Funnel />
        <Events />
      </div>
      <State loading={loading} error={error}>
        {data && (
          <div className="kpis">
            <Kpi label="Филиалы" value={data.branches} to="/branches" />
            <Kpi label="Сотрудники" value={data.staff} to="/employees" />
            <Kpi label="Активные ученики" value={data.students} to="/students" />
            <Kpi label="Активные группы" value={data.groups} to="/groups" />
          </div>
        )}
      </State>
      <HomeSales />
      {me.role === 'director' && <WeekRace />}
      {data && (
        <section className="card">
          <h3>Сейчас на смене · {data.open.length}</h3>
          {data.open.length ? (
            <table>
              <thead>
                <tr>
                  <th>Сотрудник</th>
                  <th>Филиал</th>
                  <th>Начало</th>
                </tr>
              </thead>
              <tbody>
                {data.open.map((s) => (
                  <tr key={s.id}>
                    <td>{s.profiles?.full_name}</td>
                    <td>{s.branches?.name ?? '—'}</td>
                    <td>{fmtDateTime(s.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty text="Никто не на смене" icon="clock" />
          )}
        </section>
      )}
    </>
  )
}

// Плитка-ссылка: нажатие открывает раздел (Главная — только директор и управляющий, им доступны все четыре).
function Kpi({ label, value, to }: { label: string; value: number; to: string }) {
  return (
    <Link className="card kpi tile" to={to}>
      <span>{label}</span>
      <b>{value.toLocaleString('ru-RU')}</b>
      <small className="muted">открыть ›</small>
    </Link>
  )
}

// ---------- деньги: выручка, расходы по статьям, прибыль и динамика за 6 месяцев ----------
// Как в «Финансах»: выручка = поступления − возвраты; расходы = все статьи (аренда, коммунальные, доп.) + выплаченные зарплаты + медстраховка.
type Row = { amount: number; kind?: string; paid_at?: string; spent_on?: string; paid_on?: string; cat?: { name: string } | null }
const shift = (m: string, k: number) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1 + k, 1)).toISOString().slice(0, 7)
}
// Месяц записи по Алматы: у платежа — время оплаты, у расходов — дата.
const monthOf = (r: Row) => (r.paid_at ? new Date(r.paid_at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' }) : (r.spent_on ?? r.paid_on ?? '')).slice(0, 7)
const dayOfRow = (r: Row) => (r.paid_at ? new Date(r.paid_at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' }) : (r.spent_on ?? r.paid_on ?? ''))
const mName = (m: string, long = false) => new Date(m + '-15').toLocaleDateString('ru-RU', long ? { month: 'long', year: 'numeric' } : { month: 'short' })

// ---------- воронка пробников за месяц (правила — как у плиток «Пробников») ----------
function Funnel() {
  const m0 = thisPeriod().from
  const { data } = useLoad(
    async () =>
      (await fetchAll((a, b) =>
        sb.from('trial_leads').select('id, status, trial_events(to_status)').gte('created_at', new Date(`${m0}T00:00:00+05:00`).toISOString()).order('id').range(a, b),
      )) as unknown as Parameters<(typeof KPI)[0][1]>[0][],
    [m0],
  )
  const rows = [0, 1, 2, 5].map((i) => [KPI[i][0], (data ?? []).filter(KPI[i][1]).length] as const)
  const all = rows[0][1] || 1
  return (
    <section className="card">
      <h3>
        Воронка пробников · {mName(m0.slice(0, 7), true)}
      </h3>
      {!data ? (
        <div className="loading">Загрузка…</div>
      ) : (
        rows.map(([label, n], i) => (
          <Link key={label} to="/trials" className={'funnel-row' + (i === 3 ? ' best' : '')}>
            <em style={{ width: `${(n / all) * 100}%` }} />
            <span>{label}</span>
            <b>
              {n} <small>{Math.round((n / all) * 100)}%</small>
            </b>
          </Link>
        ))
      )}
    </section>
  )
}

// ---------- последние события из журнала (RLS: управляющий — только свои филиалы) ----------
const EV: Record<string, string> = { students: 'Новый ученик', payments: 'Оплата', trial_leads: 'Заявка на пробное' }
function Events() {
  const { data } = useLoad(async () => {
    const [logs, branches] = await Promise.all([
      sb.from('audit_logs').select('at, entity, branch_id').eq('action', 'insert').in('entity', Object.keys(EV)).order('at', { ascending: false }).limit(40).then(must),
      loadBranches(),
    ])
    // одна продажа пишет ученика и оплату в одну минуту — показываем одной строкой
    const out: { key: string; at: string; branch: string; kinds: Set<string> }[] = []
    for (const l of logs as { at: string; entity: string; branch_id: string | null }[]) {
      const key = l.at.slice(0, 16) + (l.branch_id ?? '') + (l.entity === 'trial_leads' ? 't' : 's')
      const prev = out.find((x) => x.key === key)
      if (prev) prev.kinds.add(l.entity)
      else out.push({ key, at: l.at, branch: branches.find((b) => b.id === l.branch_id)?.name ?? '', kinds: new Set([l.entity]) })
    }
    return out.slice(0, 5)
  }, [])
  const label = (k: Set<string>) => (k.has('students') && k.has('payments') ? 'Новый ученик и оплата' : EV[[...k][0]])
  return (
    <section className="card">
      <h3 className="row" style={{ justifyContent: 'space-between' }}>
        Последние события
        <Link to="/audit" className="muted small">
          Журнал ›
        </Link>
      </h3>
      {!data ? (
        <div className="loading">Загрузка…</div>
      ) : data.length ? (
        data.map((e) => (
          <div key={e.key} className="event-row">
            <span>
              {label(e.kinds)}
              {e.branch && <small className="muted block">{e.branch}</small>}
            </span>
            <time className="muted">{fmtDateTime(e.at)}</time>
          </div>
        ))
      ) : (
        <Empty text="Событий пока нет" icon="clock" />
      )}
    </section>
  )
}

// «Студия»: продажи отдела продаж за месяц против плана директора. План — настройка crm_settings 'sales_plan' (пишет только директор).
function StudioPlan() {
  const m = thisMonth()
  const [edit, setEdit] = useState<Plan | null>(null)
  const { data, error, reload } = useLoad(async () => {
    const [{ count, error: e }, plans] = await Promise.all([
      // только продажи отдела продаж (новые клиенты), без продлений — та же мера, что у менеджера в «Мой день»
      sb.from('sales').select('id, manager:profiles!sales_manager_id_fkey!inner(role)', { count: 'exact', head: true }).eq('status', 'active').eq('manager.role', 'sales').gte('created_at', `${m}-01T00:00:00+05:00`),
      loadPlans(),
    ])
    if (e) throw e
    return { n: count ?? 0, plans }
  }, [m])
  if (error) return <State loading={false} error={error}>{null}</State>
  if (!data) return null
  const plan = data.plans[m] ?? {}
  async function save() {
    const num = (v?: number) => (v && v > 0 ? Math.round(v) : undefined)
    const next = { ...data!.plans, [m]: { studio: num(edit?.studio), manager: num(edit?.manager) } }
    if (await act(async () => must(await sb.from('crm_settings').upsert({ key: 'sales_plan', value: next })), 'План сохранён')) {
      setEdit(null)
      reload()
    }
  }
  return (
    <section className="card gz-card">
      <div>
        <small className="muted">Студия · продажи отдела продаж, {monthName(m).toLowerCase()}</small>
        <b className="gz-big">
          {data.n}
          {plan.studio ? <small className="muted"> из {plan.studio} по плану</small> : null}
        </b>
        <small className="muted block">
          {plan.manager ? `План на менеджера: ${plan.manager}` : 'План не задан'} ·{' '}
          <button className="link" onClick={() => setEdit({ ...plan })}>
            Изменить план
          </button>
        </small>
      </div>
      <Gazyri n={data.n} of={plan.studio} max={60} />
      {edit && (
        <Modal
          title={`План продаж · ${monthName(m).toLowerCase()}`}
          onClose={() => setEdit(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setEdit(null)}>Отмена</button>
              <button className="btn" onClick={save}>Сохранить</button>
            </>
          }
        >
          <Field label="Отдел продаж, всего продаж за месяц">
            <input type="number" min={0} value={edit.studio ?? ''} onChange={(e) => setEdit({ ...edit, studio: e.target.value ? Number(e.target.value) : undefined })} />
          </Field>
          <Field label="На одного менеджера продаж" hint="Видит менеджер в «Мой день»">
            <input type="number" min={0} value={edit.manager ?? ''} onChange={(e) => setEdit({ ...edit, manager: e.target.value ? Number(e.target.value) : undefined })} />
          </Field>
        </Modal>
      )}
    </section>
  )
}

function MonthMoney({ students }: { students?: number }) {
  const [period, setPeriod] = useState(thisPeriod())
  const month = period.to.slice(0, 7) // график — 6 месяцев до этого
  const { data, loading, error } = useLoad(async () => {
    const from = monthBounds([shift(month, -5), period.from.slice(0, 7)].sort()[0])
    const to = monthBounds(month)
    const [pays, exps, sal, ins, merch] = await Promise.all([
      fetchAll((a, b) => sb.from('payments').select('amount, kind, paid_at, branch_id, method').gte('paid_at', from.t0).lt('paid_at', to.t1).order('id').range(a, b)),
      sb.from('expenses').select('amount, spent_on, branch_id, comment, cat:expense_categories(name)').gte('spent_on', from.d0).lt('spent_on', to.d1).then(must),
      // Зарплата — начисление за месяц или, если его ещё нет, расчёт % тренеров (не по дню выплаты).
      sb.rpc('salary_expense', { p_from: from.d0, p_to: to.d1 }).then(must),
      sb.from('employee_insurance').select('amount, paid_on, branch_id, profile:profiles!employee_insurance_profile_id_fkey(full_name)').gte('paid_on', from.d0).lt('paid_on', to.d1).then(must),
      loadMerchPays(from.t0, to.t1),
    ])
    return {
      pays: [...pays, ...merch] as Row[],
      exps: exps as unknown as Row[],
      sal: (sal as { amount: number; period: string }[]).map((x) => ({ amount: x.amount, paid_on: x.period })) as Row[],
      ins: ins as Row[],
    }
  }, [period.from, period.to])

  const months = [-5, -4, -3, -2, -1, 0].map((k) => shift(month, k))
  const sum = (rows: Row[], m: string) => rows.filter((r) => monthOf(r) === m).reduce((t, r) => t + Number(r.amount) * (r.kind === 'refund' ? -1 : 1), 0)
  const series = months.map((m) => (data ? { m, inc: sum(data.pays, m), out: sum(data.exps, m) + sum(data.sal, m) + sum(data.ins, m) } : { m, inc: 0, out: 0 }))
  // плитки и статьи — за выбранные даты; зарплата начисляется за месяц, поэтому берётся по месяцам периода
  const inP = (r: Row) => dayOfRow(r) >= period.from && dayOfRow(r) <= period.to
  const inM = (r: Row) => monthOf(r) >= period.from.slice(0, 7) && monthOf(r) <= month
  const total = (rows: Row[], ok: (r: Row) => boolean) => rows.filter(ok).reduce((t, r) => t + Number(r.amount) * (r.kind === 'refund' ? -1 : 1), 0)
  const cur = data ? { inc: total(data.pays, inP), out: total(data.exps, inP) + total(data.sal, inM) + total(data.ins, inP) } : { inc: 0, out: 0 }
  const cats = new Map<string, number>()
  for (const e of data?.exps ?? []) if (inP(e)) cats.set(e.cat?.name ?? 'Прочие расходы', (cats.get(e.cat?.name ?? 'Прочие расходы') ?? 0) + Number(e.amount))
  if (data) {
    cats.set('Зарплаты (% тренеров и оклады)', total(data.sal, inM))
    cats.set('Медстраховка', total(data.ins, inP))
  }
  const catList = [...cats].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
  const catMax = Math.max(1, ...catList.map(([, v]) => v))
  const top = Math.max(1, ...series.flatMap((s) => [s.inc, s.out]))

  return (
    <>
      <div className="page-head">
        <h2 style={{ margin: 0, fontSize: 18 }}>Деньги с {fmtDate(period.from)} по {fmtDate(period.to)}</h2>
        <div className="actions">
          <DateRange value={period} onChange={setPeriod} />
          <Link className="btn ghost" to="/finance">
            Подробно
          </Link>
        </div>
      </div>
      <State loading={loading && !data} error={error}>
        <div className="kpis k4">
          <Link className="card kpi tile" to={`/money?tab=inc&m=${month}`}>
            <span>
              <i className="dot in" /> Выручка за период
            </span>
            <b>{money(cur.inc)}</b>
            <small className="muted">оплаты и мерч минус возвраты · подробнее ›</small>
          </Link>
          <Link className="card kpi tile" to={`/money?tab=out&m=${month}`}>
            <span>
              <i className="dot out" /> Расходы за период
            </span>
            <b>{money(cur.out)}</b>
            <small className="muted">все статьи, зарплаты, медстраховка · подробнее ›</small>
          </Link>
          <Link className={'card kpi tile' + (cur.inc - cur.out < 0 ? ' neg' : '')} to={`/money?tab=profit&m=${month}`}>
            <span>Прибыль за период</span>
            <b>{money(cur.inc - cur.out)}</b>
            <small className="muted">выручка − расходы · подробнее ›</small>
          </Link>
          <Link className="card kpi tile" to="/students">
            <span>Активные ученики</span>
            <b>{students == null ? '…' : students.toLocaleString('ru-RU')}</b>
            <small className="muted">открыть ›</small>
          </Link>
        </div>
        <div className="grid-2">
          <section className="card">
            <h3>Расходы по статьям</h3>
            {catList.length ? (
              <div className="hbars">
                {catList.map(([name, v]) => (
                  <div key={name} className="hbar" title={`${name}: ${money(v)}`}>
                    <span>{name}</span>
                    <div>
                      <i style={{ width: `${(v / catMax) * 100}%` }} />
                    </div>
                    <b>{money(v)}</b>
                  </div>
                ))}
              </div>
            ) : (
              <Empty text="Расходов за месяц нет" icon="layers" />
            )}
          </section>
          <section className="card">
            <h3>Выручка и расходы · 6 месяцев</h3>
            <div className="legend">
              <span>
                <i className="dot in" /> Выручка
              </span>
              <span>
                <i className="dot out" /> Расходы
              </span>
            </div>
            <div className="gbars" role="img" aria-label="Выручка и расходы по месяцам, значения — в таблице ниже">
              {series.map((s) => (
                <div key={s.m} className={'gbar' + (s.m === month ? ' on' : '')}>
                  <div className="pair">
                    <i className="in" style={{ height: `${(Math.max(0, s.inc) / top) * 100}%` }} title={`${mName(s.m, true)} · выручка ${money(s.inc)}`} />
                    <i className="out" style={{ height: `${(s.out / top) * 100}%` }} title={`${mName(s.m, true)} · расходы ${money(s.out)}`} />
                  </div>
                  <small>{mName(s.m)}</small>
                </div>
              ))}
            </div>
            <details className="small">
              <summary className="muted">Таблица</summary>
              <table>
                <thead>
                  <tr>
                    <th>Месяц</th>
                    <th className="num">Выручка</th>
                    <th className="num">Расходы</th>
                    <th className="num">Прибыль</th>
                  </tr>
                </thead>
                <tbody>
                  {series.map((s) => (
                    <tr key={s.m}>
                      <td>{mName(s.m, true)}</td>
                      <td className="num">{money(s.inc)}</td>
                      <td className="num">{money(s.out)}</td>
                      <td className={'num' + (s.inc - s.out < 0 ? ' danger-text' : '')}>{money(s.inc - s.out)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>
        </div>
      </State>
    </>
  )
}
