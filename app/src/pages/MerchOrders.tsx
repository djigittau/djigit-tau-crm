import { useEffect, useState } from 'react'
import { sb } from '../lib/supabase'
import { must, act, Empty, Field, Icon, Modal, money, fmtDateTime } from '../lib/ui'
import { METHODS } from '../lib/refs'
import { MERCH_KINDS } from './MerchPic'
import { Buyer, PayWay, bySize, sized, type Item } from './Merch'
import { kg } from './MerchShipments'

// Предзаказы (merch_orders, 0058/0060). Себестоимость и вес берутся из товара; себестоимость база отдаёт только директору.
export type Order = { id: string; item_id: string; branch_id: string; item_name: string; size: string; qty: number; price: number; buyer: string; created_at: string; sale: { method: string } | null; student: { parent: { phone: string } | null } | null; shipment: { id: string; status: string } | null }
type State = 'here' | 'stock' | 'ship' | 'need'
type Form = { key: string; itemKey: string; item: Item | null; kind: string; name: string; branch: string; size: string; qty: number; price: string; cost: string; weight: string; method: string; buyer: string; student: string | null }

// Предзаказ в приехавшей поставке отложен в ней (0061). Остаток достаётся тем, кто заказал раньше, — то же правило, что в private.merch_ship_need: новый предзаказ сам встаёт в поставку «Заказано» (0062). Порядок orders: по дате, затем id.
export function orderState(orders: Order[], items: Item[]): Record<string, State> {
  const used: Record<string, number> = {}
  return Object.fromEntries(
    orders.map((o) => {
      if (o.shipment?.status === 'arrived') return [o.id, 'here']
      if (o.shipment && ['ordered', 'transit'].includes(o.shipment.status)) return [o.id, 'ship']
      const k = o.item_id + '|' + o.size
      used[k] = (used[k] ?? 0) + o.qty
      return [o.id, used[k] <= (items.find((i) => i.id === o.item_id)?.stock[o.size] ?? 0) ? 'stock' : 'need']
    }),
  )
}
const BADGE: Record<State, [string, string]> = { here: ['ok', 'Приехал, можно выдать'], stock: ['ok', 'Есть в остатке'], ship: ['gold', 'В поставке'], need: ['', 'Нужно заказать'] }

