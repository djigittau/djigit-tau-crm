import { useState } from 'react'
import { sb, ROLE_LABEL, type Role } from '../lib/supabase'
import { useLoad, must, State, PageHead, Empty, fmtDateTime, years, act } from '../lib/ui'
import { TRIAL_STATUS, age } from '../lib/refs'

type T = { id: string; child_name: string; child_birth_date: string | null; parent_name: string | null; trial_at: string | null; status: string; group_name: string | null; branch_name: string | null; dance_name: string | null; manager_name: string | null; comment: string | null }

// Пробники тренера: закреплённые за ним или в его группах (RPC my_trials, без телефонов родителей). Только просмотр.
export default function MyTrials() {
  const { data, loading, error, reload } = useLoad(async () => must(await sb.rpc('my_trials')) as T[], [])
  const now = Date.now() - 2 * 3600_000 // занятие, начавшееся недавно, ещё в «Предстоящих»
  const upcoming = (data ?? []).filter((t) => t.trial_at && new Date(t.trial_at).getTime() >= now && t.status !== 'refused')
  const other = (data ?? []).filter((t) => !upcoming.includes(t))

  const card = (t: T) => {
    const a = age(t.child_birth_date)
    return (
      <div key={t.id} className="card trial-card">
        <div className="trial-when">{t.trial_at ? fmtDateTime(t.trial_at) : <span className="muted">дата не назначена</span>}</div>
        <h3>
          {t.child_name}
          {a != null && <span className="muted"> · {years(a)}</span>}
        </h3>
        <div className="muted small">{[t.branch_name, t.group_name, t.dance_name].filter(Boolean).join(' · ') || 'группа не указана'}</div>
        <div className="small">
          <span className="badge gold">{TRIAL_STATUS[t.status]}</span>
          {t.parent_name && <span className="muted"> · родитель: {t.parent_name}</span>}
          {t.manager_name && <span className="muted"> · записал(а): {t.manager_name}</span>}
        </div>
        {t.comment && <p className="small" style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap' }}>{t.comment}</p>}
        <Notes trial={t} onChange={reload} />
      </div>
    )
  }

  return (
    <>
      <PageHead title="Пробники" sub="Пробные уроки, закреплённые за вами или в ваших группах" />
      <State loading={loading && !data} error={error}>
        <h3 className="section-title">Предстоящие · {upcoming.length}</h3>
        {upcoming.length ? <div className="trial-grid">{upcoming.map(card)}</div> : <Empty text="Предстоящих пробных уроков нет" icon="calendar" />}
        {other.length > 0 && (
          <>
            <h3 className="section-title">Прошедшие и без даты · {other.length}</h3>
            <div className="trial-grid">{other.map(card)}</div>
          </>
        )}
      </State>
    </>
  )
}

type Note = { created_at: string; kind: string; text: string | null; from_status: string | null; to_status: string | null; author: string | null; role: Role | null }

// Отметка тренера и комментарии: отдел продаж, тренер и администратор видят одну историю (RPC trial_comments).
function Notes({ trial, onChange }: { trial: T; onChange: () => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const notes = useLoad(async () => (open ? (must(await sb.rpc('trial_comments', { p_trial: trial.id })) as Note[]) : []), [open, trial.status])
  async function send(came: boolean | null) {
    if (await act(async () => must(await sb.rpc('trial_trainer_note', { p_trial: trial.id, p_text: text, p_came: came })), came === true ? 'Отмечено: пришёл' : came === false ? 'Отмечено: не пришёл' : 'Комментарий добавлен')) {
      setText('')
      setOpen(true)
      notes.reload()
      onChange()
    }
  }
  const done = trial.status === 'attended' || trial.status === 'bought' || trial.status === 'refused'
  return (
    <div style={{ marginTop: 10 }}>
      {!done && (
        <div className="row nowrap" style={{ justifyContent: 'flex-start', marginBottom: 8 }}>
          <button className="btn sm" onClick={() => send(true)}>
            Пришёл, тренируется
          </button>
          <button className="btn ghost sm" onClick={() => send(false)}>
            Не пришёл
          </button>
        </div>
      )}
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Комментарий: как прошло пробное, в какую группу" rows={2} aria-label="Комментарий" />
      <div className="row nowrap" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <button className="btn ghost sm" onClick={() => setOpen(!open)}>
          {open ? 'Скрыть историю' : 'История и комментарии'}
        </button>
        <button className="btn ghost sm" onClick={() => send(null)} disabled={!text.trim()}>
          Отправить
        </button>
      </div>
      {open &&
        (notes.data?.length ? (
          <ul className="notes">
            {notes.data.map((n, i) => (
              <li key={i}>
                <small className="muted">
                  {fmtDateTime(n.created_at)} · {n.author ?? 'система'}
                  {n.role && ` · ${ROLE_LABEL[n.role]}`}
                </small>
                <div>{n.kind === 'status' ? (n.from_status ? `${TRIAL_STATUS[n.from_status]} → ${TRIAL_STATUS[n.to_status ?? '']}` : n.text ?? 'Заявка создана') : n.text}</div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">{notes.loading ? 'Загрузка…' : 'Пока пусто'}</p>
        ))}
    </div>
  )
}
