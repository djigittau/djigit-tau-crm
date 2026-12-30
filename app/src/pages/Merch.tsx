import { useEffect, useState } from 'react'
import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, fetchAll, State, PageHead, Empty, Modal, Field, Icon, act, toast, money, fmtDateTime, DateRange } from '../lib/ui'
import { loadBranches, METHODS, rangeBounds, thisPeriod } from '../lib/refs'
import { uploadPhoto } from '../lib/photo'
import { MERCH_KINDS, MerchPic } from './MerchPic'

// Мерч (0057): товары по филиалам, продажа с остатком, отмена без удаления. Пока — директор и управляющий.
// 15% (crm_settings.merch_percent) со всех продаж — управляющему; начисление считает база (salary_preview).
type Item = { id: string; branch_id: string; kind: string; name: string; price: number; stock: Record<string, number>; photo_url: string | null; branch: { name: string } | null }
type Sale = { id: string; branch_id: string; item_name: string; size: string; qty: number; amount: number; method: string; buyer: string | null; sold_at: string; status: 'active' | 'cancelled'; seller: { full_name: string } | null; branch: { name: string } | null }
type Draft = { id?: string; key: string; kind: string; name: string; price: string; branch: string; stock: Record<string, string>; photo: string | null }
type Sell = { item: Item; size: string; qty: number; method: string; buyer: string; student: string | null; key: string }
const SIZES = ['XS', 'S', 'M', 'L', 'XL']
const sized = (kind: string) => kind === 'Футболка' || kind === 'Худи'
const left = (i: Item) => Object.values(i.stock).reduce((t, n) => t + n, 0)
const sizeRank = (s: string) => (SIZES.indexOf(s) + 1 || 99)
const bySize = (s: Record<string, number>) => Object.entries(s).sort((a, b) => sizeRank(a[0]) - sizeRank(b[0]))

