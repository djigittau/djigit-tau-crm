import { sb } from '../lib/supabase'
import { must, act, Empty, money, TZ } from '../lib/ui'
import { thisPeriod, type Period } from '../lib/refs'
import { xlsx, download } from '../lib/xlsx'
import type { Item, Sale } from './Merch'
import { MerchPic } from './MerchPic'
import { kg } from './MerchShipments'

// Отчёт по мерчу за месяц: одинаковые товары (вид + название) складываются по всем филиалам.
// Себестоимость база отдаёт только директору — у управляющего её нет ни в продажах, ни в товарах.
export const monthName = (m: string) => {
  const t = new Date(`${m}-15T12:00:00Z`).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', '')
  return t[0].toUpperCase() + t.slice(1)
}
export function monthPeriod(m: string): Period {
  const now = thisPeriod()
  if (now.from.startsWith(m)) return now
  const [y, mo] = m.split('-').map(Number)
  return { from: `${m}-01`, to: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) }
}
// Мерч ведётся с декабря 2026.
export function reportMonths(): string[] {
  const list: string[] = []
  const last = new Date().toLocaleDateString('sv-SE', { timeZone: TZ }).slice(0, 7)
  for (let y = 2026, m = 12; `${y}-${String(m).padStart(2, '0')}` <= last; m === 12 ? (y++, (m = 1)) : m++) list.unshift(`${y}-${String(m).padStart(2, '0')}`)
  return list
}

type Sum = { qty: number; rev: number; cost: number | null; weight: number; noWeight: boolean }
function total(list: Sale[]): Sum {
  return {
    qty: list.reduce((t, s) => t + s.qty, 0),
    rev: list.reduce((t, s) => t + Number(s.amount), 0),
    cost: list.some((s) => !s.cost) ? null : list.reduce((t, s) => t + s.cost!.cost * s.qty, 0),
    weight: list.reduce((t, s) => t + (s.item?.weight_g ?? 0) * s.qty, 0),
    noWeight: list.some((s) => !s.item?.weight_g),
  }
}
const group = <T,>(list: T[], key: (x: T) => string) => {
  const m = new Map<string, T[]>()
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x])
  return m
}

