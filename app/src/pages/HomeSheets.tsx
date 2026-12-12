import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMe } from '../lib/auth'
import { Modal, money, TZ, useLoad } from '../lib/ui'
import { METHODS, TRIAL_STATUS } from '../lib/refs'

// Окна, которые открываются по нажатию на плитки «Главной». Данные приходят из HomeToday (уже загружены и отфильтрованы по филиалу).
export type Pay = {
  id: string; amount: number; kind: string; method: string; paid_at: string; branch_id: string; comment: string | null
  student: { full_name: string } | null; received: { full_name: string } | null; sale: { title: string } | null
}
export type LessonRow = { id: string; branch_id: string; starts_at: string; groups: { name: string } | null; trainer: { full_name: string } | null; attendance: { count: number }[] }
export type Lead = { id: string; child_name: string; parent_name: string | null; phone: string | null; branch_id: string | null; status: string; trial_at: string | null; created_at: string; manager: { full_name: string } | null }
export type SaleRow = { id: string; created_at: string; title: string; amount_due: number; branch_id: string; student: { full_name: string } | null; manager: { full_name: string } | null }

const hm = (t: string) => new Date(t).toLocaleTimeString('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const dayOf = (t: string) => new Date(t).toLocaleDateString('sv-SE', { timeZone: TZ })
const dayName = (d: string) => new Date(`${d}T12:00:00+05:00`).toLocaleDateString('ru-RU', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'long' })
const signed = (p: Pay) => (p.kind === 'refund' ? -1 : 1) * Number(p.amount)
const title = (t: string | undefined) => (t && /^\d+$/.test(t) ? `${t} занятий` : t ?? '')
const n = (k: number, a: string, b: string, c: string) => `${k} ${k % 10 === 1 && k % 100 !== 11 ? a : k % 10 >= 2 && k % 10 <= 4 && (k % 100 < 12 || k % 100 > 14) ? b : c}`
const pays = (k: number) => n(k, 'оплата', 'оплаты', 'оплат')

function Foot({ to, label, onClose }: { to: string; label: string; onClose: () => void }) {
  const go = useNavigate()
  return (
    <button className="btn ghost" style={{ width: '100%' }} onClick={() => { onClose(); go(to) }}>
      {label} ›
    </button>
  )
}

type Named<T> = T & { branch: string }

function PayList({ list }: { list: Named<Pay>[] }) {
  return (
    <div className="sheet-list">
      {list.map((p) => (
        <div className="sheet-row" key={p.id}>
          <div>
            {p.student?.full_name ?? '—'}
            <small>{[p.branch, title(p.sale?.title), p.received ? 'внёс: ' + p.received.full_name : ''].filter(Boolean).join(' · ')}</small>
          </div>
          <div className="r">
            <b className={p.kind === 'refund' ? 'danger-text' : ''}>{money(signed(p))}</b>
            <small>
              {p.kind === 'refund' ? 'возврат' : METHODS[p.method] ?? p.method} · {hm(p.paid_at)}
            </small>
          </div>
        </div>
      ))}
    </div>
  )
}

export function TodaySheet({ list, onClose }: { list: Named<Pay>[]; onClose: () => void }) {
  const ok = list.filter((p) => p.kind !== 'refund')
  const back = list.filter((p) => p.kind === 'refund')
  return (
    <Modal title="Оплачено сегодня" onClose={onClose} footer={<Foot to="/payments" label="Все оплаты" onClose={onClose} />}>
      <div className="sheet-sum">
        <div><b>{money(list.reduce((t, p) => t + signed(p), 0))}</b><small>итого</small></div>
        <div><b>{ok.length}</b><small>{pays(ok.length).split(' ')[1]}</small></div>
        <div><b>{money(back.reduce((t, p) => t + Number(p.amount), 0))}</b><small>возвраты</small></div>
      </div>
      {list.length ? <PayList list={[...list].sort((a, b) => b.paid_at.localeCompare(a.paid_at))} /> : <p className="muted">Сегодня оплат пока нет.</p>}
    </Modal>
  )
}

