// Выгрузка всей CRM в один Excel-файл (директор): ученики, абонементы, оплаты, пробники, посещаемость, расходы, группы, сотрудники.
// Только чтение; права — RLS.
import { sb, ROLE_LABEL, type Role } from '../lib/supabase'
import { fetchAll, fmtDate, fmtDateTime } from '../lib/ui'
import { STUDENT_STATUS, TRIAL_STATUS, METHODS } from '../lib/refs'
import { xlsx, download, type Sheet } from '../lib/xlsx'

/* eslint-disable @typescript-eslint/no-explicit-any */
const all = (table: string, sel: string) => fetchAll<any>((a, b) => sb.from(table).select(sel).order('id').range(a, b))
const D = (v: string | null | undefined) => (v ? fmtDate(v) : null)
const DT = (v: string | null | undefined) => (v ? fmtDateTime(v) : null)
const n = (v: unknown) => (v == null || v === '' ? null : Number(v))
const ATT: Record<string, string> = { present: 'Был', absent: 'Не был', excused: 'Уважительная', makeup: 'Отработка' }

export async function exportAll() {
  const [students, sales, payments, trials, attendance, expenses, groups, staff] = await Promise.all([
    all('students', 'id, full_name, status, birth_date, start_date, comment, pay_exempt_until, pay_exempt_reason, branch:branches(name), parent:parents(full_name, phone), mgr:profiles!students_sales_manager_id_fkey(full_name), group_members(left_at, groups(name))'),
    all('sales', 'id, created_at, valid_from, valid_to, title, lessons_total, price, discount, amount_due, status, student:students(full_name), branch:branches(name), manager:profiles!sales_manager_id_fkey(full_name), payments(amount, kind)'),
    all('payments', 'id, paid_at, amount, kind, method, comment, student:students(full_name), branch:branches(name), sale:sales(title), received:profiles!payments_received_by_fkey(full_name)'),
    all('trial_leads', 'id, created_at, child_name, child_birth_date, parent_name, phone, status, trial_at, source, refusal_reason, comment, branch:branches(name), manager:profiles!trial_leads_manager_id_fkey(full_name)'),
    all('attendance', 'id, status, note, student:students(full_name), lesson:lessons(starts_at, groups(name), branches(name))'),
    all('expenses', 'id, spent_on, amount, method, comment, branch:branches(name), cat:expense_categories(name), resp:profiles!expenses_responsible_id_fkey(full_name)'),
    all('groups', 'id, name, status, capacity, branch:branches(name), group_trainers(profiles(full_name)), group_members(left_at)'),
    all('profiles', 'id, full_name, role, phone, email, status, hired_at, salary_percent'),
  ])
  const by = (k: string) => (a: any, b: any) => String(a[k] ?? '').localeCompare(String(b[k] ?? ''))
  const paid = (s: any) => (s.payments ?? []).reduce((t: number, p: any) => t + (p.kind === 'refund' ? -1 : 1) * Number(p.amount), 0)

  const sheets: Sheet[] = [
    { name: 'Ученики', rows: [['Ученик', 'Статус', 'Филиал', 'Группа', 'Родитель', 'Телефон', 'Дата рождения', 'Начал заниматься', 'Менеджер', 'Льгота до', 'Причина льготы', 'Комментарий'],
      ...students.sort(by('full_name')).map((s) => [s.full_name, STUDENT_STATUS[s.status] ?? s.status, s.branch?.name, (s.group_members ?? []).filter((m: any) => !m.left_at).map((m: any) => m.groups?.name).join(', '), s.parent?.full_name, s.parent?.phone, D(s.birth_date), D(s.start_date), s.mgr?.full_name, D(s.pay_exempt_until), s.pay_exempt_reason, s.comment])] },
    { name: 'Абонементы', rows: [['Начало', 'Окончание', 'Ученик', 'Филиал', 'Абонемент', 'Занятий', 'Цена', 'Скидка', 'К оплате', 'Оплачено', 'Долг', 'Статус', 'Менеджер', 'Внесено'],
      ...sales.sort(by('valid_from')).reverse().map((s) => [D(s.valid_from), D(s.valid_to), s.student?.full_name, s.branch?.name, s.title, n(s.lessons_total), n(s.price), n(s.discount), n(s.amount_due), paid(s), Math.max(0, Number(s.amount_due) - paid(s)), s.status === 'active' ? 'Действует' : 'Закрыт', s.manager?.full_name, DT(s.created_at)])] },
    { name: 'Оплаты', rows: [['Дата', 'Ученик', 'Филиал', 'Абонемент', 'Сумма', 'Вид', 'Способ', 'Кто внёс', 'Комментарий'],
      ...payments.sort(by('paid_at')).reverse().map((p) => [DT(p.paid_at), p.student?.full_name, p.branch?.name, p.sale?.title, (p.kind === 'refund' ? -1 : 1) * Number(p.amount), p.kind === 'refund' ? 'Возврат' : 'Оплата', METHODS[p.method] ?? p.method, p.received?.full_name, p.comment])] },
    { name: 'Пробники', rows: [['Заявка', 'Ребёнок', 'Дата рождения', 'Родитель', 'Телефон', 'Филиал', 'Статус', 'Пробное', 'Источник', 'Менеджер', 'Причина отказа', 'Комментарий'],
      ...trials.sort(by('created_at')).reverse().map((t) => [DT(t.created_at), t.child_name, D(t.child_birth_date), t.parent_name, t.phone, t.branch?.name, TRIAL_STATUS[t.status] ?? t.status, DT(t.trial_at), t.source, t.manager?.full_name, t.refusal_reason, t.comment])] },
    { name: 'Посещаемость', rows: [['Занятие', 'Группа', 'Филиал', 'Ученик', 'Отметка', 'Заметка'],
      ...attendance.sort((a, b) => String(b.lesson?.starts_at ?? '').localeCompare(String(a.lesson?.starts_at ?? ''))).map((a) => [DT(a.lesson?.starts_at), a.lesson?.groups?.name, a.lesson?.branches?.name, a.student?.full_name, ATT[a.status] ?? a.status, a.note])] },
    { name: 'Расходы', rows: [['Дата', 'Филиал', 'Статья', 'Сумма', 'Способ', 'Ответственный', 'Комментарий'],
      ...expenses.sort(by('spent_on')).reverse().map((e) => [D(e.spent_on), e.branch?.name, e.cat?.name, n(e.amount), METHODS[e.method] ?? e.method, e.resp?.full_name, e.comment])] },
    { name: 'Группы', rows: [['Группа', 'Филиал', 'Тренер', 'Учеников', 'Мест', 'Статус'],
      ...groups.sort(by('name')).map((g) => [g.name, g.branch?.name, (g.group_trainers ?? []).map((t: any) => t.profiles?.full_name).join(', '), (g.group_members ?? []).filter((m: any) => !m.left_at).length, n(g.capacity), g.status === 'active' ? 'Активна' : 'Архив'])] },
    { name: 'Сотрудники', rows: [['Сотрудник', 'Роль', 'Телефон', 'Email', 'Статус', 'Принят', '% тренера'],
      ...staff.sort(by('full_name')).map((p) => [p.full_name, ROLE_LABEL[p.role as Role] ?? p.role, p.phone, p.email, p.status === 'active' ? 'Активен' : 'Заблокирован', D(p.hired_at), n(p.salary_percent)])] },
  ]
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' })
  download(xlsx(sheets), `DJIGIT TAU CRM ${day}.xlsx`)
  return sheets.map((s) => `${s.name}: ${s.rows.length - 1}`).join(', ')
}
