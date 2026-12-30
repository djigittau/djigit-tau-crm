import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import TrainerSalary from './TrainerSalary'
import { sb, ROLE_LABEL, type Role } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, PageHead, Empty, Modal, Field, Icon, act, money, toast, DateRange } from '../lib/ui'
import { loadBranches, loadStaff, METHODS, thisMonth, monthBounds, today, thisPeriod } from '../lib/refs'

type Acc = {
  id: string
  profile_id: string
  branch_id: string
  base_amount: number
  lessons_count: number
  lesson_rate: number
  lessons_amount: number
  sales_amount: number
  percent: number
  percent_amount: number
  bonus_amount: number
  fine_amount: number
  total: number
  status: 'draft' | 'approved' | 'paid'
  person: { full_name: string; role: Role } | null
  branch: { name: string } | null
  salary_payments: { amount: number }[]
}
const STATUS = { draft: 'Черновик', approved: 'Утверждено', paid: 'Выплачено' }
const ROLE_TABS: [Role | '', string][] = [['', 'Все'], ['trainer', 'Тренеры'], ['admin', 'Администраторы'], ['sales', 'Отдел продаж'], ['manager', 'Управляющие']]
const badge = (s: Acc['status']) => <span className={'badge ' + (s === 'draft' ? '' : s === 'approved' ? 'gold' : 'ok')}>{STATUS[s]}</span>

