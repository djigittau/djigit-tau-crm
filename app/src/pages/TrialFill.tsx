import { useState } from 'react'
import { sb, normPhone } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, PageHead, Empty, Field, act, fmtDateTime } from '../lib/ui'
import { danceId, loadBranches, loadDances, loadGroups, SOURCES, TRIAL_STATUS, fromLocalInput } from '../lib/refs'
import { DanceInput } from '../lib/DanceInput'
import { TrainerPick } from './TrainerPick'

const blank = { parent_name: '', phone: '', child_name: '', child_birth_date: '', branch_id: '', dance: '', group_id: '', trainer_id: '', manager_id: '', trial_at: '', source: 'Instagram', comment: '' }

// Имя ответственного, закрытое RLS (директор без филиалов не виден управляющему и админу), берём через staff_names (0052).
export async function withManagers<T extends { manager_id: string | null; manager: { full_name: string } | null }>(rows: T[]) {
  const ids = [...new Set(rows.filter((x) => x.manager_id && !x.manager).map((x) => x.manager_id!))]
  if (!ids.length) return rows
  const who = must(await sb.rpc('staff_names', { p_ids: ids })) as { id: string; full_name: string }[]
  return rows.map((x) => (x.manager ? x : { ...x, manager: who.find((p) => p.id === x.manager_id) ?? null }))
}

// Ответственный за пробник — сотрудник отдела продаж или директор (25.12). Продажник видит только своих пробников (база, 0025), поэтому у него поле закреплено на нём.
export function SalesPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const me = useMe()
  const { data } = useLoad(async () => {
    const sales = must(await sb.from('profiles').select('id, full_name').eq('role', 'sales').eq('status', 'active').order('full_name')) as { id: string; full_name: string }[]
    if (me.role === 'sales') return sales
    const all = must(await sb.rpc('task_assignees')) as { id: string; full_name: string; role: string }[] // себя функция не отдаёт
    const boss = [...(me.role === 'director' ? [me] : []), ...all.filter((p) => p.role === 'director')].filter((p) => p.full_name !== 'Директор') // «Директор» — служебный аккаунт
    return [...sales, ...boss.map((p) => ({ id: p.id, full_name: `${p.full_name} · директор` }))]
  }, [me.id, me.role])
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} disabled={me.role === 'sales'}>
      <option value="">— не выбран —</option>
      {data?.map((p) => (
        <option key={p.id} value={p.id}>
          {p.full_name}
        </option>
      ))}
    </select>
  )
}

