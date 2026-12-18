// Сверка оплат CRM с выпиской Kaspi. Только чтение: ничего не пишет в базу.
// Формат выписки заранее неизвестен — столбцы ищутся по заголовку, директор может выбрать их вручную.
import type { Cell } from './xlsx'

export type Cols = { date: number; amount: number; who: number; phone: number; desc: number }
export type Bank = { line: number; at: number; day: string; amount: number; who: string; last4: string; text: string }
export type Pay = { id: string; at: number; day: string; amount: number; phone: string; parent: string; student: string; student_id: string | null; branch: string; by: string }
export type Result = { ok: [Bank, Pay][]; check: [Bank, Pay][]; double: [Bank, Bank][]; missing: Bank[]; extra: Pay[] }

const low = (v: Cell) => String(v ?? '').toLowerCase().replace(/ё/g, 'е').trim()
const FIND: [keyof Cols, RegExp][] = [
  ['date', /дата/],
  ['amount', /сумм/],
  ['who', /отправ|плательщ|контрагент|клиент|фио|имя|детал/], // в выписке Kaspi имя и телефон бывают в «Деталях»
  ['phone', /телеф/],
  ['desc', /опис|назнач|коммент|операц|детал/],
]

// Строка заголовка: первая в начале листа, где есть «дата» и «сумма».
export function findHeader(rows: Cell[][]): { row: number; cols: Cols } | null {
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const cells = (rows[r] ?? []).map(low)
    const cols: Cols = { date: -1, amount: -1, who: -1, phone: -1, desc: -1 }
    for (const [k, re] of FIND) cols[k] = cells.findIndex((c, i) => re.test(c) && !Object.values(cols).includes(i))
    if (cols.date >= 0 && cols.amount >= 0) return { row: r, cols }
  }
  return null
}

