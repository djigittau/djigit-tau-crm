import { sb } from '../lib/supabase'
import { useLoad, must } from '../lib/ui'
import { today } from '../lib/refs'

type Racer = { kind: 'sales' | 'trainer'; id: string; full_name: string; n: number; total: number }
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
export const monday = () => addDays(today(), -((new Date(`${today()}T00:00:00Z`).getUTCDay() + 6) % 7))
export const lastMonday = () => addDays(monday(), -7)

// Продажи — по числу продаж; тренеры — по доле занятий, отмеченных в тот же день (при равенстве — у кого занятий больше).
const score = (r: Racer) => (r.kind === 'sales' ? r.n : r.total ? r.n / r.total : 0)
export const loadRace = async (from: string) => (must(await sb.rpc('week_race', { p_from: from })) as Racer[]).sort((a, b) => score(b) - score(a) || b.total - a.total)
export const leader = (rows: Racer[], kind: Racer['kind']) => rows.filter((r) => r.kind === kind && r.n > 0)[0]?.id

// «Гонка недели» (0054): без денег, каждый видит свой отдел, директор — оба.
export default function WeekRace() {
  const from = monday()
  const { data } = useLoad(() => loadRace(from), [from])
  if (!data?.length) return null
  const dm = (d: string) => d.slice(8, 10) + '.' + d.slice(5, 7)
  return (
    <section className="card race">
      <h3>Гонка недели</h3>
      <small className="muted">{dm(from)}–{dm(addDays(from, 6))}</small>
      {(['sales', 'trainer'] as const).map((kind) => {
        const rows = data.filter((r) => r.kind === kind)
        if (!rows.length) return null
        const top = Math.max(1, ...rows.map((r) => r.n))
        const first = leader(data, kind)
        return (
          <div key={kind}>
            <b className="race-h">{kind === 'sales' ? 'Продажи за неделю' : 'Тренеры: занятия, отмеченные в тот же день'}</b>
            {rows.map((r) => (
              <div key={r.id} className="race-row">
                <span>
                  {r.id === first && <i className="gz-lead" role="img" aria-label="Лидер" />}
                  {r.full_name.split(' ').slice(0, 2).join(' ')}
                </span>
                <div className="race-bar">
                  <i style={{ width: `${(kind === 'sales' ? r.n / top : score(r)) * 100}%` }} />
                </div>
                <b>{kind === 'sales' ? r.n : `${r.n} из ${r.total}`}</b>
              </div>
            ))}
          </div>
        )
      })}
    </section>
  )
}
