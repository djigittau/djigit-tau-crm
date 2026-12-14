// Загрузка из Excel (директор). Формат — как у «Выгрузить в Excel»: листы «Ученики», «Оплаты», «Пробники», «Расходы»,
// первая строка — заголовки. Сначала проверка и предпросмотр, запись — только по кнопке. Добавляются только НОВЫЕ строки:
// существующие записи не меняются и не удаляются; повтор той же строки пропускается.
import { useState } from 'react'
import { sb, normPhone } from '../lib/supabase'
import { Modal, money, must, fetchAll, act } from '../lib/ui'
import { METHODS, TRIAL_STATUS, STUDENT_STATUS } from '../lib/refs'
import { readXlsx, xlsx, download, type Cell, type Sheet } from '../lib/xlsx'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = { sheet: string; line: number; label: string; state: 'new' | 'dup' | 'err'; msg?: string; run?: () => Promise<void> }
const SHEETS = { students: 'Ученики', payments: 'Оплаты', trials: 'Пробники', expenses: 'Расходы' } as const
export const TEMPLATE: Record<string, string[]> = {
  Ученики: ['Ученик', 'Статус', 'Филиал', 'Группа', 'Родитель', 'Телефон', 'Дата рождения', 'Начал заниматься', 'Комментарий'],
  Оплаты: ['Дата', 'Ученик', 'Филиал', 'Абонемент', 'Сумма', 'Вид', 'Способ', 'Комментарий'],
  Пробники: ['Заявка', 'Ребёнок', 'Дата рождения', 'Родитель', 'Телефон', 'Филиал', 'Статус', 'Пробное', 'Источник', 'Менеджер', 'Причина отказа', 'Комментарий'],
  Расходы: ['Дата', 'Филиал', 'Статья', 'Сумма', 'Способ', 'Ответственный', 'Комментарий'],
}

const norm = (s: Cell) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[ ‪-‮]/g, ' ').replace(/\s+/g, ' ').trim()
const txt = (s: Cell) => String(s ?? '').replace(/[‪-‮]/g, '').trim()
const rev = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).flatMap(([k, v]) => [[norm(v), k], [k, k]]))
const METHOD = rev(METHODS), TSTATUS = rev(TRIAL_STATUS), SSTATUS = rev(STUDENT_STATUS)
const num = (v: Cell) => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.,-]/g, '').replace(',', '.')))
// Дата: число Excel, «08.12.2026», «08.12.2026, 18:46», «2026-12-08». Возвращает YYYY-MM-DD и время (если было).
function date(v: Cell): { d: string; t?: string } | null {
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const t = new Date(Math.round((v - 25569) * 864e5)).toISOString()
    return { d: t.slice(0, 10), t: v % 1 ? t.slice(11, 16) : undefined }
  }
  const s = txt(v)
  let m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/)
  if (m) return { d: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, t: m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : undefined }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/)
  if (m) return { d: `${m[1]}-${m[2]}-${m[3]}`, t: m[4] ? `${m[4]}:${m[5]}` : undefined }
  return null
}
const local = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' })

function columns(sheet: Sheet) {
  const head = (sheet.rows[0] ?? []).map(norm)
  return (row: Cell[], ...names: string[]) => {
    const i = head.findIndex((h) => names.some((n) => h === norm(n)))
    return i < 0 ? null : row[i]
  }
}

