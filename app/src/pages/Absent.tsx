import { useState } from 'react'
import { Link } from 'react-router-dom'
import { sb } from '../lib/supabase'
import { useLoad, must, State, PageHead, Empty, fmtDate } from '../lib/ui'
import { today } from '../lib/refs'
import { NewTask, digits } from './Tasks'

export type AbsentRow = { id: string; full_name: string; parent_name: string | null; phone: string | null; branch_id: string; branch: string; groups: string; valid_to: string; last_seen: string | null; unmarked: number }
export const loadAbsent = async () => must(await sb.rpc('absent_students')) as AbsentRow[]

// «Давно не ходят» (0054): абонемент действует, а «был» не стоит 14 дней и больше.
// Ученики без единой отметки — отдельно: скорее всего занятия не отмечают, писать родителям рано.
export default function Absent() {
  const { data, loading, error } = useLoad(loadAbsent, [])
  const [branch, setBranch] = useState('')
  const [task, setTask] = useState<AbsentRow | null>(null)
  const rows = (data ?? []).filter((r) => !branch || r.branch_id === branch)
  const branches = [...new Map((data ?? []).map((r) => [r.branch_id, r.branch]))].sort((a, b) => a[1].localeCompare(b[1]))
  const days = (d: string) => Math.round((Date.parse(today()) - Date.parse(d)) / 864e5)
  const list = (title: string, hint: string, items: AbsentRow[]) =>
    items.length > 0 && (
      <section className="card flush">
        <div className="board-head">
          <b>
            {title} <span className="badge">{items.length}</span>
          </b>
          <small className="muted">{hint}</small>
        </div>
        {items.map((r) => {
          const d = digits(r.phone)
          const text = `Здравствуйте${r.parent_name ? ', ' + r.parent_name.trim() : ''}! Это «Джигит Тау». ${r.full_name}: не видим на занятиях уже ${r.last_seen ? days(r.last_seen) : ''} дн. Всё ли хорошо? Ждём в группе!`
          return (
            <div key={r.id} className="rem-row">
              <div>
                <Link to={`/students?open=${r.id}`}>
                  <b>{r.full_name}</b>
                </Link>
                <small className="muted block">{[r.branch, r.groups].join(' · ')}</small>
                <small className="block">
                  {r.last_seen ? `Последний раз ${fmtDate(r.last_seen)}, ${days(r.last_seen)} дн. назад` : 'Ни одной отметки «был»'} · абонемент до {fmtDate(r.valid_to)}
                </small>
                {r.unmarked > 0 && <small className="block danger-text">Может, и ходит: занятий группы без отметок за 14 дней — {r.unmarked}</small>}
              </div>
              <div className="rem-actions">
                {d.length >= 10 && (
                  <>
                    {r.last_seen && (
                      <a className="btn sm" href={`https://wa.me/${d}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">
                        WhatsApp
                      </a>
                    )}{' '}
                    <a className="btn ghost sm" href={`tel:+${d}`}>
                      Позвонить
                    </a>{' '}
                  </>
                )}
                <button className="btn ghost sm" onClick={() => setTask(r)}>
                  Поручить
                </button>
              </div>
            </div>
          )
        })}
      </section>
    )
  return (
    <>
      <PageHead title="Давно не ходят" sub="Абонемент действует, но 14 дней и больше нет отметки «был»" />
      {branches.length > 1 && (
        <div className="toolbar">
          <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Филиал">
            <option value="">Все филиалы</option>
            {branches.map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </div>
      )}
      <State loading={loading} error={error}>
        {!rows.length && <Empty text="Таких учеников нет" icon="check" />}
        {list('Перестали ходить', 'Напишите родителю, пока абонемент не кончился', rows.filter((r) => r.last_seen))}
        {list('Нет ни одной отметки', 'Сначала спросите тренера: возможно, ребёнок ходит, но его не отмечают', rows.filter((r) => !r.last_seen))}
      </State>
      {task && <NewTask init={{ title: `Узнать, почему не ходит ${task.full_name}`, client: task.phone ?? '', student_id: task.id, branch_id: task.branch_id }} onClose={() => setTask(null)} onDone={() => setTask(null)} />}
    </>
  )
}
