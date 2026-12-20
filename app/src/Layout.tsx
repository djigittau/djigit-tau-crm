import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth, useMe } from './lib/auth'
import { Icon, initials, ThemeToggle, act, toast, fmtDateTime, type IconName } from './lib/ui'
import { ROLE_LABEL, sb, type Role } from './lib/supabase'
import GlobalSearch from './GlobalSearch'
import ImportExcel from './pages/ImportExcel'

// Меню зависит от роли. Пункты добавляются по мере готовности этапов — неработающих разделов нет.
export type MenuItem = { to: string; label: string; icon: IconName; roles: Role[]; group: string }
const ALL: Role[] = ['director', 'manager', 'admin', 'sales', 'trainer']
const OFFICE: Role[] = ['director', 'manager', 'admin']
export const MENU: MenuItem[] = [
  { to: '/', label: 'Главная', icon: 'home', roles: ['director', 'manager', 'admin'], group: '' },
  { to: '/profile', label: 'Профиль', icon: 'user', roles: ALL, group: 'me' },
  { to: '/shift', label: 'Смена', icon: 'clock', roles: ['manager', 'admin', 'sales', 'trainer'], group: 'me' },
  { to: '/trials', label: 'Пробники', icon: 'funnel', roles: ['sales'], group: '' },
  { to: '/reminders', label: 'Напоминания', icon: 'bell', roles: ['sales'], group: '' },
  { to: '/trials', label: 'Пробники', icon: 'funnel', roles: OFFICE, group: 'Клиенты' },
  { to: '/reminders', label: 'Напоминания', icon: 'bell', roles: OFFICE, group: 'Клиенты' },
  { to: '/my-trials', label: 'Пробники', icon: 'funnel', roles: ['trainer'], group: 'Клиенты' },
  { to: '/students', label: 'Ученики', icon: 'users', roles: [...OFFICE, 'trainer'], group: 'Клиенты' },
  { to: '/frozen', label: 'Заморозка', icon: 'users', roles: OFFICE, group: 'Клиенты' },
  { to: '/left', label: 'Ушли', icon: 'users', roles: OFFICE, group: 'Клиенты' },
  { to: '/attendance', label: 'Посещаемость', icon: 'check', roles: [...OFFICE, 'trainer'], group: 'Занятия' },
  { to: '/groups', label: 'Группы', icon: 'layers', roles: [...OFFICE, 'trainer'], group: 'Занятия' },
  { to: '/schedule', label: 'Расписание', icon: 'calendar', roles: [...OFFICE, 'trainer'], group: 'Занятия' },
  { to: '/shifts', label: 'Смены сотрудников', icon: 'clock', roles: OFFICE, group: 'Занятия' },
  { to: '/payments', label: 'Оплаты', icon: 'check', roles: OFFICE, group: 'Деньги' },
  // Выручка, расходы и прибыль (итоги) — только директор.
  { to: '/finance', label: 'Финансы', icon: 'layers', roles: ['director'], group: 'Деньги' },
  { to: '/analytics', label: 'Аналитика и LTV', icon: 'funnel', roles: ['director'], group: 'Деньги' },
  // Зарплаты, аренда, расходы, медстраховка — только директор (14.12); управляющему и админу — оплаты и штрафы.
  { to: '/salaries', label: 'Зарплаты', icon: 'user', roles: ['director'], group: 'Деньги' },
  { to: '/rent', label: 'Аренда и коммунальные', icon: 'building', roles: ['director'], group: 'Деньги' },
  { to: '/expenses', label: 'Доп. расходы', icon: 'layers', roles: ['director'], group: 'Деньги' },
  { to: '/insurance', label: 'Медстраховка', icon: 'plus', roles: ['director'], group: 'Деньги' },
  { to: '/fines', label: 'Штрафы', icon: 'x', roles: OFFICE, group: 'Деньги' },
  // Сверка оплат с выпиской Kaspi — раз в месяц, только директор (17.12). Ничего не пишет в базу.
  { to: '/kaspi', label: 'Сверка с Kaspi', icon: 'check', roles: ['director'], group: 'Деньги' },
  { to: '/employees', label: 'Сотрудники', icon: 'user', roles: ['director', 'manager', 'admin'], group: 'Команда' },
  { to: '/branches', label: 'Филиалы', icon: 'building', roles: OFFICE, group: 'Команда' },
  { to: '/audit', label: 'Журнал действий', icon: 'lock', roles: ['director', 'manager', 'admin'], group: 'Команда' },
  { to: '/amocrm', label: 'Интеграция amoCRM', icon: 'key', roles: ['director'], group: 'Команда' },
]
// Слева — разделы, внутри раздела — вкладки. Короткие подписи вкладок.
const SECTION_ICON: Record<string, IconName> = { Клиенты: 'users', Занятия: 'calendar', Деньги: 'layers', Команда: 'building' }
const SHORT: Record<string, string> = { 'Аналитика и LTV': 'Аналитика', 'Аренда и коммунальные': 'Аренда', 'Смены сотрудников': 'Смены', 'Журнал действий': 'Журнал', 'Интеграция amoCRM': 'amoCRM', Медстраховка: 'Страховка', 'Доп. расходы': 'Расходы', 'Сверка с Kaspi': 'Kaspi' }
const BOTTOM: Partial<Record<Role, string[]>> = { trainer: ['/attendance', '/students', '/groups', '/schedule'], sales: ['/reminders', '/trials', '/shift'] }
// Первая страница — своя работа: офис — «Главная», продажи — кому написать, тренер — отметить занятия.
export const homeOf = (r: Role) => (r === 'sales' ? '/reminders' : r === 'trainer' ? '/attendance' : '/')
export const LONG_SHIFT_H = 12 // смена дольше — скорее всего забыли закрыть