// Форма записи на пробное. Родитель без дублей: база находит его по телефону (триггер trial_before).
export function TrialForm({ onSaved }: { onSaved: () => void }) {
  const me = useMe()
  const mineDefault = me.role === 'sales' ? me.id : '' // продажник по умолчанию ответственный сам
  const [f, setF] = useState({ ...blank, manager_id: mineDefault })
  const [busy, setBusy] = useState(false)
  const [same, setSame] = useState<{ child_name: string; status: string; created_at: string; manager: string | null }[]>([])
  const refs = useLoad(async () => {
    const [branches, dances, groups] = await Promise.all([loadBranches(), loadDances(), loadGroups()])
    if (branches.length === 1) setF((x) => ({ ...x, branch_id: branches[0].id }))
    return { branches, dances, groups }
  }, [])

  async function checkPhone(p: string) {
    if (normPhone(p).length < 11) return setSame([])
    // Дубли ищет база: видно и заявки коллег (кто ответственный), но открыть чужую заявку нельзя.
    const r = await sb.rpc('trial_phone_dupes', { p_phone: p })
    setSame((r.data as typeof same) ?? [])
    const par = await sb.from('parents').select('full_name').eq('phone_norm', normPhone(p)).maybeSingle()
    const name = par.data?.full_name
    if (name) setF((x) => (x.parent_name ? x : { ...x, parent_name: name }))
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const ok = await act(async () => {
      if (!f.child_name.trim()) throw new Error('Введите имя ребёнка')
      if (normPhone(f.phone).length < 11) throw new Error('Укажите телефон родителя полностью')
      if (!f.branch_id) throw new Error('Выберите филиал')
      must(
        await sb.from('trial_leads').insert({
          parent_name: f.parent_name.trim() || null,
          phone: f.phone.trim(),
          child_name: f.child_name.trim(),
          child_birth_date: f.child_birth_date || null,
          branch_id: f.branch_id,
          dance_type_id: await danceId(f.dance),
          group_id: f.group_id || null,
          trainer_id: f.trainer_id || null,
          manager_id: f.manager_id || null,
          trial_at: fromLocalInput(f.trial_at),
          status: f.trial_at ? 'booked' : 'new',
          source: f.source,
          comment: f.comment.trim() || null,
        }),
      )
    }, 'Заявка сохранена')
    setBusy(false)
    if (ok) {
      setF({ ...blank, manager_id: mineDefault, branch_id: refs.data?.branches.length === 1 ? refs.data.branches[0].id : '' })
      setSame([])
      onSaved()
    }
  }

  const d = refs.data
  // Тот же ребёнок с того же телефона — вторую заявку не даём (база тоже не даст, миграция 0049).
  const dupe = same.find((s) => s.child_name.trim().toLowerCase() === f.child_name.trim().toLowerCase())
  return (
    <form className="form-grid" onSubmit={save}>
      <Field label="Телефон родителя *">
        <input value={f.phone} inputMode="tel" placeholder="+7 700 000 00 00" onChange={(e) => setF({ ...f, phone: e.target.value })} onBlur={(e) => checkPhone(e.target.value)} />
      </Field>
      <Field label="Имя родителя">
        <input value={f.parent_name} onChange={(e) => setF({ ...f, parent_name: e.target.value })} />
      </Field>
      {dupe && (
        <div className="alert bad full">
          Заявка на «{dupe.child_name}» с этого номера уже есть — {TRIAL_STATUS[dupe.status]}
          {dupe.manager ? `, ответственный: ${dupe.manager}` : ''}. Откройте её в «Пробниках», вторую создавать не нужно.
        </div>
      )}
      {same.length > 0 && !dupe && (
        <div className="alert full">
          С этого номера уже есть заявки: {same.map((s) => `${s.child_name} — ${TRIAL_STATUS[s.status]}${s.manager ? ` (ответственный: ${s.manager})` : ''}`).join('; ')}. Новая заявка привяжется к тому же родителю.
        </div>
      )}
      <Field label="Имя ребёнка *">
        <input value={f.child_name} onChange={(e) => setF({ ...f, child_name: e.target.value })} />
      </Field>
      <Field label="Дата рождения ребёнка">
        <input type="date" value={f.child_birth_date} onChange={(e) => setF({ ...f, child_birth_date: e.target.value })} />
      </Field>
      <Field label="Филиал *">
        <select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value, group_id: '', trainer_id: '' })}>
          <option value="">—</option>
          {d?.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Направление">
        <DanceInput dances={d?.dances ?? []} value={f.dance} onChange={(v) => setF({ ...f, dance: v })} />
      </Field>
      <Field label="Группа">
        <select value={f.group_id} onChange={(e) => setF({ ...f, group_id: e.target.value })}>
          <option value="">—</option>
          {d?.groups.filter((g) => g.branch_id === f.branch_id).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Тренер" hint="Тренер увидит пробник у себя в разделе «Пробники»">
        <TrainerPick branch={f.branch_id} group={f.group_id} value={f.trainer_id} onChange={(v) => setF((x) => ({ ...x, trainer_id: v }))} />
      </Field>
      <Field label="Ответственный">
        <SalesPick value={f.manager_id} onChange={(v) => setF({ ...f, manager_id: v })} />
      </Field>
      <Field label="Дата и время пробного" hint="Если указать — статус «Записан на пробное»">
        <input type="datetime-local" value={f.trial_at} onChange={(e) => setF({ ...f, trial_at: e.target.value })} />
      </Field>
      <Field label="Источник">
        <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
          {SOURCES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </Field>
      <Field label="Комментарий" full>
        <textarea value={f.comment} onChange={(e) => setF({ ...f, comment: e.target.value })} />
      </Field>
      <div className="full">
        <button className="btn" disabled={busy || !!dupe}>
          {busy ? 'Сохранение…' : 'Сохранить заявку'}
        </button>
      </div>
    </form>
  )
}

// Страница отдела продаж: форма и последние свои заявки.
export default function TrialFill() {
  const me = useMe()
  const mine = useLoad(
    async () =>
      must(
        await sb.from('trial_leads').select('id, child_name, phone, status, trial_at, created_at').eq('manager_id', me.id).order('created_at', { ascending: false }).limit(15),
      ) as { id: string; child_name: string; phone: string | null; status: string; trial_at: string | null; created_at: string }[],
    [me.id],
  )
  return (
    <>
      <PageHead title="Заполнение пробников" sub="Новая заявка на пробное занятие" />
      <section className="card">
        <TrialForm onSaved={mine.reload} />
      </section>
      <section className="card flush">
        <div className="board-head">
          <b>Мои последние заявки</b>
        </div>
        <State loading={mine.loading} error={mine.error}>
          {mine.data?.length ? (
            <div className="table-wrap">
              <table>
                <tbody>
                  {mine.data.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <b>{t.child_name}</b>
                        <small className="muted block">{t.phone}</small>
                      </td>
                      <td>{t.trial_at ? fmtDateTime(t.trial_at) : <span className="muted">дата не назначена</span>}</td>
                      <td>
                        <span className="badge gold">{TRIAL_STATUS[t.status]}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="Вы ещё не добавляли заявки" icon="plus" />
          )}
        </State>
      </section>
    </>
  )
}
