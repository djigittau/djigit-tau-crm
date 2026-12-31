import { Empty, money, fmtDate } from '../lib/ui'
import { rangeBounds, type Period } from '../lib/refs'
import { xlsx, download } from '../lib/xlsx'
import type { Item, Sale } from './Merch'
import type { Order } from './MerchOrders'
import { kg, type Ship } from './MerchShipments'

// Отчёт по мерчу: предзаказ, «едет» и остаток — на сейчас; приехало, вес и продажи — за выбранные даты.
export function MerchReport({ items, orders, ships, sales, period, boss, pct }: { items: Item[]; orders: Order[]; ships: Ship[]; sales: Sale[]; period: Period; boss: boolean; pct: number }) {
  const { t0, t1 } = rangeBounds(period)
  const map = new Map<string, { name: string; pre: number; way: number; came: number; weight: number; sold: number; left: number; rev: number; cost: number; value: number; miss: number }>()
  const row = (id: string, name: string) => {
    if (!map.has(id)) map.set(id, { name, pre: 0, way: 0, came: 0, weight: 0, sold: 0, left: 0, rev: 0, cost: 0, value: 0, miss: 0 })
    return map.get(id)!
  }
  for (const i of items) {
    const r = row(i.id, i.name)
    r.left = Object.values(i.stock).reduce((t, n) => t + n, 0)
    r.value = r.left * (i.cost?.cost ?? 0)
  }
  for (const o of orders) row(o.item_id, o.item_name).pre += o.qty
  for (const s of ships)
    for (const l of s.lines) {
      const r = row(l.item_id ?? 'new:' + l.name.toLowerCase(), l.name)
      if (s.status !== 'arrived') r.way += l.qty
      else if (s.arrived_at && new Date(s.arrived_at) >= new Date(t0) && new Date(s.arrived_at) < new Date(t1)) {
        r.came += l.got ?? 0
        r.weight += (l.got ?? 0) * l.w
      }
    }
  for (const s of sales) {
    const r = row(s.item_id, s.item_name)
    r.sold += s.qty
    r.rev += Number(s.amount)
    r.cost += (s.cost?.cost ?? 0) * s.qty
    if (!s.cost) r.miss++
  }
  const rows = [...map.values()].filter((r) => r.pre || r.way || r.came || r.sold || r.left).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  const sum = (k: 'pre' | 'way' | 'came' | 'weight' | 'sold' | 'left' | 'rev' | 'cost' | 'value') => rows.reduce((t, r) => t + r[k], 0)
  const all = { name: 'Итого', pre: sum('pre'), way: sum('way'), came: sum('came'), weight: sum('weight'), sold: sum('sold'), left: sum('left'), rev: sum('rev'), cost: sum('cost'), value: sum('value'), miss: 0 }
  const profit = (r: { rev: number; cost: number }) => r.rev * (1 - pct / 100) - r.cost
  const noCost = sales.filter((s) => !s.cost).length

  const save = () =>
    download(
      xlsx([{
        name: 'Мерч',
        rows: [
          ['Товар', 'Предзаказ', 'Едет', 'Приехало', 'Вес, кг', 'Продано', 'Остаток', ...(boss ? ['Продали на', 'Себестоимость', `Управляющей ${pct}%`, 'Прибыль', 'Остаток по себестоимости'] : [])],
          ...[...rows, all].map((r) => [r.name, r.pre, r.way, r.came, Math.round(r.weight) / 1000, r.sold, r.left, ...(boss ? [r.rev, r.miss ? null : r.cost, (r.rev * pct) / 100, r.miss ? null : profit(r), r.value] : [])]),
        ],
      }]),
      `Мерч ${period.from} - ${period.to}.xlsx`,
    )

  if (!rows.length) return <section className="card"><Empty text="Мерча за эти даты нет" /></section>
  return (
    <div className="ship-list">
      <div className="ship-row">
        <h3 style={{ margin: 0 }}>Отчёт: {fmtDate(period.from)} — {fmtDate(period.to)}</h3>
        <button className="btn ghost" onClick={save}>Скачать Excel</button>
      </div>
      {boss ? (
        <div className="kpis k4 merch-k">
          <div className="card kpi"><span>Продали на</span><b>{money(all.rev)}</b></div>
          <div className="card kpi"><span>Себестоимость</span><b>{money(all.cost)}</b>{noCost > 0 && <small className="muted">не указана у продаж: {noCost}, прибыль завышена</small>}</div>
          <div className="card kpi"><span>Управляющей {pct}%</span><b>{money((all.rev * pct) / 100)}</b></div>
          <div className="card kpi"><span>Чистая прибыль</span><b>{money(profit(all))}</b></div>
        </div>
      ) : (
        <div className="kpis">
          <div className="card kpi"><span>Ваши {pct}% с мерча</span><b>{money((all.rev * pct) / 100)}</b></div>
        </div>
      )}
      <div className="merch-rep">
        {[...rows, all].map((r, i) => (
          <section key={i} className={'card' + (r === all ? ' all' : '')}>
            <b>{r.name}</b>
            <div className="merch-cells">
              <span>Предзаказ<b>{r.pre}</b></span>
              <span>Едет<b>{r.way}</b></span>
              <span>Приехало<b>{r.came}</b></span>
              <span>Продано<b>{r.sold}</b></span>
              <span>Остаток<b>{r.left}</b></span>
              <span>Вес<b>{kg(r.weight)}</b></span>
              {boss && <span>Продали на<b>{money(r.rev)}</b></span>}
              {boss && <span>Себест.<b>{r.miss ? '—' : money(r.cost)}</b></span>}
              {boss && <span className={r.miss ? '' : profit(r) < 0 ? 'bad' : 'ok'}>Прибыль<b>{r.miss ? '—' : money(profit(r))}</b></span>}
            </div>
          </section>
        ))}
      </div>
      {boss && <section className="card ship-row"><span>В остатке лежит товара по себестоимости</span><b>{money(all.value)}</b></section>}
      <small className="muted">Предзаказ, «едет» и остаток — на сейчас. Приехало, вес и продажи — за выбранные даты. Товар, который ещё раздают из поставки, в остаток не входит. Оплаченный предзаказ считается продажей в день оплаты.</small>
    </div>
  )
}
