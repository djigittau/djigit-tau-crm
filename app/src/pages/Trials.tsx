import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { sb, normPhone, ROLE_LABEL, type Role } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, PageHead, Empty, Modal, Field, Icon, act, fmtDateTime, money, TZ, DateRange } from '../lib/ui'
import { loadBranches, loadGroups, TRIAL_STATUS, TRIAL_ORDER, toLocalInput, fromLocalInput, METHODS, thisPeriod } from '../lib/refs'
import { TrialForm, SalesPick } from './TrialFill'
import { TrainerPick } from './TrainerPick'
import SaleModal from './SaleModal'
import { range } from './Analytics'
import { TrainerTiles } from './GroupsBrowse'
import { StaffHead, StaffProps } from './StaffCard'
import type { Profile } from '../lib/supabase'

type Lead = {
  id: string
  parent_name: string | null
  phone: string | null
  child_name: string
  child_birth_date: string | null
  branch_id: string | null
  group_id: string | null
  trainer_id: string | null
  manager_id: string | null
  source: string | null
  trial_at: string | null
  status: string
  comment: string | null
  refusal_reason: string | null
  result: string | null
  created_at: string
  prepaid: number
  refund_request: number | null
  refund_note: string | null
  branch: { name: string } | null
  grp: { name: string } | null
  dance: { name: string } | null
  manager: { full_name: string } | null
  trial_events: { to_status: string | null; kind: string; done: boolean; due_at: string | null }[]
}
type Ev = { id: string; kind: string; from_status: string | null; to_status: string | null; text: string | null; due_at: string | null; done: boolean; created_at: string; author: { full_name: string; role: Role } | null }

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) + '%' : '—')
const monthStart = (shift = 0) => {
  const [y, m] = new Date().toLocaleDateString('sv-SE', { timeZone: TZ }).slice(0, 7).split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + shift, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01T00:00:00+05:00`
}

export default function Trials() {
  const me = useMe()
  // руководителям — календарь «с — по» (period='custom'), отделу продаж — прежний список периодов
  const [period, setPeriod] = useState(me.role === 'sales' ? 'month' : 'custom')
  const [dates, setDates] = useState(thisPeriod())
  const R = range(period === 'prev' || period === 'all' ? 'month' : period, dates.from, dates.to) // prev и all считаются ниже отдельно
  const [f, setF] = useState({ branch: '', manager: '', q: '' })
  const [adding, setAdding] = useState(false)
  // #/trials?lead=<id> — открыть карточку пробника (из общего поиска)
  const [openId, setOpenId] = useState<string | null>(null)
  const [kpiList, setKpiList] = useState<{ t: string; ls: Lead[] } | null>(null)
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    const l = params.get('lead')
    if (l) {
      setOpenId(l)
      setParams({}, { replace: true })
    }
  }, [params]) // eslint-disable-line react-hooks/exhaustive-deps
  const office = me.role !== 'sales'
  const [view, setView] = useState<'board' | 'people' | 'report'>('board')
  const [person, setPerson] = useState<string | null>(null)
  // Границы периода для оплат продажника (null — всё время).
  const bounds: [string, string] | null = period === 'all' ? null : period === 'prev' ? [new Date(monthStart(-1)).toISOString(), new Date(monthStart()).toISOString()] : [R.t0, R.t1]

  const { data, loading, error, reload } = useLoad(async () => {
    let q = sb
      .from('trial_leads')
      .select('*, branch:branches(name), grp:groups(name), dance:dance_types(name), manager:profiles!trial_leads_manager_id_fkey(full_name), trial_events(to_status, kind, done, due_at)')
      .order('created_at', { ascending: false })
    if (period === 'prev') q = q.gte('created_at', new Date(monthStart(-1)).toISOString()).lt('created_at', new Date(monthStart()).toISOString())
    else if (period !== 'all') q = q.gte('created_at', R.t0).lt('created_at', R.t1)
    const [leads, branches] = await Promise.all([q.then(must), loadBranches()])
    return { leads: leads as unknown as Lead[], branches }
  }, [period, R.t0, R.t1])

  const leads = (data?.leads ?? []).filter(
    (l) =>
      (!f.branch || l.branch_id === f.branch) &&
      (!f.manager || l.manager_id === f.manager) &&
      (!f.q || [l.child_name, l.parent_name, l.phone].join(' ').toLowerCase().includes(f.q.toLowerCase()) || (normPhone(f.q).length > 3 && normPhone(l.phone ?? '').includes(normPhone(f.q)))),
  )
  const managers = new Map<string, string>()
  for (const l of data?.leads ?? []) if (l.manager_id) managers.set(l.manager_id, l.manager?.full_name ?? '—')
  const reached = (l: Lead, s: string) => l.status === s || l.trial_events.some((e) => e.to_status === s)
  const stats = (list: Lead[]) => ({
    total: list.length,
    booked: list.filter((l) => reached(l, 'booked')).length,
    attended: list.filter((l) => reached(l, 'attended')).length,
    noShow: list.filter((l) => l.status === 'no_show').length,
    refused: list.filter((l) => l.status === 'refused').length,
    bought: list.filter((l) => l.status === 'bought').length,
  })
  const all = stats(leads)
  const by = (key: (l: Lead) => string) => {
    const m = new Map<string, Lead[]>()
    for (const l of leads) m.set(key(l), [...(m.get(key(l)) ?? []), l])
    return [...m].map(([k, v]) => ({ k, ...stats(v) })).sort((a, b) => b.total - a.total)
  }
  const reasons = new Map<string, number>()
  for (const l of leads) if (l.status === 'refused') reasons.set(l.refusal_reason ?? '—', (reasons.get(l.refusal_reason ?? '—') ?? 0) + 1)
  const now = Date.now()
  const overdue = (l: Lead) => l.trial_events.some((e) => e.kind === 'task' && !e.done && e.due_at && new Date(e.due_at).getTime() < now)

  return (
    <>
      <PageHead title={me.role === 'sales' ? 'Обработка пробников' : 'Пробники'} sub={`Заявок: ${all.total} · купили: ${all.bought} · конверсия ${pct(all.bought, all.total)}`}>
        <button className="btn" onClick={() => setAdding(true)}>
          <Icon name="plus" /> Новая заявка
        </button>
      </PageHead>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <input placeholder="Ребёнок, родитель, телефон" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Поиск" />
        </div>
        {office ? <DateRange value={dates} onChange={setDates} /> : <>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Период">
          <option value="today">Сегодня</option>
          <option value="yesterday">Вчера</option>
          <option value="week">Эта неделя</option>
          <option value="month">Этот месяц</option>
          <option value="prev">Прошлый месяц</option>
          <option value="custom">По датам…</option>
          <option value="all">Всё время</option>
        </select>
        {period === 'custom' && (
          <>
            <input type="date" value={dates.from} onChange={(e) => setDates({ ...dates, from: e.target.value })} aria-label="С даты" style={{ width: 'auto' }} />
            <input type="date" value={dates.to} onChange={(e) => setDates({ ...dates, to: e.target.value })} aria-label="По дату" style={{ width: 'auto' }} />
          </>
        )}
        </>}
        {(data?.branches.length ?? 0) > 1 && (
          <select value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} aria-label="Филиал">
            <option value="">Все филиалы</option>
            {data!.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        {managers.size > 1 && (
          <select value={f.manager} onChange={(e) => setF({ ...f, manager: e.target.value })} aria-label="Ответственный">
            <option value="">Все ответственные</option>
            {[...managers].map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        )}
      </div>
      {office && (
        <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
          <button className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>
            Доска
          </button>
          <button className={view === 'people' ? 'on' : ''} onClick={() => { setView('people'); setPerson(null) }}>
            По сотрудникам
          </button>
          <button className={view === 'report' ? 'on' : ''} onClick={() => setView('report')}>
            Отчёт
          </button>
        </div>
      )}
      {office && view === 'report' ? (
        <State loading={loading} error={error}>
          <SalesReport leads={leads} stats={stats} bounds={bounds} branch={f.branch} manager={f.manager} />
        </State>
      ) : office && view === 'people' ? (
        <State loading={loading} error={error}>
          {person ? (
            <SalesPerson id={person} leads={leads.filter((l) => l.manager_id === person)} stats={stats} bounds={bounds} onBack={() => setPerson(null)} onOpen={setOpenId} />
          ) : (
            <SalesTiles leads={leads} stats={stats} onPick={setPerson} />
          )}
        </State>
      ) : (
      <State loading={loading} error={error}>
        <div className="kpis">
          {/* Плитка открывает список этих заявок; те же условия, что в stats() */}
          {(
            [
              ['Заявок', () => true, ''],
              ['Записано на пробное', (l) => reached(l, 'booked'), ''],
              ['Пробное проведено', (l) => reached(l, 'attended'), ''],
              ['Не пришли', (l) => l.status === 'no_show', all.noShow ? ' neg' : ''],
              ['Ушли (отказ)', (l) => l.status === 'refused', ''],
              ['Купили абонемент', (l) => l.status === 'bought', ''],
            ] as [string, (l: Lead) => boolean, string][]
          ).map(([t, f, cls]) => {
            const ls = leads.filter(f)
            return (
              <div key={t} className={'card kpi' + cls} role="button" tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => setKpiList({ t, ls })} onKeyDown={(e) => e.key === 'Enter' && setKpiList({ t, ls })}>
                <span>{t}</span>
                <b>{ls.length}</b>
                <small className="muted">Открыть ›</small>
              </div>
            )
          })}
          <div className="card kpi">
            <span>Конверсия в покупку</span>
            <b>{pct(all.bought, all.total)}</b>
          </div>
        </div>

        <div className="funnel">
          {/* Отказы не висят на доске — их число в плитке «Ушли (отказ)» и в отчётах. */}
          {TRIAL_ORDER.filter((s) => s !== 'refused').map((s) => {
            // Сначала ближайшие пробные, потом без даты, в самом низу — у кого дата уже прошла.
            const rank = (l: Lead) => (!l.trial_at ? 1 : new Date(l.trial_at).getTime() < now ? 2 : 0)
            const col = leads
              .filter((l) => l.status === s)
              .sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? new Date(b.trial_at!).getTime() - new Date(a.trial_at!).getTime() : rank(a) === 0 ? new Date(a.trial_at!).getTime() - new Date(b.trial_at!).getTime() : 0))
            return (
              <div key={s} className={'fcol s-' + s}>
                <h4>
                  {TRIAL_STATUS[s]} <span className="badge">{col.length}</span>
                </h4>
                {col.map((l) => (
                  <button key={l.id} className={'fcard' + (overdue(l) ? ' late' : '')} onClick={() => setOpenId(l.id)}>
                    <b>{l.child_name}</b>
                    <span>{[l.parent_name, l.phone].filter(Boolean).join(' · ')}</span>
                    <small>
                      {[l.branch?.name, l.grp?.name, l.trial_at && 'пробное ' + fmtDateTime(l.trial_at)].filter(Boolean).join(' · ')}
                    </small>
                    <small>{l.manager?.full_name}</small>
                    {Number(l.prepaid) > 0 && <small style={{ color: 'var(--ok)', fontWeight: 700 }}>💰 предоплата {money(l.prepaid)}</small>}
                    {l.refund_request != null && <em>⏳ возврат на одобрении</em>}
                    {overdue(l) && <em>просрочена задача</em>}
                  </button>
                ))}
              </div>
            )
          })}
        </div>

        {all.total > 0 && (
          <div className="grid-2">
            <ConvTable title="Конверсия по ответственным" rows={by((l) => l.manager?.full_name ?? 'Без ответственного')} />
            <ConvTable title="Конверсия по филиалам" rows={by((l) => l.branch?.name ?? 'Без филиала')} />
            {reasons.size > 0 && (
              <section className="card">
                <h3>Причины отказов</h3>
                <table>
                  <tbody>
                    {[...reasons].sort((a, b) => b[1] - a[1]).map(([r, n]) => (
                      <tr key={r}>
                        <td>{r}</td>
                        <td className="num">{n}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </div>
        )}
      </State>
      )}

      {adding && (
        <Modal title="Новая заявка на пробное" onClose={() => setAdding(false)}>
          <TrialForm
            onSaved={() => {
              setAdding(false)
              reload()
            }}
          />
        </Modal>
      )}
      {kpiList && (
        <Modal title={`${kpiList.t} · ${kpiList.ls.length}`} onClose={() => setKpiList(null)}>
          {kpiList.ls.length ? (
            <table>
              <tbody>
                {kpiList.ls.map((l) => (
                  <tr key={l.id} className="clickable" onClick={() => { setKpiList(null); setOpenId(l.id) }}>
                    <td>
                      <b>{l.child_name}</b>
                      <small className="muted block">{[l.parent_name, l.phone].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td>
                      <span className="badge">{TRIAL_STATUS[l.status]}</span>
                      <small className="muted block">{[l.branch?.name, l.trial_at && 'пробное ' + fmtDateTime(l.trial_at), l.manager?.full_name].filter(Boolean).join(' · ')}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty text="Заявок нет" icon="check" />
          )}
        </Modal>
      )}
      {openId && <LeadCard id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
    </>
  )
}

type RepSale = { id: string; created_at: string; manager_id: string | null; title: string; amount_due: number; branch_id: string; manager: { full_name: string } | null; student: { full_name: string } | null; branch: { name: string } | null; payments: { amount: number; kind: string }[] }

// Отчёт отдела продаж за выбранный период: воронка по заявкам (созданным в периоде) и продажи (оформленные в периоде) по менеджерам.
function SalesReport({ leads, stats, bounds, branch, manager }: { leads: Lead[]; stats: (l: Lead[]) => Stats; bounds: [string, string] | null; branch: string; manager: string }) {
  const { data, loading, error } = useLoad(async () => {
    let q = sb
      .from('sales')
      .select('id, created_at, manager_id, title, amount_due, branch_id, manager:profiles!sales_manager_id_fkey(full_name), student:students(full_name), branch:branches(name), payments(amount, kind)')
      .eq('status', 'active')
      .not('manager_id', 'is', null) // без менеджера — абонементы из импорта таблицы, это не продажи отдела
      .order('created_at')
    if (bounds) q = q.gte('created_at', bounds[0]).lt('created_at', bounds[1])
    return must(await q) as unknown as RepSale[]
  }, [bounds?.[0], bounds?.[1]])
  const sales = (data ?? []).filter((x) => (!branch || x.branch_id === branch) && (!manager || x.manager_id === manager))
  const paid = (x: RepSale) => x.payments.reduce((t, p) => t + (p.kind === 'refund' ? -1 : 1) * Number(p.amount), 0)
  const names = new Map<string, string>()
  for (const l of leads) names.set(l.manager_id ?? '', l.manager?.full_name ?? 'Без ответственного')
  for (const x of sales) names.set(x.manager_id ?? '', x.manager?.full_name ?? 'Без ответственного')
  const rows = [...names].map(([id, name]) => {
    const ls = leads.filter((l) => (l.manager_id ?? '') === id)
    const ss = sales.filter((x) => (x.manager_id ?? '') === id)
    return { id, name, s: stats(ls), n: ss.length, sum: ss.reduce((t, x) => t + Number(x.amount_due), 0), paid: ss.reduce((t, x) => t + paid(x), 0) }
  }).sort((a, b) => b.sum - a.sum || b.s.total - a.s.total)
  const tot = { s: stats(leads), n: sales.length, sum: sales.reduce((t, x) => t + Number(x.amount_due), 0), paid: sales.reduce((t, x) => t + paid(x), 0) }
  const line = (name: string, r: typeof tot, bold = false) => (
    <tr key={name} style={bold ? { fontWeight: 700 } : undefined}>
      <td>{name}</td>
      <td className="num">{r.s.total}</td>
      <td className="num">{r.s.booked}</td>
      <td className="num">{r.s.attended}</td>
      <td className="num">{r.s.noShow}</td>
      <td className="num">{r.s.refused}</td>
      <td className="num">{r.s.bought}</td>
      <td className="num">{pct(r.s.bought, r.s.total)}</td>
      <td className="num">{r.n}</td>
      <td className="num">{money(r.sum)}</td>
      <td className="num">{money(r.paid)}</td>
    </tr>
  )
  return (
    <State loading={loading} error={error}>
      <section className="card flush" style={{ marginBottom: 14 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Менеджер</th>
                <th className="num">Заявок</th>
                <th className="num">Записано</th>
                <th className="num">Пришли</th>
                <th className="num">Не пришли</th>
                <th className="num">Отказ</th>
                <th className="num">Купили</th>
                <th className="num">Конверсия</th>
                <th className="num">Продаж</th>
                <th className="num">На сумму</th>
                <th className="num">Оплачено</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => line(r.name, r))}
              {rows.length > 1 && line('Всего', tot, true)}
            </tbody>
          </table>
        </div>
      </section>
      <h3>Продажи за период · {sales.length}</h3>
      <section className="card flush">
        {sales.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Дата</th>
                  <th>Менеджер</th>
                  <th>Ученик</th>
                  <th>Филиал</th>
                  <th>Абонемент</th>
                  <th className="num">Сумма</th>
                  <th className="num">Оплачено</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((x) => (
                  <tr key={x.id}>
                    <td className="nowrap">{fmtDateTime(x.created_at)}</td>
                    <td>{x.manager?.full_name ?? '—'}</td>
                    <td>
                      <b>{x.student?.full_name}</b>
                    </td>
                    <td>{x.branch?.name}</td>
                    <td>{x.title}</td>
                    <td className="num">{money(x.amount_due)}</td>
                    <td className={'num' + (paid(x) < Number(x.amount_due) ? ' danger-text' : '')}>{money(paid(x))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="Продаж за период нет" icon="layers" />
        )}
      </section>
      <p className="muted" style={{ fontSize: 12.5 }}>
        Заявки — созданные в выбранном периоде, продажи — оформленные в нём (по дате оплаты). Фильтры филиала и ответственного сверху действуют и здесь.
      </p>
    </State>
  )
}

type Stats = { total: number; booked: number; attended: number; noShow: number; refused: number; bought: number }

function Kpis({ s }: { s: Stats }) {
  return (
    <div className="kpis">
      <div className="card kpi"><span>Заявок</span><b>{s.total}</b></div>
      <div className="card kpi"><span>Записано на пробное</span><b>{s.booked}</b></div>
      <div className="card kpi"><span>Пробное проведено</span><b>{s.attended}</b></div>
      <div className={'card kpi' + (s.noShow ? ' neg' : '')}><span>Не пришли</span><b>{s.noShow}</b></div>
      <div className="card kpi"><span>Ушли (отказ)</span><b>{s.refused}</b></div>
      <div className="card kpi"><span>Купили абонемент</span><b>{s.bought}</b></div>
      <div className="card kpi"><span>Конверсия в покупку</span><b>{pct(s.bought, s.total)}</b></div>
    </div>
  )
}

const useSalesStaff = () => useLoad(async () => must(await sb.from('profiles').select('*').eq('role', 'sales').order('full_name')) as Profile[], [])

// Плитки отдела продаж: фото, имя и сводка за выбранный период.
function SalesTiles({ leads, stats, onPick }: { leads: Lead[]; stats: (l: Lead[]) => Stats; onPick: (id: string) => void }) {
  const { data, loading, error } = useSalesStaff()
  return (
    <State loading={loading} error={error}>
      {data?.length ? (
        <TrainerTiles
          items={data.map((p) => {
            const s = stats(leads.filter((l) => l.manager_id === p.id))
            return { id: p.id, p, line: `Заявок: ${s.total} · купили: ${s.bought} · ${pct(s.bought, s.total)}${p.status !== 'active' ? ' · не работает' : ''}` }
          })}
          onPick={onPick}
        />
      ) : (
        <Empty text="В отделе продаж пока нет сотрудников" icon="users" />
      )}
    </State>
  )
}

// Профиль продажника: данные, воронка за период, продажи по оплатам, причины отказов и его заявки.
function SalesPerson({ id, leads, stats, bounds, onBack, onOpen }: { id: string; leads: Lead[]; stats: (l: Lead[]) => Stats; bounds: [string, string] | null; onBack: () => void; onOpen: (id: string) => void }) {
  const { data, loading, error } = useLoad(async () => {
    let q = sb.from('payments').select('amount, kind, sale_id, sale:sales!inner(manager_id)').eq('sale.manager_id', id)
    if (bounds) q = q.gte('paid_at', bounds[0]).lt('paid_at', bounds[1])
    const [p, pays] = await Promise.all([sb.from('profiles').select('*').eq('id', id).single().then(must), q.then(must)])
    return { p: p as Profile, pays: pays as unknown as { amount: number; kind: string; sale_id: string | null }[] }
  }, [id, bounds?.[0], bounds?.[1]])
  const s = stats(leads)
  const reasons = new Map<string, number>()
  for (const l of leads) if (l.status === 'refused') reasons.set(l.refusal_reason ?? '—', (reasons.get(l.refusal_reason ?? '—') ?? 0) + 1)
  const sum = (data?.pays ?? []).reduce((t, x) => t + (x.kind === 'refund' ? -1 : 1) * Number(x.amount), 0)
  const sold = new Set((data?.pays ?? []).filter((x) => x.kind !== 'refund').map((x) => x.sale_id)).size
  return (
    <>
      <button className="btn ghost sm" style={{ width: 'fit-content' }} onClick={onBack}>
        ← Все сотрудники
      </button>
      <State loading={loading} error={error}>
        {data && (
          <>
            <section className="card" style={{ marginTop: 12 }}>
              <StaffHead p={data.p} />
              <StaffProps p={data.p} />
            </section>
            <Kpis s={s} />
            <div className="kpis">
              <div className="card kpi"><span>Продано абонементов</span><b>{sold}</b></div>
              <div className="card kpi"><span>Оплачено по его продажам</span><b>{money(sum)}</b></div>
            </div>
            {reasons.size > 0 && (
              <section className="card">
                <h3>Причины отказов</h3>
                <table><tbody>
                  {[...reasons].sort((a, b) => b[1] - a[1]).map(([r, n]) => (<tr key={r}><td>{r}</td><td className="num">{n}</td></tr>))}
                </tbody></table>
              </section>
            )}
            <section className="card flush">
              <div className="board-head"><b>Его заявки · {leads.length}</b></div>
              {leads.length ? (
                <div className="table-wrap"><table><tbody>
                  {leads.map((l) => (
                    <tr key={l.id} className="clickable" onClick={() => onOpen(l.id)}>
                      <td><b>{l.child_name}</b><small className="muted block">{[l.parent_name, l.phone].filter(Boolean).join(' · ')}</small></td>
                      <td>{l.branch?.name}<small className="muted block">{fmtDateTime(l.created_at)}</small></td>
                      <td><span className="badge gold">{TRIAL_STATUS[l.status]}</span></td>
                    </tr>
                  ))}
                </tbody></table></div>
              ) : (
                <Empty text="За этот период заявок нет" icon="funnel" />
              )}
            </section>
          </>
        )}
      </State>
    </>
  )
}

function ConvTable({ title, rows }: { title: string; rows: { k: string; total: number; booked: number; attended: number; bought: number }[] }) {
  return (
    <section className="card">
      <h3>{title}</h3>
      <table>
        <thead>
          <tr>
            <th />
            <th className="num">Заявок</th>
            <th className="num">Пробных</th>
            <th className="num">Купили</th>
            <th className="num">Конверсия</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.k}>
              <td>{r.k}</td>
              <td className="num">{r.total}</td>
              <td className="num">{r.attended}</td>
              <td className="num">{r.bought}</td>
              <td className="num">{pct(r.bought, r.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

type WaMsg = { id: string; direction: 'in' | 'out'; body: string; status: string; error: string | null; created_at: string; author: { full_name: string } | null }
const WA_STATUS: Record<string, string> = { sent: '✓', delivered: '✓✓', read: '✓✓ прочитано', failed: 'не доставлено' }

// Переписка WhatsApp с клиентом (Meta Cloud API, функция `whatsapp`). Обновляется каждые 15 секунд, пока карточка открыта.
function WaChat({ trialId }: { trialId: string }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const { data, reload } = useLoad(
    async () =>
      (await sb
        .from('wa_messages')
        .select('id, direction, body, status, error, created_at, author:profiles!wa_messages_author_id_fkey(full_name)')
        .eq('trial_lead_id', trialId)
        .order('created_at')
        .then(must)) as unknown as WaMsg[],
    [trialId],
  )
  useEffect(() => {
    const t = setInterval(reload, 15000)
    return () => clearInterval(t)
  }, [reload])
  const box = useRef<HTMLDivElement>(null)
  // новые сообщения внизу — держим прокрутку у последнего
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [data?.length])

  async function send() {
    if (!text.trim() || busy) return
    setBusy(true)
    const ok = await act(async () => {
      const { data: r, error } = await sb.functions.invoke('whatsapp', { body: { trial_id: trialId, text } })
      const msg = (r as { error?: string } | null)?.error ?? (error ? await error.context?.json?.().then((j: { error?: string }) => j.error).catch(() => null) : null)
      if (msg || error) throw new Error(msg ?? error!.message)
    }, 'Отправлено')
    setBusy(false)
    if (ok) {
      setText('')
      reload()
    }
  }

  return (
    <>
      <h3>WhatsApp</h3>
      <div className="wa-chat" ref={box}>
        {data?.length ? (
          data.map((m) => (
            <div key={m.id} className={`wa-msg ${m.direction}`}>
              <div className="wa-body">{m.body}</div>
              <small className="muted">
                {fmtDateTime(m.created_at)}
                {m.direction === 'out' && ` · ${m.author?.full_name ?? ''} · ${WA_STATUS[m.status] ?? ''}`}
                {m.error && <span className="danger-text"> · {m.error}</span>}
              </small>
            </div>
          ))
        ) : (
          <p className="muted">Переписки пока нет</p>
        )}
      </div>
      <div className="row">
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Сообщение клиенту…" aria-label="Сообщение в WhatsApp" rows={2} style={{ flex: 1 }} />
        <button className="btn" onClick={send} disabled={busy || !text.trim()}>
          Отправить
        </button>
      </div>
    </>
  )
}

export function LeadCard({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const me = useMe()
  const [edit, setEdit] = useState<{ status: string; refusal_reason: string; result: string; trial_at: string; group_id: string; trainer_id: string; manager_id: string } | null>(null)
  const [note, setNote] = useState('')
  const [task, setTask] = useState({ text: '', due: '' })
  const [selling, setSelling] = useState(false)
  // Предоплата и отказ с возвратом (RPC trial_prepay / trial_refund, миграция 0040).
  const [prepay, setPrepay] = useState<{ amount: string; method: string; key: string } | null>(null)
  const [refund, setRefund] = useState<{ amount: string; reason: string; method: string; key: string } | null>(null)
  // Возврат денег одобряет руководитель (база: private.boss в trial_refund, миграция 0041).
  const boss = me.role === 'director' || me.role === 'manager' || me.role === 'admin'
  const { data, reload } = useLoad(async () => {
    const [lead, events, groups] = await Promise.all([
      sb.from('trial_leads').select('*, branch:branches(name), grp:groups(name), dance:dance_types(name), manager:profiles!trial_leads_manager_id_fkey(full_name), trial_events(to_status, kind, done, due_at)').eq('id', id).single().then(must),
      sb.from('trial_events').select('id, kind, from_status, to_status, text, due_at, done, created_at, author:profiles!trial_events_author_id_fkey(full_name, role)').eq('trial_lead_id', id).order('created_at', { ascending: false }).then(must),
      loadGroups(),
    ])
    const l = lead as unknown as Lead
    setEdit({ status: l.status, refusal_reason: l.refusal_reason ?? '', result: l.result ?? '', trial_at: toLocalInput(l.trial_at), group_id: l.group_id ?? '', trainer_id: l.trainer_id ?? '', manager_id: l.manager_id ?? '' })
    return { lead: l, events: events as unknown as Ev[], groups }
  }, [id])

  if (!data || !edit) return null
  const l = data.lead
  const refresh = () => {
    reload()
    onChanged()
  }

  async function saveLead() {
    if (!edit) return
    if (
      await act(async () => {
        if (edit.status === 'refused' && !edit.refusal_reason.trim()) throw new Error('Укажите причину отказа')
        must(
          await sb
            .from('trial_leads')
            .update({
              status: edit.status,
              refusal_reason: edit.status === 'refused' ? edit.refusal_reason.trim() : null,
              result: edit.result.trim() || null,
              trial_at: fromLocalInput(edit.trial_at),
              group_id: edit.group_id || null,
              trainer_id: edit.trainer_id || null,
              manager_id: edit.manager_id || null,
            })
            .eq('id', id),
        )
      }, 'Сохранено')
    )
      refresh()
  }

  async function savePrepay() {
    if (!prepay) return
    if (
      await act(async () => {
        if (!(Number(prepay.amount) > 0)) throw new Error('Сумма должна быть больше нуля')
        must(await sb.rpc('trial_prepay', { p_trial: id, p_amount: Number(prepay.amount), p_method: prepay.method, p_key: prepay.key }))
      }, 'Предоплата принята')
    ) {
      setPrepay(null)
      refresh()
    }
  }

  async function saveRefund() {
    if (!refund) return
    const money0 = Number(refund.amount) > 0
    if (
      await act(async () => {
        if (!refund.reason.trim()) throw new Error('Укажите причину отказа')
        must(await sb.rpc('trial_refund', { p_trial: id, p_amount: Number(refund.amount) || 0, p_reason: refund.reason.trim(), p_method: refund.method, p_key: refund.key }))
      }, !money0 ? 'Пробник закрыт' : boss ? 'Деньги возвращены, пробник закрыт' : 'Запрос на возврат отправлен руководителю')
    ) {
      setRefund(null)
      refresh()
    }
  }

  async function addEvent(kind: 'comment' | 'task') {
    const text = kind === 'comment' ? note.trim() : task.text.trim()
    if (!text) return
    if (kind === 'task' && !task.due) return act(async () => { throw new Error('Укажите, когда напомнить') })
    if (await act(async () => must(await sb.from('trial_events').insert({ trial_lead_id: id, kind, text, due_at: kind === 'task' ? fromLocalInput(task.due) : null, author_id: me.id })))) {
      setNote('')
      setTask({ text: '', due: '' })
      refresh()
    }
  }

  const evText = (e: Ev) =>
    e.kind === 'status' ? (e.from_status ? `${TRIAL_STATUS[e.from_status]} → ${TRIAL_STATUS[e.to_status ?? '']}` : e.text ?? 'Заявка создана') : e.text

  return (
    <Modal
      title={`${l.child_name} · ${TRIAL_STATUS[l.status]}`}
      onClose={onClose}
      footer={
        <>
          {l.status !== 'bought' && l.status !== 'refused' && l.branch_id && (
            <button className="btn ghost" onClick={() => setPrepay({ amount: '5000', method: 'kaspi', key: crypto.randomUUID() })}>
              💰 Предоплата
            </button>
          )}
          {l.status !== 'bought' && l.status !== 'refused' && (
            <button className="btn ghost" onClick={() => setRefund({ amount: String(Number(l.prepaid) || 0), reason: '', method: 'kaspi', key: crypto.randomUUID() })}>
              {Number(l.prepaid) > 0 ? '↩ Отказ и возврат' : 'Отказ'}
            </button>
          )}
          {l.status !== 'bought' && l.branch_id && (
            <button className="btn ghost" onClick={() => setSelling(true)}>
              Купил абонемент
            </button>
          )}
          <button className="btn" onClick={saveLead}>
            Сохранить
          </button>
        </>
      }
    >
      <dl className="props">
        <dt>Родитель</dt>
        <dd>{[l.parent_name, l.phone].filter(Boolean).join(', ') || '—'}</dd>
        <dt>Ребёнок</dt>
        <dd>
          {l.child_name}
          {l.child_birth_date && <span className="muted"> · {l.child_birth_date.split('-').reverse().join('.')}</span>}
        </dd>
        <dt>Филиал</dt>
        <dd>{l.branch?.name ?? '—'}</dd>
        <dt>Направление</dt>
        <dd>{l.dance?.name ?? '—'}</dd>
        <dt>Источник</dt>
        <dd>{l.source ?? '—'}</dd>
        <dt>Создана</dt>
        <dd>{fmtDateTime(l.created_at)}</dd>
        <dt>Комментарий</dt>
        <dd>{l.comment ?? '—'}</dd>
        {l.refund_request != null && (
          <>
            <dt>Возврат</dt>
            <dd>
              <b className="danger-text">{money(l.refund_request)} ждёт одобрения</b> — {l.refund_note}
              {boss && (
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <button className="btn sm" onClick={() => setRefund({ amount: String(l.refund_request), reason: l.refund_note ?? '', method: 'kaspi', key: crypto.randomUUID() })}>
                    ✓ Одобрить возврат
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={async () => {
                      if (await act(async () => must(await sb.from('trial_leads').update({ refund_request: null, refund_note: null }).eq('id', id)), 'Запрос на возврат отклонён')) refresh()
                    }}
                  >
                    Отклонить
                  </button>
                </div>
              )}
            </dd>
          </>
        )}
        {Number(l.prepaid) > 0 && (
          <>
            <dt>Предоплата</dt>
            <dd>
              <b style={{ color: 'var(--ok)' }}>{money(l.prepaid)}</b> — засчитается в абонемент
            </dd>
          </>
        )}
      </dl>
      <div className="form-grid">
        <Field label="Статус">
          <select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })} disabled={l.status === 'bought'}>
            {TRIAL_ORDER.filter((s) => s !== 'bought' || l.status === 'bought').map((s) => (
              <option key={s} value={s}>
                {TRIAL_STATUS[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Дата и время пробного">
          <input type="datetime-local" value={edit.trial_at} onChange={(e) => setEdit({ ...edit, trial_at: e.target.value })} />
        </Field>
        <Field label="Группа">
          <select value={edit.group_id} onChange={(e) => setEdit({ ...edit, group_id: e.target.value })}>
            <option value="">—</option>
            {data.groups.filter((g) => g.branch_id === l.branch_id).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Тренер" hint="Тренер увидит пробник у себя в разделе «Пробники»">
          <TrainerPick branch={l.branch_id ?? ''} group={edit.group_id} value={edit.trainer_id} onChange={(v) => setEdit((x) => x && { ...x, trainer_id: v })} />
        </Field>
        <Field label="Ответственный (отдел продаж)">
          <SalesPick value={edit.manager_id} onChange={(v) => setEdit((x) => x && { ...x, manager_id: v })} />
        </Field>
        {edit.status === 'refused' && (
          <Field label="Причина отказа *">
            <input value={edit.refusal_reason} onChange={(e) => setEdit({ ...edit, refusal_reason: e.target.value })} placeholder="Дорого, далеко, не подошло время…" />
          </Field>
        )}
        <Field label="Результат обработки" full>
          <textarea value={edit.result} onChange={(e) => setEdit({ ...edit, result: e.target.value })} />
        </Field>
      </div>

      {l.phone && <WaChat trialId={id} />}

      <h3>Комментарий</h3>
      <div className="row">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Позвонили, договорились…" aria-label="Комментарий" />
        <button className="btn ghost" onClick={() => addEvent('comment')}>
          Добавить
        </button>
      </div>
      <h3>Задача-напоминание</h3>
      <div className="row">
        <input value={task.text} onChange={(e) => setTask({ ...task, text: e.target.value })} placeholder="Перезвонить после пробного" aria-label="Задача" />
        <input type="datetime-local" value={task.due} onChange={(e) => setTask({ ...task, due: e.target.value })} aria-label="Когда напомнить" />
        <button className="btn ghost" onClick={() => addEvent('task')}>
          Поставить
        </button>
      </div>

      <h3>История</h3>
      {data.events.length ? (
        <table>
          <tbody>
            {data.events.map((e) => (
              <tr key={e.id} className={e.kind === 'task' && e.done ? 'dimmed' : ''}>
                <td className="nowrap">{fmtDateTime(e.created_at)}</td>
                <td>
                  {e.kind === 'task' && (
                    <label className="check inline">
                      <input
                        type="checkbox"
                        checked={e.done}
                        onChange={async (x) => {
                          if (await act(async () => must(await sb.from('trial_events').update({ done: x.target.checked }).eq('id', e.id)))) refresh()
                        }}
                      />
                      <span className={e.due_at && !e.done && new Date(e.due_at).getTime() < Date.now() ? 'danger-text' : ''}>
                        Задача до {fmtDateTime(e.due_at)}:
                      </span>
                    </label>
                  )}{' '}
                  {evText(e)}
                  <small className="muted block">{e.author ? `${e.author.full_name} · ${ROLE_LABEL[e.author.role]}` : 'система'}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty text="Событий нет" icon="clock" />
      )}

      {selling && (
        <SaleModal
          prepaid={Number(l.prepaid) || 0}
          trialId={l.id}
          branchId={l.branch_id!}
          groupId={l.group_id}
          title={l.child_name}
          onClose={() => setSelling(false)}
          onDone={() => {
            setSelling(false)
            refresh()
          }}
        />
      )}
      {prepay && (
        <Modal
          title={`Предоплата · ${l.child_name}`}
          onClose={() => setPrepay(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setPrepay(null)}>
                Отмена
              </button>
              <button className="btn" onClick={savePrepay}>
                Принять {money(Number(prepay.amount) || 0)}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Сумма предоплаты, ₸">
              <input type="number" min={1} autoFocus value={prepay.amount} onChange={(e) => setPrepay({ ...prepay, amount: e.target.value })} />
            </Field>
            <Field label="Способ">
              <select value={prepay.method} onChange={(e) => setPrepay({ ...prepay, method: e.target.value })}>
                {Object.entries(METHODS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p className="muted small">Деньги сразу попадут в «Финансы». При покупке абонемента предоплата засчитается, останется доплатить разницу.</p>
        </Modal>
      )}
      {refund && (
        <Modal
          title={`${Number(l.prepaid) > 0 ? 'Отказ и возврат' : 'Отказ'} · ${l.child_name}`}
          onClose={() => setRefund(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setRefund(null)}>
                Отмена
              </button>
              <button className="btn danger" onClick={saveRefund}>
                {Number(refund.amount) > 0 ? (boss ? `Вернуть ${money(Number(refund.amount))} и закрыть` : 'Отправить на одобрение') : 'Закрыть пробник'}
              </button>
            </>
          }
        >
          <div className="form-grid">
            {Number(l.prepaid) > 0 && (
              <Field label="Вернуть, ₸" hint={`Предоплата ${money(l.prepaid)}. 0 — если деньги не возвращаем`}>
                <input type="number" min={0} max={Number(l.prepaid)} value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} />
              </Field>
            )}
            {Number(l.prepaid) > 0 && (
              <Field label="Способ возврата">
                <select value={refund.method} onChange={(e) => setRefund({ ...refund, method: e.target.value })}>
                  {Object.entries(METHODS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Причина отказа *" full>
              <input autoFocus value={refund.reason} placeholder="например, не понравилось" onChange={(e) => setRefund({ ...refund, reason: e.target.value })} />
            </Field>
          </div>
          <p className="muted small">
            {boss || !(Number(refund.amount) > 0)
              ? 'Пробник уйдёт в «Отказы» и пропадёт с доски. Возврат запишется в «Оплаты» с минусом.'
              : 'Возврат одобряет администратор или управляющий. После одобрения деньги вернутся, а пробник уйдёт в «Отказы».'}
          </p>
        </Modal>
      )}
    </Modal>
  )
}