// Календарь: по умолчанию последние 7 дней (list), другие даты подгружает load.
export function WeekSheet({ list: week, onClose, from0, to0, load }: { list: Named<Pay>[]; onClose: () => void; from0?: string; to0?: string; load?: (from: string, to: string) => Promise<Named<Pay>[]> }) {
  const [by, setBy] = useState<'day' | 'branch' | 'staff'>('day')
  const [open, setOpen] = useState<string | null>(null)
  const [range, setRange] = useState({ from: from0 ?? '', to: to0 ?? '' })
  const custom = !!load && (range.from !== from0 || range.to !== to0) && !!range.from && !!range.to
  const other = useLoad(async () => (custom ? await load!(range.from, range.to) : null), [custom, range.from, range.to])
  const list = custom ? other.data ?? [] : week
  const dm = (d: string) => d.split('-').reverse().slice(0, 2).join('.')
  const key = (p: Named<Pay>) => (by === 'day' ? dayOf(p.paid_at) : by === 'branch' ? p.branch : p.received?.full_name ?? 'Не указано')
  const groups = new Map<string, Named<Pay>[]>()
  for (const p of list) groups.set(key(p), [...(groups.get(key(p)) ?? []), p])
  const rows = [...groups].map(([k, ps]) => ({ k, ps, sum: ps.reduce((t, p) => t + signed(p), 0) }))
  rows.sort((a, b) => (by === 'day' ? b.k.localeCompare(a.k) : b.sum - a.sum))
  const max = Math.max(1, ...rows.map((r) => r.sum))
  return (
    <Modal title={custom ? `Оплаты ${dm(range.from)}–${dm(range.to)}` : 'Оплаты за 7 дней'} onClose={onClose} footer={<Foot to="/payments" label="Все оплаты" onClose={onClose} />}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <div className="seg">
          {([['day', 'По дням'], ['branch', 'По филиалам'], ['staff', 'Кто внёс']] as const).map(([k, l]) => (
            <button key={k} className={by === k ? 'on' : ''} onClick={() => { setBy(k); setOpen(null) }}>
              {l}
            </button>
          ))}
        </div>
        {load && (
          <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="date" aria-label="С какого дня" value={range.from} max={range.to || undefined} onChange={(e) => { setRange({ ...range, from: e.target.value }); setOpen(null) }} style={{ width: 'auto' }} />
            —
            <input type="date" aria-label="По какой день" value={range.to} min={range.from || undefined} max={to0} onChange={(e) => { setRange({ ...range, to: e.target.value }); setOpen(null) }} style={{ width: 'auto' }} />
          </span>
        )}
      </div>
      {custom && other.loading && <p className="muted small">Загрузка…</p>}
      {custom && other.error && <div className="alert bad">{other.error}</div>}
      <div className="sheet-list">
        {rows.map((r) => (
          <div key={r.k}>
            <button className="sheet-row sheet-btn" onClick={() => setOpen(open === r.k ? null : r.k)} aria-expanded={open === r.k}>
              <div>
                {by === 'day' ? dayName(r.k) : r.k}
                <small>{pays(r.ps.filter((p) => p.kind !== 'refund').length)}</small>
                <div className="sheet-bar"><i style={{ width: `${Math.max(2, (r.sum / max) * 100)}%` }} /></div>
              </div>
              <div className="r"><b>{money(r.sum)}</b><small>{open === r.k ? 'скрыть ▴' : 'список ▾'}</small></div>
            </button>
            {open === r.k && <PayList list={[...r.ps].sort((a, b) => b.paid_at.localeCompare(a.paid_at))} />}
          </div>
        ))}
        <div className="sheet-row">
          <div><b>Итого</b><small>{pays(list.filter((p) => p.kind !== 'refund').length)}</small></div>
          <div className="r"><b>{money(list.reduce((t, p) => t + signed(p), 0))}</b></div>
        </div>
      </div>
    </Modal>
  )
}

