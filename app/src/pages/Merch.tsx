import { useEffect, useState } from 'react'
import { sb, errText } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, fetchAll, State, PageHead, Empty, Modal, Field, Icon, act, toast, money, fmtDateTime, DateRange, TZ } from '../lib/ui'
import { loadBranches, METHODS, rangeBounds, thisPeriod } from '../lib/refs'
import { uploadPhoto } from '../lib/photo'
import { MERCH_KINDS, MerchPic } from './MerchPic'
import { MerchShipments, type Ship } from './MerchShipments'
import { MerchOrders, orderState, type Order } from './MerchOrders'
import { MerchReport, monthName, monthPeriod, reportMonths } from './MerchReport'

// Мерч (0057): товары по филиалам, продажа с остатком, отмена без удаления. Пока — директор и управляющий.
// Порядок вкладок (31.12): Предзаказы → Поставки → Остаток → Продажи → Отчёт.
// Себестоимость (merch_costs, 0058) отдаёт база только директору. Предзаказы — merch_orders, поставки — MerchShipments (0059).
// 15% (crm_settings.merch_percent) со всех продаж — управляющему; начисление считает база (salary_preview).
export type Item = { id: string; branch_id: string; kind: string; name: string; price: number; stock: Record<string, number>; photo_url: string | null; branch: { name: string } | null; weight_g: number | null; cost: { cost: number } | null }
export type Sale = { id: string; item_id: string; branch_id: string; item_name: string; size: string; qty: number; amount: number; method: string; buyer: string | null; sold_at: string; status: 'active' | 'cancelled'; seller: { full_name: string } | null; branch: { name: string } | null; cost: { cost: number } | null; order: { status: string } | null; item: { kind: string; weight_g: number | null } | null }
type Draft = { id?: string; key: string; kind: string; name: string; price: string; cost: string; weight: string; branch: string; rows: [string, string][]; photo: string | null; buyer: string; student: string | null; size: string; method: string }
type Sell = { item: Item; size: string; qty: number; method: string; buyer: string; student: string | null; key: string }
const SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']
const TABS = [['orders', 'Предзаказы'], ['ships', 'Поставки'], ['items', 'Остаток'], ['sales', 'Продажи'], ['report', 'Отчёт']] as const
export const sized = (kind: string) => kind === 'Футболка' || kind === 'Худи'
const left = (i: Item) => Object.values(i.stock).reduce((t, n) => t + n, 0)
const sizeRank = (s: string) => SIZES.indexOf(s) + 1 || 99 + (parseFloat(s) || 0)
export const bySize = (s: Record<string, number>) => Object.entries(s).sort((a, b) => sizeRank(a[0]) - sizeRank(b[0]))

