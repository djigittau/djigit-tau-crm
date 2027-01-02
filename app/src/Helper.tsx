import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { sb } from './lib/supabase'
import { useMe } from './lib/auth'
import { money, must, act, useLoad, initials } from './lib/ui'
import { today, thisMonth, marksSince } from './lib/refs'
import { loadPlans } from './pages/Reminders'
import { loadAbsent } from './pages/Absent'
import { canListen, hush, listen, speak as speakAloud, unlock } from './lib/voice'
import { answer, askAi, hearVoice, names, first, plural, DENY, type Answer, type Prev, type Turn } from './helperTopics'

// Помощник (23.12): золотая кнопка с орлом у директора, управляющего, админа. Готовые вопросы работают без ИИ;
// вопрос своими словами разбирает Gemini (функция helper-ai), а цифры всегда собирает CRM из базы (права те же: RLS, helperTopics.ts).
// Gemini не ответил или кончился бесплатный лимит — вопрос ищется среди готовых по словам. Ответы читаются вслух (Web Speech API).
// «+ Задача» (или «/имя») — поручить задачу сотруднику (в том числе тренеру) на выбранный день; она приходит ему в «Задачи».
// Деньги — только директору: управляющий и админ видят число своих оплат, без сумм.

type Q = { q: string; topic?: string; like?: Prev['topic']; keys: RegExp; roles: string[]; run: (me: { id: string; role: string }) => Promise<Answer> }
type Person = { id: string; full_name: string; role: string; photo_url: string | null }
const ROLE: Record<string, string> = { director: 'директор', manager: 'управляющий', admin: 'админ', sales: 'продажи', trainer: 'тренер' }

const dayStart = () => `${today()}T00:00:00+05:00`
const shiftDay = (d: string, n: number) => {
  const x = new Date(d + 'T12:00:00')
  x.setDate(x.getDate() + n)
  return x.toLocaleDateString('sv-SE')
}
const by = (ids: string[], nm: Map<string, string>) => {
  const c = new Map<string, number>()
  for (const i of ids) c.set(i, (c.get(i) ?? 0) + 1)
  return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([i, n]) => `${first(nm.get(i) ?? 'без менеджера')} — ${n}`).join(', ')
}