// Тренер: свой % от оплат абонементов учеников его групп за месяц (минус возвраты) + бонусы − штрафы.
// Остальные: оклад по филиалу + бонусы − штрафы. Считает база (accrue_salaries, миграция 0013).
// Тренер, работающий в нескольких филиалах, — одна строка с суммой; филиалы раскрываются по стрелке.
export default function Salaries() {
  const me = useMe()
  const boss = me.role === 'director' || me.role === 'manager' || me.role === 'admin'
  const [period, setPeriod] = useState(thisPeriod())
  const month = period.from.slice(0, 7) // начисление в базе — за целый месяц
  const [branchF, setBranchF] = useState('')
  const [roleF, setRoleF] = useState<Role | ''>('')
  const [params, setParams] = useSearchParams()
  const trainerId = params.get('trainer')
  const openTrainer = (pid: string) => setParams({ trainer: pid })
  // Имя тренера — ссылка на его расшифровку (группы, ученики, даты оплат).
  const nameCell = (a: Acc) =>
    a.person?.role === 'trainer' ? (
      <button className="link" onClick={() => openTrainer(a.profile_id)}>
        <b>{a.person.full_name}</b>
      </button>
    ) : (
      <b>{a.person?.full_name}</b>
    )
  const [pay, setPay] = useState<{ acc: Acc; amount: string; method: string; date: string; key: string } | null>(null)
  const [bonus, setBonus] = useState<{ profile: string; branch: string; amount: string; reason: string } | null>(null)

  const { data, loading, error, reload } = useLoad(async () => {
    const [acc, branches, staff, pct] = await Promise.all([
      sb
        .from('salary_accruals')
        .select('*, person:profiles!salary_accruals_profile_id_fkey(full_name, role), branch:branches(name), salary_payments(amount)')
        .eq('period', monthBounds(month).d0)
        .order('total', { ascending: false })
        .then(must),
      loadBranches(),
      loadStaff(),
      sb.from('crm_settings').select('value').eq('key', 'trainer_percent').maybeSingle().then(must),
    ])
    return { acc: acc as unknown as Acc[], branches, staff, pct: Number((pct as { value: unknown } | null)?.value ?? 0) }
  }, [month])

  const list = (data?.acc ?? []).filter((a) => (!branchF || a.branch_id === branchF) && (!roleF || a.person?.role === roleF))
  const paidOf = (a: Acc) => a.salary_payments.reduce((t, p) => t + Number(p.amount), 0)
  const sum = (f: (a: Acc) => number) => list.reduce((t, a) => t + f(a), 0)
  const sumOf = (rows: Acc[], f: (a: Acc) => number) => rows.reduce((t, a) => t + f(a), 0)

  // Группы по сотруднику, сортировка по сумме начислений (большие сверху).
  const groups = Object.entries(
    list.reduce<Record<string, Acc[]>>((m, a) => {
      ;(m[a.profile_id] ??= []).push(a)
      return m
    }, {}),
  ).sort((x, y) => sumOf(y[1], (a) => Number(a.total)) - sumOf(x[1], (a) => Number(a.total)))

  async function calculate() {
    const ids = branchF ? [branchF] : (data?.branches ?? []).map((b) => b.id)
    let n = 0
    const ok = await act(async () => {
      for (const b of ids) n += must(await sb.rpc('accrue_salaries', { p_period: monthBounds(month).d0, p_branch: b })) as number
    })
    if (ok) {
      toast(n ? `Пересчитано начислений: ${n}` : 'Нет черновиков для пересчёта')
      reload()
    }
  }

  // Процент по умолчанию — для тренеров без своего процента (свой задаёт директор в «Сотрудниках»).
  async function saveDefaultPct() {
    const v = prompt('Процент тренера по умолчанию, %', String(data?.pct ?? 0))
    if (v == null) return
    const n = Number(v.replace(',', '.'))
    if (await act(async () => {
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Процент — от 0 до 100')
      must(await sb.from('crm_settings').upsert({ key: 'trainer_percent', value: n }))
    }, 'Процент сохранён')) reload()
  }

  async function setStatus(a: Acc, status: Acc['status']) {
    if (await act(async () => must(await sb.from('salary_accruals').update({ status }).eq('id', a.id)), status === 'approved' ? 'Утверждено' : 'Сохранено')) reload()
  }

  async function savePay() {
    if (!pay) return
    const ok = await act(async () => {
      const amount = Number(pay.amount)
      if (!(amount > 0)) throw new Error('Сумма должна быть больше нуля')
      must(
        await sb.from('salary_payments').insert({
          accrual_id: pay.acc.id,
          profile_id: pay.acc.profile_id,
          branch_id: pay.acc.branch_id,
          amount,
          method: pay.method,
          paid_on: pay.date,
          paid_by: me.id,
          idempotency_key: pay.key,
        }),
      )
    }, 'Выплата записана')
    if (ok) {
      setPay(null)
      reload()
    }
  }

  async function saveBonus() {
    if (!bonus) return
    const ok = await act(async () => {
      if (!bonus.profile || !bonus.branch) throw new Error('Выберите сотрудника и филиал')
      if (!(Number(bonus.amount) > 0)) throw new Error('Сумма должна быть больше нуля')
      if (!bonus.reason.trim()) throw new Error('Укажите, за что бонус')
      const day = month === thisMonth() ? today() : monthBounds(month).d0
      must(await sb.from('bonuses').insert({ profile_id: bonus.profile, branch_id: bonus.branch, amount: Number(bonus.amount), reason: bonus.reason.trim(), given_on: day }))
      must(await sb.rpc('accrue_salaries', { p_period: monthBounds(month).d0, p_branch: bonus.branch }))
    }, 'Бонус начислен')
    if (ok) {
      setBonus(null)
      reload()
    }
  }

  // Строка одного начисления (одного филиала).
  function renderRow(a: Acc, sub: boolean) {
    const paid = paidOf(a)
    return (
      <tr key={a.id} className={sub ? 'sub' : undefined}>
        <td>
          {sub ? <b>{a.branch?.name}</b> : nameCell(a)}
          <small className="muted block">
            {sub ? a.person?.full_name : <>{a.person && ROLE_LABEL[a.person.role]} · {a.branch?.name}</>}
          </small>
        </td>
        <td className="num">{money(a.base_amount)}</td>
        <td className="num">
          {a.person?.role === 'trainer' || a.percent > 0 ? (
            <>
              {money(a.percent_amount)}
              <small className="muted block">
                {a.percent}% от {money(a.sales_amount)}{a.person?.role === 'trainer' ? ` · занятий ${a.lessons_count}` : ' · мерч'}
              </small>
            </>
          ) : (
            '—'
          )}
        </td>
        <td className="num">{money(a.bonus_amount)}</td>
        <td className="num">{a.fine_amount > 0 ? <span className="danger-text">−{money(a.fine_amount)}</span> : money(0)}</td>
        <td className="num">
          <b>{money(a.total)}</b>
        </td>
        <td className="num">{money(paid)}</td>
        <td>{badge(a.status)}</td>
        <td className="act">
          {a.status === 'draft' && boss && (
            <button className="btn ghost sm" onClick={() => setStatus(a, 'approved')}>
              Утвердить
            </button>
          )}
          {a.status !== 'draft' && paid < Number(a.total) && (
            <button
              className="btn ghost sm"
              onClick={() => setPay({ acc: a, amount: String(Math.max(0, Number(a.total) - paid)), method: 'transfer', date: today(), key: crypto.randomUUID() })}
            >
              Выплатить
            </button>
          )}
          {a.status === 'approved' && boss && paid >= Number(a.total) && (
            <button className="btn ghost sm" onClick={() => setStatus(a, 'paid')}>
              Закрыть
            </button>
          )}
        </td>
      </tr>
    )
  }

  // Сводная строка сотрудника с несколькими филиалами.
  function summaryRow(pid: string, rows: Acc[]) {
    const f = rows[0]
    const s = (g: (a: Acc) => number) => sumOf(rows, g)
    const statuses = [...new Set(rows.map((r) => r.status))]
    return (
      <tr key={pid} className="grp">
        <td>
          <span className="block">{nameCell(f)}</span>
          <small className="muted block">
            {f.person && ROLE_LABEL[f.person.role]} · {rows.length === data?.branches.length ? 'все филиалы' : rows.map((r) => r.branch?.name).join(', ')}
          </small>
        </td>
        <td className="num">{money(s((a) => Number(a.base_amount)))}</td>
        <td className="num">
          {f.person?.role === 'trainer' || f.percent > 0 ? (
            <>
              {money(s((a) => Number(a.percent_amount)))}
              <small className="muted block">
                {f.person?.role === 'trainer' ? 'продажи' : `мерч ${f.percent}% от`} {money(s((a) => Number(a.sales_amount)))}{f.person?.role === 'trainer' && ` · занятий ${s((a) => a.lessons_count)}`}
              </small>
            </>
          ) : (
            '—'
          )}
        </td>
        <td className="num">{money(s((a) => Number(a.bonus_amount)))}</td>
        <td className="num">
          {s((a) => Number(a.fine_amount)) > 0 ? <span className="danger-text">−{money(s((a) => Number(a.fine_amount)))}</span> : money(0)}
        </td>
        <td className="num">
          <b>{money(s((a) => Number(a.total)))}</b>
        </td>
        <td className="num">{money(s(paidOf))}</td>
        <td>{statuses.length === 1 ? badge(statuses[0]) : <span className="muted">разные</span>}</td>
        <td />
      </tr>
    )
  }

  // Начисления тренера по филиалам (утвердить/выплатить) — показываются внутри его страницы.
  const mine = (data?.acc ?? []).filter((a) => a.profile_id === trainerId)
  const accTable = mine.length ? (
    <section className="card flush">
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Филиал</th>
              <th className="num">Оклад</th>
              <th className="num">% от абонементов</th>
              <th className="num">Бонусы</th>
              <th className="num">Штрафы</th>
              <th className="num">Итого</th>
              <th className="num">Выплачено</th>
              <th>Статус</th>
              <th />
            </tr>
          </thead>
          <tbody>{mine.map((r) => renderRow(r, true))}</tbody>
        </table>
      </div>
    </section>
  ) : null

  return (
    <>
      {trainerId ? (
        <TrainerSalary id={trainerId} period={period} setPeriod={setPeriod} onBack={() => setParams({})} accruals={accTable} />
      ) : (
      <>
      <PageHead title="Зарплаты" sub={<>Тренер: % от абонементов + бонусы − штрафы. Остальные: оклад + бонусы − штрафы, управляющей ещё % с мерча.{me.role === 'director' && data && <> · по умолчанию <button className="link" onClick={saveDefaultPct}>{data.pct}% тренерам</button></>}</>}>
        {boss && (
          <button className="btn ghost" onClick={() => setBonus({ profile: '', branch: branchF || (data?.branches.length === 1 ? data.branches[0].id : ''), amount: '', reason: '' })}>
            <Icon name="plus" /> Бонус
          </button>
        )}
        <button className="btn" onClick={calculate} disabled={!data}>
          Рассчитать за месяц
        </button>
      </PageHead>
      <div className="toolbar">
        <DateRange value={period} onChange={setPeriod} />
        {period.from.slice(0, 7) !== period.to.slice(0, 7) && <span className="muted small">Зарплата считается за целый месяц — показан {new Date(month + '-15').toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}</span>}
        {(data?.branches.length ?? 0) > 1 && (
          <select value={branchF} onChange={(e) => setBranchF(e.target.value)} aria-label="Филиал">
            <option value="">Все филиалы</option>
            {data!.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="seg" role="tablist" style={{ marginBottom: 12, maxWidth: '100%', overflowX: 'auto' }}>
        {ROLE_TABS.map(([r, label]) => (
          <button key={r} role="tab" aria-selected={roleF === r} className={roleF === r ? 'on' : ''} style={{ whiteSpace: 'nowrap', flex: 'none' }} onClick={() => setRoleF(r)}>
            {label}
          </button>
        ))}
      </div>
      <State loading={loading} error={error}>
        {list.length ? (
          <>
            <div className="kpis">
              <div className="card kpi">
                <span>Начислено</span>
                <b>{money(sum((a) => Number(a.total)))}</b>
              </div>
              <div className="card kpi">
                <span>Выплачено</span>
                <b>{money(sum(paidOf))}</b>
              </div>
              <div className="card kpi">
                <span>К выплате</span>
                <b>{money(sum((a) => Math.max(0, Number(a.total) - paidOf(a))))}</b>
              </div>
            </div>
            <section className="card flush">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Сотрудник</th>
                      <th className="num">Оклад</th>
                      <th className="num">% от абонементов</th>
                      <th className="num">Бонусы</th>
                      <th className="num">Штрафы</th>
                      <th className="num">Итого</th>
                      <th className="num">Выплачено</th>
                      <th>Статус</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map(([pid, rows]) => (rows.length === 1 ? renderRow(rows[0], false) : summaryRow(pid, rows)))}
                  </tbody>
                </table>
              </div>
            </section>
            <p className="muted small">
              Черновики пересчитываются кнопкой «Рассчитать за месяц». Утверждённые не меняются — изменить их может только директор. Выплата доступна после утверждения.
            </p>
          </>
        ) : (
          <section className="card">
            <Empty text="Начислений за месяц нет. Нажмите «Рассчитать за месяц» — посчитаем процент тренеров от абонементов, оклады, бонусы и штрафы." icon="layers" />
          </section>
        )}
      </State>
      </>
      )}

      {pay && (
        <Modal
          title={`Выплата · ${pay.acc.person?.full_name}`}
          onClose={() => setPay(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setPay(null)}>
                Отмена
              </button>
              <button className="btn" onClick={savePay}>
                Записать выплату
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Сумма, ₸">
              <input type="number" min={1} autoFocus value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
            </Field>
            <Field label="Дата">
              <input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} />
            </Field>
            <Field label="Способ">
              <select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                {Object.entries(METHODS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Modal>
      )}

      {bonus && (
        <Modal
          title="Бонус сотруднику"
          onClose={() => setBonus(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setBonus(null)}>
                Отмена
              </button>
              <button className="btn" onClick={saveBonus}>
                Начислить
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Филиал">
              <select value={bonus.branch} onChange={(e) => setBonus({ ...bonus, branch: e.target.value, profile: '' })}>
                <option value="">—</option>
                {data?.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Сотрудник">
              <select value={bonus.profile} onChange={(e) => setBonus({ ...bonus, profile: e.target.value })}>
                <option value="">—</option>
                {data?.staff.filter((s) => s.branches.includes(bonus.branch)).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Сумма, ₸">
              <input type="number" min={1} value={bonus.amount} onChange={(e) => setBonus({ ...bonus, amount: e.target.value })} />
            </Field>
            <Field label="За что">
              <input value={bonus.reason} onChange={(e) => setBonus({ ...bonus, reason: e.target.value })} />
            </Field>
          </div>
        </Modal>
      )}
    </>
  )
}
