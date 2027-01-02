import { sb } from './lib/supabase'
import { money, must, fetchAll, fmtDate } from './lib/ui'
import { loadBranches, monthBounds, monthName, rangeBounds, thisMonth, thisPeriod, today, METHODS, STUDENT_STATUS, type Period } from './lib/refs'
import { loadFinance, finRow } from './pages/Finance'

// Отчёты помощника. Функция helper-ai (Gemini) говорит только, какой отчёт нужен и за какой период;
// цифры берутся здесь из базы под правами сотрудника (RLS), текст ответа собирает сама CRM.
export type Answer = { text: string; link?: [string, string] }
export type Ask = { topic: string; from: string | null; to: string | null; branch: string | null; by: 'branch' | 'person' | 'size' | null; item: string | null; size: string | null; names: string[][]; follow: boolean; advice: string | null; sent: string }
type Me = { id: string; role: string }
type Ctx = { p: Period; when: string; bid: string | null; bname: (id: string | null) => string; me: Me; boss: boolean }

export type Prev = Pick<Ask, 'topic' | 'from' | 'to'> & Partial<Ask>
/** prev — прошлый разобранный вопрос: «а в ноябре?» продолжает его. Имена из него в Google не уходят, их добавляем здесь. */
export type Turn = { who: 'u' | 'b'; text: string }
/** chat — переписка о советах. Ответы с цифрами CRM в неё не кладём: она уходит в Google. */
export async function askAi(q: string, prev: Prev | null, chat: Turn[]): Promise<Ask> {
  // Продолжение — только короткий вопрос или с «а», «и», «теперь». Полный вопрос старый филиал и месяц не наследует.
  if (prev?.topic !== 'advice' && !/^(а|и|ну|но|теперь|ещ[её]|только)\s/i.test(q) && q.split(/\s+/).length > 2) prev = null
  if (prev && /всего|всем|всей|все филиал|в целом/i.test(q)) prev = { ...prev, branch: null }
  const { names: who = [], sent: _sent, advice: _advice, follow: _follow, ...known } = prev ?? {}
  const { data, error } = await sb.functions.invoke('helper-ai', { body: { q, prev: prev && known, chat } })
  if (!error) {
    const a = data as Ask
    if (a.advice) return { ...a, advice: a.advice.replace(/\[(ИМЯ|ТЕЛЕФОН)\]/g, (_, w: string) => `(${w.toLowerCase()})`) }
    const same = a.follow && prev ? prev : null
    return {
      ...a,
      // Модель иногда сама придумывает период. Если в вопросе о времени ни слова, её даты не берём.
      ...(TIME.test(a.sent) ? {} : { from: same?.from ?? null, to: same?.to ?? null }),
      names: same && !a.names.length && (a.topic === prev!.topic) ? who : a.names,
    }
  }
  return refuse(error)
}
/** Запись вопроса → текст. Пустая строка — речи не разобрать. */
export async function hearVoice(audio: string): Promise<string> {
  const { data, error } = await sb.functions.invoke('helper-voice', { body: { audio } })
  return error ? refuse(error) : data.text
}
async function refuse(error: unknown): Promise<never> {
  const msg = await (error as { context?: Response }).context?.json?.().then((r: { error?: string }) => r.error, () => null)
  throw new Error(msg ?? 'Нет связи с помощником')
}

