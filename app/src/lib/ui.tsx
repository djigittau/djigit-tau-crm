import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { errText } from './supabase'

// ---------- загрузка данных ----------
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps)
  const last = useRef(0)
  const reload = useCallback(async () => {
    // ответ устаревшего запроса (фильтр уже сменили) не должен затирать свежий
    const mine = ++last.current
    setLoading(true)
    try {
      const r = await run()
      if (mine !== last.current) return
      setData(r)
      setError(null)
    } catch (e) {
      if (mine === last.current) setError(errText(e))
    } finally {
      if (mine === last.current) setLoading(false)
    }
  }, [run])
  useEffect(() => {
    reload()
  }, [reload])
  return { data, error, loading, reload }
}

// Бросает ошибку Supabase, чтобы её поймал вызывающий код.
export function must<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw r.error
  return r.data
}

// Все строки запроса: сервер отдаёт не больше 1000 за раз, поэтому — страницами. Запрос должен быть упорядочен.
export async function fetchAll<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>) {
  const out: T[] = []
  for (let i = 0; ; i += 1000) {
    const rows = must(await q(i, i + 999)) as T[]
    out.push(...rows)
    if (rows.length < 1000) return out
  }
}

// ---------- уведомления ----------
type Toast = { id: number; text: string; bad?: boolean }
let push: (t: Toast) => void = () => {}
export function toast(text: string, bad = false) {
  push({ id: Date.now() + Math.random(), text, bad })
}
export function Toasts() {
  const [list, setList] = useState<Toast[]>([])
  useEffect(() => {
    push = (t) => {
      setList((l) => [...l, t])
      // успех исчезает сам, ошибка — только по крестику, чтобы успели прочитать
      setTimeout(() => setList((l) => l.filter((x) => x.id !== t.id)), t.bad ? 8000 : 3500) // ошибку дольше, но не навсегда: висящие ошибки закрывали кнопки
    }
  }, [])
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={'toast' + (t.bad ? ' bad' : '')} role={t.bad ? 'alert' : undefined}>
          {t.text}
          {t.bad && (
            <button className="toast-x" aria-label="Закрыть" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))}>
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

// Выполняет действие, показывает ошибку или успех.
export async function act(fn: () => Promise<unknown>, ok?: string) {
  try {
    await fn()
    if (ok) toast(ok)
    return true
  } catch (e) {
    toast(errText(e), true)
    return false
  }
}

// ---------- компоненты ----------
export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <Icon name="x" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  )
}

export function Field({ label, children, full, hint }: { label: string; children: ReactNode; full?: boolean; hint?: string }) {
  return (
    <label className={'field' + (full ? ' full' : '')}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="actions">{children}</div>
    </div>
  )
}

/** Период: быстрые кнопки «Сегодня / 7 дней / Месяц / Прошлый» и свои даты «с — по» по кнопке «Даты». */
export function DateRange({ value, onChange, hide = [] }: { value: { from: string; to: string }; onChange: (v: { from: string; to: string }) => void; hide?: string[] }) {
  const day = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: TZ })
  const today = day(Date.now())
  const m0 = today.slice(0, 8) + '01'
  const prevEnd = day(new Date(`${m0}T12:00:00Z`).getTime() - 864e5)
  const presets: [string, { from: string; to: string }][] = [
    ['Сегодня', { from: today, to: today }],
    ['7 дней', { from: day(Date.now() - 6 * 864e5), to: today }],
    ['Этот месяц', { from: m0, to: today }],
    ['Прошлый месяц', { from: prevEnd.slice(0, 8) + '01', to: prevEnd }],
  ]
  const hit = presets.find(([, p]) => p.from === value.from && p.to === value.to)
  const [custom, setCustom] = useState(false)
  const showDates = custom || !hit
  return (
    <span className="month-nav period">
      {presets.filter(([label]) => !hide.includes(label)).map(([label, p]) => (
        <button key={label} type="button" className={'btn sm' + (hit?.[0] === label && !custom ? '' : ' ghost')} aria-pressed={hit?.[0] === label && !custom} onClick={() => { setCustom(false); onChange(p) }}>
          {label}
        </button>
      ))}
      <button type="button" className={'btn sm' + (showDates ? '' : ' ghost')} aria-pressed={showDates} onClick={() => setCustom(!showDates)}>
        Даты
      </button>
      {showDates && (
        <span className="period-dates">
          <input type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} aria-label="С даты" />
          <span>—</span>
          <input type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} aria-label="По дату" />
        </span>
      )}
    </span>
  )
}

export function Empty({ text, icon = 'layers' }: { text: ReactNode; icon?: IconName }) {
  return (
    <div className="empty">
      <Icon name={icon} />
      <div>{text}</div>
    </div>
  )
}

export function State({ loading, error, children }: { loading: boolean; error: string | null; children: ReactNode }) {
  if (error) return <div className="alert bad">{error}</div>
  if (loading) return <div className="loading">Загрузка…</div>
  return <>{children}</>
}

