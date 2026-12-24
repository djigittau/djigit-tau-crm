import { sb } from '../lib/supabase'
import type { Role } from '../lib/supabase'
import { useLoad, must, State } from '../lib/ui'

// Итог смены: что сотрудник сделал в CRM за время смены. Без сумм денег.
export default function ShiftSummary({ id, role, from, to }: { id: string; role: Role; from: string; to: string }) {
  const { data, loading, error } = useLoad(async () => {
    const count = async (q: PromiseLike<{ count: number | null; error: unknown }>) => {
      const r = await q
      if (r.error) throw r.error
      return r.count ?? 0
    }
    const n = { count: 'exact', head: true } as const
    const tasks = await count(sb.from('tasks').select('id', n).eq('assignee_id', id).gte('done_at', from).lte('done_at', to))
    const lessons = async () => new Set((must(await sb.from('attendance').select('lesson_id').eq('marked_by', id).gte('marked_at', from).lte('marked_at', to)) as { lesson_id: string }[]).map((x) => x.lesson_id)).size
    if (role === 'trainer') {
      const own = must(await sb.from('lessons').select('id, attendance(count)').eq('trainer_id', id).neq('status', 'cancelled').gte('starts_at', from).lte('starts_at', to)) as unknown as { attendance: { count: number }[] }[]
      return [['Отметил занятий', await lessons()], ['Выполнил поручений', tasks], ['Занятий за смену без отметок', own.filter((l) => !(l.attendance?.[0]?.count > 0)).length, true]] as Line[]
    }
    const ev = must(await sb.from('trial_events').select('trial_lead_id, to_status').eq('author_id', id).gte('created_at', from).lte('created_at', to)) as { trial_lead_id: string; to_status: string | null }[]
    const rows: Line[] = [
      ['Обработал пробников', new Set(ev.map((e) => e.trial_lead_id)).size],
      ['Записал на пробное', new Set(ev.filter((e) => e.to_status === 'booked').map((e) => e.trial_lead_id)).size],
      ['Продал абонементов', await count(sb.from('sales').select('id', n).eq('manager_id', id).eq('status', 'active').gte('created_at', from).lte('created_at', to))],
    ]
    if (role !== 'sales') {
      rows.push(['Внёс оплат', await count(sb.from('payments').select('id', n).eq('received_by', id).gte('created_at', from).lte('created_at', to))])
      rows.push(['Отметил занятий', await lessons()])
    }
    rows.push(['Выполнил поручений', tasks])
    return rows
  }, [id, from, to])
  return (
    <State loading={loading} error={error}>
      <div className="sum-rows">
        {data?.map(([t, v, bad]) => (
          <div key={t}>
            <span>{t}</span>
            <b className={bad && v ? 'danger-text' : ''}>{v}</b>
          </div>
        ))}
      </div>
    </State>
  )
}
type Line = [string, number, boolean?]
