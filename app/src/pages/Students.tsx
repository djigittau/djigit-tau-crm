import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { sb, normPhone } from '../lib/supabase'
import { useMe } from '../lib/auth'
import { useLoad, must, fetchAll, State, PageHead, Empty, Modal, Field, Icon, act, toast, fmtDate, fmtDateTime, money, lessons, initials, tenure, Contact, years } from '../lib/ui'
import { uploadPhoto, studentPhotoUrl } from '../lib/photo'
import { DanceInput } from '../lib/DanceInput'
import { danceId, loadBranches, loadDances, loadGroups, STUDENT_STATUS, GENDER, METHODS, age, today, thisMonth, monthName } from '../lib/refs'
import SaleModal from './SaleModal'

export type StudentRow = Row
type Row = {
  id: string
  account_no: number // лицевой счёт для Kaspi, даёт база (0056)
  full_name: string
  birth_date: string | null
  gender: string | null
  branch_id: string
  dance_type_id: string | null
  start_date: string | null
  status: string
  comment: string | null
  photo_path: string | null
  pay_exempt_until: string | null
  pay_exempt_reason: string | null
  parent: { full_name: string; phone: string } | null
  dance: { name: string } | null
  branch: { name: string } | null
  group_members: { group_id: string; joined_at: string; left_at: string | null; groups: { name: string; group_trainers: { profiles: { full_name: string } | null }[] } | null }[]
}
type Draft = {
  id?: string
  full_name: string
  birth_date: string
  gender: string
  branch_id: string
  group_id: string
  dance: string // название направления: можно вписать новое
  start_date: string
  status: string
  comment: string
  parent_name: string
  parent_phone: string
}

const currentGroup = (r: Row) => r.group_members.find((m) => !m.left_at)
const PAGE = 50
const monthEndOf = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).toISOString().slice(0, 10)

// Пилот: тренер из настройки trainer_edit_students может менять своих учеников (то же проверяет база, миграция 0045).
export function useTrainerEdit() {
  const me = useMe()
  const { data } = useLoad(async () => {
    if (me.role !== 'trainer') return false
    const v = (await sb.from('crm_settings').select('value').eq('key', 'trainer_edit_students').maybeSingle()).data?.value
    return Array.isArray(v) && (v.includes('*') || v.includes(me.id)) // "*" — все тренеры (миграция 0047)
  }, [me.id])
  return !!data
}