export default function Layout() {
  const me = useMe()
  const { signOut } = useAuth()
  const [mini, setMini] = useState(localStorage.getItem('dt_mini') === '1')
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => setOpen(false), [loc.pathname, loc.search]) // меню на телефоне закрывается при любой смене страницы (в т.ч. «Назад», поиск)
  // Счётчики дел у пунктов меню: необработанные пробники и занятия без отметок за 30 дней. Обновляются при переходах и раз в 2 минуты.
  const [cnt, setCnt] = useState<Record<string, number>>({})
  const [longShift, setLongShift] = useState<string | null>(null)
  useEffect(() => {
    let off = false
    const load = async () => {
      const now = new Date().toISOString()
      const next: Record<string, number> = {}
      if (me.role !== 'trainer') {
        const { count } = await sb.from('trial_leads').select('id', { count: 'exact', head: true }).or(`status.eq.new,and(status.eq.booked,trial_at.lt.${now})`)
        next['/trials'] = count ?? 0
      }
      if (me.role !== 'sales') {
        let q = sb.from('lessons').select('id, attendance(count)').gte('starts_at', new Date(Date.now() - 30 * 864e5).toISOString()).lt('starts_at', now).neq('status', 'cancelled')
        if (me.role === 'trainer') q = q.eq('trainer_id', me.id)
        const { data } = await q
        next['/attendance'] = ((data ?? []) as { attendance: { count: number }[] }[]).filter((l) => !(l.attendance?.[0]?.count > 0)).length
      }
      if (me.role !== 'director') {
        const { data } = await sb.from('shifts').select('started_at').eq('profile_id', me.id).is('ended_at', null).limit(1)
        const s = data?.[0]?.started_at
        if (!off) setLongShift(s && Date.now() - new Date(s).getTime() > LONG_SHIFT_H * 3600e3 ? s : null)
      }
      if (!off) setCnt(next)
    }
    load()
    const t = setInterval(load, 120_000)
    return () => {
      off = true
      clearInterval(t)
    }
  }, [me.id, me.role, loc.pathname])
  const [meOpen, setMeOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  useEffect(() => setMeOpen(false), [loc.pathname])
  const items = MENU.filter((m) => m.roles.includes(me.role))
  const cur = items.find((m) => (m.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(m.to)))
  // Пункты слева: страница без раздела — сама по себе, раздел — одной строкой (ведёт на первую вкладку). «me» — в меню под аватаркой.
  const side: { key: string; to: string; label: string; icon: IconName; list: MenuItem[] }[] = []
  for (const m of items) {
    if (m.group === 'me') continue
    if (!m.group) side.push({ key: m.to, to: m.to, label: m.label, icon: m.icon, list: [m] })
    else {
      const s = side.find((x) => x.key === m.group)
      if (s) s.list.push(m)
      else side.push({ key: m.group, to: m.to, label: m.group, icon: SECTION_ICON[m.group] ?? m.icon, list: [m] })
    }
  }
  // Тренер и отдел продаж — прежнее меню: все пункты слева (Профиль и Смена тоже), без вкладок.
  const classic = me.role === 'trainer' || me.role === 'sales'
  const groups: [string, MenuItem[]][] = []
  for (const m of classic ? items : []) {
    const g = m.group === 'me' ? '' : m.group
    const last = groups[groups.length - 1]
    if (last?.[0] === g) last[1].push(m)
    else groups.push([g, [m]])
  }
  const section = classic ? undefined : side.find((s) => s.list.includes(cur!))
  const tabs = section && section.list.length > 1 ? section.list : null
  const title = section && section.key !== cur?.to ? section.label : cur?.label ?? ''
  const meItems = items.filter((m) => m.group === 'me')
  // Нижняя панель телефона: офис — первые 4 раздела; тренер и продажи — их главные страницы.
  const bottom: { to: string; label: string; icon: IconName; n: number; on: boolean }[] = classic
    ? (BOTTOM[me.role] ?? [])
        .map((to) => items.find((m) => m.to === to))
        .filter((m): m is MenuItem => !!m)
        .map((m) => ({ to: m.to, label: SHORT[m.label] ?? m.label, icon: m.icon, n: cnt[m.to] ?? 0, on: m === cur }))
    : side.slice(0, 4).map((s) => ({ to: s.to, label: s.label, icon: s.icon, n: s.list.reduce((t, m) => t + (cnt[m.to] ?? 0), 0), on: s === section }))

  return (
    <div className={'shell' + (mini ? ' mini' : '') + (open ? ' open' : '')}>
      <aside className="side">
        <div className="brand">
          <img src="eagle.png" alt="" />
          <b>
            DJIGIT TAU<span>студия кавказского танца</span>
          </b>
        </div>
        {classic ? (
          <nav>
            {groups.map(([g, list]) => (
              <div key={g || '-'} className="nav-group">
                {g && <div className="nav-head">{g}</div>}
                {list.map((m) => (
                  <NavLink key={m.to} to={m.to} end={m.to === '/'} title={m.label} onClick={() => setOpen(false)}>
                    <Icon name={m.icon} />
                    <span>{m.label}</span>
                    {cnt[m.to] ? <b className="nav-cnt">{cnt[m.to]}</b> : null}
                  </NavLink>
                ))}
              </div>
            ))}
          </nav>
        ) : (
        <nav className="nav5">
          {side.map((s) => {
            const n = s.list.reduce((t, m) => t + (cnt[m.to] ?? 0), 0)
            return (
              <NavLink key={s.key} to={s.to} end={s.to === '/'} title={s.label} className={() => (s === section ? 'active' : '')} onClick={() => setOpen(false)}>
                <Icon name={s.icon} />
                <span>{s.label}</span>
                {n ? <b className="nav-cnt">{n}</b> : null}
              </NavLink>
            )
          })}
        </nav>
        )}
        <div className="side-foot">
          <button
            className="nav-btn collapse"
            onClick={() => {
              setMini(!mini)
              localStorage.setItem('dt_mini', mini ? '0' : '1')
            }}
            title={mini ? 'Развернуть меню' : 'Свернуть меню'}
          >
            <Icon name="side" />
            <span>{mini ? 'Развернуть' : 'Свернуть меню'}</span>
          </button>
          <button className="nav-btn" onClick={signOut} title="Выйти">
            <Icon name="out" />
            <span>Выйти</span>
          </button>
        </div>
      </aside>
      <div className="dim" onClick={() => setOpen(false)} />
      <main className="main">
        <header className="top">
          <button className="icon-btn burger" onClick={() => setOpen(true)} aria-label="Открыть меню">
            <Icon name="menu" />
          </button>
          <h2>{title}</h2>
          <NavLink to={homeOf(me.role)} className="top-logo" aria-label="DJIGIT TAU — первая страница">
            <img src="eagle.png" alt="" />
            <b>DJIGIT TAU</b>
          </NavLink>
          <GlobalSearch />
          <ThemeToggle />
          <div className="me-wrap">
            <button className="me" onClick={() => setMeOpen(!meOpen)} aria-expanded={meOpen} aria-label="Меню профиля">
              <span className="avatar">{me.photo_url ? <img src={me.photo_url} alt="" /> : initials(me.full_name)}</span>
              <div>
                <b>{me.full_name}</b>
                <small>{ROLE_LABEL[me.role]} ▾</small>
              </div>
            </button>
            {meOpen && (
              <div className="me-menu" role="menu">
                {meItems.map((m) => (
                  <NavLink key={m.to} to={m.to} role="menuitem">
                    <Icon name={m.icon} /> {m.label}
                  </NavLink>
                ))}
                {me.role === 'director' && (
                  <button role="menuitem" onClick={() => { setMeOpen(false); setImporting(true) }}>
                    <Icon name="plus" /> Загрузить из Excel
                  </button>
                )}
                {me.role === 'director' && (
                  <button role="menuitem" disabled={exporting} onClick={async () => {
                    setExporting(true)
                    await act(async () => { const { exportAll } = await import('./pages/ExportExcel'); toast('Файл готов — ' + (await exportAll())) })
                    setExporting(false)
                  }}>
                    <Icon name="layers" /> {exporting ? 'Готовлю файл…' : 'Выгрузить в Excel'}
                  </button>
                )}
                <button role="menuitem" onClick={signOut}>
                  <Icon name="out" /> Выйти
                </button>
              </div>
            )}
          </div>
        </header>
        {tabs && (
          <nav className="tabs5" aria-label={section!.label}>
            {tabs.map((m) => (
              <NavLink key={m.to} to={m.to} end={m.to === '/'}>
                {SHORT[m.label] ?? m.label}
                {cnt[m.to] ? <b className="nav-cnt">{cnt[m.to]}</b> : null}
              </NavLink>
            ))}
          </nav>
        )}
        <div className="content">
          {longShift && loc.pathname !== '/shift' && (
            <NavLink to="/shift" className="alert bad shift-warn">
              Смена открыта с {fmtDateTime(longShift)} — больше {LONG_SHIFT_H} ч. Забыли закрыть? Нажмите, чтобы завершить.
            </NavLink>
          )}
          <Outlet />
        </div>
        {/* Телефон: нижняя панель — 4 главных раздела роли и «Ещё» (открывает всё меню). */}
        <nav className="tabbar" aria-label="Быстрое меню">
          {bottom.map((t) => (
            <NavLink key={t.to} to={t.to} end={t.to === '/'} className={() => (t.on ? 'active' : '')}>
              <Icon name={t.icon} size={22} />
              <span>{t.label}</span>
              {t.n ? <b className="nav-cnt">{t.n}</b> : null}
            </NavLink>
          ))}
          <button type="button" onClick={() => setOpen(true)}>
            <Icon name="menu" size={22} />
            <span>Ещё</span>
          </button>
        </nav>
        {importing && <ImportExcel onClose={() => setImporting(false)} />}
      </main>
    </div>
  )
}