export function MerchOrders({ orders, states, items, branches, branch, boss, pct, start, onStarted, onShipped, toShips, reload }: { orders: Order[]; states: Record<string, State>; items: Item[]; branches: { id: string; name: string }[]; branch: string; boss: boolean; pct: number; start: Item | null; onStarted: () => void; onShipped: () => void; toShips: (id: string) => void; reload: () => void }) {
  const [form, setForm] = useState<Form | null>(null)
  const [issue, setIssue] = useState<Order | null>(null)
  const [busy, setBusy] = useState(false)

  const fill = (i: Item) => ({ item: i, kind: i.kind, name: i.name, branch: i.branch_id, price: String(i.price), cost: i.cost ? String(i.cost.cost) : '', weight: i.weight_g ? String(i.weight_g) : '' })
  const openNew = (i: Item | null) =>
    setForm({
      key: crypto.randomUUID(), itemKey: crypto.randomUUID(), item: null, kind: 'Футболка', name: '', branch: branch || (branches.length === 1 ? branches[0].id : ''),
      size: '', qty: 1, price: '', cost: '', weight: '', method: '', buyer: '', student: null, ...(i ? fill(i) : {}),
    })
  useEffect(() => {
    if (!start) return
    openNew(start)
    onStarted()
  }, [start])

  const net = 1 - pct / 100
  const of = (o: Order) => {
    const i = items.find((x) => x.id === o.item_id)
    const cost = i?.cost ? i.cost.cost * o.qty : null
    return { have: i?.stock[o.size] ?? 0, weight: (i?.weight_g ?? 0) * o.qty, sum: o.price * o.qty, cost, profit: cost === null ? null : o.price * o.qty * net - cost }
  }
  const all = orders.map(of)
  const total = (k: 'weight' | 'sum' | 'cost' | 'profit') => all.reduce((t, x) => t + (x[k] ?? 0), 0)
  const noCost = all.filter((x) => x.cost === null).length
  const needs = orders.filter((o) => states[o.id] === 'need')

  async function run(f: () => Promise<unknown>, ok: string, done?: () => void) {
    setBusy(true)
    const good = await act(f, ok).finally(() => setBusy(false))
    if (good) {
      done?.()
      reload()
    }
  }

  const save = () =>
    run(async () => {
      if (!form) return
      const f = form
      const price = Number(f.price)
      const size = f.size.trim()
      const name = f.name.trim() || (f.kind === 'Другое' ? '' : f.kind)
      if (!name) throw new Error('Напишите, что за товар')
      if (!f.branch) throw new Error('Выберите филиал')
      if (!(price > 0)) throw new Error('Укажите цену')
      if (Number(f.cost) < 0 || Number(f.weight) < 0) throw new Error('Себестоимость и вес не могут быть меньше нуля')
      if (!size && (f.item ? !('' in f.item.stock) : sized(f.kind))) throw new Error('Впишите размер')
      if (!f.buyer.trim()) throw new Error('Укажите, кому предзаказ')
      const id = f.item?.id ?? f.itemKey
      const weight_g = Number(f.weight) || null
      // Нового товара ещё нет в мерче — заводим с нулевым остатком; повторное нажатие второй не создаст.
      if (!f.item) must(await sb.from('merch_items').upsert({ id, branch_id: f.branch, kind: f.kind, name, price, stock: { [size]: 0 }, weight_g }, { onConflict: 'id', ignoreDuplicates: true }))
      else if (weight_g !== (f.item.weight_g ?? null)) must(await sb.from('merch_items').update({ weight_g }).eq('id', id))
      if (boss && f.cost !== '' && Number(f.cost) !== f.item?.cost?.cost) must(await sb.rpc('set_merch_cost', { p_item: id, p_cost: Number(f.cost) }))
      must(await sb.rpc('order_merch', { p_item: id, p_size: size, p_qty: f.qty, p_method: f.method || null, p_student: f.student, p_buyer: f.buyer, p_key: f.key, p_price: price }))
    }, 'Предзаказ записан', () => setForm(null))

  const drop = (o: Order) => {
    if (!confirm(`Отменить предзаказ «${o.item_name}», ${o.buyer}?${o.sale ? ` Оплата ${money(o.price * o.qty)} тоже отменится — деньги нужно вернуть.` : ''}`)) return
    run(async () => must(await sb.rpc('cancel_merch_order', { p_order: o.id })), 'Предзаказ отменён')
  }
  const ship = () => {
    run(async () => {
      for (const b of new Set(needs.map((o) => o.branch_id))) must(await sb.rpc('ship_merch_orders', { p_id: crypto.randomUUID(), p_branch: b, p_name: '' }))
    }, 'Предзаказы в поставке', onShipped)
  }

  const q = form?.qty ?? 0
  const fp = Number(form?.price) || 0
  const profit = form && form.cost !== '' && fp ? q * (fp * net - Number(form.cost)) : null
  const own = items.filter((i) => !branch || i.branch_id === branch)

  return (
    <div className="merch-orders">
      <button className="btn" style={{ justifySelf: 'start' }} onClick={() => openNew(null)}>
        <Icon name="plus" /> Новый предзаказ
      </button>
      {orders.map((o, n) => {
        const x = all[n]
        const [cls, text] = o.shipment?.status === 'transit' ? ['gold', 'Едет'] : BADGE[states[o.id]]
        return (
          <article key={o.id} className="card merch-order">
            <div>
              <b>{o.item_name}{o.size && `, ${o.size}`}{o.qty > 1 && ` × ${o.qty}`}</b>
              <small className="muted block">{o.buyer}{o.student?.parent && ` · ${o.student.parent.phone}`} · {fmtDateTime(o.created_at)}</small>
              <div className="chips" style={{ margin: '8px 0 0' }}>
                <span className={'badge ' + (o.sale ? 'ok' : 'warn-b')}>{o.sale ? `Оплачен, ${METHODS[o.sale.method]}` : 'Оплата при выдаче'}</span>
                <span className={'badge ' + cls}>{text}</span>
              </div>
            </div>
            <div className="merch-acts">
              <button className="btn ghost sm" disabled={busy} onClick={() => drop(o)}>Отменить</button>
              {states[o.id] === 'here' ? (
                <button className="btn sm" onClick={() => toShips(o.shipment!.id)}>К раздаче</button>
              ) : (
                <button className="btn sm" disabled={busy || x.have < o.qty} onClick={() => setIssue(o)}>Выдать</button>
              )}
            </div>
            <div className="merch-cells">
              <span>Цена<b>{money(x.sum)}</b></span>
              {boss && <span>Себестоимость<b>{x.cost === null ? '—' : money(x.cost)}</b></span>}
              <span>Вес<b>{x.weight ? kg(x.weight) : '—'}</b></span>
              {boss && <span className={x.profit === null ? '' : x.profit < 0 ? 'bad' : 'ok'}>Прибыль<b>{x.profit === null ? '—' : money(x.profit)}</b></span>}
            </div>
          </article>
        )
      })}
      {orders.length ? (
        <section className="card" style={{ display: 'grid', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Итого по предзаказам</h3>
          <div className="ship-nums">
            <span>Штук <b>{orders.reduce((t, o) => t + o.qty, 0)}</b></span>
            <span>Вес <b>{kg(total('weight'))}</b></span>
            <span>Сумма <b>{money(total('sum'))}</b></span>
            {boss && <span>Себестоимость <b>{money(total('cost'))}</b></span>}
            {boss && <span>Управляющей {pct}% <b>{money((total('sum') * pct) / 100)}</b></span>}
            {boss && <span className="ship-g">Прибыль <b className={total('profit') < 0 ? 'bad' : ''}>{noCost ? '—' : money(total('profit'))}</b></span>}
          </div>
          {boss && noCost > 0 && <small className="muted">Без себестоимости: {noCost}. Впишите её в карточке товара, тогда посчитается прибыль.</small>}
          {needs.length > 0 && (
            <button className="btn" style={{ justifySelf: 'start' }} disabled={busy} onClick={ship}>Добавить в поставку: {needs.reduce((t, o) => t + o.qty, 0)} шт.</button>
          )}
        </section>
      ) : (
        <section className="card"><Empty text="Предзаказов нет" /></section>
      )}

      {form && (
        <Modal
          title="Новый предзаказ"
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setForm(null)}>Отмена</button>
              <button className="btn" disabled={busy} onClick={save}>{form.method ? 'Записать и принять оплату' : 'Записать предзаказ'}</button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Товар" full>
              <select
                value={form.item?.id ?? form.kind}
                onChange={(e) => {
                  const i = own.find((x) => x.id === e.target.value)
                  setForm({ ...form, size: '', ...(i ? fill(i) : { item: null, kind: e.target.value, name: '', price: '', cost: '', weight: '' }) })
                }}
              >
                {own.length > 0 && (
                  <optgroup label="Уже есть в мерче">
                    {own.map((i) => (
                      <option key={i.id} value={i.id}>{i.name}{branches.length > 1 && ` · ${i.branch?.name}`}</option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Новый товар">
                  {MERCH_KINDS.map((k) => (
                    <option key={k} value={k}>{k}</option>
                  ))}
                </optgroup>
              </select>
            </Field>
            {!form.item && (
              <>
                <Field label="Название нового товара">
                  <input value={form.name} maxLength={120} placeholder={form.kind === 'Другое' ? 'Например: папаха, значок' : `${form.kind} с орлом`} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </Field>
                {branches.length !== 1 && (
                  <Field label="Филиал">
                    <select value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })}>
                      <option value="">Выберите</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  </Field>
                )}
              </>
            )}
            <Field label="Размер (впишите)">
              <input value={form.size} maxLength={20} placeholder={form.item ? bySize(form.item.stock).map(([s]) => s || 'Без размера').join(', ') : sized(form.kind) ? '134, 42, XL' : 'Без размера'} onChange={(e) => setForm({ ...form, size: e.target.value })} />
            </Field>
            <div className="field">
              <span>Количество</span>
              <div className="merch-opt">
                <button aria-label="Меньше" disabled={form.qty <= 1} onClick={() => setForm({ ...form, qty: form.qty - 1 })}>−</button>
                <b className="on">{form.qty}</b>
                <button aria-label="Больше" onClick={() => setForm({ ...form, qty: form.qty + 1 })}>+</button>
              </div>
            </div>
            <Field label="Цена 1 шт., ₸">
              <input type="number" inputMode="numeric" min={1} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
            </Field>
            {boss && (
              <Field label="Себестоимость 1 шт., ₸">
                <input type="number" inputMode="numeric" min={0} value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} />
              </Field>
            )}
            <Field label="Вес 1 шт., г">
              <input type="number" inputMode="decimal" min={0} value={form.weight} onChange={(e) => setForm({ ...form, weight: e.target.value })} />
            </Field>
            <div className="full">
              <Buyer label="Кому: телефон, лицевой счёт или имя" value={form.buyer} picked={!!form.student} onChange={(buyer, student) => setForm((f) => f && { ...f, buyer, student })} />
            </div>
            <div className="full">
              <PayWay later value={form.method} onChange={(method) => setForm({ ...form, method })} />
            </div>
          </div>
          <div className="merch-cells" style={{ marginTop: 16 }}>
            <span>{form.method ? 'Платит сейчас' : 'Заплатит при выдаче'}<b>{money(fp * q)}</b></span>
            {boss && <span>Себестоимость<b>{form.cost === '' ? '—' : money(Number(form.cost) * q)}</b></span>}
            <span>Вес<b>{Number(form.weight) ? kg(Number(form.weight) * q) : '—'}</b></span>
            {boss && <span className={profit === null ? '' : profit < 0 ? 'bad' : 'ok'}>Прибыль<b>{profit === null ? '—' : money(profit)}</b></span>}
          </div>
        </Modal>
      )}

      {issue && <IssueModal o={issue} onClose={() => setIssue(null)} onDone={() => { setIssue(null); reload() }} />}
    </div>
  )
}

// Выдача: из остатка или из приехавшей поставки — решает база (issue_merch_order).
export function IssueModal({ o, onClose, onDone }: { o: Pick<Order, 'id' | 'item_name' | 'size' | 'qty' | 'price' | 'buyer' | 'sale'>; onClose: () => void; onDone: () => void }) {
  const [method, setMethod] = useState('kaspi')
  const [busy, setBusy] = useState(false)
  async function give() {
    setBusy(true)
    const ok = await act(async () => must(await sb.rpc('issue_merch_order', { p_order: o.id, p_method: o.sale ? null : method })), `Выдано: ${o.buyer}`).finally(() => setBusy(false))
    if (ok) onDone()
  }
  return (
    <Modal
      title="Выдать предзаказ"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Отмена</button>
          <button className="btn" disabled={busy} onClick={give}>Выдать</button>
        </>
      }
    >
      <div className="merch-who" style={{ marginBottom: 14 }}>
        <span>
          <b>{o.item_name}{o.size && `, ${o.size}`}{o.qty > 1 && ` × ${o.qty}`}</b>
          <small className="muted block">{o.buyer}</small>
        </span>
      </div>
      {o.sale ? (
        <p style={{ margin: 0 }}>Уже оплачен: {METHODS[o.sale.method]}</p>
      ) : (
        <>
          <PayWay value={method} onChange={setMethod} />
          <div className="merch-tot">
            <span>К оплате</span>
            <b>{money(o.price * o.qty)}</b>
          </div>
        </>
      )}
    </Modal>
  )
}
