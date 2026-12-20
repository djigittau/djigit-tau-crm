import { useState } from 'react'
import { sb } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, State, PageHead, Empty, Modal, Field, Icon, act, money, fmtDate, DateRange } from '../lib/ui'
import { loadBranches, METHODS, thisPeriod, rangeBounds, today } from '../lib/refs'

type Cat = { id: string; code: string | null; name: string; is_system: boolean }
type Row = {
  id: string
  branch_id: string | null
  category_id: string
  amount: number
  spent_on: string
  method: string | null
  responsible_id: string | null
  comment: string | null
  related_ref: string | null
  branch: { name: string } | null
  cat: { name: string } | null
  resp: { full_name: string } | null
}
// Эти статьи ведутся на своих страницах (зарплаты, медстраховка, бонусы) — в расходах их нет.
const OWN_PAGES = ['salary', 'insurance', 'bonus']
// фильтр «Все филиалы (общие)» — расходы без филиала (на всю студию, 0050)
const ALL = 'all'

// only — коды статей для страницы «Аренда и коммунальные»; без него — все прочие расходы.
export default function Expenses({ only, title = 'Расходы' }: { only?: string[]; title?: string }) {
  const me = useMe()
  const boss = me.role === 'director' || me.role === 'manager' || me.role === 'admin'
  // Доп. расходы — на всю студию, без филиала (0050); аренда и коммунальные — по филиалам
  const perBranch = !!only
  const [period, setPeriod] = useState(thisPeriod())
  const [branchF, setBranchF] = useState('')
  const [catF, setCatF] = useState('')
  const [draft, setDraft] = useState<(Partial<Row> & { amountStr?: string; catName?: string }) | null>(null)
  const [busy, setBusy] = useState(false)

  const { data, loading, error, reload } = useLoad(async () => {
    const { d0, d1 } = rangeBounds(period)
    const [rows, cats, branches, staff] = await Promise.all([
      sb
        .from('expenses')
        .select('*, branch:branches(name), cat:expense_categories(name), resp:profiles!expenses_responsible_id_fkey(full_name)')
        .gte('spent_on', d0)
        .lt('spent_on', d1)
        .order('spent_on', { ascending: false })
        .then(must),
      sb.from('expense_categories').select('id, code, name, is_system').order('name').then(must),
      loadBranches(),
      // ответственный за любой расход — директор из настройки expense_responsible; ставит база (0043)
      sb.from('crm_settings').select('value').eq('key', 'expense_responsible').maybeSingle().then(must),
    ])
    const usable = (cats as Cat[]).filter((c) => !OWN_PAGES.includes(c.code ?? '') && (!only || only.includes(c.code ?? '')))
    const respId = String((staff as { value: unknown } | null)?.value ?? '')
    const resp = respId ? (must(await sb.from('profiles').select('full_name').eq('id', respId).maybeSingle()) as { full_name: string } | null) : null
    // «Аренда»: последняя оплата до периода — подсказка у неоплативших филиалов
    const rentIds = usable.filter((c) => c.code === 'rent').map((c) => c.id)
    const rentBefore = rentIds.length ? (must(await sb.from('expenses').select('branch_id, amount, spent_on').in('category_id', rentIds).lt('spent_on', d0).order('spent_on', { ascending: false }).limit(500)) as { branch_id: string | null; amount: number; spent_on: string }[]) : []
    return { rows: (rows as unknown as Row[]).filter((r) => usable.some((c) => c.id === r.category_id)), cats: usable, branches, respName: resp?.full_name ?? 'Директор', rentIds, rentBefore }
  }, [period.from, period.to, only?.join()])

  const list = (data?.rows ?? []).filter((r) => (!branchF || r.branch_id === (branchF === ALL ? null : branchF)) && (!catF || r.category_id === catF))
  const total = list.reduce((t, r) => t + Number(r.amount), 0)
  const byCat = new Map<string, number>()
  for (const r of list) byCat.set(r.cat?.name ?? '—', (byCat.get(r.cat?.name ?? '—') ?? 0) + Number(r.amount))
  // Аренда за период по филиалам: кто оплатил и кто нет (только страница «Аренда и коммунальные»)
  const rentBy = new Map<string, { sum: number; last: string }>()
  for (const r of data?.rows ?? []) {
    if (!r.branch_id || !data!.rentIds.includes(r.category_id)) continue
    const x = rentBy.get(r.branch_id) ?? { sum: 0, last: '' }
    rentBy.set(r.branch_id, { sum: x.sum + Number(r.amount), last: r.spent_on > x.last ? r.spent_on : x.last })
  }
  const rentPaid = (data?.branches ?? []).filter((b) => rentBy.has(b.id)).sort((a, b) => rentBy.get(b.id)!.sum - rentBy.get(a.id)!.sum)
  const rentUnpaid = data?.rentIds.length ? data.branches.filter((b) => !rentBy.has(b.id)) : []
  const prevRent = (id: string) => data?.rentBefore.find((r) => r.branch_id === id)

  const open = (r?: Row, preset?: { branch_id: string; category_id: string }) =>
    setDraft(
      r
        ? { ...r, amountStr: String(r.amount), catName: r.cat?.name ?? '' }
        : { catName: data?.cats.find((c) => c.id === catF)?.name ?? '', spent_on: today(), branch_id: (branchF !== ALL && branchF) || (data?.branches.length === 1 ? data.branches[0].id : ''), category_id: catF || (data?.cats.length === 1 ? data.cats[0].id : ''), method: 'kaspi', amountStr: '', ...preset },
    )

  async function save() {
    if (!draft || busy) return
    setBusy(true) // двойное нажатие не создаёт второй расход
    const ok = await act(async () => {
      const amount = Number(draft.amountStr)
      if (perBranch && !draft.branch_id) throw new Error('Выберите филиал')
      if (!(amount > 0)) throw new Error('Сумма должна быть больше нуля')
      // Доп. расходы: статью можно вписать — найдём существующую (без учёта регистра) или создадим новую.
      let category_id = draft.category_id
      if (!only) {
        const name = (draft.catName ?? '').trim().replace(/\s+/g, ' ')
        if (!name) throw new Error('Укажите статью')
        category_id = data!.cats.find((c) => c.name.toLowerCase() === name.toLowerCase())?.id
        if (!category_id) category_id = (must(await sb.from('expense_categories').insert({ name: name[0].toUpperCase() + name.slice(1) }).select('id').single()) as { id: string }).id
      }
      if (!category_id) throw new Error('Выберите статью')
      const row = {
        branch_id: perBranch ? draft.branch_id! : draft.branch_id || null, // доп. расходы: пусто = «Все филиалы»
        category_id,
        amount,
        spent_on: draft.spent_on || today(),
        method: draft.method || null,
        comment: draft.comment?.trim() || null,
        related_ref: draft.related_ref?.trim() || null,
      }
      if (!draft.id) {
        // Такой же расход (филиал, статья, сумма, дата) уже есть — спросить, не повтор ли это.
        const q = sb.from('expenses').select('id')
        const same = must(await (row.branch_id ? q.eq('branch_id', row.branch_id) : q.is('branch_id', null)).eq('category_id', row.category_id).eq('amount', row.amount).eq('spent_on', row.spent_on).limit(1)) as { id: string }[]
        if (same.length && !confirm(`Такой расход уже записан: ${money(amount)} за ${fmtDate(row.spent_on)}. Записать ещё раз?`)) throw new Error('Не сохранено — такой расход уже есть')
      }
      must(draft.id ? await sb.from('expenses').update(row).eq('id', draft.id) : await sb.from('expenses').insert(row))
    }, 'Расход сохранён')
    setBusy(false)
    if (ok) {
      setDraft(null)
      reload()
    }
  }

  async function remove(r: Row) {
    if (!confirm(`Удалить расход ${money(r.amount)} от ${fmtDate(r.spent_on)}?`)) return
    if (await act(async () => must(await sb.from('expenses').delete().eq('id', r.id)), 'Удалено')) reload()
  }

  return (
    <>
      <PageHead title={title} sub={`Итого за период: ${money(total)}`}>
        <button className="btn" onClick={() => open()}>
          <Icon name="plus" /> Добавить расход
        </button>
      </PageHead>
      <div className="toolbar">
        <DateRange value={period} onChange={setPeriod} hide={only ? ['7 дней', 'Прошлый месяц'] : []} />
        {(data?.branches.length ?? 0) > 1 && (
          <select value={branchF} onChange={(e) => setBranchF(e.target.value)} aria-label="Филиал">
            <option value="">{perBranch ? 'Все филиалы' : 'Все'}</option>
            {!perBranch && <option value={ALL}>Все филиалы (общие)</option>}
            {data!.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        <select value={catF} onChange={(e) => setCatF(e.target.value)} aria-label="Статья">
          <option value="">Все статьи</option>
          {data?.cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <State loading={loading} error={error}>
        {!!data?.rentIds.length && (
          <>
            <div className="kpis">
              <div className="card kpi">
                <span>Аренда за период</span>
                <b>{money([...rentBy.values()].reduce((t, x) => t + x.sum, 0))}</b>
              </div>
              <div className="card kpi">
                <span>Оплатили аренду</span>
                <b>{rentPaid.length}</b>
              </div>
              <div className="card kpi">
                <span>Не оплачено</span>
                <b className={rentUnpaid.length ? 'danger-text' : ''}>{rentUnpaid.length}</b>
              </div>
            </div>
            <div className="grid-2">
              <section className="card flush">
                <div className="board-head">
                  <b>
                    Не оплачено <span className="badge bad">{rentUnpaid.length}</span>
                  </b>
                  <small className="muted">Нет расхода «Аренда» за выбранный период</small>
                </div>
                {rentUnpaid.length ? (
                  rentUnpaid.map((b) => {
                    const prev = prevRent(b.id)
                    return (
                      <div key={b.id} className="rem-row">
                        <div>
                          <b>{b.name}</b>
                          <small className="muted block">{prev ? `прошлая: ${money(prev.amount)} · ${fmtDate(prev.spent_on)}` : 'оплат аренды в CRM ещё не было'}</small>
                        </div>
                        <div className="rem-actions">
                          <button className="btn sm" onClick={() => open(undefined, { branch_id: b.id, category_id: data!.rentIds[0] })}>
                            Внести аренду
                          </button>
                        </div>
                      </div>
                    )
                  })
                ) : (
                  <Empty text="Все филиалы оплатили аренду" icon="check" />
                )}
              </section>
              <section className="card flush">
                <div className="board-head">
                  <b>
                    Оплачено <span className="badge ok">{rentPaid.length}</span>
                  </b>
                </div>
                {rentPaid.map((b) => (
                  <div key={b.id} className="rem-row">
                    <b>{b.name}</b>
                    <span className="num">
                      {money(rentBy.get(b.id)!.sum)} <small className="muted">{fmtDate(rentBy.get(b.id)!.last)}</small>
                    </span>
                  </div>
                ))}
              </section>
            </div>
          </>
        )}
        {byCat.size > 1 && (
          <div className="kpis">
            {[...byCat].map(([k, v]) => (
              <div key={k} className="card kpi">
                <span>{k}</span>
                <b>{money(v)}</b>
              </div>
            ))}
          </div>
        )}
        <section className="card flush">
          {list.length ? (
            <div className="table-wrap">
              <table className="auto">
                <thead>
                  <tr>
                    <th>Дата</th>
                    <th>Статья</th>
                    <th>Филиал</th>
                    <th className="num">Сумма</th>
                    <th>Оплата</th>
                    <th>Ответственный</th>
                    <th>Комментарий</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id}>
                      <td>{fmtDate(r.spent_on)}</td>
                      <td>
                        <b>{r.cat?.name}</b>
                      </td>
                      <td>{r.branch?.name ?? 'Все филиалы'}</td>
                      <td className="num">{money(r.amount)}</td>
                      <td>{r.method ? METHODS[r.method] : '—'}</td>
                      <td>{r.resp?.full_name ?? '—'}</td>
                      <td>
                        {r.comment ?? '—'}
                        {r.related_ref && <small className="muted block">№ {r.related_ref}</small>}
                      </td>
                      <td className="act">
                        <button className="icon-btn" aria-label="Изменить" onClick={() => open(r)}>
                          <Icon name="edit" />
                        </button>
                        {boss && (
                          <button className="icon-btn" aria-label="Удалить" onClick={() => remove(r)}>
                            <Icon name="x" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="Расходов за этот месяц нет" icon="layers" />
          )}
        </section>
      </State>

      {draft && (
        <Modal
          title={draft.id ? 'Изменить расход' : 'Новый расход'}
          onClose={() => setDraft(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setDraft(null)}>
                Отмена
              </button>
              <button className="btn" onClick={save} disabled={busy}>
                Сохранить
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Статья *" hint={only ? undefined : 'Выберите из подсказок или впишите свою — новая статья сохранится'}>
              {only ? (
                <select value={draft.category_id ?? ''} onChange={(e) => setDraft({ ...draft, category_id: e.target.value })}>
                  <option value="">—</option>
                  {data?.cats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input list="expense-cats" value={draft.catName ?? ''} maxLength={60} placeholder="Например, костюмы" onChange={(e) => setDraft({ ...draft, catName: e.target.value })} />
                  <datalist id="expense-cats">
                    {data?.cats.map((c) => (
                      <option key={c.id} value={c.name} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
            <Field label={perBranch ? 'Филиал *' : 'Филиал'}>
              <select value={draft.branch_id ?? ''} onChange={(e) => setDraft({ ...draft, branch_id: e.target.value })}>
                <option value="">{perBranch ? '—' : 'Все филиалы'}</option>
                {data?.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Сумма, ₸ *">
              <input type="number" min={1} autoFocus value={draft.amountStr ?? ''} onChange={(e) => setDraft({ ...draft, amountStr: e.target.value })} />
            </Field>
            <Field label="Дата">
              <input type="date" value={draft.spent_on ?? ''} onChange={(e) => setDraft({ ...draft, spent_on: e.target.value })} />
            </Field>
            <Field label="Способ оплаты">
              <select value={draft.method ?? ''} onChange={(e) => setDraft({ ...draft, method: e.target.value })}>
                <option value="">—</option>
                {Object.entries(METHODS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Ответственный" hint="Ставится автоматически">
              <input value={data?.respName ?? 'Директор'} disabled />
            </Field>
            <Field label="Документ / номер счёта">
              <input value={draft.related_ref ?? ''} onChange={(e) => setDraft({ ...draft, related_ref: e.target.value })} />
            </Field>
            <Field label="Комментарий" full>
              <textarea value={draft.comment ?? ''} onChange={(e) => setDraft({ ...draft, comment: e.target.value })} />
            </Field>
          </div>
        </Modal>
      )}
    </>
  )
}
