import { useEffect, useState } from 'react'
import { sb } from '../lib/supabase'
import { rangeBounds, type Period } from '../lib/refs'
import { must, act, Empty, Field, Icon, money, fmtDate } from '../lib/ui'
import { MERCH_KINDS, MerchPic } from './MerchPic'
import { sized, type Item } from './Merch'
import { IssueModal, type Order } from './MerchOrders'

// Поставки мерча (0059, 0061): Заказано → Едет → Приехало → Раздали. Приехавшее лежит в поставке, предзаказы в ней отложены;
// когда розданы все (или по кнопке) — лишнее уходит в остаток (stocked_at). Состав и вес видят оба, деньги (merch_shipment_money) — только директор.
// Итоги считаются здесь для показа; себестоимость товара после приёмки считает база по той же формуле (private.merch_apply_costs).
type Line = { id: string; item_id: string | null; kind: string; name: string; size: string; qty: number; w: number; got: number | null }
type Money = { mode: 'kg' | 'all'; rate: number; other: number; lines: Record<string, { buy?: number | null; price?: number | null }> }
type Linked = Pick<Order, 'id' | 'item_id' | 'size' | 'qty' | 'price' | 'buyer' | 'item_name' | 'created_at' | 'sale'> & { status: 'waiting' | 'issued' | 'cancelled' }
export type Ship = { id: string; branch_id: string; name: string; status: 'ordered' | 'transit' | 'arrived'; due: string | null; lines: Line[]; arrived_at: string | null; stocked_at: string | null; updated_at: string; orders: Linked[]; branch: { name: string } | null; money: Money | null }
type Row = { id: string; item_id: string | null; kind: string; name: string; size: string; qty: string; w: string; got: string; buy: string; price: string }
type Edit = { seen: string; id: string; isNew: boolean; branch: string; name: string; due: string; status: Ship['status']; recv: boolean; mode: 'kg' | 'all'; rate: string; other: string; rows: Row[] }

