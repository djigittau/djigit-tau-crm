import { useState } from 'react'
import { sb } from '../lib/supabase'
import { useLoad, must, Modal, Field, act, money } from '../lib/ui'
import { METHODS, today } from '../lib/refs'

// Продажа абонемента: ученик (или пробник → новый ученик), группа, продажа и платёж — одной функцией в базе.
// Срок абонемента по умолчанию: месячный (preset) — до конца месяца; иначе — месяц от начала минус день.
const plusMonth = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number)
  const x = new Date(Date.UTC(y, m, dd) - 864e5)
  return x.toISOString().slice(0, 10)
}
const monthEnd = (d: string) => {
  const [y, m] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

export default function SaleModal({
  trialId,
  studentId,
  branchId,
  groupId,
  title,
  onClose,
  onDone,
  preset,
  prepaid = 0,
}: {
  // Предоплата пробника: уже внесена, засчитывается в абонемент (buy_subscription, миграция 0040).
  prepaid?: number
  trialId?: string
  studentId?: string
  branchId: string
  groupId?: string | null
  title: string
  onClose: () => void
  onDone: () => void
  // Из «Оплат»: название, цена и месяц абонемента (validFrom — первый день месяца).
  preset?: { name: string; price: string; validFrom: string }
}) {
  // Один ключ на окно: повторное нажатие не создаст вторую продажу.
  const [key] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [f, setF] = useState({ group: groupId ?? '', name: preset?.name ?? '', lessons: '8', price: preset?.price ?? '', discount: '0', paid: '', method: 'kaspi', paidOn: today() })
  const groups = useLoad(
    async () => must(await sb.from('groups').select('id, name').eq('branch_id', branchId).eq('status', 'active').order('name')) as { id: string; name: string }[],
    [branchId],
  )
  const [validTo, setValidTo] = useState<string | null>(null) // null — считается автоматически
  const autoTo = preset?.validFrom ? monthEnd(preset.validFrom) : plusMonth(f.paidOn || today())
  const to = validTo ?? autoTo
  const due = Math.max(0, (Number(f.price) || 0) - (Number(f.discount) || 0))
  const left = Math.max(0, due - prepaid)
  const paid = f.paid === '' ? left : Number(f.paid)

  async function sell() {
    setBusy(true)
    const ok = await act(async () => {
      if (!f.name.trim()) throw new Error('Укажите название абонемента')
      if (!(Number(f.price) >= 0) || f.price === '') throw new Error('Укажите цену')
      if (!to) throw new Error('Укажите, до какого числа действует абонемент')
      if (to < (preset?.validFrom ?? f.paidOn)) throw new Error('Дата окончания раньше начала абонемента')
      must(
        await sb.rpc('buy_subscription', {
          p_trial: trialId ?? null,
          p_student: studentId ?? null,
          p_group: f.group || null,
          p_title: f.name.trim(),
          p_lessons: f.lessons ? Number(f.lessons) : null,
          p_price: Number(f.price),
          p_discount: Number(f.discount) || 0,
          p_paid: paid,
          p_method: f.method,
          p_key: key,
          p_valid_from: preset?.validFrom ?? null,
          p_paid_on: f.paidOn || null,
          p_valid_to: to,
        }),
      )
    }, 'Абонемент продан')
    setBusy(false)
    if (ok) onDone()
  }

  return (
    <Modal
      title={`Продажа абонемента · ${title}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn" onClick={sell} disabled={busy}>
            {busy ? 'Сохранение…' : `Продать · ${money(paid)}`}
          </button>
        </>
      }
    >
      {prepaid > 0 && <div className="alert ok" style={{ marginBottom: 12 }}>Предоплата {money(prepaid)} уже внесена — засчитается в абонемент.</div>}
      <div className="form-grid">
        <Field label="Абонемент *" full>
          <input autoFocus placeholder="например, 8 занятий / месяц" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Группа">
          <select value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })}>
            <option value="">не менять</option>
            {groups.data?.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Занятий в абонементе">
          <input type="number" min={1} value={f.lessons} onChange={(e) => setF({ ...f, lessons: e.target.value })} />
        </Field>
        <Field label="Цена, ₸ *">
          <input type="number" min={0} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        </Field>
        <Field label="Скидка, ₸">
          <input type="number" min={0} value={f.discount} onChange={(e) => setF({ ...f, discount: e.target.value })} />
        </Field>
        <Field label={prepaid > 0 ? 'Доплата сейчас, ₸' : 'Оплачено сейчас, ₸'} hint={prepaid > 0 ? `${money(due)} − предоплата ${money(prepaid)} = ${money(left)}` : `К оплате ${money(due)}. Можно оплатить частично`}>
          <input type="number" min={0} placeholder={String(left)} value={f.paid} onChange={(e) => setF({ ...f, paid: e.target.value })} />
        </Field>
        <Field label="Дата оплаты" hint={f.paidOn !== today() ? 'Продажа и оплата встанут на этот день' : 'Если вносите задним числом — поставьте реальную дату'}>
          <input type="date" value={f.paidOn} max={today()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} />
        </Field>
        <Field label="Действует до *" hint={validTo ? 'Указано вручную' : 'Месяц от начала. Можно изменить'}>
          <input type="date" value={to} min={preset?.validFrom ?? f.paidOn} onChange={(e) => setValidTo(e.target.value || null)} />
        </Field>
        <Field label="Способ оплаты">
          <select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
            {Object.entries(METHODS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  )
}
