import { useEffect, useState } from 'react'
import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, PageHead, Empty, Icon, act, fmtDateTime, TZ, Modal } from '../lib/ui'
import { LeadCard } from './Trials'
import { TrialForm } from './TrialFill'
import { digits as taskDigits, phoneIn } from './Tasks'
import WeekRace from './WeekRace'
import { Link } from 'react-router-dom'
import TrialColumns from './TrialColumns'

// «Напоминания» отдела продаж: кому написать сегодня. Сообщение уходит из WhatsApp сотрудника
// одним нажатием (готовый текст); «Отправил» пишет отметку в историю пробника.
type Ev = { id: string; kind: string; text: string | null; done: boolean; due_at: string | null; created_at: string }
export type Lead = {
  id: string
  child_name: string
  parent_name: string | null
  phone: string | null
  status: string
  trial_at: string | null
  created_at: string
  branch: { name: string; address: string | null } | null
  trial_events: Ev[]
}
// Закреплённый клиент: абонемент заканчивается (или закончился недавно) — написать о продлении (функция renewals)
type Client = { student_id: string; full_name: string; parent_name: string | null; phone: string | null; branch: string | null; valid_to: string | null; lessons_left: number | null; manager: string | null }
type Kind = 'task' | 'new' | 'booked' | 'missed' | 'noshow' | 'attended' | 'thinking'

