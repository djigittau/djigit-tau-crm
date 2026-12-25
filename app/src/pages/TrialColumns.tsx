import { useRef, useState } from 'react'
import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, Icon, act, fmtDateTime, TZ } from '../lib/ui'
import { SENT, TEXT, digits, type Lead } from './Reminders'

// «Напоминания» столбиками (25.12): пробные этого месяца по итогу. Карточка переходит сама, как только меняется статус —
// в том числе когда занятие отметил тренер.
type Ev = Lead['trial_events'][number] & { to_status: string | null }
type Row = Omit<Lead, 'trial_events'> & { branch_id: string | null; trainer_id: string | null; trainer: { full_name: string } | null; trial_events: Ev[] }
type Col = 'wait' | 'came' | 'no' | 'moved' | 'sent'
const COLS: [Col, string][] = [['wait', 'Не отмечено'], ['came', 'Пришли'], ['no', 'Не пришли'], ['moved', 'Перенесли'], ['sent', 'Отправили']]
const MOVED = 'Пробное перенесено'
const LIMIT = 8

const last = (l: Row, f: (e: Ev) => boolean) => l.trial_events.filter(f).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] as Ev | undefined
const sentEv = (l: Row) => last(l, (e) => e.kind === 'comment' && !!e.text?.startsWith(SENT) && e.created_at >= l.trial_at!)
const movedEv = (l: Row) => last(l, (e) => e.kind === 'comment' && !!e.text?.startsWith(MOVED))
function colOf(l: Row): Col | null {
  if (['attended', 'thinking', 'bought'].includes(l.status)) return 'came'
  if (l.status === 'no_show') return 'no'
  if (l.status !== 'booked') return null
  if (Date.parse(l.trial_at!) > Date.now()) return movedEv(l) ? 'moved' : null // ещё впереди — ниже, в «Напомнить о пробном»
  return sentEv(l) ? 'sent' : 'wait'
}

