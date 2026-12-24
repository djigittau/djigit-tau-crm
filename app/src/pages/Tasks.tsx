import { useState } from 'react'
import { sb, normPhone } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, PageHead, Empty, Icon, act, fmtDateTime, Modal, Field } from '../lib/ui'
import { fromLocalInput } from '../lib/refs'

type Task = {
  id: string
  title: string
  note: string | null
  due_at: string | null
  done_at: string | null
  source: string
  created_at: string
  assignee_id: string
  author_id: string
  lead: { child_name: string; phone: string | null } | null
}
type Person = { id: string; full_name: string; role: string }
const ROLE: Record<string, string> = { director: 'директор', manager: 'управляющий', admin: 'админ', sales: 'отдел продаж', trainer: 'тренер' }
const TABS = [['mine', 'Мне'], ['given', 'Я поставил'], ['done', 'Выполнено']] as const // тренер только получает задачи (0051)
export const digits = (p: string | null) => normPhone(p ?? '') // к виду 7XXXXXXXXXX: у большинства родителей номер записан с 8, WhatsApp такой не открывает
// номер клиента, вписанный в задачу без карточки пробника (в «Подробностях»: «Телефон: +7…»)
export const phoneIn = (s: string | null) => digits((s ?? '').match(/\+?\d[\d\s()-]{9,}\d/)?.[0] ?? '')
type Lead = { id: string; child_name: string; phone: string | null; branch_id: string | null }

// «Задачи» (0051): поручения сотрудникам — от директора (в том числе через ассистента), управляющего, админа, продаж.
export default function Tasks() {
  const me = useMe()
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('mine')
  const [adding, setAdding] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const tasks = must(
      await sb
        .from('tasks')
        .select('id, title, note, due_at, done_at, source, created_at, assignee_id, author_id, lead:trial_leads(child_name, phone)')
        .or(`assignee_id.eq.${me.id},author_id.eq.${me.id}`)
        .order('done_at', { ascending: false, nullsFirst: true })
        .order('due_at', { ascending: true, nullsFirst: false })
        .limit(300),
    ) as unknown as Task[]
    // имена через staff_names (0052): продажи не видят профиль директора, но «от кого» должно быть видно
    const ids = [...new Set(tasks.flatMap((t) => [t.author_id, t.assignee_id]))]
    const people = ids.length ? (must(await sb.rpc('staff_names', { p_ids: ids })) as Person[]) : []
    return { tasks, names: new Map(people.map((p) => [p.id, p.full_name])) }
  }, [me.id])
  const all = data?.tasks ?? []
  const name = (id: string) => data?.names.get(id) ?? '—'
  const lists = {
    mine: all.filter((t) => t.assignee_id === me.id && !t.done_at),
    given: all.filter((t) => t.author_id === me.id && t.assignee_id !== me.id && !t.done_at),
    done: all.filter((t) => t.done_at),
  }
  const shown = lists[tab]
  const now = Date.now()

  async function done(t: Task) {
    if (await act(async () => must(await sb.from('tasks').update({ done_at: new Date().toISOString() }).eq('id', t.id)), 'Задача выполнена')) reload()
  }

  return (
    <>
      <PageHead title="Задачи" sub={lists.mine.length ? `Мне поручено: ${lists.mine.length}` : 'Поручений нет'}>
        {me.role !== 'trainer' && (
          <button className="btn" onClick={() => setAdding(true)}>
            <Icon name="plus" /> Поручить
          </button>
        )}
      </PageHead>
      <div className="seg" style={{ marginBottom: 12 }}>
        {TABS.map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {label} {lists[k].length ? `· ${lists[k].length}` : ''}
          </button>
        ))}
      </div>
      <State loading={loading} error={error}>
        {shown.length === 0 && <Empty text={tab === 'mine' ? 'Вам ничего не поручено' : tab === 'given' ? 'Вы никому не поручали' : 'Выполненных задач нет'} icon="check" />}
        {shown.map((t) => {
          const late = !t.done_at && t.due_at && new Date(t.due_at).getTime() < now
          const d = digits(t.lead?.phone ?? null) || phoneIn(t.note)
          return (
            <section key={t.id} className={'card task-card' + (t.done_at ? ' done' : '')}>
              <small className="muted">
                {tab === 'given' ? `кому: ${name(t.assignee_id)}` : `от: ${name(t.author_id)}`}
                {t.source === 'assistant' && ' · через ассистента'}
              </small>
              <b className="task-title">{t.title}</b>
              {t.note && <div className="muted small">{t.note}</div>}
              <small className={late ? 'danger-text' : 'muted'}>
                {[t.lead?.child_name, t.due_at && (late ? 'просрочено: ' : 'срок: ') + fmtDateTime(t.due_at), t.done_at && 'выполнено ' + fmtDateTime(t.done_at)].filter(Boolean).join(' · ')}
              </small>
              {!t.done_at && (
                <div className="rem-actions">
                  {d.length >= 10 && (
                    <>
                      <a className="btn sm" href={`tel:+${d}`}>
                        Позвонить
                      </a>{' '}
                      <a className="btn ghost sm" href={`https://wa.me/${d}`} target="_blank" rel="noreferrer">
                        WhatsApp
                      </a>{' '}
                    </>
                  )}
                  <button className="btn ghost sm" onClick={() => done(t)}>
                    <Icon name="check" size={14} /> Готово
                  </button>
                </div>
              )}
            </section>
          )
        })}
      </State>
      {adding && <NewTask onClose={() => setAdding(false)} onDone={() => { setAdding(false); setTab('given'); reload() }} />}
    </>
  )
}