const QS: Q[] = [
  {
    q: 'Сколько продаж сегодня?',
    like: 'sales',
    keys: /продаж|продал|абонемент|купил/i,
    roles: ['director', 'manager', 'admin'],
    run: async () => {
      const rows = must(await sb.from('sales').select('manager_id').eq('status', 'active').gte('created_at', dayStart())) as { manager_id: string | null }[]
      if (!rows.length) return { text: 'Сегодня продаж пока нет.' }
      const nm = await names(rows.map((r) => r.manager_id ?? ''))
      return { text: `Сегодня ${plural(rows.length, 'продажа', 'продажи', 'продаж')}: ${by(rows.map((r) => r.manager_id ?? ''), nm)}.` }
    },
  },
  {
    q: 'Как отдел продаж за месяц?',
    keys: /месяц|план/i,
    roles: ['director'],
    run: async () => {
      const m = thisMonth()
      const [{ count, error }, plans] = await Promise.all([
        sb.from('sales').select('id, manager:profiles!sales_manager_id_fkey!inner(role)', { count: 'exact', head: true }).eq('status', 'active').eq('manager.role', 'sales').gte('created_at', `${m}-01T00:00:00+05:00`),
        loadPlans(),
      ])
      if (error) throw error
      const plan = plans[m]?.studio
      return { text: `За месяц у отдела продаж ${plural(count ?? 0, 'продажа', 'продажи', 'продаж')}${plan ? ` из ${plan} по плану` : ', план не задан'}.`, link: ['/', 'Открыть «Студию»'] }
    },
  },
  {
    q: 'Сколько денег пришло сегодня?',
    like: 'money',
    keys: /денег|деньги|выручк|касс|сумм/i,
    roles: ['director'],
    run: async () => {
      const rows = must(await sb.from('payments').select('amount, kind').gte('paid_at', dayStart())) as { amount: number; kind: string }[]
      const sum = rows.reduce((t, r) => t + (r.kind === 'refund' ? -1 : 1) * Number(r.amount), 0)
      return { text: rows.length ? `Сегодня ${plural(rows.length, 'оплата', 'оплаты', 'оплат')} на ${money(sum)}.` : 'Сегодня оплат пока нет.', link: ['/payments', 'Открыть оплаты'] }
    },
  },
  {
    q: 'Сколько оплат я внёс сегодня?',
    keys: /оплат/i,
    roles: ['manager', 'admin'],
    run: async (me) => {
      const { count, error } = await sb.from('payments').select('id', { count: 'exact', head: true }).eq('received_by', me.id).gte('created_at', dayStart())
      if (error) throw error
      return { text: count ? `Сегодня вы внесли ${plural(count, 'оплату', 'оплаты', 'оплат')}.` : 'Сегодня вы оплат не вносили.' }
    },
  },
  {
    q: 'Как пробные сегодня?',
    like: 'trials',
    keys: /пробн/i,
    roles: ['director', 'manager', 'admin'],
    run: async () => {
      const rows = must(await sb.from('trial_leads').select('status').gte('trial_at', dayStart()).lt('trial_at', `${shiftDay(today(), 1)}T00:00:00+05:00`)) as { status: string }[]
      if (!rows.length) return { text: 'На сегодня пробных нет.', link: ['/trials', 'Пробники'] }
      const came = rows.filter((r) => ['attended', 'thinking', 'bought'].includes(r.status)).length
      const no = rows.filter((r) => r.status === 'no_show').length
      const bought = rows.filter((r) => r.status === 'bought').length
      return { text: `Сегодня ${plural(rows.length, 'пробное', 'пробных', 'пробных')}: пришли ${came}, не пришли ${no}, не отмечено ${rows.length - came - no}. Купили ${bought}.`, link: ['/reminders', 'Отметить'] }
    },
  },
  {
    q: 'Сколько новых заявок сегодня?',
    like: 'leads',
    keys: /заявк|нов/i,
    roles: ['director', 'manager', 'admin'],
    run: async () => {
      const { count, error } = await sb.from('trial_leads').select('id', { count: 'exact', head: true }).gte('created_at', dayStart())
      if (error) throw error
      return { text: count ? `Сегодня пришло ${plural(count, 'заявка', 'заявки', 'заявок')} на пробное.` : 'Сегодня новых заявок пока нет.', link: ['/trials', 'Пробники'] }
    },
  },
  {
    q: 'Кто не отметил занятия?',
    topic: 'unmarked',
    keys: /отмет|посещ/i,
    roles: ['director', 'manager', 'admin'],
    run: async () => {
      const rows = must(await sb.from('lessons').select('trainer_id, attendance(count)').gte('starts_at', marksSince()).lt('starts_at', new Date().toISOString()).neq('status', 'cancelled')) as { trainer_id: string; attendance: { count: number }[] }[]
      const miss = rows.filter((l) => !(l.attendance?.[0]?.count > 0)).map((l) => l.trainer_id)
      if (!miss.length) return { text: `Занятий без отметок нет. Считаю с ${new Date(marksSince()).toLocaleDateString('ru-RU', { timeZone: 'Asia/Almaty' })}.` }
      const nm = await names(miss)
      return { text: `Без отметок ${plural(miss.length, 'занятие', 'занятия', 'занятий')} за 30 дней: ${by(miss, nm)}.`, link: ['/attendance', 'Открыть посещаемость'] }
    },
  },
  {
    q: 'Кто давно не ходит?',
    topic: 'absent',
    keys: /давно|не ход|перестал/i,
    roles: ['director', 'manager', 'admin'],
    run: async () => {
      const rows = await loadAbsent()
      const gone = rows.filter((r) => r.last_seen)
      const none = rows.length - gone.length
      return { text: `${gone.length ? `Не ходят 14 дней и больше: ${gone.length}. ${gone.slice(0, 5).map((r) => r.full_name).join(', ')}.` : 'Среди тех, кого отмечают, пропавших нет.'}${none ? ` Ещё ${none} без единой отметки, их нужно уточнить у тренеров.` : ''}`, link: ['/absent', 'Открыть список'] }
    },
  },
  {
    q: 'Кто сейчас на смене?',
    topic: 'shifts',
    keys: /смен/i,
    roles: ['director', 'manager', 'admin'],
    run: async () => {
      const rows = must(await sb.from('shifts').select('profile_id, started_at, branches(name)').is('ended_at', null).order('started_at')) as unknown as { profile_id: string; started_at: string; branches: { name: string } | null }[]
      if (!rows.length) return { text: 'Сейчас на смене никого нет.' }
      const nm = await names(rows.map((r) => r.profile_id))
      const t = (s: string) => new Date(s).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' })
      return { text: `На смене ${plural(rows.length, 'человек', 'человека', 'человек')}: ${rows.map((r) => `${first(nm.get(r.profile_id) ?? '—')} с ${t(r.started_at)}${r.branches ? ` (${r.branches.name})` : ''}`).join(', ')}.`, link: ['/shifts', 'Смены'] }
    },
  },
  {
    q: 'Задачи: что не выполнено?',
    topic: 'tasks',
    keys: /задач|поруч|просроч/i,
    roles: ['director', 'manager', 'admin'],
    run: async (me) => {
      const rows = must(await sb.from('tasks').select('assignee_id, due_at').eq('author_id', me.id).is('done_at', null)) as { assignee_id: string; due_at: string | null }[]
      if (!rows.length) return { text: 'Все ваши поручения выполнены.', link: ['/tasks', 'Открыть задачи'] }
      const late = rows.filter((r) => r.due_at && new Date(r.due_at).getTime() < Date.now()).length
      const nm = await names(rows.map((r) => r.assignee_id))
      return { text: `Не выполнено ${plural(rows.length, 'поручение', 'поручения', 'поручений')}${late ? `, просрочено ${late}` : ''}: ${by(rows.map((r) => r.assignee_id), nm)}.`, link: ['/tasks', 'Открыть задачи'] }
    },
  },
]