async function plan(sheets: Sheet[]): Promise<Row[]> {
  const find = (key: string) => sheets.find((s) => norm(s.name).startsWith(norm(key).slice(0, 5)))
  const [branches, groups, students, payments, trials, expenses, cats, staff] = await Promise.all([
    sb.from('branches').select('id, name').then(must) as Promise<any[]>,
    sb.from('groups').select('id, name, branch_id').eq('status', 'active').then(must) as Promise<any[]>,
    fetchAll<any>((a, b) => sb.from('students').select('id, full_name, branch_id').order('id').range(a, b)),
    fetchAll<any>((a, b) => sb.from('payments').select('student_id, amount, kind, paid_at').order('id').range(a, b)),
    fetchAll<any>((a, b) => sb.from('trial_leads').select('child_name, phone, branch_id').order('id').range(a, b)),
    fetchAll<any>((a, b) => sb.from('expenses').select('branch_id, spent_on, amount, category_id').order('id').range(a, b)),
    sb.from('expense_categories').select('id, name').then(must) as Promise<any[]>,
    sb.from('profiles').select('id, full_name, role').then(must) as Promise<any[]>,
  ])
  const branch = (v: Cell) => branches.find((b) => norm(b.name) === norm(v))
  const directorIds = new Set<string | undefined>(staff.filter((p) => p.role === 'director').map((p) => p.id)) // ответственный за расход — только директор
  const person = (v: Cell) => (norm(v) ? staff.find((p) => norm(p.full_name) === norm(v) || norm(p.full_name).startsWith(norm(v) + ' ')) : undefined)
  const out: Row[] = []
  const created = new Map<string, string>() // «имя|филиал» → id ученика, созданного этой загрузкой

  // ---- Ученики ----
  const sS = find(SHEETS.students)
  const willCreate = new Set<string>()
  if (sS) {
    const c = columns(sS)
    sS.rows.slice(1).forEach((r, i) => {
      const name = txt(c(r, 'Ученик', 'ФИО')), line = i + 2
      if (!name) return
      const b = branch(c(r, 'Филиал')), key = `${norm(name)}|${b?.id}`
      const label = `${name} · ${txt(c(r, 'Филиал')) || '—'}`
      if (!b) return out.push({ sheet: SHEETS.students, line, label, state: 'err', msg: `Нет филиала «${txt(c(r, 'Филиал'))}»` })
      if (willCreate.has(key) || students.some((s) => norm(s.full_name) === norm(name) && s.branch_id === b.id)) return out.push({ sheet: SHEETS.students, line, label, state: 'dup' })
      willCreate.add(key)
      const gName = txt(c(r, 'Группа'))
      // в названиях групп есть запятая («Сб, Вс»), а в выгрузке несколько групп перечислены через «, » — берём первую подходящую
      const g = gName ? groups.find((x) => x.branch_id === b.id && (norm(gName) === norm(x.name) || norm(gName).startsWith(norm(x.name) + ','))) : null
      const phone = txt(c(r, 'Телефон')), parent = txt(c(r, 'Родитель'))
      const st = SSTATUS[norm(c(r, 'Статус'))] ?? 'active'
      out.push({
        sheet: SHEETS.students, line, label: label + (g ? ` · ${g.name}` : gName ? ` · группа «${gName}» не найдена — без группы` : ''), state: 'new',
        run: async () => {
          let parent_id: string | null = null
          if (normPhone(phone).length >= 11) parent_id = must(await sb.rpc('find_or_create_parent', { p_name: parent || 'Родитель ' + name, p_phone: phone, p_branch: b.id })) as string
          const row = must(await sb.from('students').insert({
            full_name: name, branch_id: b.id, parent_id, status: st,
            birth_date: date(c(r, 'Дата рождения'))?.d ?? null, start_date: date(c(r, 'Начал заниматься'))?.d ?? undefined, comment: txt(c(r, 'Комментарий')) || null,
          }).select('id').single()) as { id: string }
          created.set(key, row.id)
          if (g) must(await sb.rpc('move_student_group', { p_student: row.id, p_group: g.id }))
        },
      })
    })
  }

  // ---- Оплаты ---- (каждая оплата = абонемент на эту сумму с датой начала = дата оплаты)
  const sP = find(SHEETS.payments)
  if (sP) {
    const c = columns(sP)
    const seen = new Set<string>()
    sP.rows.slice(1).forEach((r, i) => {
      const name = txt(c(r, 'Ученик')), line = i + 2
      if (!name) return
      const amount = num(c(r, 'Сумма')), d = date(c(r, 'Дата')), bName = txt(c(r, 'Филиал'))
      const label = `${name} · ${money(amount)} · ${d ? d.d.split('-').reverse().join('.') : '—'}`
      const err = (msg: string) => out.push({ sheet: SHEETS.payments, line, label, state: 'err', msg })
      if (norm(c(r, 'Вид')) === 'возврат' || amount < 0) return err('Возврат вносите в карточке ученика (кнопка «Возврат»)')
      if (!(amount > 0)) return err('Нет суммы')
      if (!d) return err('Нет даты или неверный формат (нужно ДД.ММ.ГГГГ)')
      const b = bName ? branch(bName) : null
      if (bName && !b) return err(`Нет филиала «${bName}»`)
      const cands = students.filter((s) => norm(s.full_name) === norm(name) && (!b || s.branch_id === b.id))
      const fileKey = b ? `${norm(name)}|${b.id}` : null
      if (cands.length > 1) return err(`Учеников «${name}» несколько — укажите филиал`)
      if (!cands.length && !(fileKey && willCreate.has(fileKey))) return err('Ученик не найден — добавьте его на лист «Ученики»')
      const sid: string | undefined = cands[0]?.id
      const dupKey = `${sid ?? fileKey}|${d.d}|${amount}`
      if (seen.has(dupKey) || (sid && payments.some((p) => p.student_id === sid && p.kind !== 'refund' && Number(p.amount) === amount && local(p.paid_at) === d.d))) return out.push({ sheet: SHEETS.payments, line, label, state: 'dup' })
      seen.add(dupKey)
      const title = txt(c(r, 'Абонемент')) || 'Абонемент'
      const lessons = /^\d+$/.test(title) ? Number(title) : null
      const method = METHOD[norm(c(r, 'Способ'))] ?? 'other'
      const comment = txt(c(r, 'Комментарий'))
      out.push({
        sheet: SHEETS.payments, line, label, state: 'new',
        run: async () => {
          const student = sid ?? created.get(fileKey!)
          if (!student) throw new Error('ученик не создан')
          const key = `xl:${student}:${d.d}:${amount}`
          must(await sb.rpc('buy_subscription', { p_trial: null, p_student: student, p_group: null, p_title: title, p_lessons: lessons, p_price: amount, p_discount: 0, p_paid: amount, p_method: method, p_key: key, p_valid_from: null, p_paid_on: d.d, p_valid_to: null }))
          if (comment) must(await sb.from('payments').update({ comment }).eq('idempotency_key', key))
        },
      })
    })
  }

  // ---- Пробники ----
  const sT = find(SHEETS.trials)
  if (sT) {
    const c = columns(sT)
    const seen = new Set<string>()
    sT.rows.slice(1).forEach((r, i) => {
      const name = txt(c(r, 'Ребёнок', 'Ребенок')), line = i + 2
      if (!name) return
      const phone = txt(c(r, 'Телефон')), bName = txt(c(r, 'Филиал')), b = bName ? branch(bName) : null
      const label = `${name} · ${phone || 'без телефона'} · ${bName || '—'}`
      if (bName && !b) return out.push({ sheet: SHEETS.trials, line, label, state: 'err', msg: `Нет филиала «${bName}»` })
      const key = `${norm(name)}|${normPhone(phone) || b?.id}`
      if (seen.has(key) || trials.some((t) => norm(t.child_name) === norm(name) && (normPhone(phone) ? normPhone(t.phone ?? '') === normPhone(phone) : t.branch_id === b?.id))) return out.push({ sheet: SHEETS.trials, line, label, state: 'dup' })
      seen.add(key)
      const at = date(c(r, 'Пробное')), made = date(c(r, 'Заявка'))
      out.push({
        sheet: SHEETS.trials, line, label, state: 'new',
        run: async () => {
          must(await sb.from('trial_leads').insert({
            child_name: name, phone: phone || null, parent_name: txt(c(r, 'Родитель')) || null, branch_id: b?.id ?? null,
            child_birth_date: date(c(r, 'Дата рождения'))?.d ?? null, status: TSTATUS[norm(c(r, 'Статус'))] ?? 'new',
            trial_at: at ? `${at.d}T${at.t ?? '12:00'}:00+05:00` : null, source: txt(c(r, 'Источник')) || null,
            manager_id: person(c(r, 'Менеджер'))?.id ?? null, refusal_reason: txt(c(r, 'Причина отказа')) || null, comment: txt(c(r, 'Комментарий')) || null,
            ...(made ? { created_at: `${made.d}T${made.t ?? '12:00'}:00+05:00` } : {}),
          }))
        },
      })
    })
  }

  // ---- Расходы ----
  const sE = find(SHEETS.expenses)
  if (sE) {
    const c = columns(sE)
    const seen = new Set<string>()
    sE.rows.slice(1).forEach((r, i) => {
      const amount = num(c(r, 'Сумма')), d = date(c(r, 'Дата')), line = i + 2
      const bName = txt(c(r, 'Филиал')), cName = txt(c(r, 'Статья'))
      if (!bName && !cName && !amount) return
      const label = `${cName || '—'} · ${bName || '—'} · ${money(amount)}`
      const err = (msg: string) => out.push({ sheet: SHEETS.expenses, line, label, state: 'err', msg })
      const b = branch(bName), cat = cats.find((x) => norm(x.name) === norm(cName))
      if (!b) return err(`Нет филиала «${bName}»`)
      if (!cat) return err(`Нет статьи «${cName}». Есть: ${cats.map((x) => x.name).join(', ')}`)
      if (!(amount > 0)) return err('Нет суммы')
      if (!d) return err('Нет даты или неверный формат (нужно ДД.ММ.ГГГГ)')
      const key = `${b.id}|${d.d}|${cat.id}|${amount}`
      if (seen.has(key) || expenses.some((e) => e.branch_id === b.id && e.spent_on === d.d && e.category_id === cat.id && Number(e.amount) === amount)) return out.push({ sheet: SHEETS.expenses, line, label, state: 'dup' })
      seen.add(key)
      out.push({
        sheet: SHEETS.expenses, line, label, state: 'new',
        run: async () => {
          must(await sb.from('expenses').insert({ branch_id: b.id, category_id: cat.id, amount, spent_on: d.d, method: METHOD[norm(c(r, 'Способ'))] ?? null, responsible_id: directorIds.has(person(c(r, 'Ответственный'))?.id) ? person(c(r, 'Ответственный'))!.id : null, comment: txt(c(r, 'Комментарий')) || null }))
        },
      })
    })
  }
  if (!sS && !sP && !sT && !sE) throw new Error('В файле нет листов «Ученики», «Оплаты», «Пробники» или «Расходы». Скачайте шаблон.')
  return out
}