// Быстрая связь: звонок и WhatsApp (телефон к виду 7XXXXXXXXXX).
export function Contact({ phone }: { phone: string | null | undefined }) {
  const d = (phone ?? '').replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7')
  if (d.length < 10) return null
  return (
    <span className="contact">
      <a className="btn ghost sm" href={`tel:+${d}`}>
        Позвонить
      </a>
      <a className="btn ghost sm" href={`https://wa.me/${d}`} target="_blank" rel="noreferrer">
        WhatsApp
      </a>
    </span>
  )
}

// Светлая и тёмная тема: атрибут на <html>, выбор хранится на устройстве.
export function ThemeToggle() {
  const [t, setT] = useState(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
  const next = t === 'light' ? 'dark' : 'light'
  return (
    <button
      className="icon-btn"
      aria-label={next === 'light' ? 'Светлая тема' : 'Тёмная тема'}
      title={next === 'light' ? 'Светлая тема' : 'Тёмная тема'}
      onClick={() => {
        document.documentElement.dataset.theme = next
        document.querySelector('meta[name=theme-color]')?.setAttribute('content', next === 'light' ? '#f5f2ea' : '#0b0b0c')
        localStorage.setItem('dt_theme', next)
        setT(next)
      }}
    >
      <Icon name={next === 'light' ? 'sun' : 'moon'} />
    </button>
  )
}

// ---------- форматирование ----------
// Время студии — всегда по Алматы, на каком бы устройстве ни открыли CRM.
export const TZ = 'Asia/Almaty'
export const money = (n: number | null | undefined) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' ₸'
// Чистая дата (YYYY-MM-DD) не сдвигается поясом; дата со временем — показывается по Алматы.
export const fmtDate = (d: string | null | undefined) =>
  !d ? '—' : d.length === 10 ? d.split('-').reverse().join('.') : new Date(d).toLocaleDateString('ru-RU', { timeZone: TZ })
export const fmtDateTime = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleString('ru-RU', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
export function fmtMinutes(m: number | null | undefined) {
  if (m == null) return '—'
  const h = Math.floor(m / 60)
  return h ? `${h} ч ${m % 60} мин` : `${m} мин`
}
// Склонение: plural(3, ['занятие', 'занятия', 'занятий']) → «3 занятия».
export function plural(n: number, [one, few, many]: [string, string, string]) {
  const a = Math.abs(n) % 100
  const b = a % 10
  return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many}`
}
const LESSON: [string, string, string] = ['занятие', 'занятия', 'занятий']
export const lessons = (n: number) => plural(n, LESSON)
export const years = (n: number) => plural(n, ['год', 'года', 'лет'])
// Стаж или срок обучения от даты: «2 года 3 мес.».
export function tenure(from: string | null | undefined) {
  if (!from) return null
  const a = new Date(from)
  const n = new Date()
  let m = (n.getFullYear() - a.getFullYear()) * 12 + n.getMonth() - a.getMonth() - (n.getDate() < a.getDate() ? 1 : 0)
  if (m < 0) return null
  if (m === 0) return 'меньше месяца'
  const y = Math.floor(m / 12)
  m %= 12
  return [y && years(y), m && `${m} мес.`].filter(Boolean).join(' ')
}
export const initials = (n: string) =>
  n
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase()

// ---------- иконки ----------
const PATHS = {
  bag: 'M5 8h14l1 13H4zM8.5 8V7a3.5 3.5 0 017 0v1',
  home: 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4.4 3.6-8 8-8s8 3.6 8 8',
  users: 'M9 11a3.2 3.2 0 100-6.4A3.2 3.2 0 009 11zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3 3 0 010 6M21 20c0-2.6-1.6-4.8-4-5.6',
  building: 'M4 3h16v18H4zM9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 3',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  menu: 'M4 6h16M4 12h16M4 18h16',
  out: 'M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 17l-5-5 5-5M5 12h11',
  side: 'M3 4h18v16H3zM9 4v16',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 018 0v4',
  key: 'M15 7a3 3 0 11-3 3M12 10l-9 9M7 15l2 2M5 17l2 2',
  play: 'M7 4l13 8-13 8V4z',
  stop: 'M6 6h12v12H6z',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-3.5-3.5',
  calendar: 'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4',
  funnel: 'M3 4h18l-7 8v6l-4 2v-8L3 4z',
  check: 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V5a2 2 0 012-2h9',
  chevron: 'M6 9l6 6 6-6',
  bell: 'M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 004 0',
  sun: 'M12 16a4 4 0 100-8 4 4 0 000 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z',
  chat: 'M21 12a8 8 0 01-11.8 7L4 20l1.2-4.6A8 8 0 1121 12z',
  family: 'M8 9a3 3 0 100-6 3 3 0 000 6zM2 21c0-3.3 2.7-6 6-6s6 2.7 6 6M17 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM15 21c0-2.5 1.2-4.5 3-5.3 1.9.8 3 2.8 3 5.3',
} as const
export type IconName = keyof typeof PATHS
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="i" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
