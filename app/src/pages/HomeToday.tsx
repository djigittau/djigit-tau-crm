import { useState } from 'react'
import { Link } from 'react-router-dom'
import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, fetchAll, State, money, TZ } from '../lib/ui'
import { today, marksSince } from '../lib/refs'
import { LONG_SHIFT_H } from '../Layout'
import { TodaySheet, WeekSheet, LessonsSheet, LeadsSheet, type Pay, type Lead, type SaleRow } from './HomeSheets'

// Блок «Главной» (директор, управляющий): сводка дня, «Требует внимания», занятия сегодня и светофор филиалов.
// Всё считается по базе, права — RLS.

type Les = { id: string; branch_id: string; group_id: string; starts_at: string; status: string; groups: { name: string } | null; trainer: { full_name: string } | null; attendance: { count: number }[] }
const dayStart = (d: string) => new Date(`${d}T00:00:00+05:00`).toISOString()
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const paySel = 'id, amount, kind, method, paid_at, branch_id, comment, student:students(full_name), received:profiles!payments_received_by_fkey(full_name), sale:sales(title)'
const hm = (t: string) => new Date(t).toLocaleTimeString('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const marked = (l: Les) => (l.attendance?.[0]?.count ?? 0) > 0
const plural = (n: number, a: string, b: string, c: string) => {
  const m10 = n % 10, m100 = n % 100
  return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? b : c
}
const lessonSel = 'id, branch_id, group_id, starts_at, status, groups(name), trainer:profiles!lessons_trainer_id_fkey(full_name), attendance(count)'

// ---------- офис: директор, управляющий, администратор ----------
export default function HomeToday() {
  const [onlyBad, setOnlyBad] = useState(false)
  const [branch, setBranch] = useState<string | null>(null)
  const [sheet, setSheet] = useState<'today' | 'week' | 'lessons' | 'leads' | null>(null)
  const seeMoney = useMe().role === 'director' // итоги выручки — только директору
  const { data, loading, error } = useLoad(async () => {
    const t = today()
    const now = new Date().toISOString()
    const [branches, lessons, past, pays, trials, leadsToday, salesToday, students] = await Promise.all([
      sb.from('branches').select('id, name, address, hours').eq('is_active', true).order('name').then(must),
      sb.from('lessons').select(lessonSel).gte('starts_at', dayStart(t)).lt('starts_at', dayStart(shift(t, 1))).neq('status', 'cancelled').order('starts_at').then(must),
      fetchAll<Les>((a, b) => sb.from('lessons').select(lessonSel).gte('starts_at', marksSince()).lt('starts_at', now).neq('status', 'cancelled').order('id').range(a, b)),
      fetchAll<Pay>((a, b) =>
        sb
          .from('payments')
          .select(paySel)
          .gte('paid_at', dayStart(shift(t, -6)))
          .order('id')
          .range(a, b),
      ),
      fetchAll<{ id: string; branch_id: string | null }>((a, b) => sb.from('trial_leads').select('id, branch_id').eq('status', 'booked').lt('trial_at', now).order('id').range(a, b)),
      sb
        .from('trial_leads')
        .select('id, child_name, parent_name, phone, branch_id, status, trial_at, created_at, manager:profiles!trial_leads_manager_id_fkey(full_name)')
        .gte('created_at', dayStart(t))
        .order('created_at', { ascending: false })
        .then(must),
      // без менеджера — абонементы из импорта таблицы, это не продажи дня
      sb
        .from('sales')
        .select('id, created_at, title, amount_due, branch_id, student:students(full_name), manager:profiles!sales_manager_id_fkey(full_name)')
        .eq('status', 'active')
        .not('manager_id', 'is', null)
        .gte('created_at', dayStart(t))
        .order('created_at', { ascending: false })
        .then(must),
      fetchAll<{ id: string; branch_id: string; pay_exempt_until: string | null; sales: { valid_from: string; valid_to: string | null; status: string }[]; group_members: { left_at: string | null }[] }>((a, b) =>
        sb.from('students').select('id, branch_id, pay_exempt_until, sales(valid_from, valid_to, status), group_members(left_at)').eq('status', 'active').order('id').range(a, b),
      ),
    ])
    // открытые смены дольше 12 ч — скорее всего забыли закрыть
    const longShifts = must(await sb.from('shifts').select('id, branch_id, started_at').is('ended_at', null).lt('started_at', new Date(Date.now() - LONG_SHIFT_H * 3600e3).toISOString())) as { id: string; branch_id: string | null }[]
    return {
      t,
      branches: branches as { id: string; name: string; address: string | null; hours: unknown }[],
      lessons: lessons as unknown as Les[],
      past: past.filter((l) => !marked(l)),
      pays,
      trials,
      leadsToday: leadsToday as unknown as Lead[],
      salesToday: salesToday as unknown as SaleRow[],
      students,
      longShifts,
    }
  }, [])

  if (!data)
    return (
      <State loading={loading} error={error}>
        {null}
      </State>
    )
  const d = data
  const inB = (b: string | null) => !branch || b === branch
  const sum = (list: typeof d.pays) => list.reduce((s, p) => s + (p.kind === 'refund' ? -1 : 1) * Number(p.amount), 0)
  const pays = d.pays.filter((p) => inB(p.branch_id))
  const payToday = pays.filter((p) => p.paid_at >= dayStart(d.t))
  const bName = (id: string | null) => d.branches.find((b) => b.id === id)?.name ?? '—'
  const named = (p: Pay) => ({ ...p, branch: bName(p.branch_id) })
  const lessons = d.lessons.filter((l) => inB(l.branch_id))
  const past = d.past.filter((l) => inB(l.branch_id))
  const trials = d.trials.filter((x) => inB(x.branch_id))
  const noSub = d.students.filter(
    (s) => inB(s.branch_id) && !(s.pay_exempt_until && s.pay_exempt_until >= d.t) && !s.sales.some((x) => x.status === 'active' && x.valid_from <= d.t && (!x.valid_to || x.valid_to >= d.t)),
  )
  const noAddr = d.branches.filter((b) => inB(b.id) && (!b.address || !b.hours))
  const byTrainer = new Map<string, number>()
  for (const l of past) byTrainer.set(l.trainer?.full_name ?? 'Без тренера', (byTrainer.get(l.trainer?.full_name ?? 'Без тренера') ?? 0) + 1)
  const topTrainers = [...byTrainer].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${n} ${c}`).join(' · ')

  // светофор: красный — 4+ занятий без отметок или 5+ неотмеченных пробников; жёлтый — мелкие хвосты или нет оплат за неделю
  const light = d.branches.map((b) => {
    const u = d.past.filter((l) => l.branch_id === b.id).length
    const tr = d.trials.filter((x) => x.branch_id === b.id).length
    const p7 = sum(d.pays.filter((p) => p.branch_id === b.id))
    const tl = d.lessons.filter((l) => l.branch_id === b.id)
    const st = d.students.filter((s) => s.branch_id === b.id).length
    const lvl = u >= 4 || tr >= 5 ? 'r' : u || tr || p7 <= 0 ? 'y' : 'g'
    return { b, u, tr, p7, tl, st, lvl }
  })
  const order = { r: 0, y: 1, g: 2 } as const
  light.sort((a, b) => order[a.lvl as keyof typeof order] - order[b.lvl as keyof typeof order] || b.p7 - a.p7)
  const cnt = (k: string) => light.filter((x) => x.lvl === k).length
  const cur = branch ? d.branches.find((b) => b.id === branch) : null

  const attention: { n: number; title: string; hint: string; to: string; btn: string; red: boolean }[] = [
    { n: past.length, title: 'Занятия без отметок', hint: topTrainers || 'за последние 30 дней', to: '/attendance', btn: 'Открыть', red: true },
    { n: trials.length, title: 'Пробное прошло — не отмечено', hint: 'Пришёл или не пришёл — отметить в «Напоминаниях»', to: '/reminders', btn: 'Отметить', red: true },
    { n: noSub.length, title: 'Ходят без действующего абонемента', hint: 'Внести продажу, отметить «ушёл» или льготу', to: '/students?f=nosub', btn: 'Разобрать', red: true },
    { n: d.longShifts.filter((s) => inB(s.branch_id)).length, title: `Смена открыта больше ${LONG_SHIFT_H} ч`, hint: 'Забыли закрыть — исправить время ухода', to: '/shifts', btn: 'Исправить', red: true },
    { n: d.students.filter((s) => inB(s.branch_id) && !s.group_members.some((m) => !m.left_at)).length, title: 'Занимаются, но без группы', hint: 'Не попадают в посещаемость — добавить в группу', to: '/students?f=nogroup', btn: 'Открыть', red: false },
    { n: noAddr.length, title: 'Филиалы без адреса или часов', hint: 'Адрес не попадает в напоминание о пробном', to: '/branches', btn: 'Заполнить', red: false },
  ].filter((x) => x.n > 0)

  return (
    <>
      {cur && (
        <div className="toolbar" style={{ marginBottom: 12 }}>
          <span className="badge">Филиал: {cur.name}</span>
          <button className="btn ghost sm" onClick={() => setBranch(null)}>
            Все филиалы
          </button>
        </div>
      )}
      <div className="today-cols">
        <section className="card">
          <h3 className="today-h bad">Требует внимания</h3>
          {attention.length ? (
            attention.map((a) => (
              <div key={a.title} className="today-row">
                <span className={'today-n' + (a.red ? ' r' : ' y')}>{a.n}</span>
                <div>
                  <b>{a.title}</b>
                  <small className="muted block">{a.hint}</small>
                </div>
                <Link className="btn ghost sm" to={a.to}>
                  {a.btn}
                </Link>
              </div>
            ))
          ) : (
            <p className="muted">Всё в порядке — хвостов нет.</p>
          )}
        </section>
        <section className="card">
          <h3 className="today-h">Занятия сегодня</h3>
          {lessons.length ? (
            lessons.map((l) => (
              <div key={l.id} className="today-line">
                <span>
                  {hm(l.starts_at)} {l.groups?.name ?? ''}
                  <small className="muted block">{d.branches.find((b) => b.id === l.branch_id)?.name}</small>
                </span>
                {marked(l) ? (
                  <b className="ok-text">{l.attendance[0].count} ✓</b>
                ) : new Date(l.starts_at).getTime() < Date.now() ? (
                  <b className="danger-text">не отмечено</b>
                ) : (
                  <span className="muted">впереди</span>
                )}
              </div>
            ))
          ) : (
            <p className="muted">Сегодня занятий нет.</p>
          )}
        </section>
      </div>

      {sheet === 'today' && <TodaySheet list={payToday.map(named)} onClose={() => setSheet(null)} />}
      {sheet === 'week' && (
        <WeekSheet
          list={pays.map(named)}
          from0={shift(d.t, -6)}
          to0={d.t}
          load={async (f, to) =>
            (
              await fetchAll<Pay>((a, b) =>
                sb.from('payments').select(paySel).gte('paid_at', dayStart(f)).lt('paid_at', dayStart(shift(to, 1))).order('id').range(a, b),
              )
            )
              .filter((p) => inB(p.branch_id))
              .map(named)
          }
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'lessons' && <LessonsSheet list={lessons} branchName={bName} onClose={() => setSheet(null)} />}
      {sheet === 'leads' && <LeadsSheet leads={d.leadsToday} sales={d.salesToday} branchName={bName} onClose={() => setSheet(null)} />}

      <div className="kpis" style={{ margin: '14px 0' }}>
        {seeMoney && (
          <button className="card kpi tile" onClick={() => setSheet('today')}>
            <span>Оплачено сегодня</span>
            <b>{money(sum(payToday))}</b>
            <small className="muted">{payToday.filter((p) => p.kind !== 'refund').length} оплат · подробнее ›</small>
          </button>
        )}
        {seeMoney && (
          <button className="card kpi tile" onClick={() => setSheet('week')}>
            <span>За 7 дней</span>
            <b>{money(sum(pays))}</b>
            <small className="muted">{pays.filter((p) => p.kind !== 'refund').length} оплат · подробнее ›</small>
          </button>
        )}
        <button className="card kpi tile" onClick={() => setSheet('lessons')}>
          <span>Занятий сегодня</span>
          <b>{lessons.length}</b>
          <small className="muted">
            отмечено {lessons.filter(marked).length} из {lessons.length} ›
          </small>
        </button>
        {!branch && (
          <button className="card kpi tile" onClick={() => setSheet('leads')}>
            <span>Новых заявок</span>
            <b>{d.leadsToday.length}</b>
            <small className="muted">продаж сегодня: {d.salesToday.length} ›</small>
          </button>
        )}
      </div>
      {d.branches.length > 1 && (
        <>
          <div className="toolbar" style={{ margin: '18px 0 10px', alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>Филиалы</h3>
            <span className="badge bad">{cnt('r')} нужно вмешаться</span>
            <span className="badge warn" style={{ marginLeft: 0 }}>{cnt('y')} есть мелочи</span>
            <span className="badge ok">{cnt('g')} в порядке</span>
            <div className="seg" style={{ marginLeft: 'auto' }}>
              <button className={onlyBad ? '' : 'on'} onClick={() => setOnlyBad(false)}>
                Все
              </button>
              <button className={onlyBad ? 'on' : ''} onClick={() => setOnlyBad(true)}>
                Только проблемные
              </button>
            </div>
          </div>
          <div className="light-grid">
            {light
              .filter((x) => !onlyBad || x.lvl !== 'g')
              .map((x) => (
                <button key={x.b.id} className={`card light ${x.lvl}` + (branch === x.b.id ? ' on' : '')} onClick={() => setBranch(branch === x.b.id ? null : x.b.id)}>
                  <div className="light-h">
                    <i />
                    <b>{x.b.name}</b>
                    <small className="muted">{x.st} учен.</small>
                  </div>
                  <div className="light-nums">
                    {seeMoney && (
                      <div>
                        <small className="muted">Оплаты 7 дней</small>
                        <b>{money(x.p7)}</b>
                      </div>
                    )}
                    <div>
                      <small className="muted">Сегодня</small>
                      <b>{x.tl.length ? `${x.tl.filter(marked).length}/${x.tl.length} отмечено` : 'занятий нет'}</b>
                    </div>
                  </div>
                  <ul>
                    {x.u > 0 && <li className={x.u >= 4 ? 'r' : 'y'}>{x.u} {plural(x.u, 'занятие', 'занятия', 'занятий')} без отметок</li>}
                    {x.tr > 0 && <li className={x.tr >= 5 ? 'r' : 'y'}>{x.tr} {plural(x.tr, 'пробник', 'пробника', 'пробников')} не {plural(x.tr, 'отмечен', 'отмечено', 'отмечено')}</li>}
                    {x.p7 <= 0 && <li className="y">нет оплат за 7 дней</li>}
                    {x.lvl === 'g' && <li className="g">всё в порядке</li>}
                  </ul>
                </button>
              ))}
          </div>
          <p className="muted" style={{ fontSize: 12.5 }}>
            Нажмите на филиал — сводка и «Требует внимания» покажут только его. Красный — 4+ занятий без отметок или 5+ неотмеченных пробников за 30 дней; жёлтый — мелкие
            хвосты или нет оплат за неделю.
          </p>
        </>
      )}
    </>
  )
}