const Mic = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></svg>
)

type Msg = { who: 'u' | 'b'; text: string; advice?: boolean; link?: [string, string] }

export default function Helper() {
  const me = useMe()
  const go = useNavigate()
  const [open, setOpen] = useState(false)
  const path = useLocation().pathname
  useEffect(() => setOpen(false), [path]) // переход на другую страницу закрывает помощника
  const [msgs, setMsgs] = useState<Msg[]>([{ who: 'b', text: 'Здравствуйте! Спросите голосом или текстом, например: «Сколько пробных было в декабре?». Или попросите совет: «Как привлечь новых учеников?». Чтобы поручить задачу, нажмите «+ Задача».' }])
  const [busy, setBusy] = useState(false)
  const [voice, setVoice] = useState(() => localStorage.getItem('helper-voice') !== 'off')
  const [text, setText] = useState('')
  const [to, setTo] = useState<Person | null>(null)
  const [day, setDay] = useState(today())
  const [time, setTime] = useState('12:00')
  const [picking, setPicking] = useState(false)
  const [find, setFind] = useState('')
  const qs = QS.filter((q) => q.roles.includes(me.role))
  const staff = useLoad(async () => (open ? (must(await sb.rpc('task_assignees')) as Person[]) : []), [open]) // 0053
  const slash = !to && (picking || text.startsWith('/'))
  const found = useMemo(() => {
    const s = (picking ? find : text.slice(1)).trim().toLowerCase()
    return (staff.data ?? []).filter((p) => !s || p.full_name.toLowerCase().split(' ').some((w) => w.startsWith(s)) || p.full_name.toLowerCase().includes(s))
  }, [text, find, picking, staff.data])

  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.lastElementChild?.scrollIntoView({ block: 'nearest' }) }, [msgs, busy, open]) // последний ответ всегда на виду
  const add = (m: Msg) => setMsgs((x) => [...x, m])
  const prev = useRef<Prev | null>(null) // память разговора: «а в ноябре?»
  const chat = useRef<Turn[]>([]) // только советы, без цифр CRM
  const [heard, setHeard] = useState<'wait' | 'hear' | 'read' | null>(null) // микрофон: ждём голос, слышим, распознаём
  const mic = useRef<ReturnType<typeof listen> | null>(null)
  const [talking, setTalking] = useState(false)
  const [silent, setSilent] = useState(false) // голос не начался
  const read = (t: string) => {
    setTalking(true)
    setSilent(false)
    speakAloud(t, (ok) => {
      setTalking(false)
      setSilent(!ok)
    })
  }
  const speak = (t: string) => { if (voice && openNow.current) read(t) }
  const openNow = useRef(open)
  useEffect(() => {
    openNow.current = open
    if (open) return
    stopMic()
    hush()
    setTalking(false)
  }, [open])
  function startMic() {
    setTalking(false)
    setHeard('wait')
    const rec = listen(() => setHeard('hear'), async (audio, error) => {
      if (!audio) {
        setHeard(null)
        return add({ who: 'b', text: error })
      }
      setHeard('read')
      const said = await hearVoice(audio).catch((e: Error) => e)
      if (mic.current !== rec) return // нажали «Отмена» или закрыли окно
      setHeard(null)
      if (said instanceof Error) add({ who: 'b', text: `${said.message}. Вопрос можно написать текстом.` })
      else if (said) send(said)
      else add({ who: 'b', text: 'Не разобрал слова. Нажмите микрофон и скажите ещё раз.' })
    })
    mic.current = rec
  }
  function stopMic() {
    mic.current?.cancel()
    mic.current = null
    setHeard(null)
  }
  const say = (a: Answer) => { add({ who: 'b', ...a }); speak(a.text) }
  async function ask(q: Q, asked = q.q) {
    if (busy) return
    if (voice) unlock()
    setBusy(true)
    prev.current = q.like ? { topic: q.like, from: today(), to: today() } : null
    add({ who: 'u', text: asked })
    try {
      say(await q.run(me))
    } catch (e) {
      say({ text: 'Не получилось собрать ответ: ' + (e instanceof Error ? e.message : String(e)) })
    }
    setBusy(false)
  }
  function pick(p: Person) {
    setTo(p)
    setText('')
    setPicking(false)
    setFind('')
  }
  async function send(said = text) {
    const t = said.trim()
    if (to) {
      if (!t) return
      const due = new Date(`${day}T${time}:00+05:00`).toISOString()
      const ok = await act(async () => must(await sb.from('tasks').insert({ assignee_id: to.id, author_id: me.id, title: t, due_at: due, source: 'assistant' })))
      if (!ok) return
      add({ who: 'u', text: `/${first(to.full_name)}: ${t}` })
      say({ text: `Задача поставлена: ${first(to.full_name)}, ${day === today() ? 'сегодня' : day === shiftDay(today(), 1) ? 'завтра' : day.split('-').reverse().join('.')} до ${time}. Придёт в «Задачи».`, link: ['/tasks', 'Открыть задачи'] })
      setTo(null)
      setText('')
      return
    }
    if (!t || t.startsWith('/') || busy) return
    if (voice) unlock()
    setText('')
    const ready = qs.find((x) => x.q === t)
    if (ready) return ask(ready)
    // деньги студии — только директору (как в остальной CRM)
    if (me.role !== 'director' && /денег|деньги|выручк|касс|сумм|зарплат|заработ/i.test(t)) {
      add({ who: 'u', text: t })
      return say({ text: DENY })
    }
    add({ who: 'u', text: t })
    setBusy(true)
    const unknown = 'Этого я пока не знаю. Могу ответить про продажи, оплаты, пробные, посещаемость, продления, учеников и мерч или дать совет.'
    try {
      const a = await askAi(t, prev.current, chat.current).catch((e: Error) => e)
      if (a instanceof Error) {
        // без ИИ: готовый вопрос по ключевым словам
        const q = qs.find((x) => x.keys.test(t))
        const r = q && (await q.run(me))
        say(r ? { ...r, text: `${a.message}, отвечаю готовым вопросом «${q.q}». ${r.text}` } : { text: `${a.message}. Нажмите готовый вопрос ниже.` })
      } else if (a.advice) {
        prev.current = a
        chat.current = [...chat.current, { who: 'u' as const, text: t }, { who: 'b' as const, text: a.advice }].slice(-6)
        add({ who: 'b', text: a.advice, advice: true })
        speak(a.advice)
      } else {
        if (a.topic !== 'unknown') prev.current = a
        const q = qs.find((x) => x.topic === a.topic)
        say((q ? await q.run(me) : await answer(a, me)) ?? { text: unknown })
      }
    } catch (e) {
      say({ text: 'Не получилось собрать ответ: ' + (e instanceof Error ? e.message : String(e)) })
    }
    setBusy(false)
  }
  function toggleVoice() {
    const v = !voice
    setVoice(v)
    localStorage.setItem('helper-voice', v ? 'on' : 'off')
    if (!v) {
      hush()
      setTalking(false)
    }
  }

  return (
    <>
      <button className="helper-fab" onClick={() => { setOpen(true); window.dispatchEvent(new Event('check-build')) }} aria-label="Помощник">
        <img src="eagle.png" alt="" />
      </button>
      {open && (
        <div className="helper-dim" onClick={() => setOpen(false)}>
          <section className="helper" role="dialog" aria-label="Помощник" onClick={(e) => e.stopPropagation()}>
            <header>
              <span className="helper-em"><img src="eagle.png" alt="" /></span>
              <div>
                <b>Помощник</b>
                <small className="muted">ответы по базе CRM{voice ? ' · вслух' : ''}</small>
              </div>
              <button className={'icon-btn helper-voice' + (voice ? '' : ' off')} onClick={toggleVoice} aria-pressed={voice} aria-label={voice ? 'Голос включён' : 'Голос выключен'}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" />{voice && <path d="M16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11" />}</svg>
              </button>
              <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Закрыть">
                ×
              </button>
            </header>
            <div className="helper-msgs" ref={end}>
              {msgs.map((m, i) => (
                <div key={i} className={'hm ' + m.who}>
                  {m.text}
                  {m.advice && <small className="muted block">Совет ИИ, не данные CRM</small>}
                  {talking && m.who === 'b' && i === msgs.length - 1 && (
                    <div className="helper-say">
                      <span className="helper-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>
                      Говорю…
                      <button className="link" onClick={() => { hush(); setTalking(false) }}>Остановить</button>
                    </div>
                  )}
                  {!talking && !busy && i > 0 && m.who === 'b' && i === msgs.length - 1 && (
                    <div className="helper-say">
                      {silent && <span>Голос не запустился</span>}
                      <button className="link" onClick={() => read(m.text)}>Прослушать</button>
                    </div>
                  )}
                  {m.link && (
                    <div>
                      <button className="btn ghost sm" onClick={() => { setOpen(false); go(m.link![0]) }}>
                        {m.link[1]}
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {busy && <div className="hm b muted">Собираю…</div>}
            </div>
            {heard !== null && (
              <div className="helper-mic">
                <small role="status">{heard === 'read' ? 'Распознаю…' : heard === 'hear' ? 'Слышу вас' : 'Слушаю…'}</small>
                <b>{heard === 'read' ? 'Секунду' : heard === 'hear' ? 'Замолчите — отправлю сам' : 'Говорите'}</b>
                <span className={'helper-bars big' + (heard === 'wait' ? ' still' : '')} aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /><i /></span>
                <div>
                  <button className="btn ghost" onClick={stopMic}>Отмена</button>
                  <button className="btn rec" onClick={() => mic.current?.stop()} disabled={heard === 'read'} aria-label="Закончить и отправить"><Mic size={32} /></button>
                </div>
              </div>
            )}
            {heard === null && !to && !slash && (
              <div className="helper-qs">
                <button className="go" onClick={() => setPicking(true)}>
                  + Задача
                </button>
                {qs.map((q) => (
                  <button key={q.q} onClick={() => ask(q)} disabled={busy}>
                    {q.q}
                  </button>
                ))}
              </div>
            )}
            {slash && (
              <div className="helper-pick">
                <div className="helper-pick-h">
                  <b>Кому поручить?</b>
                  <button className="link" onClick={() => { setPicking(false); setFind(''); setText('') }}>отмена</button>
                </div>
                {picking && <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Поиск по имени" aria-label="Поиск сотрудника" />}
                <div className="helper-people" role="listbox" aria-label="Сотрудники">
                  {found.length ? found.map((p) => (
                    <button key={p.id} role="option" aria-selected="false" onClick={() => pick(p)}>
                      <span className="avatar">{p.photo_url ? <img src={p.photo_url} alt="" /> : initials(p.full_name)}</span>
                      <b>{first(p.full_name)}</b>
                      <small className="muted">{ROLE[p.role] ?? p.role}</small>
                    </button>
                  )) : <small className="muted">{staff.loading ? 'Загружаю…' : 'Никого не нашёл'}</small>}
                </div>
              </div>
            )}
            {to && (
              <div className="helper-task">
                <span className="helper-to">
                  Кому: <b>{first(to.full_name)}</b> · {ROLE[to.role] ?? to.role}
                  <button className="link" onClick={() => setTo(null)}>сменить</button>
                </span>
                <div className="helper-when">
                  <button className={day === today() ? 'on' : ''} onClick={() => setDay(today())}>Сегодня</button>
                  <button className={day === shiftDay(today(), 1) ? 'on' : ''} onClick={() => setDay(shiftDay(today(), 1))}>Завтра</button>
                  <input type="date" value={day} min={today()} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="День" />
                  <input type="time" value={time} onChange={(e) => e.target.value && setTime(e.target.value)} aria-label="До какого времени" />
                </div>
              </div>
            )}
            {heard === null && <form className="helper-inp" onSubmit={(e) => { e.preventDefault(); send() }}>
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={to ? `Что сделать ${first(to.full_name)}?` : 'Спросите помощника…'}
                aria-label="Сообщение помощнику"
                autoFocus
              />
              {canListen && !to && !text ? (
                <button className="btn" type="button" onClick={startMic} disabled={busy} aria-label="Спросить голосом">
                  <Mic />
                </button>
              ) : (
                <button className="btn" type="submit" disabled={busy || (!!to && !text.trim())} aria-label="Отправить">
                  →
                </button>
              )}
            </form>}
          </section>
        </div>
      )}
    </>
  )
}
