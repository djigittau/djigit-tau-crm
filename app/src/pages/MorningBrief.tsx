import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, fetchAll, State, money, act } from '../lib/ui'
import { today } from '../lib/refs'
import { speak } from '../lib/voice'

const dayStart = (d: string) => new Date(`${d}T00:00:00+05:00`).toISOString()
const REMIND = 'Отметьте занятия'
type Les = { trainer_id: string | null; trainer: { full_name: string } | null; attendance: { count: number }[] }

// Утренняя сводка директору: вчерашний день и что горит. Читается вслух голосом телефона.
export default function MorningBrief() {
  const me = useMe()
  const t = today()
  const y = new Date(Date.parse(`${t}T00:00:00Z`) - 864e5).toISOString().slice(0, 10)
  const { data, error } = useLoad(async () => {
    const [a, b, now] = [dayStart(y), dayStart(t), new Date().toISOString()]
    const n = { count: 'exact', head: true } as const
    const [sales, pays, trials, lessons, late] = await Promise.all([
      sb.from('sales').select('id', n).eq('status', 'active').not('manager_id', 'is', null).gte('created_at', a).lt('created_at', b), // без менеджера — импорт из таблицы
      sb.from('payments').select('amount, kind').gte('paid_at', a).lt('paid_at', b).then(must),
      sb.from('trial_leads').select('status').gte('trial_at', a).lt('trial_at', b).then(must),
      fetchAll<Les>((x, z) => sb.from('lessons').select('id, trainer_id, trainer:profiles!lessons_trainer_id_fkey(full_name), attendance(count)').gte('starts_at', new Date(Date.now() - 30 * 864e5).toISOString()).lt('starts_at', now).neq('status', 'cancelled').order('id').range(x, z)),
      sb.from('tasks').select('id', n).is('done_at', null).lt('due_at', now),
    ])
    if (sales.error) throw sales.error
    if (late.error) throw late.error
    const by = new Map<string, { name: string; n: number }>()
    for (const l of lessons)
      if (l.trainer_id && !(l.attendance?.[0]?.count > 0)) by.set(l.trainer_id, { name: l.trainer?.full_name ?? '—', n: (by.get(l.trainer_id)?.n ?? 0) + 1 })
    const tr = trials as { status: string }[]
    return {
      sales: sales.count ?? 0,
      sum: (pays as { amount: number; kind: string }[]).reduce((s, p) => s + (p.kind === 'refund' ? -1 : 1) * Number(p.amount), 0),
      trials: tr.length,
      came: tr.filter((x) => ['attended', 'thinking', 'bought'].includes(x.status)).length,
      bought: tr.filter((x) => x.status === 'bought').length,
      unmarked: [...by].map(([id, v]) => ({ id, ...v })).sort((p, q) => q.n - p.n),
      late: late.count ?? 0,
    }
  }, [t])
  if (error) return <State loading={false} error={error}>{null}</State>
  if (!data) return null
  const d = data
  const missed = d.unmarked.reduce((s, x) => s + x.n, 0)
  const top = d.unmarked.slice(0, 2).map((x) => `${x.name.split(' ')[0]} ${x.n}`).join(' · ')
  const text = `Итоги вчера. Продаж: ${d.sales}. Пришло денег: ${Math.round(d.sum)} тенге. Пробных: ${d.trials}, пришли: ${d.came}, купили: ${d.bought}. ${missed ? `Занятий без отметок за месяц: ${missed}. Больше всего: ${top.replace(' · ', ', ')}.` : 'Все занятия отмечены.'} Просроченных поручений: ${d.late}.`

  async function remind() {
    if (!confirm(`Поставить задачу «${REMIND}» тренерам: ${d.unmarked.map((x) => x.name.split(' ')[0]).join(', ')}?`)) return
    await act(async () => {
      const open = must(await sb.from('tasks').select('assignee_id').eq('author_id', me.id).is('done_at', null).like('title', `${REMIND}%`)) as { assignee_id: string }[]
      const rows = d.unmarked.filter((x) => !open.some((o) => o.assignee_id === x.id))
      if (!rows.length) throw new Error('Всем уже поставлена такая задача, она ещё не выполнена')
      must(await sb.from('tasks').insert(rows.map((x) => ({ assignee_id: x.id, author_id: me.id, title: `${REMIND}: без отметок ${x.n} за 30 дней`, due_at: new Date(`${t}T23:59:00+05:00`).toISOString() }))))
    }, 'Задачи поставлены')
  }
  return (
    <section className="next-card brief">
      <small className="muted">Итоги вчера, {new Date(`${y}T12:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })}</small>
      <div className="sum-rows">
        <div><span>Продажи</span><b>{d.sales}</b></div>
        <div><span>Пришло денег</span><b>{money(d.sum)}</b></div>
        <div><span>Пробные: пришли / купили</span><b>{d.came} / {d.bought} из {d.trials}</b></div>
        {missed > 0 && <div className="danger-text"><span>Без отметок за 30 дней: {missed}</span><b>{top}</b></div>}
        {d.late > 0 && <div className="danger-text"><span>Просрочено поручений</span><b>{d.late}</b></div>}
      </div>
      <div className="rem-actions">
        <button className="btn" onClick={() => speak(text)}>Прочитать вслух</button>{' '}
        {missed > 0 && <button className="btn ghost" onClick={remind}>Напомнить тренерам</button>}
      </div>
    </section>
  )
}