export default function ImportExcel({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState<{ ok: number; fail: Row[] } | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  async function pick(f: File | undefined) {
    if (!f) return
    setRows(null); setDone(null); setBusy('Читаю файл…')
    await act(async () => setRows(await plan(await readXlsx(f))))
    setBusy('')
  }
  async function run() {
    const todo = (rows ?? []).filter((r) => r.state === 'new')
    const fail: Row[] = []
    let ok = 0
    for (const [i, r] of todo.entries()) {
      setBusy(`Загружаю ${i + 1} из ${todo.length}…`)
      try { await r.run!(); ok++ } catch (e) { fail.push({ ...r, state: 'err', msg: e instanceof Error ? e.message : String(e) }) }
    }
    setBusy(''); setDone({ ok, fail })
  }
  const by = (sheet: string, st: Row['state']) => (rows ?? []).filter((r) => r.sheet === sheet && r.state === st)
  const nNew = (rows ?? []).filter((r) => r.state === 'new').length

  return (
    <Modal
      title="Загрузить из Excel"
      onClose={onClose}
      footer={
        done ? <button className="btn" onClick={() => location.reload()}>Готово</button> : (
          <>
            <button className="btn ghost" onClick={onClose}>Отмена</button>
            {rows && <button className="btn" disabled={!nNew || !!busy} onClick={run}>{busy || `Загрузить ${nNew}`}</button>}
          </>
        )
      }
    >
      {!done && (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            Листы «Ученики», «Оплаты», «Пробники», «Расходы» с заголовками в первой строке — как в выгрузке. Добавляются только новые строки, то, что уже есть в CRM, пропускается. Ничего не удаляется.
          </p>
          <div className="toolbar" style={{ marginBottom: 12 }}>
            <label className="btn">
              Выбрать файл .xlsx
              <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => pick(e.target.files?.[0])} />
            </label>
            <button className="btn ghost" onClick={() => download(xlsx(Object.entries(TEMPLATE).map(([name, h]) => ({ name, rows: [h] }))), 'Шаблон загрузки DJIGIT TAU.xlsx')}>Скачать шаблон</button>
          </div>
          {busy && !rows && <p className="muted">{busy}</p>}
        </>
      )}
      {rows && !done && (
        <div className="sheet-list">
          {Object.values(SHEETS).map((s) => {
            const nw = by(s, 'new'), dp = by(s, 'dup'), er = by(s, 'err')
            if (!nw.length && !dp.length && !er.length) return null
            return (
              <div key={s}>
                <button className="sheet-row sheet-btn" onClick={() => setOpen(open === s ? null : s)} aria-expanded={open === s}>
                  <div><b>{s}</b><small>нажмите, чтобы посмотреть строки</small></div>
                  <div className="r">
                    <span className="badge ok">новых {nw.length}</span> <span className="badge">уже есть {dp.length}</span> {er.length ? <span className="badge bad">ошибок {er.length}</span> : null}
                  </div>
                </button>
                {open === s && (
                  <div className="sheet-list" style={{ paddingLeft: 10 }}>
                    {[...er, ...nw, ...dp].slice(0, 300).map((r) => (
                      <div className="sheet-row" key={r.line}>
                        <div>{r.label}<small>строка {r.line}{r.msg ? ' · ' + r.msg : ''}</small></div>
                        <div className="r"><span className={'badge' + (r.state === 'new' ? ' ok' : r.state === 'err' ? ' bad' : '')}>{r.state === 'new' ? 'добавится' : r.state === 'dup' ? 'уже есть' : 'ошибка'}</span></div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {!nNew && <p className="muted">Новых строк нет — всё из файла уже есть в CRM.</p>}
        </div>
      )}
      {done && (
        <div>
          <p><b>Загружено: {done.ok}</b>{done.fail.length ? `, не удалось: ${done.fail.length}` : ''}</p>
          {done.fail.map((r) => (
            <div className="sheet-row" key={r.sheet + r.line}><div>{r.sheet}, строка {r.line}: {r.label}<small className="danger-text">{r.msg}</small></div></div>
          ))}
        </div>
      )}
    </Modal>
  )
}