export const SENT = 'Отправлено напоминание' // начало текста отметки в истории
// итог пробного для блока «Пробные за день»: «думает» и «купил» — тоже пришли
type Came = 'yes' | 'no' | 'wait'
const came = (l: { status: string }): Came => (['attended', 'thinking', 'bought'].includes(l.status) ? 'yes' : l.status === 'no_show' ? 'no' : 'wait')
const CAME_LABEL: Record<string, string> = { attended: 'пришёл', thinking: 'пришёл, думает', bought: 'купил абонемент', no_show: 'не пришёл' }
const day = (d: Date | string) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ })
const shift = (d: string, n: number) => new Date(new Date(d + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10)
const dayLabel = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
export const digits = (p: string | null) => (p ?? '').replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7')
const hi = (l: Lead) => (l.parent_name?.trim() ? `Здравствуйте, ${l.parent_name.trim()}!` : 'Здравствуйте!')
const where = (l: Lead) => (l.branch ? `филиал ${l.branch.name}${l.branch.address ? ` (${l.branch.address})` : ''}` : '')

// Готовые тексты сообщений: имя родителя, ребёнка, дата пробного и филиал подставляются сами.
export const TEXT: Record<Exclude<Kind, 'task'>, (l: Lead) => string> = {
  new: (l) => `${hi(l)} Это студия кавказского танца «Джигит Тау». Вы оставляли заявку на пробное занятие для ${l.child_name}. Подскажите, в какой день вам удобно прийти? Пробный урок бесплатный.`,
  booked: (l) => `${hi(l)} Напоминаем: пробное занятие для ${l.child_name} — ${l.trial_at ? fmtDateTime(l.trial_at) : 'скоро'}${where(l) ? `, ${where(l)}` : ''}. Возьмите удобную одежду и чешки или кроссовки. Ждём вас!`,
  missed: (l) => `${hi(l)} Это «Джигит Тау». Вы были записаны на пробное занятие для ${l.child_name}${l.trial_at ? ` (${fmtDateTime(l.trial_at)})` : ''}. Получилось прийти? Если не смогли — подберём другой удобный день.`,
  noshow: (l) => `${hi(l)} Это «Джигит Тау». ${l.child_name} не получилось прийти на пробное занятие. Подберём другой удобный день? Пробный урок бесплатный.`,
  attended: (l) => `${hi(l)} Как ${l.child_name} после пробного занятия? Будем рады видеть в группе — подскажу по расписанию и абонементу.`,
  thinking: (l) => `${hi(l)} Это «Джигит Тау». Вы думали насчёт занятий для ${l.child_name} — остались вопросы? С радостью подскажу по расписанию и стоимости.`,
}
const SECTIONS: { k: Kind; title: string; hint: string }[] = [
  { k: 'task', title: 'Задачи на сегодня', hint: 'Напоминания, поставленные в карточке пробника' },
  { k: 'new', title: 'Новые заявки — написать', hint: 'Ещё не связались' },
  { k: 'booked', title: 'Напомнить о пробном', hint: 'Пробное в выбранный день' },
  { k: 'missed', title: 'Пробное прошло — не отмечено', hint: 'Узнать, пришли ли; перенести, если не смогли' },
  { k: 'noshow', title: 'Не пришли на пробное — позвать снова', hint: 'Записывались, но не пришли' },
  { k: 'attended', title: 'Пробное прошло — предложить абонемент', hint: 'Пришли, но ещё не купили' },
  { k: 'thinking', title: 'Думают — напомнить о себе', hint: 'Обещали подумать' },
]

export default function Reminders() {
  const me = useMe()
  const [openId, setOpenId] = useState<string | null>(null)
  const today = day(new Date())
  const [pick, setPick] = useState(today)
  const isToday = pick === today
  const { data, loading, error, reload } = useLoad(
    async () =>
      must(
        await sb
          .from('trial_leads')
          .select('id, child_name, parent_name, phone, status, trial_at, created_at, branch:branches(name, address), trial_events(id, kind, text, done, due_at, created_at)')
          .in('status', ['new', 'contacted', 'booked', 'attended', 'no_show', 'thinking'])
          .order('created_at', { ascending: false }),
      ) as unknown as Lead[],
    [],
  )

  // «Продление»: клиенты, закреплённые за менеджером (отдел продаж — свои, офис — закреплённые в своих филиалах)
  const clients = useLoad(async () => must(await sb.rpc('renewals')) as unknown as Client[], [])
  const renew = clients.data ?? []

  // «Пробные за день» (только отдел продаж): все пробные выбранного дня, отмеченные не пропадают
  const sales = me.role === 'sales'
  const [dayF, setDayF] = useState<Came | ''>('')
  const dayTrials = useLoad(async () => {
    if (!sales) return [] as Lead[]
    return must(
      await sb
        .from('trial_leads')
        .select('id, child_name, parent_name, phone, status, trial_at, created_at, branch:branches(name, address), trial_events(id, kind, text, done, due_at, created_at)')
        .gte('trial_at', `${pick}T00:00:00+05:00`)
        .lt('trial_at', `${shift(pick, 1)}T00:00:00+05:00`)
        .order('trial_at'),
    ) as unknown as Lead[]
  }, [pick, sales])
  const dayList = dayTrials.data ?? []
  const dayCount = (c: Came) => dayList.filter((l) => came(l) === c).length

  const sentToday = (l: Lead) => l.trial_events.some((e) => e.kind === 'comment' && e.text?.startsWith(SENT) && day(e.created_at) === today)
  // сегодня — задачи на сегодня и просроченные; другой день — задачи на этот день
  const tasks = (l: Lead) => l.trial_events.filter((e) => e.kind === 'task' && !e.done && e.due_at && (isToday ? day(e.due_at) <= today : day(e.due_at) === pick))
  const leads = data ?? []
  // по дате и времени пробного: раньше — выше
  const byTrial = (a: Lead, b: Lead) => (a.trial_at ?? '').localeCompare(b.trial_at ?? '')
  // 23.12 по просьбе заказчика: хвосты прошлого месяца остаются в прошлом месяце — с 1-го числа «Мой день»
  // показывает только пробники этого месяца (данные не удаляются, старые видны в «Пробниках»).
  const monthStart = today.slice(0, 8) + '01'
  const inMonth = (l: Lead) => day(l.trial_at ?? l.created_at) >= monthStart
  const lists: Record<Kind, Lead[]> = {
    task: leads.filter((l) => tasks(l).length),
    // день в день: пробное в выбранную дату (сегодня — ещё не начавшиеся)
    booked: leads.filter((l) => l.status === 'booked' && l.trial_at && day(l.trial_at) === pick && (!isToday || new Date(l.trial_at).getTime() > Date.now()) && !sentToday(l)).sort(byTrial),
    // остальные разделы — работа на сегодня, на другие даты не показываются
    new: isToday ? leads.filter((l) => l.status === 'new' && day(l.created_at) >= monthStart && !sentToday(l)) : [],
    // офис: прошедшие пробные — столбиками (TrialColumns)
    missed: sales && isToday ? leads.filter((l) => l.status === 'booked' && l.trial_at && inMonth(l) && new Date(l.trial_at).getTime() <= Date.now() && !sentToday(l)).sort(byTrial) : [],
    noshow: sales && isToday ? leads.filter((l) => l.status === 'no_show' && inMonth(l) && !sentToday(l)).sort(byTrial) : [],
    attended: sales && isToday ? leads.filter((l) => l.status === 'attended' && inMonth(l) && !sentToday(l)) : [],
    thinking: isToday ? leads.filter((l) => l.status === 'thinking' && inMonth(l) && !sentToday(l)) : [],
  }
  const renewShown = isToday ? renew : []
  const dayShown = dayList.filter((l) => !dayF || came(l) === dayF).sort((a, b) => (a.branch?.name ?? '').localeCompare(b.branch?.name ?? '') || byTrial(a, b))
  const total = Object.values(lists).reduce((t, x) => t + x.length, 0) + renewShown.length

  async function markSent(l: Lead, k: Exclude<Kind, 'task'>) {
    const label = SECTIONS.find((s) => s.k === k)!.title
    if (
      await act(async () => {
        must(await sb.from('trial_events').insert({ trial_lead_id: l.id, kind: 'comment', text: `${SENT} в WhatsApp: ${label.toLowerCase()}`, author_id: me.id }))
        if (l.status === 'new') must(await sb.from('trial_leads').update({ status: 'contacted' }).eq('id', l.id))
      }, 'Отмечено')
    )
      reload()
  }
  // быстрая отметка результата пробного прямо из напоминаний
  async function setResult(l: Lead, status: 'attended' | 'no_show') {
    if (await act(async () => must(await sb.from('trial_leads').update({ status }).eq('id', l.id)), status === 'attended' ? 'Отмечено: пришёл' : 'Отмечено: не пришёл')) {
      reload()
      dayTrials.reload()
    }
  }
  async function taskDone(e: Ev) {
    if (await act(async () => must(await sb.from('trial_events').update({ done: true }).eq('id', e.id)), 'Задача выполнена')) reload()
  }

  // 23.12 «Газыри»: перенос пробного через календарь; мои продажи за месяц (одна продажа — один газырь)
  const [move, setMove] = useState<Lead | null>(null)
  const [ver, setVer] = useState(0) // столбики перечитать
  const refresh = () => { reload(); dayTrials.reload(); setVer((v) => v + 1) }
  const mySales = useLoad(async () => {
    if (!sales) return null
    const [{ count, error: e }, plan] = await Promise.all([
      sb.from('sales').select('id', { count: 'exact', head: true }).eq('manager_id', me.id).eq('status', 'active').gte('created_at', `${today.slice(0, 8)}01T00:00:00+05:00`),
      loadPlan(today.slice(0, 7)),
    ])
    if (e) throw e
    return { n: count ?? 0, of: plan.manager }
  }, [sales])
  const canMove = (k: Kind) => k === 'booked' || k === 'missed' || k === 'noshow'
  // Следующее дело — первое по важности: задачи, новые заявки, напоминания о пробном, неотмеченные…
  const [later, setLater] = useState<string[]>([]) // «Позже» — отложить до следующего захода на страницу
  // Поручения (0051) — первыми: сначала с ближайшим сроком. За час до срока и после него карточка краснеет.
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 60_000)
    return () => clearInterval(t)
  }, [])
  const orders = useLoad(async () => {
    if (!sales) return []
    const rows = must(await sb.from('tasks').select('id, title, note, due_at, author_id, lead:trial_leads(id, child_name, phone)').eq('assignee_id', me.id).is('done_at', null).order('due_at', { ascending: true, nullsFirst: false })) as unknown as Order[]
    const who = rows.length ? (must(await sb.rpc('staff_names', { p_ids: [...new Set(rows.map((r) => r.author_id))] })) as { id: string; full_name: string }[]) : []
    return rows.map((r) => ({ ...r, author: who.find((p) => p.id === r.author_id)?.full_name ?? '' }))
  }, [sales])
  const order = (orders.data ?? []).find((o) => !later.includes(o.id))
  const left = order?.due_at ? Math.round((Date.parse(order.due_at) - Date.now()) / 6e4) : null
  const orderPhone = order ? taskDigits(order.lead?.phone ?? null) || phoneIn(order.note) : ''
  async function orderDone(id: string) {
    if (await act(async () => must(await sb.from('tasks').update({ done_at: new Date().toISOString() }).eq('id', id)), 'Поручение выполнено')) orders.reload()
  }
  const queue = SECTIONS.flatMap((s) => lists[s.k].map((l) => ({ k: s.k, l }))).filter((x) => !later.includes(x.k + x.l.id))
  const nextK = queue[0]?.k
  const next = queue[0]?.l ?? null
  const hhmm = (t: string) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: TZ })
  // сегодня — время; другой день — полная дата, иначе «20:00» читается как дело на сегодня
  const nextTime = (k: Kind, l: Lead) => {
    const t = k === 'task' ? tasks(l)[0]?.due_at : l.trial_at
    if (!t) return null
    const d = new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: TZ })
    return day(t) === today ? hhmm(t) : `${k === 'task' ? 'срок был' : 'пробное было'} ${d} в ${hhmm(t)}`
  }
  const [adding, setAdding] = useState(false)

  // Кнопки строки — одни и те же в списках и в карточке «Следующее дело»
  const actions = (k: Kind, l: Lead, big = false) => {
    const d = digits(l.phone)
    return (
      <div className="rem-actions">
        {big && d.length >= 10 && (
          <>
            <a className="btn" href={`tel:+${d}`}>
              <Icon name="phone" /> Позвонить
            </a>{' '}
            <a className="btn ghost" href={`https://wa.me/${d}${k === 'task' ? '' : `?text=${encodeURIComponent(TEXT[k](l))}`}`} target="_blank" rel="noreferrer">
              <Icon name="chat" /> WhatsApp
            </a>{' '}
          </>
        )}
        {!big && d.length >= 10 && (
          <>
            <a className="btn sm" href={`https://wa.me/${d}${k === 'task' ? '' : `?text=${encodeURIComponent(TEXT[k](l))}`}`} target="_blank" rel="noreferrer">
              WhatsApp
            </a>{' '}
            <a className="btn ghost sm" href={`tel:+${d}`}>
              Позвонить
            </a>{' '}
          </>
        )}
        {k === 'task' ? (
          tasks(l).map((e) => (
            <button key={e.id} className="btn ghost sm" onClick={() => taskDone(e)}>
              <Icon name="check" size={14} /> Готово
            </button>
          ))
        ) : (
          <>
            {k === 'missed' && (
              <>
                <button className="btn sm" onClick={() => setResult(l, 'attended')}>
                  Пришёл
                </button>{' '}
                <button className="btn ghost sm" onClick={() => setResult(l, 'no_show')}>
                  Не пришёл
                </button>{' '}
              </>
            )}
            {canMove(k) && (
              <>
                <button className="btn ghost sm" onClick={() => setMove(l)}>
                  <Icon name="calendar" size={14} /> Перенести
                </button>{' '}
              </>
            )}
            {big && (k === 'attended' || k === 'thinking') && (
              <>
                <button className="btn ghost sm" onClick={() => setOpenId(l.id)}>
                  Купил абонемент
                </button>{' '}
              </>
            )}
            <button className="btn ghost sm" onClick={() => markSent(l, k as Exclude<Kind, 'task'>)}>
              <Icon name="check" size={14} /> Отправил
            </button>
          </>
        )}
        {big && (
          <>
            {' '}
            <button className="btn ghost sm" onClick={() => setLater([...later, k + l.id])}>
              Позже
            </button>
          </>
        )}
      </div>
    )
  }

  const toolbar = (
    <div className="toolbar">
        <button className="btn ghost sm" onClick={() => setPick(shift(pick, -1))} aria-label="Предыдущий день">‹</button>
        <input type="date" value={pick} onChange={(e) => e.target.value && setPick(e.target.value)} aria-label="Дата" style={{ width: 'auto' }} />
        <button className="btn ghost sm" onClick={() => setPick(shift(pick, 1))} aria-label="Следующий день">›</button>
        <button className={'btn sm' + (isToday ? '' : ' ghost')} onClick={() => setPick(today)}>Сегодня</button>
        <button className={'btn sm' + (pick === shift(today, 1) ? '' : ' ghost')} onClick={() => setPick(shift(today, 1))}>Завтра</button>
        <span className="muted">{dayLabel(pick)}</span>
      </div>
  )
  return (
    <>
      <PageHead title={sales ? 'Мой день' : 'Напоминания'} sub={sales ? `${new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }).replace(/^./, (c) => c.toUpperCase())} · ${me.full_name.split(' ')[0]} · отдел продаж` : data ? (total ? isToday ? `Сегодня написать: ${total}` : `Пробных и задач: ${total}` : isToday ? 'На сегодня всё сделано' : `На ${dayLabel(pick)} напоминаний нет`) : undefined} />
      {!sales && <TrialColumns ver={ver} onOpen={setOpenId} onMove={setMove} onChanged={refresh} />}
      {!sales && <h3 className="tc-more">Другие напоминания</h3>}
      {!sales && toolbar}
      <State loading={loading} error={error}>
        {sales && mySales.data != null && (
          <section className="card gz-card">
            <div>
              <small className="muted">Продажи в {MONTH_IN[Number(today.slice(5, 7)) - 1]}</small>
              <b className="gz-big">
                {mySales.data.n}
                {mySales.data.of ? <small className="muted"> из {mySales.data.of} по плану</small> : null}
              </b>
            </div>
            {mySales.data.n || mySales.data.of ? <Gazyri n={mySales.data.n} of={mySales.data.of} /> : <small className="muted">Первая продажа заполнит первый газырь</small>}
          </section>
        )}
        {isToday && order && (
          <section className={'next-card' + (left != null && left <= 60 ? ' hot' : '')}>
            <small className={left != null && left <= 60 ? 'danger-text' : 'muted'}>
              {['Поручение' + (order.author ? `: ${order.author}` : ''), order.due_at && `до ${day(order.due_at) === today ? hhmm(order.due_at) : fmtDateTime(order.due_at)}`, left != null && (left < 0 ? 'просрочено' : left <= 60 && `осталось ${left} мин`)].filter(Boolean).join(' · ')}
            </small>
            <b className="next-title">{order.title}</b>
            {(order.lead || order.note) && <small className="muted">{[order.lead?.child_name, order.note].filter(Boolean).join(' · ')}</small>}
            <div className="rem-actions">
              {orderPhone.length >= 10 && (
                <>
                  <a className="btn" href={`tel:+${orderPhone}`}>
                    <Icon name="phone" /> Позвонить
                  </a>{' '}
                  <a className="btn ghost" href={`https://wa.me/${orderPhone}`} target="_blank" rel="noreferrer">
                    <Icon name="chat" /> WhatsApp
                  </a>{' '}
                </>
              )}
              <button className="btn ghost sm" onClick={() => orderDone(order.id)}>
                <Icon name="check" size={14} /> Готово
              </button>{' '}
              <button className="btn ghost sm" onClick={() => setLater([...later, order.id])}>
                Позже
              </button>
            </div>
          </section>
        )}
        {sales && isToday && !order && next && nextK && (
          <section className="next-card">
            <small className="muted">
              Следующее дело · {nextTime(nextK, next) ?? SECTIONS.find((s) => s.k === nextK)!.title.toLowerCase()}
            </small>
            <button className="link next-title" onClick={() => setOpenId(next.id)}>
              {nextK === 'task' ? tasks(next)[0]?.text ?? next.child_name : next.child_name}
            </button>
            <small className="muted">
              {[next.child_name !== (tasks(next)[0]?.text ?? next.child_name) && next.child_name, sales ? null : next.parent_name, sales ? null : next.phone, next.branch?.name, next.trial_at && 'пробное ' + fmtDateTime(next.trial_at)].filter(Boolean).join(' · ')}
            </small>
            {actions(nextK, next, true)}
          </section>
        )}
        {sales && dayList.length > 0 && (
          <section className="card flush">
            <div className="board-head">
              <b>
                {isToday ? 'Пробные сегодня' : `Пробные · ${dayLabel(pick)}`} <span className="badge">{dayList.length}</span>
              </b>
              <small className="muted">
                {dayList.length - dayCount('wait')} из {dayList.length} отмечено
              </small>
            </div>
            <div className="seg" style={{ margin: '10px 14px' }}>
              {([['', `Все ${dayList.length}`], ['yes', `Пришли ${dayCount('yes')}`], ['no', `Не пришли ${dayCount('no')}`], ['wait', `Не отмечено ${dayCount('wait')}`]] as const).map(([k, label]) => (
                <button key={k} className={dayF === k ? 'on' : ''} onClick={() => setDayF(k)}>
                  {label}
                </button>
              ))}
            </div>
            <div>
              {dayShown.map((l) => (
                <div key={'day' + l.id} className="rem-row day-row">
                  <b className="day-time">{l.trial_at ? new Date(l.trial_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '—'}</b>
                  <div>
                    <button className="link" onClick={() => setOpenId(l.id)}>
                      <b>{l.child_name}</b>
                    </button>
                    <small className="muted block">{[l.branch?.name, l.parent_name, l.phone].filter(Boolean).join(' · ')}</small>
                  </div>
                  <div className="rem-actions">
                    {came(l) === 'wait' ? (
                      <>
                        <button className="btn sm" onClick={() => setResult(l, 'attended')}>
                          Пришёл
                        </button>{' '}
                        <button className="btn ghost sm" onClick={() => setResult(l, 'no_show')}>
                          Не пришёл
                        </button>{' '}
                        <button className="btn ghost sm" onClick={() => setMove(l)}>
                          <Icon name="calendar" size={14} /> Перенести
                        </button>
                      </>
                    ) : (
                      <>
                        <span className={'badge ' + (came(l) === 'yes' ? 'ok' : 'bad')}>{CAME_LABEL[l.status]}</span>
                        {l.status === 'no_show' && (
                          <>
                            {' '}
                            <button className="btn ghost sm" onClick={() => setMove(l)}>
                              <Icon name="calendar" size={14} /> Перенести
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
        {sales && toolbar}
        {total === 0 && <Empty text={isToday ? sales ? 'Сегодня некому писать — все пробники в работе' : 'Других напоминаний на сегодня нет' : 'На этот день пробных и задач нет'} icon="check" />}
        {SECTIONS.filter((s) => lists[s.k].length).map((s) => (
          <section key={s.k} className="card flush">
            <div className="board-head">
              <b>
                {s.title} <span className="badge">{lists[s.k].length}</span>
              </b>
              <small className="muted">{s.hint}</small>
            </div>
            <div>
                  {lists[s.k].map((l) => {
                    return (
                      <div key={s.k + l.id} className="rem-row">
                        <div>
                          <button className="link" onClick={() => setOpenId(l.id)}>
                            <b>{l.child_name}</b>
                          </button>
                          <small className="muted block">{[l.parent_name, l.phone, l.branch?.name].filter(Boolean).join(' · ')}</small>
                          {(s.k === 'booked' || s.k === 'missed') && l.trial_at && <small className="block">Пробное: {fmtDateTime(l.trial_at)}</small>}
                          {s.k === 'task' &&
                            tasks(l).map((e) => (
                              <small key={e.id} className={'block' + (e.due_at && day(e.due_at) < today ? ' danger-text' : '')}>
                                {fmtDateTime(e.due_at)} — {e.text}
                              </small>
                            ))}
                        </div>
                        {actions(s.k, l)}
                      </div>
                    )
                  })}
            </div>
          </section>
        ))}
        {renewShown.length > 0 && (
          <section className="card flush">
            <div className="board-head">
              <b>
                Продление абонемента <span className="badge">{renewShown.length}</span>
              </b>
              <small className="muted">Абонемент кончается в ближайшие 7 дней, кончился за последние 14 или осталось 2 занятия и меньше</small>
            </div>
            <div>
              {renewShown.map((c) => {
                const to = c.valid_to
                const d = digits(c.phone)
                const ended = !!to && to < today
                const fewLeft = c.lessons_left != null && c.lessons_left <= 2
                const name = c.parent_name?.trim()
                const left = Math.max(0, c.lessons_left ?? 0)
                const what =
                  fewLeft && !ended
                    ? `По абонементу ученика ${c.full_name} ${left === 1 ? 'осталось 1 занятие' : left === 0 ? 'занятия закончились' : `осталось ${left} занятия`}`
                    : `Абонемент ученика ${c.full_name} ${ended ? 'закончился' : 'заканчивается'}${to ? ' ' + to.split('-').reverse().join('.') : ''}`
                const text = `${name ? `Здравствуйте, ${name}!` : 'Здравствуйте!'} Это «Джигит Тау». ${what}. Подскажите, продлеваем занятия?`
                return (
                  <div key={'renew' + c.student_id} className="rem-row">
                    <div>
                      <Link to={`/students?open=${c.student_id}`}>
                        <b>{c.full_name}</b>
                      </Link>
                      <small className="muted block">{[c.parent_name, c.phone, c.branch].filter(Boolean).join(' · ')}</small>
                      <small className={'block' + (ended ? ' danger-text' : '')}>
                        {to ? `${ended ? 'Закончился' : 'Заканчивается'}: ${to.split('-').reverse().join('.')}` : 'Без даты окончания'}
                        {c.lessons_left != null && ` · осталось занятий: ${Math.max(0, c.lessons_left)}`}
                        {' · '}
                        <span className="muted">{c.manager ? `ведёт ${c.manager}` : 'не закреплён'}</span>
                      </small>
                    </div>
                    <div className="rem-actions">
                      {d.length >= 10 && (
                        <>
                          <a className="btn sm" href={`https://wa.me/${d}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">
                            WhatsApp
                          </a>{' '}
                          <a className="btn ghost sm" href={`tel:+${d}`}>
                            Позвонить
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}
        {sales && <WeekRace />}
      </State>
      {openId && <LeadCard id={openId} onClose={() => setOpenId(null)} onChanged={refresh} />}
      {sales && (
        <button className="fab" onClick={() => setAdding(true)} aria-label="Новая заявка на пробное">
          <Icon name="plus" size={26} />
        </button>
      )}
      {adding && (
        <Modal title="Новая заявка на пробное" onClose={() => setAdding(false)}>
          <TrialForm onSaved={() => { setAdding(false); reload(); dayTrials.reload() }} />
        </Modal>
      )}
      {move && <MoveTrial lead={move} authorId={me.id} onClose={() => setMove(null)} onDone={() => { setMove(null); refresh() }} />}
    </>
  )
}

type Order = { id: string; title: string; note: string | null; due_at: string | null; author_id: string; author: string; lead: { id: string; child_name: string; phone: string | null } | null }
const MONTH_IN = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре']
const MONTH = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

// Газыри — патроны на черкеске: заполненный газырь — одна продажа, пустые — сколько осталось до плана.
export function Gazyri({ n, of = 0, max = 40 }: { n: number; of?: number; max?: number }) {
  const total = Math.max(n, of)
  return (
    <div className="gz" role="img" aria-label={of ? `Продаж: ${n} из ${of}` : `Продаж: ${n}`}>
      {Array.from({ length: Math.min(total, max) }, (_, i) => <i key={i} className={i < n ? 'f' : 'e'} />)}
      {total > max && <small className="muted">+{total - max}</small>}
    </div>
  )
}

// План продаж задаёт директор: одна настройка crm_settings 'sales_plan' = { 'ГГГГ-ММ': { studio, manager } }.
export type Plan = { studio?: number; manager?: number }
export async function loadPlans(): Promise<Record<string, Plan>> {
  const r = (await sb.from('crm_settings').select('value').eq('key', 'sales_plan').maybeSingle().then(must)) as { value: Record<string, Plan> } | null
  return r?.value ?? {}
}
export const loadPlan = async (month: string) => (await loadPlans())[month] ?? {}

// Перенос пробного: быстрые даты, календарь месяца, время, причина. Пишет новую дату и запись в историю пробника.
function MoveTrial({ lead, authorId, onClose, onDone }: { lead: Lead; authorId: string; onClose: () => void; onDone: () => void }) {
  const today0 = day(new Date())
  const oldTime = lead.trial_at ? new Date(lead.trial_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '11:00'
  const [pick, setPick] = useState('')
  const [time, setTime] = useState(oldTime)
  const [why, setWhy] = useState('')
  const [mon, setMon] = useState(today0.slice(0, 7)) // YYYY-MM
  const [busy, setBusy] = useState(false)
  const wd = (d: string) => (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7 // 0 = понедельник
  const nextSat = (skip: number) => { let d = shift(today0, 1); while (wd(d) !== 5) d = shift(d, 1); return shift(d, skip * 7) }
  const quick: [string, string][] = [['Завтра', shift(today0, 1)], ['Эта суббота', nextSat(0)], ['След. суббота', nextSat(1)], ['Через неделю', shift(today0, 7)]]
  const short = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
  const [y, m] = mon.split('-').map(Number)
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const first = wd(`${mon}-01`)
  const monShift = (n: number) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); setMon(d.toISOString().slice(0, 7)) }
  const choose = (d: string) => { setPick(d); setMon(d.slice(0, 7)) }

  async function save() {
    if (!pick) return
    setBusy(true)
    const from = lead.trial_at ? fmtDateTime(lead.trial_at) : 'без даты'
    const ok = await act(async () => {
      if (!/^\d{2}:\d{2}$/.test(time)) throw new Error('Укажите время')
      const at = `${pick}T${time}:00+05:00`
      must(await sb.from('trial_leads').update({ trial_at: at, status: 'booked' }).eq('id', lead.id))
      must(await sb.from('trial_events').insert({ trial_lead_id: lead.id, kind: 'comment', text: `Пробное перенесено с ${from} на ${pick.split('-').reverse().join('.')} ${time}${why.trim() ? `. Причина: ${why.trim()}` : ''}`, author_id: authorId }))
    }, `Пробное перенесено на ${short(pick)}, ${time}`)
    setBusy(false)
    if (ok) onDone()
  }

  return (
    <Modal
      title={`Перенести пробное: ${lead.child_name}`}
      onClose={onClose}
      footer={
        <button className="btn wide" disabled={!pick || busy} onClick={save}>
          {busy ? 'Сохраняю…' : pick ? `Перенести на ${short(pick)}, ${time}` : 'Выберите день'}
        </button>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>Сейчас: {lead.trial_at ? fmtDateTime(lead.trial_at) : 'дата не назначена'}{lead.branch ? ` · ${lead.branch.name}` : ''}</p>
      <div className="mv-quick">
        {quick.map(([t, d]) => (
          <button key={t} type="button" className={'btn ghost' + (pick === d ? ' on' : '')} onClick={() => choose(d)}>
            {t}
            <small>{short(d)}</small>
          </button>
        ))}
      </div>
      <div className="mv-head">
        <button type="button" className="icon-btn" onClick={() => monShift(-1)} disabled={mon <= today0.slice(0, 7)} aria-label="Прошлый месяц">‹</button>
        <b>{MONTH[m - 1]} {y}</b>
        <button type="button" className="icon-btn" onClick={() => monShift(1)} aria-label="Следующий месяц">›</button>
      </div>
      <div className="mv-cal">
        {WD.map((w) => <i key={w}>{w}</i>)}
        {Array.from({ length: first }, (_, i) => <span key={'e' + i} />)}
        {Array.from({ length: days }, (_, i) => {
          const d = `${mon}-${String(i + 1).padStart(2, '0')}`
          return (
            <button key={d} type="button" disabled={d < today0} className={(pick === d ? 'on ' : '') + (wd(d) === 5 ? 'sat' : '')} onClick={() => choose(d)} aria-label={short(d)} aria-pressed={pick === d}>
              {i + 1}
            </button>
          )
        })}
      </div>
      <div className="form-grid" style={{ marginTop: 12 }}>
        <label className="field">
          <span>Время</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        <label className="field">
          <span>Причина</span>
          <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Например: заболел, просят следующую субботу" />
        </label>
      </div>
    </Modal>
  )
}
