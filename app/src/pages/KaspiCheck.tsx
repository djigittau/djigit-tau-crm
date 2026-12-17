import { useState } from 'react'
import { Link } from 'react-router-dom'
import { sb } from '../lib/supabase'
import { PageHead, Empty, Icon, act, money, fetchAll, fmtDate } from '../lib/ui'
import { readXlsx, xlsx, download, type Cell } from '../lib/xlsx'
import { findHeader, parseBank, reconcile, type Bank, type Cols, type Pay, type Result } from '../lib/kaspi'

// Сверка оплат Kaspi за месяц (только директор, 17.12). Выписка читается в браузере и никуда не сохраняется;
// страница ничего не меняет в CRM — только показывает расхождения.
type Raw = { id: string; amount: number; paid_at: string; student_id: string | null; student: { full_name: string } | null; parent: { full_name: string; phone: string | null } | null; branch: { name: string } | null; recv: { full_name: string } | null }
const COLS: [keyof Cols, string][] = [['date', 'Дата'], ['amount', 'Сумма'], ['who', 'Отправитель'], ['phone', 'Телефон'], ['desc', 'Описание']]
const GROUPS = [
  ['missing', 'В Kaspi есть, в CRM нет', 'bad', 'Деньги пришли, оплату не внесли. Внесите оплату ученику или убедитесь, что это не оплата за занятия.'],
  ['extra', 'В CRM есть, в Kaspi нет', 'bad', 'Внесли как Kaspi, а в выписке денег нет: наличные, другой счёт или ошибка.'],
  ['double', 'Пришло дважды', 'warn', 'Та же сумма от того же отправителя за 10 минут, а в CRM одна оплата.'],
  ['check', 'Проверить', 'warn', 'Сумма и дата совпали, отправителя по выписке не узнать — проверьте пару глазами.'],
  ['ok', 'Совпало', 'ok', 'Деньги пришли и внесены.'],
] as const
type G = (typeof GROUPS)[number][0]
const almaty = (t: string) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' })
const shift = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10)
const time = (at: number) => new Date(at).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export default function KaspiCheck() {
  const [file, setFile] = useState<{ name: string; rows: Cell[][]; head: number; cols: Cols } | null>(null)
  const [res, setRes] = useState<{ r: Result; skipped: number; from: string; to: string; total: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [g, setG] = useState<G>('missing')

  async function open(f: File) {
    setRes(null)
    await act(async () => {
      for (const s of await readXlsx(f)) {
        const h = findHeader(s.rows)
        if (h) return setFile({ name: f.name, rows: s.rows, head: h.row, cols: h.cols })
      }
      throw new Error('В файле не найдена строка с заголовками «Дата» и «Сумма». Нужна выписка Kaspi в формате Excel (.xlsx).')
    })
  }

  async function run() {
    if (!file) return
    setBusy(true)
    await act(async () => {
      const { bank, skipped } = parseBank(file.rows, file.head, file.cols)
      if (!bank.length) throw new Error('В выписке нет поступлений: проверьте, что выбраны столбцы «Дата» и «Сумма»')
      const days = bank.map((b) => b.day).sort()
      const from = days[0], to = days[days.length - 1]
      // оплаты Kaspi за дни выписки ± 2 дня: в CRM время внесения, а не поступления денег
      const raw = await fetchAll<Raw>((a, b) =>
        sb
          .from('payments')
          .select('id, amount, paid_at, student_id, student:students(full_name), parent:parents(full_name, phone), branch:branches(name), recv:profiles!payments_received_by_fkey(full_name)')
          .eq('method', 'kaspi')
          .eq('kind', 'payment')
          .gte('paid_at', new Date(`${shift(from, -2)}T00:00:00+05:00`).toISOString())
          .lt('paid_at', new Date(`${shift(to, 3)}T00:00:00+05:00`).toISOString())
          .order('id')
          .range(a, b),
      )
      const pays: Pay[] = raw.map((p) => ({
        id: p.id, at: Date.parse(p.paid_at), day: almaty(p.paid_at), amount: Number(p.amount),
        phone: p.parent?.phone ?? '', parent: p.parent?.full_name ?? '', student: p.student?.full_name ?? '—', student_id: p.student_id,
        branch: p.branch?.name ?? '—', by: p.recv?.full_name ?? '—',
      }))
      const r = reconcile(bank, pays, { from, to })
      setRes({ r, skipped, from, to, total: bank.length })
      setG(r.missing.length ? 'missing' : r.extra.length ? 'extra' : r.double.length ? 'double' : r.check.length ? 'check' : 'ok')
    })
    setBusy(false)
  }

  const head = file ? (file.rows[file.head] ?? []).map((c, i) => String(c ?? '').trim() || `Столбец ${i + 1}`) : []
  const n = (k: G) => (res ? res.r[k].length : 0)
  const sum = (k: G) => (res ? (res.r[k] as (Bank | Pay | [Bank, Pay | Bank])[]).reduce((t, x) => t + (Array.isArray(x) ? x[0].amount : x.amount), 0) : 0)
  const bankCells = (b: Bank) => [time(b.at), money(b.amount), b.who || '—', b.last4 ? '…' + b.last4 : '—', b.text || '—']
  const payCells = (p: Pay) => [fmtDate(p.day), money(p.amount), p.student, p.parent || '—', p.branch, p.by]
  const who = (p: Pay) => (p.student_id ? <Link to={`/students?open=${p.student_id}`}>{p.student}</Link> : p.student)

  function exportXlsx() {
    if (!res) return
    const bh = ['Дата Kaspi', 'Сумма', 'Отправитель', 'Телефон', 'Описание']
    const ph = ['Дата CRM', 'Сумма', 'Ученик', 'Родитель', 'Филиал', 'Внёс']
    const r = res.r
    download(
      xlsx([
        { name: 'В Kaspi есть, в CRM нет', rows: [bh, ...r.missing.map(bankCells)] },
        { name: 'В CRM есть, в Kaspi нет', rows: [ph, ...r.extra.map(payCells)] },
        { name: 'Пришло дважды', rows: [[...bh, 'Первый платёж'], ...r.double.map(([b, o]) => [...bankCells(b), time(o.at)])] },
        { name: 'Проверить', rows: [[...bh, ...ph], ...r.check.map(([b, p]) => [...bankCells(b), ...payCells(p)])] },
        { name: 'Совпало', rows: [[...bh, ...ph], ...r.ok.map(([b, p]) => [...bankCells(b), ...payCells(p)])] },
      ]),
      `Сверка Kaspi ${res.from} — ${res.to}.xlsx`,
    )
  }

  const bankRow = (b: Bank) => bankCells(b).map((c, i) => <td key={i} className={i === 1 ? 'num' : undefined}>{c}</td>)

  return (
    <>
      <PageHead title="Сверка с Kaspi" sub="Раз в месяц: загрузите выписку Kaspi — CRM покажет, каких оплат не хватает и какие пришли дважды. В CRM ничего не меняется.">
        {res && (
          <button className="btn ghost" onClick={exportXlsx}>
            <Icon name="layers" /> Скачать отчёт
          </button>
        )}
      </PageHead>

      <section className="card">
        <div className="toolbar" style={{ alignItems: 'center' }}>
          <label className="btn">
            <Icon name="plus" /> {file ? 'Другой файл' : 'Загрузить выписку (.xlsx)'}
            <input type="file" accept=".xlsx" hidden onChange={(e) => { if (e.target.files?.[0]) open(e.target.files[0]); e.target.value = '' }} />
          </label>
          {file && <span className="muted">{file.name}</span>}
        </div>
        {file && (
          <>
            <p className="muted" style={{ margin: '12px 0 6px' }}>Столбцы выписки — CRM нашла их сама, поправьте, если неверно:</p>
            <div className="toolbar">
              {COLS.map(([k, label]) => (
                <label key={k} className="muted" style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>
                  {label}
                  <select value={file.cols[k]} onChange={(e) => { setFile({ ...file, cols: { ...file.cols, [k]: Number(e.target.value) } }); setRes(null) }}>
                    <option value={-1}>— нет —</option>
                    {head.map((h, i) => (
                      <option key={i} value={i}>{h}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <button className="btn" style={{ marginTop: 12 }} disabled={busy || file.cols.date < 0 || file.cols.amount < 0} onClick={run}>
              {busy ? 'Сверяю…' : 'Сверить'}
            </button>
          </>
        )}
      </section>

      {res && (
        <>
          <p className="muted">
            Выписка {fmtDate(res.from)} — {fmtDate(res.to)}: поступлений {res.total}
            {res.skipped ? `, пропущено строк ${res.skipped} (списания, итоги, без даты)` : ''}. Оплаты Kaspi в CRM взяты за эти дни ± 2 дня.
          </p>
          <div className="kpis">
            {GROUPS.map(([k, label, tone]) => (
              <button key={k} className="card kpi tile" style={g === k ? { borderColor: 'var(--gold)' } : undefined} onClick={() => setG(k)} aria-pressed={g === k}>
                <span>{label}</span>
                <b className={tone === 'bad' && n(k) ? 'danger-text' : tone === 'ok' ? 'ok-text' : undefined}>{n(k)}</b>
                <small className="muted">{money(sum(k))}</small>
              </button>
            ))}
          </div>
          <section className="card flush">
            <p className="muted" style={{ padding: '14px 16px 0', margin: 0 }}>{GROUPS.find((x) => x[0] === g)![3]}</p>
            {n(g) === 0 ? (
              <Empty text="Здесь пусто" icon="check" />
            ) : (
              <div className="table-wrap">
                <table className="auto">
                  <thead>
                    {g === 'extra' ? (
                      <tr><th>Дата CRM</th><th className="num">Сумма</th><th>Ученик</th><th>Родитель</th><th>Филиал</th><th>Внёс</th></tr>
                    ) : (
                      <tr>
                        <th>Kaspi</th><th className="num">Сумма</th><th>Отправитель</th><th>Телефон</th><th>Описание</th>
                        {g === 'double' && <th>Первый платёж</th>}
                        {(g === 'check' || g === 'ok') && <th>Ученик в CRM</th>}
                        {(g === 'check' || g === 'ok') && <th>Филиал</th>}
                      </tr>
                    )}
                  </thead>
                  <tbody>
                    {g === 'extra' &&
                      res.r.extra.map((p) => (
                        <tr key={p.id}>
                          <td>{fmtDate(p.day)}</td><td className="num">{money(p.amount)}</td><td>{who(p)}</td><td>{p.parent || '—'}</td><td>{p.branch}</td><td>{p.by}</td>
                        </tr>
                      ))}
                    {g === 'missing' && res.r.missing.map((b) => <tr key={b.line}>{bankRow(b)}</tr>)}
                    {g === 'double' && res.r.double.map(([b, o]) => <tr key={b.line}>{bankRow(b)}<td>{time(o.at)}</td></tr>)}
                    {(g === 'check' || g === 'ok') &&
                      res.r[g].map(([b, p]) => (
                        <tr key={b.line}>
                          {bankRow(b)}
                          <td>{who(p)} <small className="muted">· {fmtDate(p.day)}</small></td>
                          <td>{p.branch}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  )
}
