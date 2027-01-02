import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth, useMe } from './lib/auth'
import { Icon, initials, ThemeToggle, act, toast, fmtDateTime, type IconName } from './lib/ui'
import { ROLE_LABEL, sb, type Role } from './lib/supabase'
import GlobalSearch from './GlobalSearch'
import ImportExcel from './pages/ImportExcel'
import Helper from './Helper'
import { marksSince } from './lib/refs'
import { loadRace, leader, lastMonday } from './pages/WeekRace'

// Меню зависит от роли. Пункты добавляются по мере готовности этапов — неработающих разделов нет.
export type MenuItem = { to: string; label: string; icon: IconName; roles: Role[]; group: string }
const ALL: Role[] = ['director', 'manager', 'admin', 'sales', 'trainer']
const OFFICE: Role[] = ['director', 'manager', 'admin']
// 22.12 «Горный орёл»: слева только отделы, страницы отдела — вкладками сверху. Порядок внутри отдела = порядок вкладок.
export const MENU: MenuItem[] = [
  { to: '/', label: 'Главная', icon: 'home', roles: OFFICE, group: '' },
  // 23.12: поручения сотрудникам (0051). У продаж — внутри «Продаж», у офиса — отдельной кнопкой.
  { to: '/tasks', label: 'Задачи', icon: 'check', roles: OFFICE, group: '' },
  { to: '/profile', label: 'Профиль', icon: 'user', roles: ALL, group: 'me' },
  { to: '/shift', label: 'Смена', icon: 'clock', roles: ['manager', 'admin'], group: 'me' },
  { to: '/reminders', label: 'Мой день', icon: 'home', roles: ['sales'], group: 'Продажи' },
  // 25.12: управляющий и админ вносят оплаты — первой вкладкой. Итоги студии на странице видит только директор.
  { to: '/payments', label: 'Оплаты', icon: 'check', roles: ['manager', 'admin'], group: 'Продажи' },
  { to: '/reminders', label: 'Напоминания', icon: 'bell', roles: OFFICE, group: 'Продажи' },
  { to: '/trials', label: 'Пробники', icon: 'funnel', roles: [...OFFICE, 'sales'], group: 'Продажи' },
  { to: '/tasks', label: 'Задачи', icon: 'check', roles: ['sales'], group: 'Продажи' },
  { to: '/payments', label: 'Оплаты', icon: 'check', roles: ['director'], group: 'Продажи' },
  { to: '/merch', label: 'Мерч', icon: 'layers', roles: ['manager'], group: 'Продажи' }, // 0057: админу пока не открыт
  { to: '/left', label: 'Ушли', icon: 'users', roles: OFFICE, group: 'Продажи' },
  { to: '/attendance', label: 'Посещаемость', icon: 'check', roles: OFFICE, group: 'Учебный отдел' },
  { to: '/attendance', label: 'Занятие', icon: 'check', roles: ['trainer'], group: 'Учебный отдел' },
  { to: '/students', label: 'Ученики', icon: 'users', roles: [...OFFICE, 'trainer'], group: 'Учебный отдел' },
  { to: '/absent', label: 'Давно не ходят', icon: 'users', roles: OFFICE, group: 'Учебный отдел' }, // 0054
  { to: '/frozen', label: 'Заморозка', icon: 'users', roles: OFFICE, group: 'Учебный отдел' },
  { to: '/groups', label: 'Группы', icon: 'layers', roles: [...OFFICE, 'trainer'], group: 'Учебный отдел' },
  { to: '/schedule', label: 'Расписание', icon: 'calendar', roles: [...OFFICE, 'trainer'], group: 'Учебный отдел' },
  { to: '/my-trials', label: 'Пробники', icon: 'funnel', roles: ['trainer'], group: 'Учебный отдел' },
  { to: '/tasks', label: 'Задачи', icon: 'check', roles: ['trainer'], group: 'Учебный отдел' },
  // 01.01: у директора мерч — отдельной кнопкой слева, у управляющего внутри «Продаж».
  { to: '/merch', label: 'Мерч', icon: 'bag', roles: ['director'], group: '' },
  // Выручка, расходы и прибыль (итоги) — только директор.
  { to: '/finance', label: 'Финансы', icon: 'layers', roles: ['director'], group: 'Финансы' },
  { to: '/analytics', label: 'Аналитика и LTV', icon: 'funnel', roles: ['director'], group: 'Финансы' },
  // Зарплаты, аренда, расходы, медстраховка — только директор (14.12); управляющему и админу — оплаты и штрафы.
  { to: '/salaries', label: 'Зарплаты', icon: 'user', roles: ['director'], group: 'Финансы' },
  { to: '/rent', label: 'Аренда и коммунальные', icon: 'building', roles: ['director'], group: 'Финансы' },
  { to: '/expenses', label: 'Доп. расходы', icon: 'layers', roles: ['director'], group: 'Финансы' },
  { to: '/insurance', label: 'Медстраховка', icon: 'plus', roles: ['director'], group: 'Финансы' },
  { to: '/fines', label: 'Штрафы', icon: 'x', roles: ['director'], group: 'Финансы' },
  // Сверка оплат с выпиской Kaspi — раз в месяц, только директор (17.12). Ничего не пишет в базу.
  { to: '/kaspi', label: 'Сверка с Kaspi', icon: 'check', roles: ['director'], group: 'Финансы' },
  { to: '/employees', label: 'Сотрудники', icon: 'user', roles: OFFICE, group: 'Персонал' },
  { to: '/shifts', label: 'Смены сотрудников', icon: 'clock', roles: OFFICE, group: 'Персонал' },
  // Управляющий и админ выписывают штрафы — у них это в «Персонале», раздела «Финансы» у них нет.
  { to: '/fines', label: 'Штрафы', icon: 'x', roles: ['manager', 'admin'], group: 'Персонал' },
  { to: '/branches', label: 'Филиалы', icon: 'building', roles: OFFICE, group: 'Персонал' },
  { to: '/audit', label: 'Журнал действий', icon: 'lock', roles: OFFICE, group: 'Персонал' },
  { to: '/amocrm', label: 'Интеграция amoCRM', icon: 'key', roles: ['director'], group: 'Персонал' },
  // Продажи и тренер отмечают смену каждый день — отдельной кнопкой слева, а не в меню профиля.
  // тренер (как в предпоказе): внизу три кнопки — Учебный · Заработок · Смена
  { to: '/my-salary', label: 'Заработок', icon: 'layers', roles: ['trainer'], group: '' },
  { to: '/shift', label: 'Смена', icon: 'clock', roles: ['sales', 'trainer'], group: '' },
]
// Слева — отделы, внутри отдела — вкладки. Короткие подписи вкладок.
const SECTION_ICON: Record<string, IconName> = { Продажи: 'funnel', 'Учебный отдел': 'users', Финансы: 'layers', Персонал: 'building' }
const SHORT: Record<string, string> = { 'Аналитика и LTV': 'Аналитика', 'Аренда и коммунальные': 'Аренда', 'Смены сотрудников': 'Смены', 'Журнал действий': 'Журнал', 'Интеграция amoCRM': 'amoCRM', Медстраховка: 'Страховка', 'Доп. расходы': 'Расходы', 'Сверка с Kaspi': 'Kaspi' }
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
  const [forgot, setForgot] = useState<{ id: string; starts_at: string } | null>(null) // тренер: занятие идёт 15+ минут, а отметок нет
  const [won, setWon] = useState(false) // лидер прошлой недели — золотой газырь на аватарке
  useEffect(() => {
    if (me.role === 'sales' || me.role === 'trainer') loadRace(lastMonday()).then((r) => setWon(leader(r, me.role as 'sales' | 'trainer') === me.id)).catch(() => {}) // украшение: без него всё работает
  }, [me.id, me.role])
  useEffect(() => {
    let off = false
    const load = async () => {
      const now = new Date().toISOString()
      const next: Record<string, number> = {}
      if (me.role !== 'trainer') {
        // только этот месяц: хвосты прошлого месяца остаются там (как в «Мой день»)
        const m0 = new Date(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' }).slice(0, 8) + '01T00:00:00+05:00').toISOString()
        const { count } = await sb.from('trial_leads').select('id', { count: 'exact', head: true }).or(`and(status.eq.new,created_at.gte.${m0}),and(status.eq.booked,trial_at.lt.${now},trial_at.gte.${m0})`)
        next['/trials'] = count ?? 0
      }
      if (me.role !== 'trainer') {
        const { count } = await sb.from('tasks').select('id', { count: 'exact', head: true }).eq('assignee_id', me.id).is('done_at', null)
        next['/tasks'] = count ?? 0
      }
      if (me.role !== 'sales') {
        let q = sb.from('lessons').select('id, starts_at, attendance(count)').gte('starts_at', marksSince()).lt('starts_at', now).neq('status', 'cancelled')
        if (me.role === 'trainer') q = q.eq('trainer_id', me.id)
        const { data } = await q
        const miss = ((data ?? []) as { id: string; starts_at: string; attendance: { count: number }[] }[]).filter((l) => !(l.attendance?.[0]?.count > 0))
        next['/attendance'] = miss.length
        const almaty = (t: string | number) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' })
        if (!off) setForgot(me.role === 'trainer' ? miss.find((l) => almaty(l.starts_at) === almaty(Date.now()) && Date.now() - Date.parse(l.starts_at) >= 15 * 6e4) ?? null : null)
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
    window.addEventListener('dt-marked', load) // отметили занятие — напоминание сразу уходит
    return () => {
      off = true
      clearInterval(t)
      window.removeEventListener('dt-marked', load)
    }
  }, [me.id, me.role, loc.pathname])
  const [meOpen, setMeOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  useEffect(() => setMeOpen(false), [loc.pathname])
  const items = MENU.filter((m) => m.roles.includes(me.role))
  // Точное совпадение или вложенный путь: иначе «/shifts» считался «/shift».
  const cur = items.find((m) => (m.to === '/' ? loc.pathname === '/' : loc.pathname === m.to || loc.pathname.startsWith(m.to + '/')))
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
  // У всех ролей одинаково: отдел слева, его страницы — вкладками. У продаж и тренера слева 2 кнопки: свой отдел и «Смена».
  const section = side.find((s) => s.list.includes(cur!))
  // Вкладки у каждого отдела, даже из одной страницы — видно, где ты (у управляющего в «Финансах» только «Штрафы»).
  const tabs = section && section.key !== section.to ? section.list : null
  const title = section && section.key !== cur?.to ? section.label : cur?.label ?? ''
  const meItems = items.filter((m) => m.group === 'me')
  // Нижняя панель телефона: первые 4 отдела роли.
  // У отдела продаж внизу — сами страницы: «Мой день», «Пробники», «Смена».
  const bottom = me.role === 'sales'
    ? items.filter((m) => m.group !== 'me').slice(0, 4).map((m) => ({ to: m.to, label: m.label, icon: m.icon, n: cnt[m.to] ?? 0, on: m === cur }))
    : side.slice(0, 4).map((s) => ({ to: s.to, label: s.label === 'Учебный отдел' ? 'Учебный' : s.label, icon: s.icon, n: s.list.reduce((t, m) => t + (cnt[m.to] ?? 0), 0), on: s === section }))

  return (
    <div className={'shell role-' + me.role + (mini ? ' mini' : '') + (open ? ' open' : '')}>
      <aside className="side">
        <div className="brand">
          <img src="eagle.png" alt="" />
          <b>
            DJIGIT TAU<span>студия кавказского танца</span>
          </b>
        </div>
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
        <svg className="ridge" viewBox="0 0 400 90" preserveAspectRatio="none" aria-hidden="true">
          <path className="r1" d="M0 90 L0 62 L38 40 L62 52 L104 14 L132 38 L160 28 L196 58 L232 22 L262 44 L300 6 L338 46 L372 34 L400 52 L400 90Z" />
          <path className="r2" d="M0 90 L0 74 L46 58 L88 70 L140 46 L190 72 L240 52 L292 70 L344 56 L400 68 L400 90Z" />
          <path className="snow" d="M300 6 L314 20 L306 18 L298 26 L290 18 L284 20Z M104 14 L116 26 L108 24 L102 30 L96 24 L92 26Z" />
        </svg>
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
            <span>студия кавказского танца</span>
          </NavLink>
          <GlobalSearch />
          <ThemeToggle />
          <div className="me-wrap">
            <button className="me" onClick={() => setMeOpen(!meOpen)} aria-expanded={meOpen} aria-label="Меню профиля">
              <span className="avatar">{me.photo_url ? <img src={me.photo_url} alt="" /> : initials(me.full_name)}</span>
              {won && <i className="gz-lead on-ava" role="img" aria-label="Лидер прошлой недели" title="Лидер прошлой недели" />}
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
          {forgot && (
            <NavLink to={`/attendance?lesson=${forgot.id}`} className="alert bad forgot">
              Отметьте занятие в {new Date(forgot.starts_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' })}: отметок ещё нет
            </NavLink>
          )}
          {longShift && loc.pathname !== '/shift' && (
            <NavLink to="/shift" className="alert bad shift-warn">
              Смена открыта с {fmtDateTime(longShift)} — больше {LONG_SHIFT_H} ч. Забыли закрыть? Нажмите, чтобы завершить.
            </NavLink>
          )}
          <Outlet />
          {(me.role === 'director' || me.role === 'manager' || me.role === 'admin') && <Helper />}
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