export default function TrialColumns({ ver, onOpen, onMove, onChanged }: { ver: number; onOpen: (id: string) => void; onMove: (l: Lead) => void; onChanged: () => void }) {
  const me = useMe()
  const box = useRef<HTMLDivElement>(null)
  const [f, setF] = useState({ branch: '', trainer: '' })
  const [all, setAll] = useState<Partial<Record<Col, boolean>>>({})
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ id: string; text: string } | null>(null) // последнее действие — его можно отменить
  const month = new Date().toLocaleDateString('sv-SE', { timeZone: TZ }).slice(0, 7)
  const { data, error } = useLoad(
    async () =>
      must(
        await sb
          .from('trial_leads')
          .select('id, child_name, parent_name, phone, status, trial_at, created_at, branch_id, trainer_id, branch:branches(name, address), trainer:profiles!trial_leads_trainer_id_fkey(full_name), trial_events(id, kind, text, done, due_at, created_at, to_status)')
          .gte('trial_at', `${month}-01T00:00:00+05:00`)
          .in('status', ['booked', 'attended', 'thinking', 'bought', 'no_show'])
          .order('trial_at'),
      ) as unknown as Row[],
    [ver, month],
  )
  const rows = (data ?? []).map((l) => ({ l, c: colOf(l) })).filter((x): x is { l: Row; c: Col } => !!x.c)
  const shown = rows.filter(({ l }) => (!f.branch || l.branch_id === f.branch) && (!f.trainer || l.trainer_id === f.trainer))
  const opts = (id: 'branch_id' | 'trainer_id', name: (l: Row) => string | undefined) => [...new Map(rows.filter(({ l }) => l[id]).map(({ l }) => [l[id]!, name(l) ?? '—']))].sort((a, b) => a[1].localeCompare(b[1]))

  async function run(l: Row, text: string, fn: () => Promise<unknown>, undo = true) {
    if (busy) return
    setBusy(true)
    const ok = await act(fn)
    setBusy(false)
    if (ok) setDone(undo ? { id: l.id, text } : null)
    onChanged() // и при ошибке: показать то, что в базе
  }
  const mark = (l: Row, status: 'attended' | 'no_show') =>
    run(l, `${l.child_name}: ${status === 'attended' ? 'пришёл' : 'не пришёл'}`, async () => must(await sb.from('trial_leads').update({ status }).eq('id', l.id)))
  const sent = (l: Row) =>
    run(l, `${l.child_name}: отправили`, async () => must(await sb.from('trial_events').insert({ trial_lead_id: l.id, kind: 'comment', text: `${SENT} в WhatsApp: пробное прошло — не отмечено`, author_id: me.id })))
  // Вернуть на шаг назад. Ошибочную запись в истории не удаляем, а подписываем отменённой: иначе она попала бы в отчёт «пришли».
  const note = async (e: Ev | undefined, text: string) => e && must(await sb.from('trial_events').update({ kind: 'comment', from_status: null, to_status: null, text }).eq('id', e.id))
  const back = (l: Row, c: Col) =>
    run(l, '', async () => {
      if (c === 'came' || c === 'no') {
        must(await sb.from('trial_leads').update({ status: 'booked' }).eq('id', l.id))
        await note(last(l, (e) => e.kind === 'status' && e.to_status === l.status), `Отметка «${c === 'came' ? 'Пришёл' : 'Не пришёл'}» отменена`)
      } else if (c === 'sent') {
        for (const e of l.trial_events.filter((e) => e.kind === 'comment' && e.text?.startsWith(SENT) && e.created_at >= l.trial_at!)) await note(e, 'Отметка «Отправил» отменена')
      } else {
        const e = movedEv(l)
        const m = e?.text?.match(/ с (\d\d)\.(\d\d)\.(\d{4}), (\d\d:\d\d) на /)
        if (!m) throw new Error('Прежняя дата неизвестна. Нажмите «Другой день»')
        must(await sb.from('trial_leads').update({ trial_at: `${m[3]}-${m[2]}-${m[1]}T${m[4]}:00+05:00` }).eq('id', l.id))
        await note(e, `Перенос отменён, пробное снова ${m[1]}.${m[2]}.${m[3]} ${m[4]}`)
      }
    }, false)
  const undo = rows.find((x) => x.l.id === done?.id)

  const wa = (l: Row, k: 'missed' | 'noshow' | 'attended', label: string, cls: string, onClick?: () => void) => {
    const d = digits(l.phone)
    return d.length >= 10 ? (
      <a className={cls} href={`https://wa.me/${d}?text=${encodeURIComponent(TEXT[k](l))}`} target="_blank" rel="noreferrer" onClick={onClick}>
        {label}
      </a>
    ) : null
  }
  const card = (l: Row, c: Col) => (
    <article key={l.id} className="tc-card">
      <button className="link" onClick={() => onOpen(l.id)}>
        <b>{l.child_name}</b>
      </button>
      <small className="muted">{[l.parent_name, l.branch?.name, l.trainer?.full_name.split(' ').slice(0, 2).join(' ')].filter(Boolean).join(' · ')}</small>
      <small className="tc-when">{c === 'moved' ? 'Новая дата: ' : ''}{fmtDateTime(l.trial_at)}</small>
      {l.phone && (
        <a className="tc-tel" href={`tel:+${digits(l.phone)}`}>
          <Icon name="phone" size={15} /> {l.phone}
        </a>
      )}
      {(l.status === 'bought' || l.status === 'thinking') && <span className="badge ok tc-badge">{l.status === 'bought' ? 'купил абонемент' : 'думает'}</span>}
      <div className="tc-acts">
        {(c === 'wait' || c === 'sent') && (
          <>
            {c === 'wait' && wa(l, 'missed', 'Написать в WhatsApp', 'tc-main', () => sent(l))}
            <button className="tc-ok" disabled={busy} onClick={() => mark(l, 'attended')}>Пришёл</button>
            <button className="tc-no" disabled={busy} onClick={() => mark(l, 'no_show')}>Не пришёл</button>
            <button disabled={busy} onClick={() => onMove(l)}>Перенести</button>
            {c === 'wait' ? <button disabled={busy} onClick={() => sent(l)}>Отправил</button> : <button disabled={busy} onClick={() => back(l, c)}>Вернуть</button>}
          </>
        )}
        {c === 'came' && l.status === 'attended' && (
          <>
            {wa(l, 'attended', 'Предложить абонемент', 'tc-wide')}
            <button className="tc-wide tc-back" disabled={busy} onClick={() => back(l, c)}>Вернуть</button>
          </>
        )}
        {c === 'no' && (
          <>
            {wa(l, 'noshow', 'Позвать снова', 'tc-wide')}
            <button disabled={busy} onClick={() => onMove(l)}>Перенести</button>
            <button disabled={busy} onClick={() => back(l, c)}>Вернуть</button>
          </>
        )}
        {c === 'moved' && (
          <>
            <button disabled={busy} onClick={() => onMove(l)}>Другой день</button>
            <button disabled={busy} onClick={() => back(l, c)}>Вернуть</button>
          </>
        )}
      </div>
    </article>
  )
  return (
    <State loading={!data && !error} error={error}>
      <div className="toolbar">
        <select value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} aria-label="Филиал">
          <option value="">Все филиалы</option>
          {opts('branch_id', (l) => l.branch?.name).map(([id, n]) => <option key={id} value={id}>{n}</option>)}
        </select>
        <select value={f.trainer} onChange={(e) => setF({ ...f, trainer: e.target.value })} aria-label="Тренер">
          <option value="">Все тренеры</option>
          {opts('trainer_id', (l) => l.trainer?.full_name).map(([id, n]) => <option key={id} value={id}>{n}</option>)}
        </select>
      </div>
      <div className="tc-jump" role="group" aria-label="Перейти к столбику">
        {COLS.map(([c, t], i) => (
          <button key={c} onClick={() => { const b = box.current!; b.scrollTo({ left: (b.children[i] as HTMLElement).offsetLeft - b.offsetLeft, behavior: 'smooth' }) }}>
            {t} <b>{shown.filter((x) => x.c === c).length}</b>
          </button>
        ))}
      </div>
      <div className="tc" ref={box}>
        {COLS.map(([c, t]) => {
          const list = shown.filter((x) => x.c === c)
          if (c === 'came' || c === 'no') list.reverse() // свежие сверху; неотмеченные — старые сверху
          return (
            <section key={c} className={'tc-col' + (c === 'wait' ? ' first' : '')} aria-label={t}>
              <h3>
                {t} <span>{list.length}</span>
              </h3>
              {(all[c] ? list : list.slice(0, LIMIT)).map((x) => card(x.l, c))}
              {!list.length && <p className="muted center small">{c === 'wait' ? 'Все отмечены' : 'Пока пусто'}</p>}
              {list.length > LIMIT && (
                <button className="btn ghost wide" onClick={() => setAll({ ...all, [c]: !all[c] })}>
                  {all[c] ? 'Свернуть' : `Ещё ${list.length - LIMIT}`}
                </button>
              )}
            </section>
          )
        })}
      </div>
      {done && undo && (
        <div className="tc-undo" role="status">
          <span>{done.text}</span>
          <button className="link" disabled={busy} onClick={() => back(undo.l, undo.c)}>Отменить</button>
          <button className="icon-btn" onClick={() => setDone(null)} aria-label="Закрыть"><Icon name="x" /></button>
        </div>
      )}
    </State>
  )
}