export function MerchReport({ items, sales, branch, month, boss, pct, reload }: { items: Item[]; sales: Sale[]; branch: string; month: string; boss: boolean; pct: number; reload: () => void }) {
  const share = pct / 100
  const profit = (s: Sum) => (s.cost === null ? null : s.rev * (1 - share) - s.cost)
  const M = (n: number | null) => (n === null ? '—' : money(n))
  const W = (s: Sum) => (s.weight ? kg(s.weight) : '—')
  const tone = (n: number | null) => (n === null ? '' : n < 0 ? 'bad' : 'ok')
  const key = (kind: string, name: string) => kind + '|' + name.trim().toLowerCase()

  const sold = group(sales, (s) => key(s.item?.kind ?? 'Другое', s.item_name))
  const goods = group(items, (i) => key(i.kind, i.name)) // все филиалы: вес у одинаковых товаров общий
  const left = (k: string) => (goods.get(k) ?? []).filter((i) => !branch || i.branch_id === branch).reduce((t, i) => t + Object.values(i.stock).reduce((a, b) => a + b, 0), 0)
  const products = [...new Set([...sold.keys(), ...[...goods.keys()].filter((k) => left(k) > 0)])]
    .map((k) => {
      const list = sold.get(k) ?? []
      const own = goods.get(k) ?? []
      const s = total(list)
      const one = own.find((i) => i.weight_g)?.weight_g ?? list.find((x) => x.item?.weight_g)?.item?.weight_g ?? null
      return {
        k, s, own, one, left: left(k), kind: list[0]?.item?.kind ?? own[0]?.kind ?? 'Другое', name: list[0]?.item_name ?? own[0].name,
        price: s.qty ? s.rev / s.qty : own[0].price,
        cost1: s.qty ? (s.cost === null ? null : s.cost / s.qty) : (own[0].cost?.cost ?? null),
        sizes: [...group(list.filter((x) => x.size), (x) => x.size)].map(([z, x]) => [z, x.reduce((t, y) => t + y.qty, 0)] as const).sort((a, b) => (parseFloat(a[0]) || 1e6) - (parseFloat(b[0]) || 1e6) || a[0].localeCompare(b[0])),
      }
    })
    .sort((a, b) => b.s.rev - a.s.rev || a.name.localeCompare(b.name, 'ru'))
  const all = total(sales)
  const byBranch = [...group(sales, (s) => s.branch?.name ?? '—')].map(([name, l]) => ({ name, s: total(l) })).sort((a, b) => b.s.rev - a.s.rev)
  const noCost = sales.filter((s) => !s.cost).length

  async function setWeight(own: Item[], was: number | null, v: string) {
    const weight_g = Number(v) || null
    if (weight_g === was) return
    const ok = await act(async () => {
      if (weight_g !== null && weight_g < 0) throw new Error('Вес не может быть меньше нуля')
      must(await sb.from('merch_items').update({ weight_g }).in('id', own.map((i) => i.id)))
    }, 'Вес сохранён')
    if (ok) reload()
  }

  const line = (name: string, s: Sum) => [name, s.qty, s.rev, ...(boss ? [s.cost] : []), s.noWeight ? null : s.weight / 1000, s.rev * share, ...(boss ? [profit(s)] : [])]
  const head = (first: string) => [first, 'Продали, шт.', 'Продали на', ...(boss ? ['Себестоимость'] : []), 'Вес, кг', `Управляющей ${pct}%`, ...(boss ? ['Прибыль'] : [])]
  const save = () =>
    download(
      xlsx([
        { name: 'По товарам', rows: [head('Товар'), ...products.map((p) => line(p.name, p.s)), line('Итого', all)] },
        { name: 'По филиалам', rows: [head('Филиал'), ...byBranch.map((b) => line(b.name, b.s)), line('Итого', all)] },
      ]),
      `Мерч ${monthName(month)}.xlsx`,
    )

  if (!products.length) return <section className="card"><Empty text={`Продаж мерча нет: ${monthName(month)}`} /></section>
  return (
    <div className="ship-list">
      <div className="ship-row">
        <h3 style={{ margin: 0 }}>{monthName(month)}</h3>
        <button className="btn ghost" onClick={save}>Скачать Excel</button>
      </div>
      <div className="rep-k">
        <div className="card"><span>Продали</span><b>{all.qty} шт.</b></div>
        {boss && <div className="card"><span>Продали на</span><b>{money(all.rev)}</b></div>}
        {boss && <div className="card"><span>Себестоимость всего</span><b>{M(all.cost)}</b>{noCost > 0 && <span>не указана у продаж: {noCost}</span>}</div>}
        <div className="card"><span>Вес всего</span><b>{W(all)}</b>{all.noWeight && sales.length > 0 && <span>впишите вес товаров ниже</span>}</div>
        <div className="card"><span>{boss ? 'Управляющей' : 'Ваши'} {pct}%</span><b>{money(all.rev * share)}</b></div>
        {boss && <div className={'card ' + tone(profit(all))}><span>Чистая прибыль</span><b>{M(profit(all))}</b></div>}
      </div>

      <h3 style={{ margin: 0 }}>По товарам</h3>
      <div className="rep-g">
        {products.map((p) => {
          const p1 = p.cost1 === null ? null : p.price * (1 - share) - p.cost1
          return (
            <section key={p.k} className="card">
              <div className="rep-h">
                <MerchPic kind={p.kind} />
                <div>
                  <b>{p.name}</b>
                  <span className="muted">Продали {p.s.qty} шт., остаток {p.left}</span>
                </div>
              </div>
              <table className="rep-t">
                <thead><tr><th /><th>1 шт.</th><th>Всего</th></tr></thead>
                <tbody>
                  <tr><td>Цена</td><td>{money(p.price)}</td><td>{boss ? money(p.s.rev) : ''}</td></tr>
                  {boss && <tr><td>Себестоимость</td><td>{M(p.cost1)}</td><td>{M(p.s.cost)}</td></tr>}
                  <tr>
                    <td>Вес</td>
                    <td>
                      {p.own.length ? <input key={p.one} type="number" inputMode="decimal" min={0} placeholder="0" defaultValue={p.one ?? ''} aria-label={`Вес 1 шт., граммов: ${p.name}`} onBlur={(e) => setWeight(p.own, p.one, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /> : (p.one ?? '—')} г
                    </td>
                    <td>{W(p.s)}</td>
                  </tr>
                  <tr><td>{boss ? 'Управляющей' : 'Ваши'} {pct}%</td><td>{money(p.price * share)}</td><td>{money(p.s.rev * share)}</td></tr>
                  {boss && <tr className={tone(p1)}><td>Прибыль</td><td>{M(p1)}</td><td>{M(profit(p.s))}</td></tr>}
                </tbody>
              </table>
              {p.sizes.length > 0 && (
                <div className="merch-sz">
                  {p.sizes.map(([z, n]) => (
                    <span key={z}>{z} <small>{n} шт.</small></span>
                  ))}
                </div>
              )}
            </section>
          )
        })}
        <section className="card all">
          <div className="rep-h"><div><b>Итого</b><span className="muted">{monthName(month)}</span></div></div>
          <table className="rep-t">
            <tbody>
              <tr><td>Продали</td><td>{all.qty} шт.</td></tr>
              {boss && <tr><td>Продали на</td><td>{money(all.rev)}</td></tr>}
              {boss && <tr><td>Себестоимость всего</td><td>{M(all.cost)}</td></tr>}
              <tr><td>Вес всего</td><td>{W(all)}</td></tr>
              <tr><td>{boss ? 'Управляющей' : 'Ваши'} {pct}%</td><td>{money(all.rev * share)}</td></tr>
              {boss && <tr className={tone(profit(all))}><td>Прибыль</td><td>{M(profit(all))}</td></tr>}
            </tbody>
          </table>
        </section>
      </div>

      {byBranch.length > 0 && (
        <>
          <h3 style={{ margin: 0 }}>По филиалам</h3>
          <section className="card">
            <table className="rep-t">
              <thead>
                <tr><th>Филиал</th><th>Штук</th>{boss && <th className="wide">Продали на</th>}{boss && <th className="wide">Себест.</th>}<th>Вес</th><th>{boss ? 'Прибыль' : `Ваши ${pct}%`}</th></tr>
              </thead>
              <tbody>
                {[...byBranch, { name: 'Итого', s: all }].map((b, i) => (
                  <tr key={b.name} className={i === byBranch.length ? 'sum' : ''}>
                    <td>{b.name}</td><td>{b.s.qty}</td>{boss && <td className="wide">{money(b.s.rev)}</td>}{boss && <td className="wide">{M(b.s.cost)}</td>}<td>{W(b.s)}</td><td>{boss ? M(profit(b.s)) : money(b.s.rev * share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
      <small className="muted">Оплаченный предзаказ считается продажей в день оплаты.</small>
    </div>
  )
}