export default function Students({ frozen = false, left = false }: { frozen?: boolean; left?: boolean } = {}) {
  const me = useMe()
  const canEdit = me.role !== 'trainer'
  const pilot = useTrainerEdit()
  const [q, setQ] = useState('')
  const [f, setF] = useState({ branch: '', group: '', status: frozen ? 'frozen' : left ? 'left' : 'active' })
  const [editing, setEditing] = useState<Row | 'new' | null>(null)
  const [card, setCard] = useState<Row | null>(null)
  const [selling, setSelling] = useState<Row | null>(null)
  const [params, setParams] = useSearchParams()
  const boss = me.role === 'director' || me.role === 'manager' || me.role === 'admin'
  // Разбор оплаты: «Без абонемента» и «Абонемент без срока» (#/students?f=nosub с «Главной»).
  useEffect(() => {
    const v = params.get('f')
    if (v === 'nosub' || v === 'noterm' || v === 'nogroup') {
      setF((x) => ({ ...x, status: v }))
      setParams({}, { replace: true })
    }
  }, [params]) // eslint-disable-line react-hooks/exhaustive-deps
  // Длинный список — по 50 строк; новый поиск или фильтр снова показывает первые 50.
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => setLimit(PAGE), [q, f])
  const [exempt, setExempt] = useState<{ s: Row; until: string; reason: string } | null>(null)
  const [term, setTerm] = useState<{ s: Row; to: string } | null>(null)
  const pay = f.status === 'nosub' || f.status === 'noterm'
  const sales = useLoad(
    async () =>
      pay
        ? await fetchAll<{ student_id: string; valid_from: string; valid_to: string | null }>((a, b) =>
            sb.from('sales').select('student_id, valid_from, valid_to').eq('status', 'active').order('id').range(a, b),
          )
        : null,
    [pay],
  )

  const { data, loading, error, reload } = useLoad(async () => {
    const [students, branches, groups, dances] = await Promise.all([
      fetchAll((a, b) => sb.from('students').select(STUDENT_SELECT).order('full_name').order('id').range(a, b)),
      loadBranches(),
      loadGroups(),
      loadDances(),
    ])
    return { students: students as unknown as Row[], branches, groups, dances }
  }, [])
  // Переход из «Групп» (#/students?open=<id>) — сразу открыть профиль ученика.
  useEffect(() => {
    const id = params.get('open')
    const r = id && data?.students.find((x) => x.id === id)
    if (r) {
      setCard(r)
      setParams({}, { replace: true })
    }
  }, [data, params]) // eslint-disable-line react-hooks/exhaustive-deps

  const t0 = today()
  const valid = new Set((sales.data ?? []).filter((x) => x.valid_from <= t0 && (!x.valid_to || x.valid_to >= t0)).map((x) => x.student_id))
  const noTerm = new Set((sales.data ?? []).filter((x) => !x.valid_to).map((x) => x.student_id))
  const list = (data?.students ?? []).filter((s) => {
    if (f.status === 'nosub') {
      if (s.status !== 'active' || valid.has(s.id) || (s.pay_exempt_until && s.pay_exempt_until >= t0)) return false
    } else if (f.status === 'noterm') {
      if (s.status !== 'active' || !noTerm.has(s.id)) return false
    } else if (f.status === 'nogroup') {
      if (s.status !== 'active' || currentGroup(s)) return false
    } else if (f.status && !q && s.status !== f.status) return false // при поиске — все статусы (замороженные, ушедшие тоже находятся)
    if (f.branch && s.branch_id !== f.branch) return false
    if (f.group && currentGroup(s)?.group_id !== f.group) return false
    if (!q) return true
    const t = [s.full_name, s.parent?.full_name, s.parent?.phone].join(' ').toLowerCase()
    return t.includes(q.toLowerCase()) || String(s.account_no) === q.trim() || (normPhone(q).length > 3 && normPhone(s.parent?.phone ?? '').includes(normPhone(q)))
  })

  return (
    <>
      <PageHead title={frozen ? 'Заморозка' : left ? 'Ушли' : me.role === 'trainer' ? 'Мои ученики' : 'Ученики'} sub={data ? `Найдено: ${list.length}` : undefined}>
        {canEdit && (
          <button className="btn" onClick={() => setEditing('new')}>
            <Icon name="plus" /> Добавить ученика
          </button>
        )}
      </PageHead>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <input placeholder="Ученик, родитель или телефон" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск" />
        </div>
        {(data?.branches.length ?? 0) > 1 && (
          <select value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value, group: '' })} aria-label="Филиал">
            <option value="">Все филиалы</option>
            {data!.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        <select value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })} aria-label="Группа">
          <option value="">Все группы</option>
          {data?.groups.filter((g) => !f.branch || g.branch_id === f.branch).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Статус">
          <option value="">Все статусы</option>
          {Object.entries(STUDENT_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
          {canEdit && <option value="nosub">Без абонемента — разобрать</option>}
          {canEdit && <option value="noterm">Абонемент без срока</option>}
          <option value="nogroup">Занимается, но без группы</option>
        </select>
      </div>
      {pay && (
        <p className="muted" style={{ margin: '0 0 10px' }}>
          {f.status === 'nosub'
            ? 'Активные ученики без действующего абонемента на сегодня. Для каждого: продать абонемент, отметить «Ушёл» или дать льготу до даты.'
            : 'У этих учеников абонемент без даты окончания — CRM считает его бессрочным. Укажите, до какого числа он действует.'}
        </p>
      )}
      <State loading={loading || sales.loading} error={error || sales.error}>
        <section className="card flush">
          {list.length ? (
            <div className="table-wrap">
              <table className="auto">
                <thead>
                  <tr>
                    <th>Ученик</th>
                    {me.role !== 'trainer' && <th>Родитель: ФИО и телефон</th>}
                    <th>Группа</th>
                    <th>Направление</th>
                    <th>Филиал</th>
                    <th>Начало</th>
                    <th>Статус</th>
                    {pay && <th />}
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, limit).map((s) => (
                    <tr key={s.id} className="clickable" onClick={() => setCard(s)}>
                      <td>
                        <b>{s.full_name}</b>
                        {age(s.birth_date) != null && <small className="muted"> · {years(age(s.birth_date)!)}</small>}
                      </td>
                      {me.role !== 'trainer' && (
                        <td>
                          {s.parent ? (
                            <span className="nowrap">
                              {s.parent.full_name} <span className="muted">· {s.parent.phone}</span>
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                      <td>{currentGroup(s)?.groups?.name ?? <span className="muted">без группы</span>}</td>
                      <td>{s.dance?.name ?? '—'}</td>
                      <td>{s.branch?.name}</td>
                      <td>{fmtDate(s.start_date)}</td>
                      <td>
                        <span className={'badge ' + (s.status === 'active' ? 'ok' : s.status === 'left' ? 'bad' : 'warn-b')}>{STUDENT_STATUS[s.status]}</span>
                      </td>
                      {pay && (
                        <td className="act" onClick={(e) => e.stopPropagation()}>
                          <div className="row nowrap">
                            {f.status === 'nosub' ? (
                              <>
                                <button className="btn sm" onClick={() => setSelling(s)}>
                                  Продать
                                </button>
                                <button
                                  className="btn ghost sm"
                                  onClick={async () => {
                                    if (!confirm(`${s.full_name} больше не занимается? Ученик перейдёт в «Ушёл» и выйдет из группы.`)) return
                                    if (
                                      await act(async () => {
                                        must(await sb.from('students').update({ status: 'left' }).eq('id', s.id))
                                        if (currentGroup(s)) must(await sb.rpc('move_student_group', { p_student: s.id, p_group: null }))
                                      }, 'Отмечено: ушёл')
                                    )
                                      reload()
                                  }}
                                >
                                  Ушёл
                                </button>
                                <button className="btn ghost sm" onClick={() => setExempt({ s, until: monthEndOf(t0), reason: '' })}>
                                  Льгота
                                </button>
                              </>
                            ) : boss ? (
                              <button className="btn sm" onClick={() => setTerm({ s, to: '' })}>
                                Указать срок
                              </button>
                            ) : (
                              <span className="muted">срок указывает управляющий</span>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {list.length > limit && (
                <div className="more-row">
                  <button className="btn ghost" onClick={() => setLimit(limit + PAGE)}>
                    Показать ещё {Math.min(PAGE, list.length - limit)} из {list.length - limit}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <Empty text={q || f.branch || f.group ? 'Ничего не найдено' : canEdit ? 'Учеников пока нет. Нажмите «Добавить ученика».' : 'В ваших группах пока нет учеников'} icon="users" />
          )}
        </section>
      </State>

      {card && (
        <Modal
          title="Карточка ученика"
          onClose={() => setCard(null)}
          footer={
            canEdit ? (
              <>
                <button className="btn ghost" onClick={() => setSelling(card)}>
                  Продать абонемент
                </button>
                <button className="btn" onClick={() => setEditing(card)}>
                  <Icon name="edit" /> Изменить
                </button>
              </>
            ) : (
              pilot && (
                <button className="btn" onClick={() => setEditing(card)}>
                  <Icon name="edit" /> Изменить
                </button>
              )
            )
          }
        >
          <StudentInfo
            s={card}
            canEdit={canEdit}
            photo={canEdit || pilot}
            showParent={me.role !== 'trainer'}
            onPhoto={(path) => {
              setCard({ ...card, photo_path: path })
              reload()
            }}
          />
        </Modal>
      )}

      {selling && (
        <SaleModal
          studentId={selling.id}
          branchId={selling.branch_id}
          groupId={currentGroup(selling)?.group_id}
          title={selling.full_name}
          onClose={() => setSelling(null)}
          onDone={() => {
            setSelling(null)
            setCard(null)
            reload()
            sales.reload()
          }}
        />
      )}

      {exempt && (
        <Modal
          title={`Льгота · ${exempt.s.full_name}`}
          onClose={() => setExempt(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setExempt(null)}>
                Отмена
              </button>
              <button
                className="btn"
                onClick={async () => {
                  if (
                    await act(async () => {
                      if (!exempt.until || exempt.until < t0) throw new Error('Укажите дату не раньше сегодняшней')
                      if (!exempt.reason.trim()) throw new Error('Укажите причину льготы')
                      must(await sb.from('students').update({ pay_exempt_until: exempt.until, pay_exempt_reason: exempt.reason.trim() }).eq('id', exempt.s.id))
                    }, 'Льгота сохранена')
                  ) {
                    setExempt(null)
                    reload()
                  }
                }}
              >
                Сохранить
              </button>
            </>
          }
        >
          <p className="muted">Ученик занимается без оплаты до указанной даты и не считается должником. Потом снова попадёт в «Без абонемента».</p>
          <div className="form-grid">
            <Field label="Без оплаты до *">
              <input type="date" min={t0} value={exempt.until} onChange={(e) => setExempt({ ...exempt, until: e.target.value })} />
            </Field>
            <Field label="Причина *">
              <input value={exempt.reason} placeholder="многодетная семья, ребёнок сотрудника…" onChange={(e) => setExempt({ ...exempt, reason: e.target.value })} />
            </Field>
          </div>
        </Modal>
      )}

      {term && (
        <Modal
          title={`Срок абонемента · ${term.s.full_name}`}
          onClose={() => setTerm(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setTerm(null)}>
                Отмена
              </button>
              <button
                className="btn"
                onClick={async () => {
                  if (
                    await act(async () => {
                      if (!term.to) throw new Error('Укажите дату окончания')
                      must(await sb.from('sales').update({ valid_to: term.to }).eq('student_id', term.s.id).eq('status', 'active').is('valid_to', null))
                    }, 'Срок указан')
                  ) {
                    setTerm(null)
                    sales.reload()
                  }
                }}
              >
                Сохранить
              </button>
            </>
          }
        >
          <p className="muted">Дата ставится всем абонементам этого ученика без срока. После неё ученик попадёт в «Без абонемента», если не продлит.</p>
          <Field label="Действует до *">
            <input type="date" value={term.to} onChange={(e) => setTerm({ ...term, to: e.target.value })} />
          </Field>
        </Modal>
      )}

      {editing && (
        <StudentForm
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            setCard(null)
            reload()
          }}
        />
      )}
    </>
  )
}

// Форма «Новый ученик» / «Изменить ученика»: в «Учениках» и в профиле ученика из «Групп», «Расписания», «Оплат».
export function StudentForm({ row: r, onClose, onSaved, groupId }: { row?: Row; onClose: () => void; onSaved: () => void; groupId?: string }) {
  // Тренер (пилот) не видит и не меняет филиал и родителя — база тоже их не даст изменить.
  const trainer = useMe().role === 'trainer'
  const { data } = useLoad(async () => {
    const [branches, groups, dances] = await Promise.all([loadBranches(), loadGroups(), loadDances()])
    return { branches, groups, dances }
  }, [])
  const [draft, setDraft] = useState<Draft>({
    id: r?.id,
    full_name: r?.full_name ?? '',
    birth_date: r?.birth_date ?? '',
    gender: r?.gender ?? '',
    branch_id: r?.branch_id ?? '',
    group_id: r ? currentGroup(r)?.group_id ?? '' : groupId ?? '',
    dance: r?.dance?.name ?? '',
    start_date: r?.start_date ?? today(),
    status: r?.status ?? 'active',
    comment: r?.comment ?? '',
    parent_name: r?.parent?.full_name ?? '',
    parent_phone: r?.parent?.phone ?? '',
  })
  // Один филиал — подставить его сразу.
  useEffect(() => {
    if (data?.branches.length === 1 && !draft.branch_id) setDraft((d) => ({ ...d, branch_id: data.branches[0].id }))
  }, [data]) // eslint-disable-line react-hooks/exhaustive-deps

  // Подставить имя, если родитель с таким телефоном уже есть среди видимых.
  async function lookupParent(phone: string) {
    if (normPhone(phone).length < 11 || draft.parent_name) return
    const res = await sb.from('parents').select('full_name').eq('phone_norm', normPhone(phone)).maybeSingle()
    const name = res.data?.full_name
    if (name) setDraft((d) => ({ ...d, parent_name: name }))
  }

  async function save() {
    const ok = await act(async () => {
      if (!draft.full_name.trim()) throw new Error('Введите ФИО ученика')
      if (!trainer && !draft.branch_id) throw new Error('Выберите филиал')
      let parent_id: string | null = null
      if (!trainer && draft.parent_phone.trim()) parent_id = must(await sb.rpc('find_or_create_parent', { p_name: draft.parent_name, p_phone: draft.parent_phone, p_branch: draft.branch_id })) as string
      const row = {
        full_name: draft.full_name.trim(),
        birth_date: draft.birth_date || null,
        gender: draft.gender || null,
        branch_id: draft.branch_id,
        dance_type_id: await danceId(draft.dance),
        start_date: draft.start_date || null,
        status: draft.status,
        comment: draft.comment.trim() || null,
        ...(trainer ? {} : { parent_id }),
      }
      let id = draft.id
      if (trainer && !id) {
        // Новый ученик от тренера — только в свою группу, филиал база берёт из группы (миграция 0046).
        if (!draft.group_id) throw new Error('Выберите группу')
        const created = must(await sb.rpc('trainer_add_student', { p_full_name: row.full_name, p_birth: row.birth_date, p_gender: row.gender, p_group: draft.group_id, p_dance: row.dance_type_id, p_start: row.start_date, p_comment: row.comment })) as string
        setDraft((d) => ({ ...d, id: created })) // повторное «Сохранить» не создаст дубль
        return
      }
      if (id) must(await sb.from('students').update(row).eq('id', id))
      else {
        id = (must(await sb.from('students').insert(row).select('id').single()) as { id: string }).id
        const saved = id
        setDraft((d) => ({ ...d, id: saved })) // ученик уже сохранён: повторное «Сохранить» не создаст дубль
      }
      const before = r ? currentGroup(r)?.group_id ?? '' : ''
      if (draft.group_id !== before) must(await sb.rpc('move_student_group', { p_student: id, p_group: draft.group_id || null }))
    }, 'Ученик сохранён')
    if (ok) onSaved()
  }

  return (
    <Modal
      title={draft.id ? 'Изменить ученика' : 'Новый ученик'}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn" onClick={save}>
            Сохранить
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="ФИО ученика *" full>
          <input autoFocus value={draft.full_name} onChange={(e) => setDraft({ ...draft, full_name: e.target.value })} />
        </Field>
        <Field label="Дата рождения">
          <input type="date" value={draft.birth_date} onChange={(e) => setDraft({ ...draft, birth_date: e.target.value })} />
        </Field>
        <Field label="Пол">
          <select value={draft.gender} onChange={(e) => setDraft({ ...draft, gender: e.target.value })}>
            <option value="">—</option>
            <option value="male">Мальчик</option>
            <option value="female">Девочка</option>
          </select>
        </Field>
        {!trainer && (
          <>
            <Field label="Телефон родителя" hint="Если родитель уже есть в базе — ученик привяжется к нему">
              <input value={draft.parent_phone} inputMode="tel" placeholder="+7 700 000 00 00" onChange={(e) => setDraft({ ...draft, parent_phone: e.target.value })} onBlur={(e) => lookupParent(e.target.value)} />
            </Field>
            <Field label="ФИО родителя" hint="Если изменить — ФИО обновится у родителя">
              <input value={draft.parent_name} onChange={(e) => setDraft({ ...draft, parent_name: e.target.value })} />
            </Field>
            <Field label="Филиал *" hint={draft.id && r && draft.branch_id !== r.branch_id ? 'Ученик выйдет из текущей группы — выберите группу нового филиала. Прежние оплаты останутся в старом филиале' : undefined}>
              <select value={draft.branch_id} onChange={(e) => setDraft({ ...draft, branch_id: e.target.value, group_id: '' })}>
                <option value="">—</option>
                {data?.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        <Field label="Группа" hint={draft.id ? 'При смене группы история перехода сохранится' : undefined}>
          <select value={draft.group_id} onChange={(e) => setDraft({ ...draft, group_id: e.target.value })}>
            <option value="">без группы</option>
            {data?.groups.filter((g) => (trainer && !draft.id) || g.branch_id === draft.branch_id).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Направление">
          <DanceInput dances={data?.dances ?? []} value={draft.dance} onChange={(v) => setDraft({ ...draft, dance: v })} />
        </Field>
        <Field label="Дата начала обучения">
          <input type="date" value={draft.start_date} onChange={(e) => setDraft({ ...draft, start_date: e.target.value })} />
        </Field>
        {r && !trainer && (
          <div className="full">
            <SalesHistory studentId={r.id} month={thisMonth()} sell={{ branchId: r.branch_id, groupId: currentGroup(r)?.group_id, title: r.full_name }} />
          </div>
        )}
        <Field label="Статус">
          <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
            {Object.entries(STUDENT_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Комментарий" full>
          <textarea value={draft.comment} onChange={(e) => setDraft({ ...draft, comment: e.target.value })} />
        </Field>
      </div>
    </Modal>
  )
}

const ATT: Record<string, string> ={ present: 'Был', absent: 'Не был', excused: 'Уважительная', makeup: 'Отработка' }

// Последние 20 отметок ученика.
function AttendanceHistory({ studentId }: { studentId: string }) {
  const { data } = useLoad(
    async () =>
      must(
        await sb
          .from('attendance')
          .select('status, note, lessons!inner(starts_at, groups(name))')
          .eq('student_id', studentId)
          .order('starts_at', { referencedTable: 'lessons', ascending: false })
          .limit(20),
      ) as unknown as { status: string; note: string | null; lessons: { starts_at: string; groups: { name: string } | null } }[],
    [studentId],
  )
  if (!data) return null
  const ok = data.filter((a) => a.status === 'present' || a.status === 'makeup').length
  return (
    <>
      <h3>Посещаемость{data.length ? ` · ${Math.round((ok / data.length) * 100)}% из последних ${data.length}` : ''}</h3>
      {data.length ? (
        <table>
          <tbody>
            {[...data]
              .sort((a, b) => b.lessons.starts_at.localeCompare(a.lessons.starts_at))
              .map((a, i) => (
                <tr key={i}>
                  <td>{fmtDateTime(a.lessons.starts_at)}</td>
                  <td>{a.lessons.groups?.name}</td>
                  <td className="num">
                    <span className={'badge ' + (a.status === 'absent' ? 'bad' : a.status === 'excused' ? 'warn-b' : 'ok')}>{ATT[a.status]}</span>
                    {a.note && <small className="muted block">{a.note}</small>}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Отметок пока нет</p>
      )}
    </>
  )
}

// Абонементы и оплаты ученика. Остаток занятий = занятий в абонементе − посещённых с даты начала.
// Возврат — отдельная запись (платёж не удаляется); оформляет директор или управляющий, база проверяет сумму и права.
type Pay = { id: string; amount: number; method: string; paid_at: string; kind: string; comment: string | null }
type Sale = { id: string; branch_id: string; title: string; lessons_total: number | null; price: number; discount: number; amount_due: number; valid_from: string; valid_to: string | null; status: string; payments: Pay[] }
type EditPay = { id: string; amount: string; method: string; date: string; was: string; comment: string }
type EditSale = { sale: Sale; title: string; lessons: string; price: string; discount: string; from: string; to: string; pays: EditPay[] }
const almatyDate = (t: string) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' })
// month — только абонемент этого месяца (блок «Оплата за месяц» в окне «Изменить ученика»).
function SalesHistory({ studentId, month, sell }: { studentId: string; month?: string; sell?: { branchId: string; groupId?: string | null; title: string } }) {
  const me = useMe()
  const boss = me.role === 'director' || me.role === 'manager' || me.role === 'admin'
  const [refund, setRefund] = useState<{ sale: Sale; max: number; amount: string; method: string; reason: string; key: string } | null>(null)
  const [edit, setEdit] = useState<EditSale | null>(null)
  const [selling, setSelling] = useState(false)
  const { data, reload } = useLoad(async () => {
    const [sales, visits] = await Promise.all([
      sb.from('sales').select('id, branch_id, title, lessons_total, price, discount, amount_due, valid_from, valid_to, status, created_at, payments(id, amount, method, paid_at, kind, comment)').eq('student_id', studentId).order('created_at', { ascending: false }).then(must),
      sb.from('attendance').select('status, lessons!inner(starts_at)').eq('student_id', studentId).in('status', ['present', 'makeup']).then(must),
    ])
    return {
      sales: sales as unknown as Sale[],
      visits: (visits as unknown as { lessons: { starts_at: string } }[]).map((v) => v.lessons.starts_at),
    }
  }, [studentId])
  if (!data) return null
  const cur = data.sales.find((s) => s.status === 'active')
  const left = cur?.lessons_total ? cur.lessons_total - data.visits.filter((t) => t.slice(0, 10) >= cur.valid_from).length : null
  const paidOf = (s: Sale) => s.payments.reduce((t, p) => t + (p.kind === 'refund' ? -p.amount : p.amount), 0)
  const shown = month ? data.sales.filter((s) => s.status === 'active' && s.valid_from.slice(0, 7) === month) : data.sales
  const monthPaid = shown.reduce((t, s) => t + paidOf(s), 0)
  const monthDue = shown.reduce((t, s) => t + Number(s.amount_due), 0)
  const lastPrice = data.sales.find((s) => s.status === 'active' && (!month || s.valid_from.slice(0, 7) < month))?.amount_due

  async function doRefund() {
    if (!refund) return
    const ok = await act(async () => {
      const v = Number(refund.amount)
      if (!(v > 0)) throw new Error('Сумма возврата должна быть больше нуля')
      if (v > refund.max) throw new Error(`Можно вернуть не больше ${money(refund.max)}`)
      if (!refund.reason.trim()) throw new Error('Укажите причину возврата')
      must(
        await sb.from('payments').insert({
          sale_id: refund.sale.id, branch_id: refund.sale.branch_id, kind: 'refund', amount: v, method: refund.method,
          comment: refund.reason.trim(), received_by: me.id, idempotency_key: refund.key,
        }),
      )
    }, 'Возврат оформлен')
    if (ok) {
      setRefund(null)
      reload()
    }
  }

  function openEdit(s: Sale) {
    setEdit({
      sale: s, title: s.title, lessons: s.lessons_total ? String(s.lessons_total) : '', price: String(s.price), discount: String(s.discount),
      from: s.valid_from, to: s.valid_to ?? '',
      pays: s.payments.filter((p) => p.kind === 'payment').map((p) => ({ id: p.id, amount: String(p.amount), method: p.method, date: almatyDate(p.paid_at), was: almatyDate(p.paid_at), comment: p.comment ?? '' })),
    })
  }

  // Изменения пишутся в журнал действий триггером базы; оплаты не удаляются — только правятся или возвращаются.
  async function saveEdit() {
    if (!edit) return
    const ok = await act(async () => {
      const price = Number(edit.price), discount = Number(edit.discount || 0), n = edit.lessons ? Number(edit.lessons) : null
      if (!edit.title.trim()) throw new Error('Укажите название абонемента')
      if (!(price >= 0) || !(discount >= 0) || discount > price) throw new Error('Проверьте цену и скидку')
      if (n != null && !(n > 0)) throw new Error('Количество занятий должно быть больше нуля')
      if (!edit.from) throw new Error('Укажите дату начала')
      if (edit.to && edit.to < edit.from) throw new Error('Дата окончания раньше даты начала')
      for (const p of edit.pays) if (!(Number(p.amount) > 0) || !p.date) throw new Error('У каждой оплаты нужна сумма больше нуля и дата')
      must(await sb.from('sales').update({ title: edit.title.trim(), lessons_total: n, price, discount, valid_from: edit.from, valid_to: edit.to || null }).eq('id', edit.sale.id))
      for (const p of edit.pays) {
        const row: Record<string, unknown> = { amount: Number(p.amount), method: p.method, comment: p.comment.trim() || null }
        if (p.date !== p.was) row.paid_at = `${p.date}T12:00:00+05:00`
        must(await sb.from('payments').update(row).eq('id', p.id))
      }
    }, 'Абонемент и оплаты сохранены')
    if (ok) {
      setEdit(null)
      reload()
    }
  }

  return (
    <>
      {month ? (
        <h3>
          Оплата за {monthName(month)}{' '}
          <span className={'badge ' + (!shown.length ? 'bad' : monthPaid < monthDue ? 'warn-b' : 'ok')}>{!shown.length ? 'не оплачено' : monthPaid < monthDue ? `долг ${money(monthDue - monthPaid)}` : 'оплачено'}</span>
        </h3>
      ) : (
      <h3>
        Абонементы и оплаты
        {left != null && <span className={'badge ' + (left > 2 ? 'ok' : left > 0 ? 'warn-b' : 'bad')}> осталось занятий: {Math.max(0, left)}</span>}
      </h3>
      )}
      {shown.length ? (
        <table>
          <tbody>
            {shown.map((s) => {
              const paid = paidOf(s)
              return (
                <tr key={s.id}>
                  <td>
                    {s.title}
                    <small className="muted block">
                      с {fmtDate(s.valid_from)}
                      {s.lessons_total ? ` · ${lessons(s.lessons_total)}` : ''}
                      {s.payments.length
                        ? ' · ' + s.payments.map((p) => (p.kind === 'refund' ? `возврат −${money(p.amount)} (${p.comment})` : `${money(p.amount)} ${METHODS[p.method]}`)).join(', ')
                        : ''}
                    </small>
                  </td>
                  <td className="num">
                    {money(paid)} / {money(s.amount_due)}
                    {s.status === 'cancelled' ? (
                      <small className="muted block">абонемент закрыт</small>
                    ) : (
                      paid < s.amount_due && !s.payments.some((p) => p.kind === 'refund') && <small className="danger-text block">долг {money(s.amount_due - paid)}</small>
                    )}
                    {boss && (
                      <button className="btn ghost sm" onClick={() => openEdit(s)}>
                        {month ? 'Изменить оплату' : 'Изменить'}
                      </button>
                    )}
                    {boss && paid > 0 && (
                      <button
                        className="btn ghost sm"
                        onClick={() => setRefund({ sale: s, max: paid, amount: String(paid), method: s.payments.find((p) => p.kind === 'payment')?.method ?? 'cash', reason: '', key: crypto.randomUUID() })}
                      >
                        Возврат
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : month ? (
        boss && sell && (
          <button type="button" className="btn sm" onClick={() => setSelling(true)}>
            Принять оплату за {monthName(month)}
          </button>
        )
      ) : (
        <p className="muted">Абонементов пока нет</p>
      )}
      {selling && month && sell && (
        <SaleModal
          studentId={studentId}
          branchId={sell.branchId}
          groupId={sell.groupId}
          title={sell.title}
          preset={{ name: `Абонемент · ${monthName(month)}`, price: lastPrice ? String(lastPrice) : '', validFrom: `${month}-01` }}
          onClose={() => setSelling(false)}
          onDone={() => {
            setSelling(false)
            reload()
          }}
        />
      )}
      {refund && (
        <Modal
          title={`Возврат: ${refund.sale.title}`}
          onClose={() => setRefund(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setRefund(null)}>
                Отмена
              </button>
              <button className="btn danger" onClick={doRefund}>
                Оформить возврат
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Сумма, ₸" hint={`Оплачено по абонементу: ${money(refund.max)}`}>
              <input type="number" min={1} max={refund.max} value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} />
            </Field>
            <Field label="Способ">
              <select value={refund.method} onChange={(e) => setRefund({ ...refund, method: e.target.value })}>
                {Object.entries(METHODS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Причина" full>
              <input value={refund.reason} onChange={(e) => setRefund({ ...refund, reason: e.target.value })} placeholder="Переезд, болезнь…" />
            </Field>
          </div>
        </Modal>
      )}
      {edit && (
        <Modal
          title="Изменить абонемент и оплаты"
          onClose={() => setEdit(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setEdit(null)}>
                Отмена
              </button>
              <button className="btn" onClick={saveEdit}>
                Сохранить
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="Название" full>
              <input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
            </Field>
            <Field label="Занятий" hint="пусто — без ограничения">
              <input type="number" min={1} value={edit.lessons} onChange={(e) => setEdit({ ...edit, lessons: e.target.value })} />
            </Field>
            <Field label="Цена, ₸">
              <input type="number" min={0} value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} />
            </Field>
            <Field label="Скидка, ₸">
              <input type="number" min={0} value={edit.discount} onChange={(e) => setEdit({ ...edit, discount: e.target.value })} />
            </Field>
            <Field label="Действует с">
              <input type="date" value={edit.from} onChange={(e) => setEdit({ ...edit, from: e.target.value })} />
            </Field>
            <Field label="Действует до">
              <input type="date" value={edit.to} onChange={(e) => setEdit({ ...edit, to: e.target.value })} />
            </Field>
          </div>
          {edit.pays.map((p, i) => {
            const set = (v: Partial<EditPay>) => setEdit({ ...edit, pays: edit.pays.map((x, j) => (j === i ? { ...x, ...v } : x)) })
            return (
              <div key={p.id}>
                <h4 style={{ margin: '14px 0 6px' }}>Оплата {edit.pays.length > 1 ? i + 1 : ''}</h4>
                <div className="form-grid">
                  <Field label="Сумма, ₸">
                    <input type="number" min={1} value={p.amount} onChange={(e) => set({ amount: e.target.value })} />
                  </Field>
                  <Field label="Способ">
                    <select value={p.method} onChange={(e) => set({ method: e.target.value })}>
                      {Object.entries(METHODS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Дата оплаты">
                    <input type="date" value={p.date} max={today()} onChange={(e) => set({ date: e.target.value })} />
                  </Field>
                  <Field label="Комментарий">
                    <input value={p.comment} onChange={(e) => set({ comment: e.target.value })} />
                  </Field>
                </div>
              </div>
            )
          })}
          {!edit.pays.length && <p className="muted">Оплат по абонементу нет — внесите оплату через «Продать / оплатить».</p>}
        </Modal>
      )}
    </>
  )
}

export const STUDENT_SELECT =
  '*, parent:parents(full_name, phone), dance:dance_types(name), branch:branches(name), group_members(group_id, joined_at, left_at, groups(name, group_trainers(profiles(full_name))))'

// Профиль ученика: шапка с фото, данные, оплаты, посещаемость, история групп. Используется в «Учениках» и «Группах».
export function StudentInfo({ s, canEdit, showParent, onPhoto, photo = canEdit }: { s: Row; canEdit: boolean; showParent: boolean; onPhoto: (path: string) => void; photo?: boolean }) {
  return (
    <>
      <StudentHead s={s} canEdit={photo} onPhoto={onPhoto} />
      <dl className="props">
        <dt>Лицевой счёт</dt>
        <dd>
          <b style={{ fontSize: 18, letterSpacing: '.06em' }}>{s.account_no}</b>{' '}
          <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(String(s.account_no)).then(() => toast('Номер скопирован'))}>
            Скопировать
          </button>
        </dd>
        <dt>Статус</dt>
        <dd>{STUDENT_STATUS[s.status]}</dd>
        <dt>Группа</dt>
        <dd>
          {currentGroup(s)?.groups?.name ?? 'без группы'}
          {(() => {
            const t = currentGroup(s)?.groups?.group_trainers.map((x) => x.profiles?.full_name).filter(Boolean)
            return t?.length ? <span className="muted"> · тренер {t.join(', ')}</span> : null
          })()}
        </dd>
        <dt>Дата рождения</dt>
        <dd>
          {fmtDate(s.birth_date)}
          {age(s.birth_date) != null && ` (${years(age(s.birth_date)!)})`}
        </dd>
        <dt>Пол</dt>
        <dd>{s.gender ? GENDER[s.gender] : '—'}</dd>
        {showParent && (
          <>
            <dt>Родитель</dt>
            <dd>
              {s.parent ? `${s.parent.full_name}, ${s.parent.phone}` : '—'}
              <Contact phone={s.parent?.phone} />
            </dd>
          </>
        )}
        <dt>Филиал</dt>
        <dd>{s.branch?.name}</dd>
        <dt>Направление</dt>
        <dd>{s.dance?.name ?? '—'}</dd>
        <dt>Начало обучения</dt>
        <dd>
          {fmtDate(s.start_date)}
          {tenure(s.start_date) && <span className="muted"> · учится {tenure(s.start_date)}</span>}
        </dd>
        <dt>Комментарий</dt>
        <dd>{s.comment ?? '—'}</dd>
      </dl>
      {canEdit && <SalesHistory studentId={s.id} />}
      <AttendanceHistory studentId={s.id} />
      <h3>История групп</h3>
      {s.group_members.length ? (
        <table>
          <tbody>
            {[...s.group_members]
              .sort((a, b) => b.joined_at.localeCompare(a.joined_at))
              .map((m, i) => (
                <tr key={i}>
                  <td>{m.groups?.name}</td>
                  <td className="num">
                    {fmtDate(m.joined_at)} — {m.left_at ? fmtDate(m.left_at) : <span className="badge ok">сейчас</span>}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Ещё не был в группах</p>
      )}
    </>
  )
}

// Фото ученика: закрытая корзина, временная ссылка. Менять может офис и продажи филиала (проверяет Storage).
function StudentHead({ s, canEdit, onPhoto }: { s: Row; canEdit: boolean; onPhoto: (path: string) => void }) {
  const { data: url } = useLoad(() => studentPhotoUrl(s.photo_path), [s.photo_path])
  const [busy, setBusy] = useState(false)
  return (
    <div className="person">
      <span className="avatar xl">{url ? <img src={url} alt="" /> : initials(s.full_name)}</span>
      <div>
        <h2>{s.full_name}</h2>
        {s.birth_date && <small className="muted block">{years(age(s.birth_date)!)}</small>}
        {canEdit && (
          <label className="btn ghost sm" style={{ marginTop: 8 }}>
            {busy ? 'Загрузка…' : s.photo_path ? 'Сменить фото' : 'Добавить фото'}
            <input
              type="file"
              accept="image/*"
              hidden
              disabled={busy}
              onChange={async (e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (!f) return
                setBusy(true)
                let path = ''
                const ok = await act(async () => {
                  path = await uploadPhoto('students', s.id, f)
                  must(await sb.from('students').update({ photo_path: path }).eq('id', s.id))
                }, 'Фото сохранено')
                setBusy(false)
                if (ok) onPhoto(path)
              }}
            />
          </label>
        )}
      </div>
    </div>
  )
}