export function LessonsSheet({ list, branchName, onClose }: { list: LessonRow[]; branchName: (id: string) => string; onClose: () => void }) {
  const go = useNavigate()
  const done = list.filter((l) => (l.attendance?.[0]?.count ?? 0) > 0).length
  return (
    <Modal title={`Занятия сегодня · отмечено ${done} из ${list.length}`} onClose={onClose} footer={<Foot to="/attendance" label="Посещаемость" onClose={onClose} />}>
      {list.length ? (
        <div className="sheet-list">
          {list.map((l) => {
            const c = l.attendance?.[0]?.count ?? 0
            return (
              <button key={l.id} className="sheet-row sheet-btn" onClick={() => { onClose(); go(`/attendance?lesson=${l.id}`) }}>
                <div>
                  {hm(l.starts_at)} · {l.groups?.name ?? 'Группа'}
                  <small>{branchName(l.branch_id)} · тренер {l.trainer?.full_name ?? '—'}</small>
                </div>
                <div className="r">{c ? <span className="badge ok">отмечено {c}</span> : <span className="badge bad">не отмечено</span>}</div>
              </button>
            )
          })}
        </div>
      ) : (
        <p className="muted">Сегодня занятий нет.</p>
      )}
    </Modal>
  )
}

export function LeadsSheet({ leads, sales, branchName, onClose }: { leads: Lead[]; sales: SaleRow[]; branchName: (id: string | null) => string; onClose: () => void }) {
  const go = useNavigate()
  const [tab, setTab] = useState<'leads' | 'sales'>('leads')
  const seeMoney = useMe().role === 'director' // суммы — только директору
  return (
    <Modal title="Сегодня в отделе продаж" onClose={onClose} footer={<Foot to="/trials" label="Все пробники" onClose={onClose} />}>
      <div className="seg" style={{ marginBottom: 10 }}>
        <button className={tab === 'leads' ? 'on' : ''} onClick={() => setTab('leads')}>Заявки · {leads.length}</button>
        <button className={tab === 'sales' ? 'on' : ''} onClick={() => setTab('sales')}>Продажи · {sales.length}</button>
      </div>
      {tab === 'leads' ? (
        leads.length ? (
          <div className="sheet-list">
            {leads.map((l) => (
              <button key={l.id} className="sheet-row sheet-btn" onClick={() => { onClose(); go(`/trials?lead=${l.id}`) }}>
                <div>
                  {l.child_name}
                  <small>{[l.parent_name, l.phone, branchName(l.branch_id)].filter(Boolean).join(' · ')}</small>
                </div>
                <div className="r">
                  <span className={'badge' + (l.status === 'bought' || l.status === 'booked' ? ' ok' : l.status === 'refused' || l.status === 'no_show' ? ' bad' : '')}>
                    {TRIAL_STATUS[l.status] ?? l.status}
                    {l.status === 'booked' && l.trial_at ? ' ' + new Date(l.trial_at).toLocaleDateString('ru-RU', { timeZone: TZ, day: '2-digit', month: '2-digit' }) : ''}
                  </span>
                  <small>{l.manager?.full_name ?? 'без ответственного'} · {hm(l.created_at)}</small>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <p className="muted">Сегодня новых заявок нет.</p>
        )
      ) : sales.length ? (
        <div className="sheet-list">
          {sales.map((x) => (
            <div key={x.id} className="sheet-row">
              <div>
                {x.student?.full_name ?? '—'}
                <small>{branchName(x.branch_id)} · {title(x.title)}</small>
              </div>
              <div className="r"><b>{seeMoney ? money(x.amount_due) : x.title}</b><small>{x.manager?.full_name ?? '—'} · {hm(x.created_at)}</small></div>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">Сегодня продаж пока нет.</p>
      )}
    </Modal>
  )
}