// Дата и время по Алматы (UTC+5): «17.12.2026 14:05», «17.12.26», «2026-12-17 14:05» или число Excel.
export function parseDate(v: Cell): { day: string; at: number } | null {
  let day: string, hm = '12:00'
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const t = new Date(Math.round((v - 25569) * 864e5)).toISOString() // часы Excel — как написано, т.е. время Алматы
    day = t.slice(0, 10)
    if (v % 1) hm = t.slice(11, 16)
  } else {
    const s = String(v ?? '').trim()
    let m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?:[ ,T]+(\d{1,2}):(\d{2}))?/)
    if (m) {
      day = `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
      if (m[4]) hm = `${m[4].padStart(2, '0')}:${m[5]}`
    } else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/))) {
      day = `${m[1]}-${m[2]}-${m[3]}`
      if (m[4]) hm = `${m[4]}:${m[5]}`
    } else return null
  }
  const at = Date.parse(`${day}T${hm}:00+05:00`)
  return Number.isFinite(at) ? { day, at } : null
}

// «30 000,00 ₸», «+30000», 30000 → 30000; «-5 000» → -5000.
export function parseAmount(v: Cell): number {
  if (typeof v === 'number') return v
  const s = String(v ?? '').replace(/[\s  ]/g, '').replace(/[₸a-zа-я]/gi, '').replace(',', '.')
  const n = Number(s)
  return s && Number.isFinite(n) ? n : NaN
}

// Последние 4 цифры телефона из текста («+7 777 *** 45 12» → «4512»).
export function last4(s: string): string {
  const m = s.match(/(?:\+?7|8)[\d\s*•xх()-]{8,}/i)
  const d = (m ? m[0] : '').replace(/\D/g, '')
  return d.length >= 8 ? d.slice(-4) : ''
}

// Только поступления (сумма > 0) с датой; остальное — пропущено (списания, итоги, пустые строки).
export function parseBank(rows: Cell[][], headerRow: number, c: Cols): { bank: Bank[]; skipped: number } {
  const bank: Bank[] = []
  let skipped = 0
  const cell = (r: Cell[], i: number) => (i >= 0 ? String(r[i] ?? '').trim() : '')
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] ?? []
    if (row.every((v) => v == null || v === '')) continue
    const d = parseDate(row[c.date])
    const amount = parseAmount(row[c.amount])
    if (!d || !(amount > 0)) {
      skipped++
      continue
    }
    const who = cell(row, c.who), phone = cell(row, c.phone), text = cell(row, c.desc)
    bank.push({ line: r + 1, at: d.at, day: d.day, amount, who, text, last4: last4(phone) || last4(who) || last4(text) })
  }
  return { bank, skipped }
}

const nameKey = (s: string) => s.toLowerCase().replace(/ё/g, 'е').match(/[a-zа-яәғқңөұүһі]{3,}/i)?.[0] ?? ''
const dayNum = (d: string) => Date.parse(d + 'T00:00:00Z') / 864e5
const near = (b: Bank, p: Pay) => b.amount === p.amount && Math.abs(dayNum(b.day) - dayNum(p.day)) <= 2 // в CRM время внесения, не поступления
const sameWho = (b: Bank, p: Pay) => (!!b.last4 && p.phone.replace(/\D/g, '').endsWith(b.last4)) || (!!nameKey(b.who) && nameKey(b.who) === nameKey(p.parent))
const whoKey = (b: Bank) => b.last4 || nameKey(b.who)

// Каждая строка выписки — не больше одной оплаты CRM, и наоборот. pays — оплаты Kaspi за период ± 2 дня; period — дни выписки.
export function reconcile(bank: Bank[], pays: Pay[], period: { from: string; to: string }): Result {
  const used = new Set<Pay>(), done = new Set<Bank>()
  const res: Result = { ok: [], check: [], double: [], missing: [], extra: [] }
  const closest = (b: Bank, list: Pay[]) => list.sort((x, y) => Math.abs(x.at - b.at) - Math.abs(y.at - b.at))[0]
  const sorted = [...bank].sort((a, b) => a.at - b.at)
  // 1) сумма + дата ± 2 дня + тот же отправитель (телефон или имя)
  for (const b of sorted) {
    const p = closest(b, pays.filter((p) => !used.has(p) && near(b, p) && sameWho(b, p)))
    if (p) { used.add(p); done.add(b); res.ok.push([b, p]) }
  }
  // 2) родитель заплатил дважды: та же сумма, тот же отправитель, меньше 10 минут, а в CRM одна оплата
  for (const b of sorted) {
    if (done.has(b) || !whoKey(b)) continue
    const twin = sorted.find((o) => o !== b && done.has(o) && o.amount === b.amount && whoKey(o) === whoKey(b) && Math.abs(o.at - b.at) <= 10 * 60e3)
    if (twin) { done.add(b); res.double.push([b, twin]) }
  }
  // 3) отправителя не узнать — ближайшая по времени оплата той же суммы, с пометкой «проверить»
  for (const b of sorted) {
    if (done.has(b)) continue
    const p = closest(b, pays.filter((p) => !used.has(p) && near(b, p)))
    if (p) { used.add(p); done.add(b); res.check.push([b, p]) }
  }
  res.missing = sorted.filter((b) => !done.has(b))
  res.extra = pays.filter((p) => !used.has(p) && p.day >= period.from && p.day <= period.to).sort((a, b) => a.at - b.at)
  return res
}

// ---------- Выписка расчётного счёта ИП (Kaspi Business): одна строка «Продажи с Kaspi.kz за ДД/ММ/ГГГГ» в день ----------
// Родителей в такой выписке не видно, поэтому сверка идёт по дням: сумма Kaspi за день против оплат Kaspi в CRM за тот же день.
export type Daily = { days: Record<string, number>; fee: number; other: number; period: string }
export function parseDaily(rows: Cell[][]): Daily | null {
  const head = rows.findIndex((r, i) => i < 60 && (r ?? []).some((c) => /кредит/i.test(String(c ?? ''))) && (r ?? []).some((c) => /дата/i.test(String(c ?? ''))))
  if (head < 0) return null
  const h = rows[head].map((c) => low(c))
  const cr = h.findIndex((c) => /кредит/.test(c)), db = h.findIndex((c) => /дебет/.test(c)), pur = h.findIndex((c) => /назнач/.test(c)), dt = h.findIndex((c) => /дата/.test(c))
  if (cr < 0 || pur < 0) return null
  const days: Record<string, number> = {}
  let fee = 0, other = 0
  for (const r of rows.slice(head + 1)) {
    if (!parseDate(r?.[dt])) continue // строка нумерации столбцов, итоги, подписи
    const p = String(r?.[pur] ?? ''), credit = parseAmount(r?.[cr]), debit = db >= 0 ? parseAmount(r?.[db]) : NaN
    const m = p.match(/Продажи с Kaspi[^\d]*(\d{2})[./](\d{2})[./](\d{4})/i)
    if (m && credit > 0) {
      const day = `${m[3]}-${m[2]}-${m[1]}`
      days[day] = (days[day] ?? 0) + credit
    } else if (credit > 0) other += credit
    else if (debit > 0 && /процессинг/i.test(p)) fee += debit
  }
  if (!Object.keys(days).length) return null
  const ds = Object.keys(days).sort()
  return { days, fee, other, period: `${ds[0]}|${ds[ds.length - 1]}` }
}

export type DayRow = { day: string; bank: number; crm: number; diff: number }
// Каждый день из выписки и каждый день с оплатами Kaspi в CRM; разница = Kaspi − CRM (плюс — деньги пришли, а оплату не внесли).
export function compareDays(bank: Record<string, number>, crm: Record<string, number>): DayRow[] {
  const all = [...new Set([...Object.keys(bank), ...Object.keys(crm)])].sort()
  return all.map((day) => {
    const b = Math.round((bank[day] ?? 0) * 100) / 100, c = Math.round((crm[day] ?? 0) * 100) / 100
    return { day, bank: b, crm: c, diff: Math.round((b - c) * 100) / 100 }
  })
}