export default function Merch() {
  const boss = useMe().role === 'director'
  const [view, setView] = useState<'items' | 'sales'>('items')
  const [branchF, setBranchF] = useState('')
  const [kind, setKind] = useState('')
  const [period, setPeriod] = useState(thisPeriod())
  const [draft, setDraft] = useState<Draft | null>(null)
  const [sell, setSell] = useState<Sell | null>(null)
  const [busy, setBusy] = useState(false)

  const { data, loading, error, reload } = useLoad(async () => {
    const { t0, t1 } = rangeBounds(period)
    const [items, sales, branches, pct] = await Promise.all([
      sb.from('merch_items').select('id, branch_id, kind, name, price, stock, photo_url, branch:branches(name)').eq('is_active', true).order('created_at', { ascending: false }).then(must),
      fetchAll((a, b) => sb.from('merch_sales').select('id, branch_id, item_name, size, qty, amount, method, buyer, sold_at, status, seller:profiles!merch_sales_sold_by_fkey(full_name), branch:branches(name)').gte('sold_at', t0).lt('sold_at', t1).order('sold_at', { ascending: false }).order('id').range(a, b)),
      loadBranches(),
      sb.from('crm_settings').select('value').eq('key', 'merch_percent').maybeSingle().then(must),
    ])
    return { items: items as unknown as Item[], sales: sales as unknown as Sale[], branches, pct: Number((pct as { value: unknown } | null)?.value ?? 0) }
  }, [period.from, period.to])

  const inB = (x: { branch_id: string }) => !branchF || x.branch_id === branchF
  const items = (data?.items ?? []).filter((i) => inB(i) && (!kind || i.kind === kind))
  const sales = (data?.sales ?? []).filter(inB)
  const live = sales.filter((s) => s.status === 'active')
  const sum = live.reduce((t, s) => t + Number(s.amount), 0)
  const pct = data?.pct ?? 0
  const kinds = [...MERCH_KINDS, ...new Set((data?.items ?? []).map((i) => i.kind).filter((k) => !MERCH_KINDS.includes(k)))]

  async function run(f: () => Promise<void>) {
    setBusy(true)
    await f().finally(() => setBusy(false))
  }
  const openNew = () => setDraft({ key: crypto.randomUUID(), kind: 'Футболка', name: '', price: '', branch: branchF || (data?.branches.length === 1 ? data.branches[0].id : ''), stock: {}, photo: null })
  const openEdit = (i: Item) => setDraft({ id: i.id, key: i.id, kind: i.kind, name: i.name, price: String(i.price), branch: i.branch_id, stock: Object.fromEntries(Object.entries(i.stock).map(([k, v]) => [k, String(v)])), photo: i.photo_url })

  async function save() {
    if (!draft) return
    const ok = await act(async () => {
      const name = draft.name.trim()
      const price = Number(draft.price)
      if (!name) throw new Error('Напишите название')
      if (!(price > 0)) throw new Error('Укажите цену')
      if (!draft.branch) throw new Error('Выберите филиал')
      const keys = sized(draft.kind) ? SIZES : ['']
      const stock: Record<string, number> = {}
      for (const k of keys) {
        const raw = draft.stock[k] ?? ''
        const n = Number(raw || 0)
        if (!Number.isInteger(n) || n < 0) throw new Error('Количество — целое число')
        if (raw !== '') stock[k] = n
      }
      if (!Object.keys(stock).length) throw new Error('Укажите, сколько штук есть')
      const row = { kind: draft.kind, name, price, branch_id: draft.branch, stock, photo_url: draft.photo }
      // shortcut: правка перезаписывает остаток целиком; если товар в эту же минуту продали, остаток надо поправить ещё раз
      must(draft.id ? await sb.from('merch_items').update(row).eq('id', draft.id) : await sb.from('merch_items').insert({ id: draft.key, ...row }))
    }, draft.id ? 'Сохранено' : 'Товар добавлен')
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
      must(await sb.rpc('sell_merch', { p_item: sell.item.id, p_size: sell.size, p_qty: sell.qty, p_method: sell.method, p_student: sell.student, p_buyer: sell.buyer, p_key: sell.key }))
    }, `Продано: ${sell.item.name}`)
    if (ok) {
      setSell(null)
      reload()
    }
  }

  async function cancel(s: Sale) {
    if (!confirm(`Отменить продажу «${s.item_name}» на ${money(s.amount)}? Товар вернётся в остаток.`)) return
    if (await act(async () => must(await sb.rpc('cancel_merch_sale', { p_sale: s.id })), 'Продажа отменена, товар вернулся в остаток')) reload()
  }

  return (
    <>
      <PageHead title="Мерч" sub="Товары студии: продажа и остатки">
        <button className="btn" onClick={openNew} disabled={!data}>
          <Icon name="plus" /> Добавить мерч
        </button>
      </PageHead>
      <div className="toolbar" style={{ alignItems: 'center' }}>
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={view === 'items'} className={view === 'items' ? 'on' : ''} onClick={() => setView('items')}>
            Товары
          </button>
          <button role="tab" aria-selected={view === 'sales'} className={view === 'sales' ? 'on' : ''} onClick={() => setView('sales')}>
            Продажи
          </button>
        </div>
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
                      {n === 0 ? <span className="badge bad">Закончилось</span> : n <= 3 && <span className="badge warn-b">Осталось {n}</span>}
                    </button>
                    <div className="merch-bd">
                      <div>
                        <h3>{i.name}</h3>
                        {!branchF && <small className="muted">{i.branch?.name}</small>}
                      </div>
                      <div className="merch-sz">
                        {bySize(i.stock).map(([s, q]) => (
                          <span key={s} className={q ? '' : 'no'}>
                            {s || 'В наличии'} <small>{q}</small>
                          </span>
                        ))}
                      </div>
                      <div className="merch-ft">
                        <b>{money(i.price)}</b>
                        <button className="btn sm" disabled={!n} onClick={() => setSell({ item: i, size: bySize(i.stock).find(([, q]) => q)![0], qty: 1, method: 'kaspi', buyer: '', student: null, key: crypto.randomUUID() })}>
                          Продать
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
        ) : (
          <>
            {boss ? (
              <div className="kpis k4">
                <div className="card kpi"><span>Продано</span><b>{money(sum)}</b></div>
                <div className="card kpi"><span>Штук продано</span><b>{live.reduce((t, s) => t + s.qty, 0)}</b></div>
                <div className="card kpi"><span>Управляющей {pct}%</span><b>{money((sum * pct) / 100)}</b></div>
                <div className="card kpi"><span>Остаётся студии</span><b>{money(sum - (sum * pct) / 100)}</b></div>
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
                            <small className="muted block">{s.branch?.name}</small>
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
              <button className="btn" disabled={busy} onClick={() => run(save)}>{draft.id ? 'Сохранить' : 'Добавить'}</button>
            </>
          }
        >
          <div className="merch-types">
            {MERCH_KINDS.map((k) => (
              <button key={k} className={draft.kind === k ? 'on' : ''} aria-pressed={draft.kind === k} onClick={() => setDraft({ ...draft, kind: k, stock: sized(k) === sized(draft.kind) ? draft.stock : {} })}>
                <MerchPic kind={k} />
                {k}
              </button>
            ))}
          </div>
          <div className="form-grid">
            <Field label={draft.kind === 'Другое' ? 'Что это? Напишите название' : 'Название'}>
              <input value={draft.name} maxLength={120} placeholder={draft.kind === 'Другое' ? 'Например: брелок, папаха, значок' : `${draft.kind} с орлом`} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Цена, ₸">
              <input type="number" inputMode="numeric" min={1} value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
            </Field>
            {sized(draft.kind) ? (
              <div className="field full">
                <span>Сколько штук каждого размера</span>
                <div className="merch-szq">
                  {SIZES.map((s) => (
                    <label key={s}>
                      {s}
                      <input type="number" inputMode="numeric" min={0} placeholder="0" value={draft.stock[s] ?? ''} onChange={(e) => setDraft({ ...draft, stock: { ...draft.stock, [s]: e.target.value } })} />
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <Field label="Сколько штук">
                <input type="number" inputMode="numeric" min={0} placeholder="0" value={draft.stock[''] ?? ''} onChange={(e) => setDraft({ ...draft, stock: { '': e.target.value } })} />
              </Field>
            )}
            <Field label="Филиал">
              <select value={draft.branch} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, branch: e.target.value })}>
                <option value="">Выберите</option>
                {data?.branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </Field>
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
            <div className="field">
              <span>Оплата</span>
              <div className="merch-opt">
                {['kaspi', 'cash', 'transfer'].map((m) => (
                  <button key={m} className={sell.method === m ? 'on' : ''} onClick={() => setSell({ ...sell, method: m })}>{METHODS[m]}</button>
                ))}
              </div>
            </div>
            <div className="full">
              <Buyer value={sell.buyer} picked={!!sell.student} onChange={(buyer, student) => setSell((s) => s && { ...s, buyer, student })} />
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

// Покупатель: ученик из базы (имя или лицевой счёт) либо просто имя.
type Hit = { id: string; full_name: string; account_no: number; branch: { name: string } | null }
function Buyer({ value, picked, onChange }: { value: string; picked: boolean; onChange: (name: string, student: string | null) => void }) {
  const [hits, setHits] = useState<Hit[] | null>(null)
  useEffect(() => {
    const q = value.trim()
    setHits(null)
    if (picked || q.length < 2) return
    let off = false
    const t = setTimeout(async () => {
      const base = sb.from('students').select('id, full_name, account_no, branch:branches(name)')
      const { data, error } = await (/^\d{5}$/.test(q) ? base.eq('account_no', Number(q)) : base.ilike('full_name', `%${q.replace(/[%_\\]/g, '')}%`)).order('full_name').limit(6)
      if (off) return
      if (error) toast('Не удалось найти ученика', true)
      else setHits(data as unknown as Hit[])
    }, 300)
    return () => {
      off = true
      clearTimeout(t)
    }
  }, [value, picked])
  return (
    <>
      <Field label="Кому: ученик или родитель (можно не указывать)">
        <input value={value} maxLength={120} autoComplete="off" placeholder="Начните писать имя или лицевой счёт" onChange={(e) => onChange(e.target.value, null)} />
      </Field>
      {hits && (
        <div className="pick-list merch-hits">
          {hits.length ? (
            hits.map((h) => (
              <button key={h.id} onClick={() => onChange(h.full_name, h.id)}>
                <b>{h.full_name}</b>
                <small className="muted">счёт {h.account_no} · {h.branch?.name}</small>
              </button>
            ))
          ) : (
            <span className="muted small">Такого ученика нет. Можно оставить имя как есть.</span>
          )}
        </div>
      )}
    </>
  )
}