export default function Merch() {
  const boss = useMe().role === 'director'
  const [view, setView] = useState<'orders' | 'ships' | 'items' | 'sales' | 'report'>('orders')
  const [branchF, setBranchF] = useState('')
  const [kind, setKind] = useState('')
  const [period, setPeriod] = useState(thisPeriod())
  const [draft, setDraft] = useState<Draft | null>(null)
  const [sell, setSell] = useState<Sell | null>(null)
  const [shipFor, setShipFor] = useState('')
  const [orderFor, setOrderFor] = useState<Item | null>(null)
  const [busy, setBusy] = useState(false)

  // Открываем на последнем месяце, где были продажи: в начале месяца раздел иначе весь в нулях.
  useEffect(() => {
    sb.from('merch_sales').select('sold_at').eq('status', 'active').order('sold_at', { ascending: false }).limit(1).maybeSingle().then(({ data: last }) => {
      const m = last && new Date(last.sold_at).toLocaleDateString('sv-SE', { timeZone: TZ }).slice(0, 7)
      if (m && m < thisPeriod().from.slice(0, 7)) setPeriod(monthPeriod(m))
    })
  }, [])

  const { data, loading, error, reload } = useLoad(async () => {
    const { t0, t1 } = rangeBounds(period)
    const [items, sales, allBranches, settings, orders, ships] = await Promise.all([
      sb.from('merch_items').select('id, branch_id, kind, name, price, stock, photo_url, weight_g, branch:branches(name), cost:merch_costs(cost)').eq('is_active', true).order('created_at', { ascending: false }).then(must),
      fetchAll((a, b) => sb.from('merch_sales').select('id, item_id, branch_id, item_name, size, qty, amount, method, buyer, sold_at, status, seller:profiles!merch_sales_sold_by_fkey(full_name), branch:branches(name), cost:merch_sale_costs(cost), order:merch_orders(status), item:merch_items(kind, weight_g)').gte('sold_at', t0).lt('sold_at', t1).order('sold_at', { ascending: false }).order('id').range(a, b)),
      loadBranches(),
      sb.from('crm_settings').select('key, value').in('key', ['merch_percent', 'merch_branch']).then(must),
      fetchAll((a, b) => sb.from('merch_orders').select('id, item_id, branch_id, item_name, size, qty, price, buyer, created_at, sale:merch_sales(method), student:students(parent:parents(phone)), shipment:merch_shipments(id, status)').eq('status', 'waiting').order('created_at').order('id').range(a, b)),
      fetchAll((a, b) => sb.from('merch_shipments').select('id, branch_id, name, status, due, lines, arrived_at, stocked_at, updated_at, branch:branches(name), orders:merch_orders(id, item_id, size, qty, price, buyer, status, item_name, created_at, sale:merch_sales(method)), money:merch_shipment_money(mode, rate, other, lines)').neq('status', 'cancelled').order('created_at', { ascending: false }).order('id').range(a, b)),
    ])
    const set = Object.fromEntries((settings as { key: string; value: unknown }[]).map((x) => [x.key, x.value]))
    // Мерч хранится в одном филиале (0063); нет настройки — в любом, как раньше.
    const branches = set.merch_branch ? allBranches.filter((b) => b.id === set.merch_branch) : allBranches
    return { items: items as unknown as Item[], sales: sales as unknown as Sale[], orders: orders as unknown as Order[], ships: ships as unknown as Ship[], branches, pct: Number(set.merch_percent ?? 0) }
  }, [period.from, period.to])

  const inB = (x: { branch_id: string }) => !branchF || x.branch_id === branchF
  const items = (data?.items ?? []).filter((i) => inB(i) && (!kind || i.kind === kind))
  const sales = (data?.sales ?? []).filter(inB)
  const live = sales.filter((s) => s.status === 'active')
  const sum = live.reduce((t, s) => t + Number(s.amount), 0)
  const pct = data?.pct ?? 0
  const orders = (data?.orders ?? []).filter(inB)
  const waits = (i: Item) => (data?.orders ?? []).filter((o) => o.item_id === i.id).reduce((t, o) => t + o.qty, 0)
  const states = orderState(data?.orders ?? [], data?.items ?? [])
  const cogs = live.reduce((t, s) => t + (Number(s.cost?.cost) || 0) * s.qty, 0)
  const noCost = live.filter((s) => !s.cost).length
  const kinds = [...MERCH_KINDS, ...new Set((data?.items ?? []).map((i) => i.kind).filter((k) => !MERCH_KINDS.includes(k)))]

  const pcs = (n: number) => `${n} шт.`
  const shipsB = (data?.ships ?? []).filter(inB)
  const way = shipsB.filter((s) => s.status !== 'arrived').flatMap((s) => s.lines).reduce((t, l) => t + l.qty, 0)
  const give = orders.filter((o) => o.shipment?.status === 'arrived').reduce((t, o) => t + o.qty, 0)
  const count = {
    orders: pcs(orders.reduce((t, o) => t + o.qty, 0)),
    ships: [way || !give ? `${pcs(way)} везём` : '', give ? `${pcs(give)} раздать` : ''].filter(Boolean).join(', '),
    items: pcs((data?.items ?? []).filter(inB).reduce((t, i) => t + left(i), 0)),
    sales: pcs(live.reduce((t, s) => t + s.qty, 0)),
    report: boss ? money(sum - (sum * pct) / 100 - cogs) : 'итоги',
  }

  async function run(f: () => Promise<void>) {
    setBusy(true)
    await f().finally(() => setBusy(false))
  }
  const openNew = () => setDraft({ key: crypto.randomUUID(), kind: 'Футболка', name: '', price: '', cost: '', weight: '', branch: branchF || (data?.branches.length === 1 ? data.branches[0].id : ''), rows: [['', '']], photo: null, buyer: '', student: null, size: '', method: 'kaspi' })
  const openEdit = (i: Item) => setDraft({ id: i.id, key: i.id, kind: i.kind, name: i.name, price: String(i.price), cost: i.cost ? String(i.cost.cost) : '', weight: i.weight_g ? String(i.weight_g) : '', branch: i.branch_id, rows: bySize(i.stock).map(([k, v]) => [k, String(v)]), photo: i.photo_url, buyer: '', student: null, size: '', method: 'kaspi' })
  // Размеры, из которых можно сразу продать ученику; если выбранного уже нет — первый.
  const ready = (draft?.rows ?? []).filter(([, n]) => Number(n) > 0).map(([z]) => z.trim())
  const size = ready.includes(draft?.size ?? '') ? draft!.size : ready[0]

  async function save() {
    if (!draft) return
    const ok = await act(async () => {
      const name = draft.name.trim()
      const price = Number(draft.price)
      if (!name) throw new Error('Напишите название')
      if (!(price > 0)) throw new Error('Укажите цену')
      if (Number(draft.cost) < 0) throw new Error('Себестоимость не может быть меньше нуля')
      if (!draft.branch) throw new Error('Выберите филиал')
      const stock: Record<string, number> = {}
      for (const [z0, raw] of draft.rows) {
        const z = z0.trim()
        if (!z && raw === '') continue
        const n = Number(raw || 0)
        if (!Number.isInteger(n) || n < 0) throw new Error('Количество — целое число')
        if (!z && (sized(draft.kind) || draft.rows.length > 1)) throw new Error('Впишите размер')
        if (Object.keys(stock).some((k) => k.toLowerCase() === z.toLowerCase())) throw new Error(`Размер ${z} вписан дважды`)
        stock[z] = n
      }
      if (!Object.keys(stock).length) throw new Error('Укажите, сколько штук есть')
      if (draft.buyer.trim() && !draft.student) throw new Error('Выберите ученика из списка или очистите поле')
      if (draft.student && size === undefined) throw new Error('Чтобы продать, нужна хотя бы 1 штука')
      const row = { kind: draft.kind, name, price, branch_id: draft.branch, stock, photo_url: draft.photo, weight_g: Number(draft.weight) || null }
      // shortcut: правка перезаписывает остаток целиком; если товар в эту же минуту продали, остаток надо поправить ещё раз
      must(draft.id ? await sb.from('merch_items').update(row).eq('id', draft.id) : await sb.from('merch_items').insert({ id: draft.key, ...row }))
      const was = data?.items.find((i) => i.id === draft.id)?.cost?.cost
      if (boss && draft.cost !== (was === undefined ? '' : String(was))) must(await sb.rpc('set_merch_cost', { p_item: draft.key, p_cost: draft.cost === '' ? null : Number(draft.cost) }))
      if (!draft.student) return
      const { error } = await sb.rpc('sell_merch', { p_item: draft.key, p_size: size, p_qty: 1, p_method: draft.method, p_student: draft.student, p_buyer: draft.buyer, p_key: draft.key })
      if (error) toast(`Товар добавлен, но продажа не записана: ${errText(error)}. Нажмите «Продать» на карточке`, true)
      else toast(`Добавлено и продано: ${draft.buyer}`)
    }, draft.id ? 'Сохранено' : draft.student ? undefined : 'Товар добавлен')
    if (ok) {
      setDraft(null)
      reload()
    }
  }

  async function hide() {
    if (!draft?.id || !confirm(`Убрать «${draft.name}» из товаров? Прошлые продажи останутся.`)) return
    if (await act(async () => must(await sb.from('merch_items').update({ is_active: false }).eq('id', draft.id!)), 'Товар убран')) {
      setDraft(null)
      reload()
    }
  }

  async function doSell() {
    if (!sell) return
    const ok = await act(async () => {
      const row = { p_item: sell.item.id, p_size: sell.size, p_qty: sell.qty, p_method: sell.method, p_student: sell.student, p_buyer: sell.buyer, p_key: sell.key }
      must(await sb.rpc('sell_merch', row))
    }, `Продано: ${sell.item.name}`)
    if (ok) {
      setSell(null)
      reload()
    }
  }

  async function cancel(s: Sale) {
    if (!confirm(`Отменить продажу «${s.item_name}» на ${money(s.amount)}?${s.order?.status === 'waiting' ? ' Предзаказ тоже отменится.' : ' Товар вернётся в остаток.'}`)) return
    if (await act(async () => must(await sb.rpc('cancel_merch_sale', { p_sale: s.id })), 'Продажа отменена')) reload()
  }

  return (
    <>
      <PageHead title="Мерч" sub="Товары студии: продажа и остатки">
        <button className="btn" onClick={openNew} disabled={!data}>
          <Icon name="plus" /> Добавить мерч
        </button>
      </PageHead>
      <div className="merch-flow" role="tablist">
        {TABS.map(([k, t], i) => (
          <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => { if (k === 'report') setPeriod(monthPeriod(period.to.slice(0, 7))); setView(k) }}>
            {i + 1}. {t}
            <small>{data ? count[k] : '…'}</small>
          </button>
        ))}
      </div>
      <div className="toolbar" style={{ alignItems: 'center' }}>
        {(data?.branches.length ?? 0) > 1 && (
          <select value={branchF} onChange={(e) => setBranchF(e.target.value)} aria-label="Филиал">
            <option value="">Все филиалы</option>
            {data!.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        {view === 'sales' && <DateRange value={period} onChange={setPeriod} />}
        {view === 'report' && (
          <select value={period.from.slice(0, 7)} onChange={(e) => setPeriod(monthPeriod(e.target.value))} aria-label="Месяц">
            {reportMonths().map((m) => (
              <option key={m} value={m}>{monthName(m)}</option>
            ))}
          </select>
        )}
        {view === 'ships' && (
          <span className="month-nav period">
            <span className="period-dates">
              <input type="date" value={period.from} max={period.to} onChange={(e) => e.target.value && setPeriod({ ...period, from: e.target.value })} aria-label="С даты" />
              <span>—</span>
              <input type="date" value={period.to} min={period.from} onChange={(e) => e.target.value && setPeriod({ ...period, to: e.target.value })} aria-label="По дату" />
            </span>
          </span>
        )}
      </div>
      <State loading={loading && !data} error={error}>
        {view === 'items' ? (
          <>
            {!!data?.items.length && (
              <div className="chips" style={{ margin: 0 }}>
                {['', ...kinds].map((k) => (
                  <button key={k} className={'btn ghost sm' + (kind === k ? ' on' : '')} aria-pressed={kind === k} onClick={() => setKind(k)}>
                    {k || 'Все'}
                  </button>
                ))}
              </div>
            )}
            <div className="merch-grid">
              {items.map((i) => {
                const n = left(i)
                return (
                  <article key={i.id} className="card merch">
                    <button className="merch-ph" onClick={() => openEdit(i)} aria-label={`Изменить: ${i.name}`}>
                      {i.photo_url ? <img src={i.photo_url} alt="" loading="lazy" /> : <MerchPic kind={i.kind} />}
                      {n === 0 ? <span className="badge bad">Закончилось{waits(i) > 0 && `, ждут ${waits(i)}`}</span> : waits(i) > 0 ? <span className="badge warn-b">Ждут {waits(i)}</span> : n <= 3 && <span className="badge warn-b">Осталось {n}</span>}
                    </button>
                    <div className="merch-bd">
                      <div>
                        <h3>{i.name}</h3>
                        {!branchF && (data?.branches.length ?? 0) > 1 && <small className="muted">{i.branch?.name}</small>}
                      </div>
                      <div className="merch-sz">
                        {bySize(i.stock).map(([s, q]) => (
                          <span key={s} className={q ? '' : 'no'}>
                            {s || 'В наличии'} <small>{q}</small>
                          </span>
                        ))}
                      </div>
                      {boss && (
                        <small className="merch-cost">
                          <span className="muted">{i.cost ? `Себест. ${money(i.cost.cost)}` : 'Себестоимость не указана'}</span>
                          {i.cost && <b className={i.price * (1 - pct / 100) < i.cost.cost ? 'bad' : ''}>{money(i.price * (1 - pct / 100) - i.cost.cost)} с 1 шт.</b>}
                        </small>
                      )}
                      <div className="merch-ft">
                        <b>{money(i.price)}</b>
                        <button className="btn sm" disabled={!n} onClick={() => setSell({ item: i, size: bySize(i.stock).find(([, q]) => q)![0], qty: 1, method: 'kaspi', buyer: '', student: null, key: crypto.randomUUID() })}>
                          Продать
                        </button>
                        <button className="btn ghost sm" onClick={() => { setOrderFor(i); setView('orders') }}>
                          Предзаказ
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
              <button className="card merch-new" onClick={openNew}>
                <Icon name="plus" size={30} /> Добавить мерч
              </button>
            </div>
          </>
        ) : view === 'ships' ? (
          <MerchShipments period={period} start={shipFor} onStarted={() => setShipFor('')} ships={shipsB} items={data?.items ?? []} branches={data?.branches ?? []} branch={branchF} boss={boss} pct={pct} reload={reload} />
        ) : view === 'orders' ? (
          <MerchOrders orders={orders} states={states} items={data?.items ?? []} branches={data?.branches ?? []} branch={branchF} boss={boss} pct={pct} start={orderFor} onStarted={() => setOrderFor(null)} onShipped={() => setView('ships')} toShips={(id) => { setShipFor(id); setView('ships') }} reload={reload} />
        ) : view === 'report' ? (
          <MerchReport items={data?.items ?? []} branch={branchF} sales={live} month={period.from.slice(0, 7)} boss={boss} pct={pct} reload={reload} />
        ) : (
          <>
            {boss ? (
              <div className="kpis k4 merch-k">
                <div className="card kpi"><span>Продано, {live.reduce((t, s) => t + s.qty, 0)} шт.</span><b>{money(sum)}</b></div>
                <div className="card kpi"><span>Себестоимость</span><b>{money(cogs)}</b>{noCost > 0 && <small className="muted">не указана у продаж: {noCost}</small>}</div>
                <div className="card kpi"><span>Управляющей {pct}%</span><b>{money((sum * pct) / 100)}</b></div>
                <div className="card kpi"><span>Чистая прибыль</span><b>{money(sum - (sum * pct) / 100 - cogs)}</b></div>
              </div>
            ) : (
              <div className="kpis">
                <div className="card kpi"><span>Ваши {pct}% с мерча</span><b>{money((sum * pct) / 100)}</b></div>
              </div>
            )}
            {sales.length ? (
              <section className="card flush">
                <div className="table-wrap">
                  <table className="merch-sales">
                    <thead>
                      <tr><th>Когда</th><th>Товар</th><th>Кому</th><th>Способ</th><th>Кто продал</th><th className="num">Сумма</th><th /></tr>
                    </thead>
                    <tbody>
                      {sales.map((s) => (
                        <tr key={s.id} className={s.status === 'cancelled' ? 'off' : undefined}>
                          <td>{fmtDateTime(s.sold_at)}</td>
                          <td>
                            <b>{s.item_name}{s.size && `, ${s.size}`}{s.qty > 1 && ` × ${s.qty}`}</b>
                            <small className="muted block">{s.branch?.name}{s.order && (s.order.status === 'waiting' ? ' · предзаказ, ещё не выдан' : ' · по предзаказу')}</small>
                          </td>
                          <td>{s.buyer ?? '—'}</td>
                          <td>{METHODS[s.method]}</td>
                          <td>{s.seller?.full_name ?? '—'}</td>
                          <td className="num"><b>{money(s.amount)}</b></td>
                          <td className="act">
                            {s.status === 'cancelled' ? <span className="badge">Отменено</span> : <button className="btn ghost sm" onClick={() => cancel(s)}>Отменить</button>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : (
              <section className="card"><Empty text="За эти даты мерч не продавали" /></section>
            )}
          </>
        )}
      </State>

      {draft && (
        <Modal
          title={draft.id ? 'Изменить товар' : 'Добавить мерч'}
          onClose={() => setDraft(null)}
          footer={
            <>
              {draft.id && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={hide}>Убрать</button>}
              <button className="btn ghost" onClick={() => setDraft(null)}>Отмена</button>
              <button className="btn" disabled={busy} onClick={() => run(save)}>{draft.id ? 'Сохранить' : draft.student ? 'Добавить и продать' : 'Добавить'}</button>
            </>
          }
        >
          <div className="merch-types">
            {MERCH_KINDS.map((k) => (
              <button key={k} className={draft.kind === k ? 'on' : ''} aria-pressed={draft.kind === k} onClick={() => setDraft({ ...draft, kind: k })}>
                <MerchPic kind={k} />
                {k}
              </button>
            ))}
          </div>
          <div className="form-grid">
            <Field label={draft.kind === 'Другое' ? 'Что это? Напишите название' : 'Название'}>
              <input value={draft.name} maxLength={120} placeholder={draft.kind === 'Другое' ? 'Например: папаха, значок' : `${draft.kind} с орлом`} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Цена, ₸">
              <input type="number" inputMode="numeric" min={1} value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
            </Field>
            {boss && (
              <Field label="Себестоимость за 1 шт., ₸" hint={draft.cost !== '' && Number(draft.price) > 0 ? `Прибыль с 1 шт. после ${pct}% управляющей: ${money(Number(draft.price) * (1 - pct / 100) - Number(draft.cost))}` : 'Видит только директор. После поставки подставится сама'}>
                <input type="number" inputMode="numeric" min={0} value={draft.cost} onChange={(e) => setDraft({ ...draft, cost: e.target.value })} />
              </Field>
            )}
            <div className="field full">
              <div className="merch-row small">
                <span>{sized(draft.kind) ? 'Размер (впишите)' : 'Размер, если есть'}</span>
                <span>Сколько штук</span>
              </div>
              {draft.rows.map(([z, n], i) => {
                const set = (row: [string, string]) => setDraft({ ...draft, rows: draft.rows.map((x, j) => (j === i ? row : x)) })
                return (
                  <div key={i} className="merch-row">
                    <input value={z} maxLength={20} placeholder={sized(draft.kind) ? '134, 42, XL' : 'Без размера'} aria-label={`Размер, строка ${i + 1}`} onChange={(e) => set([e.target.value, n])} />
                    <input type="number" inputMode="numeric" min={0} placeholder="0" value={n} aria-label={`Сколько штук, строка ${i + 1}`} onChange={(e) => set([z, e.target.value])} />
                    <button className="icon-btn" aria-label={`Убрать размер, строка ${i + 1}`} disabled={draft.rows.length < 2} onClick={() => setDraft({ ...draft, rows: draft.rows.filter((_, j) => j !== i) })}>
                      <Icon name="x" />
                    </button>
                  </div>
                )
              })}
              <button className="btn ghost sm" style={{ justifySelf: 'start', alignSelf: 'start', minHeight: 44 }} onClick={() => setDraft({ ...draft, rows: [...draft.rows, ['', '']] })}>
                <Icon name="plus" /> Ещё размер
              </button>
            </div>
            <Field label="Вес 1 шт., г">
              <input type="number" inputMode="decimal" min={0} placeholder="0" value={draft.weight} onChange={(e) => setDraft({ ...draft, weight: e.target.value })} />
            </Field>
            {data?.branches.length !== 1 && (
              <Field label="Филиал">
                <select value={draft.branch} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, branch: e.target.value })}>
                  <option value="">Выберите</option>
                  {data?.branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Фото" hint={draft.photo ? 'Фото загружено' : 'Необязательно. Без фото будет рисунок с орлом'}>
              <input
                type="file"
                accept="image/*"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) run(async () => {
                    await act(async () => {
                      const url = await uploadPhoto('merch', draft.key, f)
                      setDraft((d) => d && { ...d, photo: url })
                    }, 'Фото загружено')
                  })
                }}
              />
            </Field>
          </div>
          {!draft.id && (
            <div className="merch-to">
              <h4>Кому: ученик</h4>
              <p className="muted small">Можно не заполнять, если товар просто на продажу</p>
              <Buyer label="Телефон родителя, лицевой счёт или имя" value={draft.buyer} picked={!!draft.student} onChange={(buyer, student) => setDraft((d) => d && { ...d, buyer, student })} />
              {draft.student && (
                <>
                  {ready.some(Boolean) && (
                    <div className="field">
                      <span>Какой размер берёт</span>
                      <div className="merch-opt">
                        {ready.map((z) => (
                          <button key={z} className={size === z ? 'on' : ''} aria-pressed={size === z} onClick={() => setDraft({ ...draft, size: z })}>{z || 'Без размера'}</button>
                        ))}
                      </div>
                    </div>
                  )}
                  <PayWay value={draft.method} onChange={(method) => setDraft({ ...draft, method })} />
                  <div className="merch-tot">
                    <span>К оплате, 1 шт.</span>
                    <b>{money(Number(draft.price) || 0)}</b>
                  </div>
                </>
              )}
            </div>
          )}
        </Modal>
      )}

      {sell && (
        <Modal
          title={`Продать: ${sell.item.name}`}
          onClose={() => setSell(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setSell(null)}>Отмена</button>
              <button className="btn" disabled={busy} onClick={() => run(doSell)}>Продать</button>
            </>
          }
        >
          {sell.size !== '' && (
            <div className="field" style={{ marginBottom: 14 }}>
              <span>Размер</span>
              <div className="merch-opt">
                {bySize(sell.item.stock).map(([s, q]) => (
                  <button key={s} className={sell.size === s ? 'on' : ''} disabled={!q} onClick={() => setSell({ ...sell, size: s, qty: 1 })}>
                    {s}
                    <small className="muted block">{q} шт.</small>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="form-grid">
            <div className="field">
              <span>Количество</span>
              <div className="merch-opt">
                <button aria-label="Меньше" disabled={sell.qty <= 1} onClick={() => setSell({ ...sell, qty: sell.qty - 1 })}>−</button>
                <b className="on">{sell.qty}</b>
                <button aria-label="Больше" disabled={sell.qty >= sell.item.stock[sell.size]} onClick={() => setSell({ ...sell, qty: sell.qty + 1 })}>+</button>
              </div>
            </div>
            <PayWay value={sell.method} onChange={(method) => setSell({ ...sell, method })} />
            <div className="full">
              <Buyer label="Кому: телефон, лицевой счёт или имя (можно не указывать)" value={sell.buyer} picked={!!sell.student} onChange={(buyer, student) => setSell((s) => s && { ...s, buyer, student })} />
            </div>
          </div>
          <div className="merch-tot">
            <span>К оплате</span>
            <b>{money(sell.item.price * sell.qty)}</b>
          </div>
        </Modal>
      )}
    </>
  )
}

export const PayWay = ({ value, onChange, later }: { later?: boolean; value: string; onChange: (m: string) => void }) => (
  <div className="field">
    <span>Оплата</span>
    <div className="merch-opt">
      {[...(later ? [''] : []), 'kaspi', 'cash', 'transfer'].map((m) => (
        <button key={m} className={value === m ? 'on' : ''} aria-pressed={value === m} onClick={() => onChange(m)}>{m ? METHODS[m] : 'При выдаче'}</button>
      ))}
    </div>
  </div>
)

// Покупатель: ученик из базы (телефон родителя, лицевой счёт или имя) либо просто имя.
type Hit = { id: string; full_name: string; account_no: number; branch: { name: string } | null; parent: { full_name: string; phone: string } | null }
export function Buyer({ label, value, picked, onChange }: { label: string; value: string; picked: boolean; onChange: (name: string, student: string | null) => void }) {
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [who, setWho] = useState<Hit | null>(null)
  useEffect(() => {
    const q = value.trim()
    setHits(null)
    if (picked || q.length < 2) return
    const phone = /^[\d\s()+-]+$/.test(q) && !/^\d{5}$/.test(q)
    const digits = q.replace(/\D/g, '').replace(/^[78]/, '')
    if (phone && digits.length < 4) return
    let off = false
    const t = setTimeout(async () => {
      const base = sb.from('students').select(`id, full_name, account_no, branch:branches(name), parent:parents${phone ? '!inner' : ''}(full_name, phone)`)
      const { data, error } = await (phone
        ? base.ilike('parent.phone_norm', `%${digits}%`)
        : /^\d{5}$/.test(q)
          ? base.eq('account_no', Number(q))
          : base.ilike('full_name', `%${q.replace(/[%_\\]/g, '')}%`)
      ).order('full_name').limit(6)
      if (off) return
      if (error) toast('Не удалось найти ученика', true)
      else setHits(data as unknown as Hit[])
    }, 300)
    return () => {
      off = true
      clearTimeout(t)
    }
  }, [value, picked])
  if (picked && who)
    return (
      <div className="merch-who">
        <span>
          <b>{who.full_name}</b>
          <small className="muted block">счёт {who.account_no} · {who.branch?.name}</small>
          {who.parent && <small className="muted block">{who.parent.full_name} · <span style={{ whiteSpace: 'nowrap' }}>{who.parent.phone}</span></small>}
        </span>
        <button className="btn ghost sm" onClick={() => onChange('', null)}>Сменить</button>
      </div>
    )
  return (
    <>
      <Field label={label}>
        <input value={value} maxLength={120} autoComplete="off" placeholder="+7 700 000 00 00" onChange={(e) => onChange(e.target.value, null)} />
      </Field>
      {hits && (
        <div className="pick-list merch-hits">
          {hits.length ? (
            hits.map((h) => (
              <button key={h.id} onClick={() => { setWho(h); onChange(h.full_name, h.id) }}>
                <b>{h.full_name}</b>
                <small className="muted">счёт {h.account_no} · {h.branch?.name}{h.parent && ` · ${h.parent.full_name}`}</small>
              </button>
            ))
          ) : (
            <span className="muted small">Такого ученика нет</span>
          )}
        </div>
      )}
    </>
  )
}