const STEPS = ['Заказано', 'Едет', 'Приехало', 'Раздали']
const linked = (s: Ship | undefined) => (s?.orders ?? []).filter((o) => o.status !== 'cancelled').sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
const waiting = (s: Ship | undefined) => linked(s).filter((o) => o.status === 'waiting')
const pcs = (list: Linked[]) => list.reduce((t, o) => t + o.qty, 0)
const stepOf = (s: Ship) => (s.status === 'arrived' && s.stocked_at && !waiting(s).length ? 3 : ['ordered', 'transit', 'arrived'].indexOf(s.status))
export const kg = (g: number) => (g / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' кг'
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const blank = (): Row => ({ id: crypto.randomUUID(), item_id: null, kind: 'Футболка', name: '', size: '', qty: '', w: '', got: '', buy: '', price: '' })

function toEdit(s: Ship): Edit {
  return {
    seen: s.updated_at, id: s.id, isNew: false, branch: s.branch_id, name: s.name, due: s.due ?? '', status: s.status, recv: false,
    mode: s.money?.mode ?? 'kg', rate: s.money?.rate ? String(s.money.rate) : '', other: s.money?.other ? String(s.money.other) : '',
    rows: s.lines.map((l) => ({ ...l, qty: str(l.qty), w: l.w ? str(l.w) : '', got: str(l.got), buy: str(s.money?.lines[l.id]?.buy), price: str(s.money?.lines[l.id]?.price) })),
  }
}

// Доставка и прочее делятся по весу (нет веса — поровну по штукам). Приехало меньше — затраты ложатся на то, что приехало.
function calc(e: Edit, items: Item[], pct: number) {
  const n = (v: string) => Number(v) || 0
  const got = e.recv || e.status === 'arrived'
  const weight = e.rows.reduce((t, r) => t + n(r.qty) * n(r.w), 0)
  const pcs = e.rows.reduce((t, r) => t + n(r.qty), 0)
  const delivery = (e.mode === 'kg' ? (n(e.rate) * weight) / 1000 : n(e.rate)) + n(e.other)
  const rows = e.rows.map((r) => {
    const price = r.item_id ? Number(items.find((i) => i.id === r.item_id)?.price ?? 0) : n(r.price)
    const cnt = got ? n(r.got) : n(r.qty)
    const share = weight ? (n(r.qty) * n(r.w)) / weight : pcs ? n(r.qty) / pcs : 0
    const one = r.buy !== '' && cnt ? (n(r.qty) * n(r.buy) + delivery * share) / cnt : null
    return { cnt, price, one, weight: n(r.qty) * n(r.w), miss: got && r.got !== '' ? n(r.qty) - n(r.got) : 0, profit: one !== null && price ? price * (1 - pct / 100) - one : null }
  })
  const buy = e.rows.reduce((t, r) => t + n(r.qty) * n(r.buy), 0)
  const revenue = rows.reduce((t, r) => t + r.cnt * r.price, 0)
  const full = e.rows.every((r, i) => r.buy !== '' && rows[i].price > 0)
  return { rows, weight, delivery, buy, revenue, cnt: rows.reduce((t, r) => t + r.cnt, 0), spent: buy + delivery, share: (revenue * pct) / 100, profit: full ? revenue * (1 - pct / 100) - buy - delivery : null }
}

const Steps = ({ now, onPick }: { now: number; onPick?: (i: number) => void }) => (
  <div className="ship-steps">
    {STEPS.map((t, i) => {
      const cls = i < now || now === 3 ? 'done' : i === now ? 'on' : ''
      return onPick && i < 3 ? (
        <button key={t} type="button" className={cls} aria-pressed={i === now} onClick={() => onPick(i)}><i />{t}</button>
      ) : (
        <span key={t} className={cls}><i />{t}</span>
      )
    })}
  </div>
)

export function MerchShipments({ period, start, onStarted, ships, items, branches, branch, boss, pct, reload }: { period: Period; start: string; onStarted: () => void; ships: Ship[]; items: Item[]; branches: { id: string; name: string }[]; branch: string; boss: boolean; pct: number; reload: () => void }) {
  const [edit, setEdit] = useState<Edit | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [again, setAgain] = useState(start) // открыть на раздаче: после приёмки или по кнопке «К раздаче»
  const [issue, setIssue] = useState<Linked | null>(null)
  const open = (e: Edit | null) => {
    setEdit(e)
    setDirty(false)
    scrollTo(0, 0)
  }

  useEffect(() => {
    const s = ships.find((x) => x.id === again && x.status === 'arrived')
    if (!s) return
    setAgain('')
    onStarted()
    open(toEdit(s))
  }, [ships, again])

  if (!edit) {
    // Даты отбирают только закрытые поставки (по дню приезда): то, что едет или раздают, видно всегда.
    const { t0, t1 } = rangeBounds(period)
    const shown = ships.filter((s) => stepOf(s) < 3 || (s.arrived_at && new Date(s.arrived_at) >= new Date(t0) && new Date(s.arrived_at) < new Date(t1)))
    const box = (title: string, list: Ship[]) => {
      const by = new Map<string, number>()
      for (const l of list.flatMap((s) => s.lines)) by.set(l.kind, (by.get(l.kind) ?? 0) + (l.got ?? l.qty))
      return (
        <section className="card ship-sum">
          <span className="muted">{title}</span>
          <b>{[...by.values()].reduce((a, b) => a + b, 0)} шт.</b>
          <div className="ship-its">
            {[...by].map(([k, n]) => (
              <span key={k}><MerchPic kind={k} />{k} {n}</span>
            ))}
          </div>
        </section>
      )
    }
    return (
      <div className="ship-list">
        <button className="btn" style={{ justifySelf: 'start' }} onClick={() => open({ seen: '', id: crypto.randomUUID(), isNew: true, branch: branch || (branches.length === 1 ? branches[0].id : ''), name: '', due: '', status: 'ordered', recv: false, mode: 'kg', rate: '', other: '', rows: [blank()] })}>
          <Icon name="plus" /> Новая поставка
        </button>
        <div className="ship-two">
          {box('В пути и заказано', shown.filter((s) => s.status !== 'arrived'))}
          {box('Приехало', shown.filter((s) => s.status === 'arrived'))}
        </div>
        {shown.map((s) => {
          const c = calc(toEdit(s), items, pct)
          return (
            <button key={s.id} className="card ship-card" onClick={() => open(toEdit(s))}>
              <div className="ship-row">
                <b>{s.name}</b>
                <span className="muted">{!branches.some((b) => branches.length === 1 && b.id === s.branch_id) && `${s.branch?.name} · `}{s.status === 'arrived' ? `приехала ${fmtDate(s.arrived_at)}` : s.due ? `ждём ${fmtDate(s.due)}` : 'дата не указана'}</span>
              </div>
              <Steps now={stepOf(s)} />
              <div className="ship-nums">
                <span>Штук <b>{c.cnt}</b></span>
                <span>Вес <b>{kg(c.weight)}</b></span>
                {s.status === 'arrived' && waiting(s).length > 0 && <span>Раздать <b>{pcs(waiting(s))}</b></span>}
                {boss && <span>Затраты <b>{money(c.spent)}</b></span>}
                {boss && <span className="ship-g">Прибыль <b className={(c.profit ?? 0) < 0 ? 'bad' : ''}>{c.profit === null ? '—' : money(c.profit)}</b></span>}
              </div>
            </button>
          )
        })}
        {!shown.length && <section className="card"><Empty text={ships.length ? 'За эти даты поставок нет' : 'Поставок пока нет'} /></section>}
      </div>
    )
  }

  const e = edit
  const arrived = e.status === 'arrived'
  const c = calc(e, items, pct)
  const ship = ships.find((s) => s.id === e.id)
  const lk = linked(ship)
  const wait = waiting(ship)
  const forLine = (r: Row) => lk.filter((o) => o.item_id === r.item_id && o.size === r.size.trim())
  const groups = [...new Map(e.rows.map((r) => [r.item_id + '|' + r.size, r])).values()]
  const free = groups.reduce((t, r) => t + e.rows.filter((x) => x.item_id === r.item_id && x.size === r.size).reduce((n, x) => n + (Number(x.got) || 0), 0) - pcs(forLine(r)), 0)
  const own = items.filter((i) => i.branch_id === e.branch)
  const set = (p: Partial<Edit>) => {
    setEdit({ ...e, ...p })
    setDirty(true)
  }
  const setRow = (id: string, p: Partial<Row>) => set({ rows: e.rows.map((r) => (r.id === id ? { ...r, ...p } : r)) })
  const num = (v: string) => (v === '' ? null : Number(v))

  async function run(f: () => Promise<unknown>, ok: string) {
    setBusy(true)
    const done = await act(f, ok).finally(() => setBusy(false))
    if (done) {
      open(null)
      reload()
    }
  }
  const save = async (status: string = e.status) => {
    if (!e.name.trim()) throw new Error('Напишите название поставки')
    // shortcut: между проверкой и записью остаётся доля секунды; если станет мешать — перенести проверку в save_merch_shipment
    if (!e.isNew && !arrived) {
      const now = must(await sb.from('merch_shipments').select('updated_at').eq('id', e.id).single()) as { updated_at: string }
      if (now.updated_at !== e.seen) {
        reload()
        throw new Error('Пока вы правили, поставка изменилась (новый или отменённый предзаказ). Откройте её заново')
      }
    }
    for (const r of e.rows) if (!r.item_id && !r.name.trim() && r.kind === 'Другое') throw new Error('Напишите, что за товар')
    must(
      await sb.rpc('save_merch_shipment', {
        p_id: e.id, p_branch: e.branch || null, p_name: e.name, p_due: e.due || null, p_status: status,
        p_lines: e.rows.map((r) => ({ id: r.id, item_id: r.item_id, kind: r.kind, name: r.name.trim() || r.kind, size: r.size, qty: num(r.qty), w: num(r.w) })),
        p_money: boss ? { mode: e.mode, rate: num(e.rate), other: num(e.other), lines: Object.fromEntries(e.rows.map((r) => [r.id, { buy: num(r.buy), price: r.item_id ? null : num(r.price) }])) } : null,
      }),
    )
  }
  const receive = () => {
    if (!confirm(`Принять ${c.cnt} шт.? Потом раздадите предзаказы, лишнее само уйдёт в остаток.`)) return
    run(async () => {
      await save()
      const { error } = await sb.rpc('receive_merch_shipment', { p_id: e.id, p_got: Object.fromEntries(e.rows.map((r) => [r.id, num(r.got)])) })
      if (error) {
        const now = must(await sb.from('merch_shipments').select('updated_at').eq('id', e.id).single()) as { updated_at: string }
        setEdit((x) => x && { ...x, seen: now.updated_at, isNew: false })
        throw error
      }
      setAgain(e.id)
    }, 'Поставка принята')
  }
  const pick = (i: number) => {
    if (i === 2) set({ recv: true, rows: e.rows.map((r) => ({ ...r, got: r.got || r.qty })) })
    else set({ status: i ? 'transit' : 'ordered', recv: false })
  }
  const inp = (r: Row, k: 'qty' | 'got' | 'w' | 'buy' | 'price', label: string, off = false) => (
    <label>
      {label}
      <input type="number" inputMode="decimal" min={0} placeholder="0" value={r[k]} disabled={off} onChange={(x) => setRow(r.id, { [k]: x.target.value })} />
    </label>
  )

  return (
    <div className="ship-list">
      <div className="ship-row">
        <button className="btn ghost" onClick={() => (!dirty || confirm('Выйти без сохранения?')) && open(null)}>Все поставки</button>
        <div className="merch-acts">
          {!e.isNew && !arrived && <button className="btn danger" disabled={busy} onClick={() => confirm(`Убрать поставку «${e.name}»?${lk.length ? ' Предзаказы из неё снова станут «Нужно заказать».' : ''}`) && run(() => save('cancelled'), 'Поставка убрана')}>Убрать</button>}
          {arrived && <button className="btn ghost" disabled={busy} onClick={() => confirm('Вернуть поставку в «Едет»? Лишнее снимется с остатка.') && run(async () => must(await sb.rpc('unreceive_merch_shipment', { p_id: e.id })), 'Поставка снова в пути')}>Вернуть в «Едет»</button>}
          {e.recv ? (
            <button className="btn" disabled={busy} onClick={receive}>Принять поставку</button>
          ) : (
            <button className="btn" disabled={busy} onClick={() => run(() => save(), 'Сохранено')}>Сохранить</button>
          )}
        </div>
      </div>

      <section className="card">
        <div className="form-grid" style={{ marginBottom: 14 }}>
          <Field label="Название или откуда">
            <input value={e.name} maxLength={120} placeholder="Например: футболки, январь" onChange={(x) => set({ name: x.target.value })} />
          </Field>
          <Field label="Когда ждём">
            <input type="date" value={e.due} onChange={(x) => set({ due: x.target.value })} />
          </Field>
          {(branches.length > 1 || !e.branch) && (
            <Field label="Филиал">
              <select value={e.branch} disabled={!e.isNew} onChange={(x) => set({ branch: x.target.value, rows: e.rows.map((r) => ({ ...r, item_id: null })) })}>
                <option value="">Выберите</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <Steps now={e.recv ? 2 : arrived && ship ? stepOf(ship) : ['ordered', 'transit', 'arrived'].indexOf(e.status)} onPick={arrived ? undefined : pick} />
        {e.recv && <p className="muted small" style={{ margin: '10px 0 0' }}>Впишите, сколько приехало на самом деле, и нажмите «Принять поставку».</p>}
      </section>

      {arrived && ship && (
        <section className="card ship-give">
          <h3>Раздать по предзаказам</h3>
          {lk.map((o) => (
            <div key={o.id} className={'ship-order' + (o.status === 'issued' ? ' off' : '')}>
              <span>
                <b>{o.buyer}</b>
                <small className="muted block">{o.item_name}{o.size && `, ${o.size}`}{o.qty > 1 && ` × ${o.qty}`} · {o.sale ? 'оплачен' : `оплата при выдаче, ${money(o.price * o.qty)}`}</small>
              </span>
              {o.status === 'issued' ? <span className="badge ok">Выдан</span> : <button className="btn sm" onClick={() => setIssue(o)}>Выдать</button>}
            </div>
          ))}
          <div className="merch-who">
            <span>
              {ship.stocked_at
                ? <>{wait.length ? <>Ждут выдачи: <b>{pcs(wait)} шт.</b>, они отложены. </> : lk.length ? 'Все предзаказы розданы. ' : 'Предзаказов в этой поставке не было. '}В остаток ушло: <b>{free} шт.</b></>
                : <>Осталось раздать: <b>{pcs(wait)} шт.</b> Потом лишнее само уйдёт в остаток: <b>{free} шт.</b></>}
            </span>
            {!ship.stocked_at && free > 0 && (
              <button className="btn ghost sm" disabled={busy} onClick={async () => {
                setBusy(true)
                const ok = await act(async () => must(await sb.rpc('stock_merch_shipment', { p_id: e.id })), 'Лишнее в остатке, предзаказы отложены').finally(() => setBusy(false))
                if (ok) reload()
              }}>Перенести лишнее сейчас</button>
            )}
          </div>
        </section>
      )}
      {issue && <IssueModal o={issue} onClose={() => setIssue(null)} onDone={() => { setIssue(null); reload() }} />}

      <section className="card">
        <h3>{arrived ? 'Что приехало' : 'Что везём'}</h3>
        {e.rows.map((r, i) => {
          const k = c.rows[i]
          return (
            <div key={r.id} className="ship-item">
              <div className="ship-line">
                <MerchPic kind={r.kind} />
                <label className="nm">
                  Товар
                  <select
                    value={r.item_id ?? r.kind}
                    disabled={arrived}
                    onChange={(x) => {
                      const it = own.find((o) => o.id === x.target.value)
                      setRow(r.id, it ? { item_id: it.id, kind: it.kind, name: it.name } : { item_id: null, kind: x.target.value, name: '' })
                    }}
                  >
                    {r.item_id && !own.some((o) => o.id === r.item_id) && <option value={r.item_id}>{r.name}</option>}
                    {own.length > 0 && (
                      <optgroup label="Уже есть в мерче">
                        {own.map((o) => (
                          <option key={o.id} value={o.id}>{o.name}</option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Новый товар">
                      {MERCH_KINDS.map((x) => (
                        <option key={x} value={x}>{x}</option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                <label>
                  Размер
                  <input value={r.size} maxLength={20} placeholder={sized(r.kind) ? '134' : 'Нет'} disabled={arrived} onChange={(x) => setRow(r.id, { size: x.target.value })} />
                </label>
                {inp(r, 'qty', 'Заказали', arrived)}
                {(e.recv || arrived) && inp(r, 'got', 'Приехало', arrived)}
                {boss && inp(r, 'buy', 'Закупка, ₸')}
                {inp(r, 'w', 'Вес 1 шт., г', arrived)}
                {boss && (r.item_id ? (
                  <label title="Меняется в карточке товара">
                    Продаём, ₸
                    <input value={k.price || ''} disabled />
                  </label>
                ) : inp(r, 'price', 'Продаём, ₸'))}
                <button className="icon-btn" aria-label={`Убрать: ${r.name || r.kind}`} disabled={arrived || e.rows.length < 2} onClick={() => set({ rows: e.rows.filter((x) => x.id !== r.id) })}>
                  <Icon name="x" />
                </button>
              </div>
              {!r.item_id && (
                <input className="ship-name" value={r.name} maxLength={120} disabled={arrived} aria-label="Название нового товара" placeholder={r.kind === 'Другое' ? 'Название: брелок, папаха, значок' : `Название, например: ${r.kind} с орлом`} onChange={(x) => setRow(r.id, { name: x.target.value })} />
              )}
              <div className="ship-nums">
                <span>Вес <b>{kg(k.weight)}</b></span>
                {!arrived && pcs(forLine(r)) > 0 && <span>По предзаказам <b>{pcs(forLine(r))}</b>, лишних <b>{Math.max(0, k.cnt - pcs(forLine(r)))}</b></span>}
                {k.miss > 0 && <span className="ship-bad">Не хватает <b>{k.miss} шт.</b></span>}
                {k.miss < 0 && <span>Лишних <b>{-k.miss} шт.</b></span>}
                {boss && k.one !== null && <span>Себестоимость 1 шт. <b>{money(k.one)}</b></span>}
                {boss && k.profit !== null && <span className="ship-g">Прибыль с 1 шт. <b className={k.profit < 0 ? 'bad' : ''}>{money(k.profit)}</b></span>}
              </div>
            </div>
          )
        })}
        {!arrived && (
          <button className="btn ghost" style={{ marginTop: 14 }} onClick={() => set({ rows: [...e.rows, { ...blank(), ...(e.rows.length ? { kind: e.rows[e.rows.length - 1].kind, item_id: e.rows[e.rows.length - 1].item_id, name: e.rows[e.rows.length - 1].name, w: e.rows[e.rows.length - 1].w, buy: e.rows[e.rows.length - 1].buy, price: e.rows[e.rows.length - 1].price } : {}) }] })}>
            <Icon name="plus" /> Ещё товар или размер
          </button>
        )}
      </section>

      <div className={boss ? 'ship-two' : ''}>
        {boss && (
          <section className="card" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
            <h3 style={{ margin: 0 }}>Доставка</h3>
            <div className="merch-opt">
              <button className={e.mode === 'kg' ? 'on' : ''} aria-pressed={e.mode === 'kg'} onClick={() => set({ mode: 'kg', rate: '' })}>Цена за кг</button>
              <button className={e.mode === 'all' ? 'on' : ''} aria-pressed={e.mode === 'all'} onClick={() => set({ mode: 'all', rate: '' })}>Вся сумма</button>
            </div>
            <Field label={e.mode === 'kg' ? 'За 1 кг, ₸' : 'За всю доставку, ₸'}>
              <input type="number" inputMode="numeric" min={0} placeholder="0" value={e.rate} onChange={(x) => set({ rate: x.target.value })} />
            </Field>
            <Field label="Прочее: таможня, упаковка, ₸">
              <input type="number" inputMode="numeric" min={0} placeholder="0" value={e.other} onChange={(x) => set({ other: x.target.value })} />
            </Field>
          </section>
        )}
        <section className="card">
          <h3>Итог поставки</h3>
          <div className="ship-tot">
            <div><span>Штук</span><b>{c.cnt}</b></div>
            {boss && (
              <>
                <div><span>Общий вес</span><b>{kg(c.weight)}</b></div>
                <div><span>Закупка</span><b>{money(c.buy)}</b></div>
                <div><span>Доставка и прочее</span><b>{money(c.delivery)}</b></div>
                <div><span>Все затраты</span><b>{money(c.spent)}</b></div>
                <div><span>Продадим на</span><b>{money(c.revenue)}</b></div>
                <div><span>Управляющей {pct}%</span><b>{money(c.share)}</b></div>
              </>
            )}
            {boss ? (
              <div className="ship-g"><span>Прибыль, если продать всё</span><b className={(c.profit ?? 0) < 0 ? 'bad' : ''}>{c.profit === null ? '—' : money(c.profit)}</b></div>
            ) : (
              <div><span>Общий вес</span><b>{kg(c.weight)}</b></div>
            )}
          </div>
          {boss && c.profit === null && <p className="muted small" style={{ margin: '8px 0 0' }}>Впишите закупку и цену продажи у каждого товара — прибыль посчитается.</p>}
        </section>
      </div>
    </div>
  )
}