export const plural = (n: number, a: string, b: string, c: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c}`
export const first = (s: string) => s.split(' ').slice(0, 2).join(' ')
export async function names(ids: string[]) {
  const u = [...new Set(ids.filter(Boolean))]
  const r = u.length ? (must(await sb.rpc('staff_names', { p_ids: u })) as { id: string; full_name: string }[]) : []
  return new Map(r.map((p) => [p.id, p.full_name]))
}
const low = (s: string) => s.toLowerCase().replace(/ё/g, 'е')
// Все имена из вопроса должны найтись в ФИО (падеж уже снят на сервере).
const isHim = (full: string, asked: string[][]) => asked.length > 0 && asked.every((v) => v.some((w) => low(full).split(/[\s-]+/).includes(w)))
const count = (keys: string[], qty: number[] = []) => {
  const c = new Map<string, number>()
  keys.forEach((k, i) => c.set(k, (c.get(k) ?? 0) + (qty[i] ?? 1)))
  return [...c].sort((a, b) => b[1] - a[1])
}
const list = (c: [string, number][], f = (n: number) => String(n), max = 15) => c.slice(0, max).map(([k, n]) => `${k} — ${f(n)}`).join(', ') + (c.length > max ? ` и ещё ${c.length - max}` : '')
const some = (l: string[], max = 10) => l.slice(0, max).join(', ') + (l.length > max ? ` и ещё ${l.length - max}` : '')
const total = <T,>(l: T[], f: (x: T) => number) => l.reduce((t, x) => t + f(x), 0)

function label({ from, to }: Period) {
  if (from === to) return from === today() ? 'Сегодня' : fmtDate(from)
  const m = from.slice(0, 7)
  const full = from.endsWith('-01') && to.startsWith(m) && (rangeBounds({ from, to }).d1 === monthBounds(m).d1 || (m === thisMonth() && to === today()))
  return full ? monthName(m)[0].toUpperCase() + monthName(m).slice(1) : `С ${fmtDate(from)} по ${fmtDate(to)}`
}
// Абонементы до декабря 2026 перенесены из таблицы без менеджеров: их месяц — дата начала, а не дата записи в CRM.
const CRM_START = '2026-12-01'

const RUN: Record<string, { roles: string[]; run: (a: Ask, c: Ctx) => Promise<Answer> }> = {
  money: {
    roles: ['director'],
    run: async (a, c) => {
      const d = await loadFinance(c.p)
      const link: [string, string] = ['/finance', 'Открыть финансы']
      if (a.by === 'branch' && !c.bid) {
        const rows = d.branches.map((b) => ({ n: b.name, r: finRow(d, b.id) })).filter((x) => x.r.income || x.r.profit).sort((x, y) => y.r.income - x.r.income)
        return { text: rows.length ? `${c.when}, выручка и прибыль по филиалам:\n${rows.map((x) => `${x.n}: ${money(x.r.income - x.r.refunds)}, прибыль ${money(x.r.profit)}`).join('\n')}` : `${c.when}: операций нет.`, link }
      }
      const r = finRow(d, c.bid ?? undefined)
      return { text: `${c.when}: выручка ${money(r.income - r.refunds)}${r.refunds ? ` (возвраты ${money(r.refunds)} вычтены)` : ''}. Расходы ${money(r.expenses + r.salaries + r.insurance)}, из них зарплаты за месяц ${money(r.salaries)}. Прибыль ${money(r.profit)}.`, link }
    },
  },
  expenses: {
    roles: ['director'],
    run: async (a, c) => {
      const d = await loadFinance(c.p)
      const all = (b?: string) => { const r = finRow(d, b); return r.expenses + r.salaries + r.insurance }
      if (a.by === 'branch' && !c.bid) return { text: `${c.when}, расходы ${money(all())}: ${list(d.branches.map((b) => [b.name, all(b.id)] as [string, number]).filter((x) => x[1]).sort((x, y) => y[1] - x[1]), money)}.`, link: ['/finance', 'Открыть финансы'] }
      const own = d.exps.filter((e) => !c.bid || e.branch_id === c.bid)
      const r = finRow(d, c.bid ?? undefined)
      const cats = count([...own.map((e) => e.cat?.name ?? 'Прочее'), 'Зарплаты за месяц', 'Медстраховка'], [...own.map((e) => Number(e.amount)), r.salaries, r.insurance]).filter((x) => x[1])
      return { text: cats.length ? `${c.when}, расходы ${money(all(c.bid ?? undefined))}: ${list(cats, money)}.` : `${c.when}: расходов нет.`, link: ['/finance', 'Открыть финансы'] }
    },
  },
  payments: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const { t0, t1 } = rangeBounds(c.p)
      if (!c.boss) { // управляющий и админ видят число своих оплат, без сумм
        const { count: n, error } = await sb.from('payments').select('id', { count: 'exact', head: true }).eq('received_by', c.me.id).gte('created_at', t0).lt('created_at', t1)
        if (error) throw error
        return { text: n ? `${c.when}: вы внесли ${plural(n, 'оплату', 'оплаты', 'оплат')}.` : `${c.when}: вы оплат не вносили.` }
      }
      const rows = (await fetchAll((x, y) => sb.from('payments').select('amount, kind, method, branch_id').gte('paid_at', t0).lt('paid_at', t1).order('id').range(x, y))) as { amount: number; kind: string; method: string; branch_id: string }[]
      const own = rows.filter((r) => !c.bid || r.branch_id === c.bid)
      const val = (r: (typeof own)[number]) => (r.kind === 'refund' ? -1 : 1) * Number(r.amount)
      if (!own.length) return { text: `${c.when}: оплат нет.`, link: ['/payments', 'Открыть оплаты'] }
      const cut = a.by === 'branch' ? count(own.map((r) => c.bname(r.branch_id)), own.map(val)) : count(own.map((r) => METHODS[r.method] ?? r.method), own.map(val))
      return { text: `${c.when}: ${plural(own.filter((r) => r.kind !== 'refund').length, 'оплата', 'оплаты', 'оплат')} на ${money(total(own, val))} без мерча. ${list(cut, money)}.`, link: ['/payments', 'Открыть оплаты'] }
    },
  },
  sales: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const { d0, d1, t0, t1 } = rangeBounds(c.p)
      const old = c.p.from < CRM_START
      const rows = ((await fetchAll((x, y) => {
        const q = sb.from('sales').select('manager_id, branch_id').eq('status', 'active')
        return (old ? q.gte('valid_from', d0).lt('valid_from', d1) : q.not('manager_id', 'is', null).gte('created_at', t0).lt('created_at', t1)).order('id').range(x, y)
      })) as { manager_id: string | null; branch_id: string }[]).filter((r) => !c.bid || r.branch_id === c.bid)
      const nm = await names(rows.map((r) => r.manager_id ?? ''))
      const n = (k: number) => plural(k, 'абонемент', 'абонемента', 'абонементов')
      if (old && a.names.length) return { text: `${c.when}: по менеджерам продажи ведутся с 1 декабря 2026 года, раньше их в базе нет.` }
      if (a.names.length) {
        const him = rows.filter((r) => isHim(nm.get(r.manager_id ?? '') ?? '', a.names))
        return { text: him.length ? `${c.when}: ${list(count(him.map((r) => first(nm.get(r.manager_id!)!))), n)}.` : `${c.when}: продаж у этого сотрудника не нашёл.` }
      }
      if (!rows.length) return { text: `${c.when}: продаж нет.` }
      const byBranch = list(count(rows.map((r) => c.bname(r.branch_id))))
      if (old) return { text: `${c.when}: ${n(rows.length)} по дате начала. По филиалам: ${byBranch}. Менеджеры до декабря 2026 не записаны.` }
      return { text: `${c.when}: продано ${n(rows.length)}. ${a.by === 'branch' ? byBranch : list(count(rows.map((r) => first(nm.get(r.manager_id!) ?? 'без имени'))))}.` }
    },
  },
  trials: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const { t0, t1 } = rangeBounds(c.p)
      const rows = ((await fetchAll((x, y) => sb.from('trial_leads').select('status, branch_id').gte('trial_at', t0).lt('trial_at', t1).order('id').range(x, y))) as { status: string; branch_id: string | null }[]).filter((r) => !c.bid || r.branch_id === c.bid)
      const link: [string, string] = ['/trials', 'Пробники']
      if (!rows.length) return { text: `${c.when}: пробных нет.`, link }
      const n = (...s: string[]) => rows.filter((r) => s.includes(r.status)).length
      // «Отказался» не говорит, приходил ли человек, поэтому считается отдельно.
      const rest = n('new', 'contacted', 'booked')
      return { text: `${c.when}: ${plural(rows.length, 'пробное', 'пробных', 'пробных')}. Пришли ${n('attended', 'thinking', 'bought')}, из них купили ${n('bought')}. Не пришли ${n('no_show')}, отказались ${n('refused')}, ещё не отмечено ${rest}.${a.by === 'branch' ? ` По филиалам: ${list(count(rows.map((r) => c.bname(r.branch_id))))}.` : ''}`, link }
    },
  },
  leads: {
    roles: ['director', 'manager', 'admin'],
    run: async (_a, c) => {
      const { t0, t1 } = rangeBounds(c.p)
      const rows = ((await fetchAll((x, y) => sb.from('trial_leads').select('source, branch_id').gte('created_at', t0).lt('created_at', t1).order('id').range(x, y))) as { source: string | null; branch_id: string | null }[]).filter((r) => !c.bid || r.branch_id === c.bid)
      return { text: rows.length ? `${c.when}: ${plural(rows.length, 'заявка', 'заявки', 'заявок')} на пробное. Откуда: ${list(count(rows.map((r) => r.source || 'не указано')))}.` : `${c.when}: новых заявок нет.`, link: ['/trials', 'Пробники'] }
    },
  },
  attendance: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const { t0, t1 } = rangeBounds(c.p)
      const rows = ((await fetchAll((x, y) => sb.from('attendance').select('status, lesson_id, lessons!inner(branch_id, starts_at)').gte('lessons.starts_at', t0).lt('lessons.starts_at', t1).order('id').range(x, y))) as unknown as { status: string; lesson_id: string; lessons: { branch_id: string } }[]).filter((r) => !c.bid || r.lessons.branch_id === c.bid)
      const link: [string, string] = ['/attendance', 'Открыть посещаемость']
      if (!rows.length) return { text: `${c.when}: отметок нет.`, link }
      const came = rows.filter((r) => r.status === 'present' || r.status === 'makeup')
      return { text: `${c.when}: отмечено ${plural(new Set(rows.map((r) => r.lesson_id)).size, 'занятие', 'занятия', 'занятий')}. Был — ${came.length}, не был — ${rows.length - came.length}, посещаемость ${Math.round((came.length / rows.length) * 100)}%.${a.by === 'branch' ? ` Был по филиалам: ${list(count(came.map((r) => c.bname(r.lessons.branch_id))))}.` : ''} Занятия без отметок сюда не входят.`, link }
    },
  },
  renewals: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const all = must(await sb.rpc('renewals')) as { full_name: string; branch: string; valid_to: string | null; lessons_left: number | null }[]
      const rows = all.filter((r) => !c.bid || r.branch === c.bname(c.bid))
      if (a.by === 'branch' && rows.length) return { text: `На сегодня продлить нужно ${plural(rows.length, 'ученику', 'ученикам', 'ученикам')}. По филиалам: ${list(count(rows.map((r) => r.branch)))}.`, link: ['/reminders', 'Открыть напоминания'] }
      const over = rows.filter((r) => r.valid_to && r.valid_to < today())
      const soon = rows.filter((r) => !over.includes(r))
      const who = (l: typeof rows) => some(l.map((r) => `${first(r.full_name)}${r.valid_to ? ` (${fmtDate(r.valid_to).slice(0, 5)})` : ''}`))
      return { text: rows.length ? `На сегодня продлить нужно ${plural(rows.length, 'ученику', 'ученикам', 'ученикам')}.${over.length ? ` Уже закончился за последние 14 дней у ${over.length}: ${who(over)}.` : ''}${soon.length ? ` Закончится за 7 дней или осталось до 2 занятий у ${soon.length}: ${who(soon)}.` : ''}` : 'На сегодня продлевать некому.', link: ['/reminders', 'Открыть напоминания'] }
    },
  },
  // То же правило, что на странице «Оплаты»: оплатил месяц = есть абонемент с началом в этом месяце.
  unpaid: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const m = c.p.to.slice(0, 7)
      const { d0, d1 } = monthBounds(m)
      const [st, sales] = await Promise.all([
        fetchAll((x, y) => sb.from('students').select('id, full_name, branch_id').eq('status', 'active').order('id').range(x, y)) as Promise<{ id: string; full_name: string; branch_id: string }[]>,
        fetchAll((x, y) => sb.from('sales').select('student_id, amount_due, payments(amount, kind)').eq('status', 'active').gte('valid_from', d0).lt('valid_from', d1).order('id').range(x, y)) as Promise<{ student_id: string; amount_due: number; payments: { amount: number; kind: string }[] }[]>,
      ])
      const owe = new Map<string, number>()
      for (const s of sales) owe.set(s.student_id, (owe.get(s.student_id) ?? 0) + Number(s.amount_due) - total(s.payments, (p) => (p.kind === 'refund' ? -1 : 1) * Number(p.amount)))
      const own = st.filter((s) => !c.bid || s.branch_id === c.bid)
      const none = own.filter((s) => !owe.has(s.id))
      const debt = own.filter((s) => (owe.get(s.id) ?? 0) > 0)
      const name = monthName(m)[0].toUpperCase() + monthName(m).slice(1)
      return {
        text: `${name}${c.bid ? `, ${c.bname(c.bid)}` : ''}: не оплатили ${none.length} из ${own.length} занимающихся. ${a.by === 'branch' ? `По филиалам: ${list(count(none.map((s) => c.bname(s.branch_id))))}.` : none.length ? `${some(none.map((s) => first(s.full_name)))}.` : ''} ${debt.length ? `Оплатили не полностью: ${some(debt.map((s) => first(s.full_name) + (c.boss ? ` (${money(owe.get(s.id))})` : '')))}.` : 'Оплаченных не полностью нет.'}`,
        link: ['/payments', 'Открыть оплаты'],
      }
    },
  },
  students: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const rows = ((await fetchAll((x, y) => sb.from('students').select('status, branch_id, start_date').order('id').range(x, y))) as { status: string; branch_id: string; start_date: string | null }[]).filter((r) => !c.bid || r.branch_id === c.bid)
      const act = rows.filter((r) => r.status === 'active')
      const fresh = a.from ? rows.filter((r) => r.start_date && r.start_date >= c.p.from && r.start_date <= c.p.to).length : 0
      return { text: `Сейчас${c.bid ? `, ${c.bname(c.bid)}` : ''}: занимаются ${act.length}, заморозка ${rows.filter((r) => r.status === 'frozen').length}, ушли ${rows.filter((r) => r.status === 'left').length}.${a.from ? ` ${c.when}: начали заниматься ${fresh}.` : ''}${a.by === 'branch' ? ` Занимаются по филиалам: ${list(count(act.map((r) => c.bname(r.branch_id))))}.` : ''}`, link: ['/students', 'Открыть учеников'] }
    },
  },
  student: {
    roles: ['director', 'manager', 'admin'],
    run: async (a, c) => {
      const link: [string, string] = ['/students', 'Открыть учеников']
      if (!a.names.length) return { text: 'Не нашёл такого имени в базе. Напишите имя и фамилию так, как в карточке ученика.', link }
      const all = (await fetchAll((x, y) => sb.from('students').select('id, full_name, status, branch_id').order('id').range(x, y))) as { id: string; full_name: string; status: string; branch_id: string }[]
      const hit = all.filter((s) => isHim(s.full_name, a.names) && (!c.bid || s.branch_id === c.bid))
      if (!hit.length) return { text: 'Такого ученика среди доступных вам не нашёл.', link }
      if (hit.length > 1) return { text: `Нашёл ${plural(hit.length, 'ученика', 'учеников', 'учеников')}: ${some(hit.map((s) => `${s.full_name} (${c.bname(s.branch_id)})`))}. Напишите имя и фамилию одного.`, link }
      const s = hit[0]
      const [sale, last] = await Promise.all([
        sb.from('sales').select('title, valid_from, valid_to, amount_due, payments(amount, kind, paid_at)').eq('student_id', s.id).eq('status', 'active').order('valid_from', { ascending: false }).limit(1).then(must) as unknown as Promise<{ title: string; valid_from: string; valid_to: string | null; amount_due: number; payments: { amount: number; kind: string; paid_at: string }[] }[]>,
        sb.from('attendance').select('lessons!inner(starts_at)').eq('student_id', s.id).in('status', ['present', 'makeup']).then(must) as unknown as Promise<{ lessons: { starts_at: string } }[]>,
      ])
      const x = sale[0]
      const paid = x ? total(x.payments, (p) => (p.kind === 'refund' ? -1 : 1) * Number(p.amount)) : 0
      const seen = last.map((l) => l.lessons.starts_at).sort().pop()
      return { text: `${s.full_name}, ${c.bname(s.branch_id)}, ${(STUDENT_STATUS[s.status] ?? s.status).toLowerCase()}. ${x ? `Последний абонемент: ${x.title}, с ${fmtDate(x.valid_from)}${x.valid_to ? ` по ${fmtDate(x.valid_to)}` : ''}, оплачено ${money(paid)} из ${money(x.amount_due)}.` : 'Абонементов нет.'} ${seen ? `Последний раз был ${fmtDate(seen)}, всего отметок «был» ${last.length}.` : 'Отметок посещения нет.'}`, link }
    },
  },
  merch: {
    roles: ['director', 'manager'],
    run: async (a, c) => {
      const { t0, t1 } = rangeBounds(c.p)
      const rows = ((await fetchAll((x, y) => sb.from('merch_sales').select('item_name, size, qty, amount, branch_id, cost:merch_sale_costs(cost)').eq('status', 'active').gte('sold_at', t0).lt('sold_at', t1).order('id').range(x, y))) as unknown as { item_name: string; size: string; qty: number; amount: number; branch_id: string; cost: { cost: number } | null }[])
        .filter((r) => (!c.bid || r.branch_id === c.bid) && (!a.item || low(r.item_name) === low(a.item)) && (!a.size || low(r.size) === low(a.size)))
      const link: [string, string] = ['/merch', 'Открыть мерч']
      const what = [a.item, a.size && `размер ${a.size}`].filter(Boolean).join(', ')
      if (!rows.length) return { text: `${c.when}: продаж мерча${what ? ` (${what})` : ''} нет.`, link }
      const qty = rows.map((r) => r.qty)
      const head = `${c.when}${what ? `, ${what}` : ''}: продано ${total(qty, (n) => n)} шт.`
      const cut = a.by === 'branch' ? rows.map((r) => c.bname(r.branch_id)) : a.item ? rows.map((r) => r.size || 'без размера') : a.by === 'size' ? rows.map((r) => `${r.item_name} ${r.size}`.trim()) : rows.map((r) => r.item_name)
      const parts = count(cut, qty)
      const body = parts.length > 1 ? ` ${list(parts)}.` : ''
      if (!c.boss) return { text: head + body, link }
      const rev = total(rows, (r) => Number(r.amount))
      const noCost = rows.some((r) => !r.cost)
      const cost = total(rows, (r) => (r.cost?.cost ?? 0) * r.qty)
      const pct = Number((must(await sb.from('crm_settings').select('value').eq('key', 'merch_percent')) as { value: unknown }[])[0]?.value)
      const share = Number.isFinite(pct) ? (rev * pct) / 100 : null
      return { text: `${head}${body} Выручка ${money(rev)}.${noCost || share === null ? ' Прибыль не посчитать: не у всех продаж есть себестоимость.' : ` Себестоимость ${money(cost)}, управляющему ${pct}% — ${money(share)}, прибыль ${money(rev - cost - share)}.`}`, link }
    },
  },
  stock: {
    roles: ['director', 'manager'],
    run: async (a) => {
      const [items, orders, ships] = await Promise.all([
        sb.from('merch_items').select('name, stock').eq('is_active', true).then(must) as unknown as Promise<{ name: string; stock: Record<string, number> }[]>,
        sb.from('merch_orders').select('item_name, qty').eq('status', 'waiting').then(must) as unknown as Promise<{ item_name: string; qty: number }[]>,
        sb.from('merch_shipments').select('status').in('status', ['ordered', 'transit']).then(must) as unknown as Promise<{ status: string }[]>,
      ])
      const own = items.filter((i) => !a.item || low(i.name) === low(a.item))
      const wait = orders.filter((o) => !a.item || low(o.item_name) === low(a.item))
      const left = own.map((i) => {
        const s = Object.entries(i.stock).filter(([z, n]) => n > 0 && (!a.size || low(z) === low(a.size)))
        return `${i.name} — ${total(s, (x) => x[1])}${s.some(([z]) => z) && s.length ? ` (${s.map(([z, n]) => `${z || 'без размера'}: ${n}`).join(', ')})` : ''}`
      })
      return { text: `Остаток мерча сейчас: ${left.join('; ') || 'товаров нет'}. Ждут предзаказ: ${total(wait, (o) => o.qty)} шт. Поставок в пути или заказано: ${ships.length}.`, link: ['/merch', 'Открыть мерч'] }
    },
  },
}

export const DENY = 'Деньги студии и зарплаты видит только директор. Могу подсказать про продажи, пробные, отметки и смены.'

const TIME = /сегодня|вчера|завтра|недел|месяц|год|квартал|ден[ьё]|дня|дней|числ|понедел|вторн|сред[ауы]|четверг|пятниц|суббот|воскрес|январ|феврал|март|апрел|ма[йяею](?![а-я])|июн|июл|август|сентябр|октябр|ноябр|декабр|зим|весн|лет[оаеу]|осен|прошл|последн|20\d\d|\d[./-]\d/i

/** Ответ на разобранный вопрос; null — такого отчёта здесь нет (готовый вопрос или «не знаю»). */
export async function answer(a: Ask, me: Me): Promise<Answer | null> {
  const r = RUN[a.topic]
  if (!r) return null
  if (!r.roles.includes(me.role)) return { text: a.topic === 'money' || a.topic === 'expenses' ? DENY : 'Этот раздел вам не открыт.' }
  const boss = me.role === 'director'
  const branches = await loadBranches()
  const bid = branches.find((b) => b.name === a.branch)?.id ?? null
  // Чужие филиалы база может и не показать: тогда честно отказать, а не посчитать по своим.
  const mine = boss ? [] : (must(await sb.from('employee_branches').select('branch_id').eq('profile_id', me.id)) as { branch_id: string }[])
  if (a.branch && (!bid || (!boss && !mine.some((x) => x.branch_id === bid)))) return { text: `Филиал ${a.branch} вам не назначен, его данных я не вижу.` }
  // Период не назван: для мерча — за всё время, для остального — текущий месяц.
  const all = !a.from && a.topic === 'merch'
  const p = a.from && a.to ? { from: a.from, to: a.to } : all ? { from: CRM_START, to: today() } : thisPeriod()
  return r.run(a, { p, when: (all ? 'За всё время' : label(p)) + (bid ? `, ${a.branch}` : ''), bid, bname: (id) => branches.find((b) => b.id === id)?.name ?? 'без филиала', me, boss })
}