type Init = { title: string; client: string; student_id: string; branch_id: string }
export function NewTask({ init, onClose, onDone }: { init?: Init; onClose: () => void; onDone: () => void }) {
  const me = useMe()
  const people = useLoad(async () => must(await sb.rpc('task_assignees')) as Person[], []) // 0053: продажи — только продажам
  const [client, setClient] = useState(init?.client ?? '')
  const [lead, setLead] = useState<Lead | null>(null)
  const found = useLoad(async () => {
    const q = client.trim()
    if (lead || q.length < 3 || q === init?.client) return [] as Lead[]
    const dq = digits(q)
    const r = sb.from('trial_leads').select('id, child_name, phone, branch_id').order('created_at', { ascending: false }).limit(6)
    return must(await (dq.length >= 4 ? r.ilike('phone', `%${dq.slice(-7)}%`) : r.ilike('child_name', `%${q}%`))) as Lead[]
  }, [client, lead])
  const [f, setF] = useState({ assignee: '', title: init?.title ?? '', note: '', due: '' })
  async function save() {
    if (!f.assignee || !f.title.trim()) return act(async () => { throw new Error('Выберите, кому поручить, и напишите задачу') })
    const typed = !lead && digits(client).length >= 10 ? `Телефон: +${digits(client)}` : ''
    const note = [typed, f.note.trim()].filter(Boolean).join('\n') || null
    if (
      await act(
        async () =>
          must(await sb.from('tasks').insert({ assignee_id: f.assignee, author_id: me.id, title: f.title.trim(), note, due_at: fromLocalInput(f.due), trial_lead_id: lead?.id ?? null, branch_id: lead?.branch_id ?? init?.branch_id ?? null, student_id: init?.student_id ?? null })),
        'Задача поставлена',
      )
    )
      onDone()
  }
  return (
    <Modal
      title="Поручить задачу"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Отмена</button>
          <button className="btn" onClick={save}>Поручить</button>
        </>
      }
    >
      <Field label="Кому *">
        <select value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })}>
          <option value="">— выберите сотрудника —</option>
          {(people.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name} · {ROLE[p.role] ?? p.role}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Что сделать *">
        <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Перезвонить, записать на пробное…" />
      </Field>
      <Field label="Клиент или номер" hint="Имя ребёнка или телефон — найду пробник; можно просто вписать номер">
        {lead ? (
          <div className="row">
            <b>{lead.child_name}</b> <span className="muted">{lead.phone}</span>{' '}
            <button className="link" onClick={() => { setLead(null); setClient('') }}>убрать</button>
          </div>
        ) : (
          <>
            <input value={client} onChange={(e) => setClient(e.target.value)} placeholder="+7 700 000 00 00 или Дана" inputMode="text" />
            {(found.data ?? []).map((l) => (
              <button key={l.id} className="btn ghost sm" style={{ margin: '6px 6px 0 0' }} onClick={() => setLead(l)}>
                {l.child_name} · {l.phone}
              </button>
            ))}
          </>
        )}
      </Field>
      <Field label="Срок">
        <input type="datetime-local" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} />
      </Field>
      <Field label="Подробности">
        <textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </Field>
    </Modal>
  )
}
