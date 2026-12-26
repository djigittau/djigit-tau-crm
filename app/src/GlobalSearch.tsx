import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { sb, normPhone } from './lib/supabase'
import { useMe } from './lib/auth'
import { Icon } from './lib/ui'
import { TRIAL_STATUS, STUDENT_STATUS } from './lib/refs'

// Общий поиск в верхней строке: ученик (имя, родитель, телефон родителя) и пробник (ребёнок, родитель, телефон).
// Что найдётся — решает RLS: тренер видит только своих учеников, отдел продаж — свои пробники.
type Hit = { key: string; to: string; title: string; sub: string; kind: string }
const clean = (q: string) => q.replace(/[%_,()*\\:."']/g, ' ').trim()

export default function GlobalSearch() {
  const me = useMe()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const students = me.role !== 'sales'
  const trials = me.role !== 'trainer'

  useEffect(() => {
    const text = clean(q)
    const digits = normPhone(q)
    if (text.length < 2 && digits.length < 4) {
      setHits(null)
      return
    }
    let off = false
    const t = setTimeout(async () => {
      const like = `%${text}%`
      const byPhone = digits.length >= 4
      const parents = byPhone ? ((await sb.from('parents').select('id').ilike('phone_norm', `%${digits.replace(/^[78]/, '')}%`).limit(30)).data ?? []).map((p) => p.id) : []
      const pIds = parents.length ? parents.join(',') : null
      const [st, tr] = await Promise.all([
        students
          ? sb
              .from('students')
              .select('id, full_name, status, branch:branches(name), parent:parents(full_name, phone)')
              .or([text.length >= 2 && !/^\d+$/.test(text) ? `full_name.ilike.${like}` : '', pIds ? `parent_id.in.(${pIds})` : '', /^\d{5}$/.test(text) ? `account_no.eq.${text}` : ''].filter(Boolean).join(',') || 'id.is.null')
              .order('full_name')
              .limit(8)
          : Promise.resolve({ data: [] }),
        trials
          ? sb
              .from('trial_leads')
              .select('id, child_name, parent_name, phone, status')
              .or(
                [
                  text.length >= 2 && !/^\d+$/.test(text) ? `child_name.ilike.${like},parent_name.ilike.${like}` : '',
                  pIds ? `parent_id.in.(${pIds})` : '',
                  byPhone ? `phone.ilike.%${digits.slice(-4)}%` : '',
                ]
                  .filter(Boolean)
                  .join(',') || 'id.is.null',
              )
              .order('created_at', { ascending: false })
              .limit(8)
          : Promise.resolve({ data: [] }),
      ])
      if (off) return
      type S = { id: string; full_name: string; status: string; branch: { name: string } | null; parent: { full_name: string; phone: string } | null }
      type T = { id: string; child_name: string; parent_name: string | null; phone: string | null; status: string }
      const trialRows = ((tr.data ?? []) as T[]).filter((l) => !byPhone || normPhone(l.phone ?? '').includes(digits.replace(/^[78]/, '')) || parents.length)
      setHits([
        ...((st.data ?? []) as unknown as S[]).map((s) => ({
          key: 's' + s.id,
          to: `/students?open=${s.id}`,
          title: s.full_name,
          sub: [s.parent?.full_name, s.parent?.phone, s.branch?.name].filter(Boolean).join(' · '),
          kind: STUDENT_STATUS[s.status] ?? 'Ученик',
        })),
        ...trialRows.map((l) => ({
          key: 't' + l.id,
          to: `/trials?lead=${l.id}`,
          title: l.child_name,
          sub: [l.parent_name, l.phone].filter(Boolean).join(' · '),
          kind: 'Пробник · ' + (TRIAL_STATUS[l.status] ?? l.status),
        })),
      ])
      setOpen(true)
    }, 300)
    return () => {
      off = true
      clearTimeout(t)
    }
  }, [q, students, trials])

  // клик мимо — закрыть список
  useEffect(() => {
    const h = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const go = (h: Hit) => {
    setOpen(false)
    setQ('')
    nav(h.to)
  }

  return (
    <div className="gsearch" ref={box}>
      <Icon name="search" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => hits && setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false)
          if (e.key === 'Enter' && hits?.length) go(hits[0])
        }}
        placeholder={students ? 'Ученик, родитель, телефон' : 'Пробник: имя, телефон'}
        aria-label="Поиск по CRM"
      />
      {open && hits && (
        <div className="gsearch-list" role="listbox">
          {hits.length ? (
            hits.map((h) => (
              <button key={h.key} role="option" onClick={() => go(h)}>
                <b>{h.title}</b>
                <small className="muted">{h.kind}</small>
                {h.sub && <small className="muted block">{h.sub}</small>}
              </button>
            ))
          ) : (
            <div className="muted" style={{ padding: 12 }}>
              Ничего не найдено
            </div>
          )}
        </div>
      )}
    </div>
  )
}
