import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth, useMe } from './lib/auth'
import { Icon, initials, ThemeToggle, type IconName } from './lib/ui'
import { ROLE_LABEL, sb, type Role } from './lib/supabase'
import GlobalSearch from './GlobalSearch'

// Меню зависит от роли. Пункты добавляются по мере готовности этапов — неработающих разделов нет.
export type MenuItem = { to: string; label: string; icon: IconName; roles: Role[]; group: string }
const ALL: Role[] = ['director', 'manager', 'admin', 'sales', 'trainer']
const OFFICE: Role[] = ['director', 'manager', 'admin']
export const MENU: MenuItem[] = [
  { to: '/', label: 'Главная', icon: 'home', roles: ['director', 'manager', 'admin'], group: '' },
  { to: '/profile', label: 'Профиль', icon: 'user', roles: ALL, group: '' },
  { to: '/shift', label: 'Смена', icon: 'clock', roles: ['manager', 'admin', 'sales', 'trainer'], group: '' },
  { to: '/trials', label: 'Пробники', icon: 'funnel', roles: ['sales'], group: '' },
  { to: '/reminders', label: 'Напоминания', icon: 'bell', roles: ['sales'], group: '' },
  { to: '/trials', label: 'Пробники', icon: 'funnel', roles: OFFICE, group: 'Клиенты' },
  { to: '/reminders', label: 'Напоминания', icon: 'bell', roles: OFFICE, group: 'Клиенты' },
  { to: '/my-trials', label: 'Пробники', icon: 'funnel', roles: ['trainer'], group: 'Клиенты' },
  { to: '/students', label: 'Ученики', icon: 'users', roles: [...OFFICE, 'trainer'], group: 'Клиенты' },
  { to: '/attendance', label: 'Посещаемость', icon: 'check', roles: [...OFFICE, 'trainer'], group: 'Занятия' },
  { to: '/groups', label: 'Группы', icon: 'layers', roles: [...OFFICE, 'trainer'], group: 'Занятия' },
  { to: '/schedule', label: 'Расписание', icon: 'calendar', roles: [...OFFICE, 'trainer'], group: 'Занятия' },
  { to: '/shifts', label: 'Смены сотрудников', icon: 'clock', roles: OFFICE, group: 'Занятия' },
  { to: '/payments', label: 'Оплаты', icon: 'check', roles: OFFICE, group: 'Деньги' },
  { to: '/finance', label: 'Финансы', icon: 'layers', roles: OFFICE, group: 'Деньги' },
  { to: '/analytics', label: 'Аналитика и LTV', icon: 'funnel', roles: ['director', 'manager', 'admin'], group: 'Деньги' },
  { to: '/salaries', label: 'Зарплаты', icon: 'user', roles: OFFICE, group: 'Деньги' },
  { to: '/rent', label: 'Аренда и коммунальные', icon: 'building', roles: OFFICE, group: 'Деньги' },
  { to: '/expenses', label: 'Доп. расходы', icon: 'layers', roles: OFFICE, group: 'Деньги' },
  { to: '/insurance', label: 'Медстраховка', icon: 'plus', roles: OFFICE, group: 'Деньги' },
  { to: '/fines', label: 'Штрафы', icon: 'x', roles: OFFICE, group: 'Деньги' },
  { to: '/branches', label: 'Филиалы', icon: 'building', roles: OFFICE, group: 'Управление' },
  { to: '/employees', label: 'Сотрудники', icon: 'user', roles: ['director', 'manager', 'admin'], group: 'Управление' },
  { to: '/audit', label: 'Журнал действий', icon: 'lock', roles: ['director', 'manager', 'admin'], group: 'Управление' },
  { to: '/amocrm', label: 'Интеграция amoCRM', icon: 'key', roles: ['director'], group: 'Управление' },
]
export const homeOf = (r: Role) => (r === 'director' || r === 'manager' || r === 'admin' ? '/' : '/profile')

export default function Layout() {
  const me = useMe()
  const { signOut } = useAuth()
  const [mini, setMini] = useState(localStorage.getItem('dt_mini') === '1')
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => setOpen(false), [loc.pathname, loc.search]) // меню на телефоне закрывается при любой смене страницы (в т.ч. «Назад», поиск)
  // Счётчики дел у пунктов меню: необработанные пробники и занятия без отметок за 30 дней. Обновляются при переходах и раз в 2 минуты.
  const [cnt, setCnt] = useState<Record<string, number>>({})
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
      if (!off) setCnt(next)
    }
    load()
    const t = setInterval(load, 120_000)
    return () => {
      off = true
      clearInterval(t)
    }
  }, [me.id, me.role, loc.pathname])
  const items = MENU.filter((m) => m.roles.includes(me.role))
  const title = items.find((m) => (m.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(m.to)))?.label ?? ''
  // Разделы меню (как в amoCRM): заголовок сворачивает раздел, раздел с открытой страницей всегда раскрыт.
  const groups: [string, MenuItem[]][] = []
  for (const m of items) {
    const last = groups[groups.length - 1]
    if (last?.[0] === m.group) last[1].push(m)
    else groups.push([m.group, [m]])
  }
  const [closed, setClosed] = useState<string[]>(() => JSON.parse(localStorage.getItem('dt_closed') || '[]'))
  const toggle = (g: string) => {
    const next = closed.includes(g) ? closed.filter((x) => x !== g) : [...closed, g]
    setClosed(next)
    localStorage.setItem('dt_closed', JSON.stringify(next))
  }

  return (
    <div className={'shell' + (mini ? ' mini' : '') + (open ? ' open' : '')}>
      <aside className="side">
        <div className="brand">
          <img src="eagle.png" alt="" />
          <b>
            DJIGIT TAU<span>CRM</span>
          </b>
        </div>
        <nav>
          {groups.map(([g, list]) => {
            const shut = !!g && closed.includes(g) && !list.some((m) => m.label === title)
            return (
              <div key={g || '-'} className="nav-group">
                {g && (
                  <button className="nav-head" onClick={() => toggle(g)} aria-expanded={!shut}>
                    {g}
                    <Icon name="chevron" size={14} />
                  </button>
                )}
                {!shut &&
                  list.map((m) => (
                    <NavLink key={m.to} to={m.to} end={m.to === '/'} title={m.label} onClick={() => setOpen(false)}>
                      <Icon name={m.icon} />
                      <span>{m.label}</span>
                      {cnt[m.to] ? <b className="nav-cnt" title={m.to === '/attendance' ? 'Занятий без отметок за 30 дней' : 'Новые заявки и прошедшие неотмеченные пробники'}>{cnt[m.to]}</b> : null}
                    </NavLink>
                  ))}
              </div>
            )
          })}
        </nav>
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
          <GlobalSearch />
          <ThemeToggle />
          <div className="me">
            <span className="avatar">{me.photo_url ? <img src={me.photo_url} alt="" /> : initials(me.full_name)}</span>
            <div>
              <b>{me.full_name}</b>
              <small>{ROLE_LABEL[me.role]}</small>
            </div>
          </div>
        </header>
        <div className="content">
          <Outlet />
        </div>
      </main>
    </div>
  )
}
