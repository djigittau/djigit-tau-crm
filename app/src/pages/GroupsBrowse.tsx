import { useState } from 'react'
import { sb, type Profile } from '../lib/supabase'
import { useLoad, must, State, Empty, Modal, Icon, initials, tenure, years, act } from '../lib/ui'
import { studentPhotoUrl } from '../lib/photo'
import { age, STUDENT_STATUS, WEEKDAYS } from '../lib/refs'
import { StaffHead, StaffProps } from './StaffCard'
import { StudentInfo, StudentForm, STUDENT_SELECT, useTrainerEdit, type StudentRow } from './Students'
import SaleModal from './SaleModal'

// Группы «по тренерам»: тренеры → группы тренера → ученики группы → профиль ученика (в «Учениках»).
export type BrowseGroup = {
  id: string
  name: string
  branch_id: string
  capacity: number | null
  duration_min: number
  status: 'active' | 'archived'
  branch: { name: string } | null
  group_trainers: { trainer_id: string }[]
  group_slots: { weekday: number; start_time: string }[]
  group_members: { left_at: string | null; students?: { status: string } | null }[]
}

const NONE = 'none' // группы без тренера
const slotText = (g: BrowseGroup) =>
  [...g.group_slots].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time)).map((x) => `${WEEKDAYS[x.weekday - 1]} ${x.start_time.slice(0, 5)}`).join(', ')
// Замороженные в счёт учеников не идут (они показаны отдельно внутри группы).
const count = (g: BrowseGroup) => g.group_members.filter((m) => !m.left_at && m.students?.status !== 'frozen').length

// self — режим тренера: сразу его группы, без списка тренеров; без телефонов родителей и продаж.
export default function GroupsBrowse({ groups, self }: { groups: BrowseGroup[]; self?: string }) {
  const [trainer, setTrainer] = useState<string | null>(self ?? null)
  const [group, setGroup] = useState<BrowseGroup | null>(null)
  const { data: trainers, loading, error } = useTrainers()
  const groupsOf = (id: string) => groups.filter((g) => (id === NONE ? !g.group_trainers.length : g.group_trainers.some((t) => t.trainer_id === id)))

  if (group) return <GroupView g={group} limited={!!self} onBack={() => setGroup(null)} />

  if (trainer) {
    const p = trainers?.find((t) => t.id === trainer)
    const list = groupsOf(trainer)
    return (
      <>
        {!self && (
          <button className="btn ghost sm" style={{ width: "fit-content" }} onClick={() => setTrainer(null)}>
            ← Все тренеры
          </button>
        )}
        <section className="card" style={{ marginTop: self ? 0 : 12 }}>
          {p ? (
            <>
              <StaffHead p={p} />
              <StaffProps p={p} />
            </>
          ) : trainer === NONE ? (
            <h2 style={{ margin: 0 }}>Группы без тренера</h2>
          ) : (
            <p className="muted">Загрузка…</p>
          )}
        </section>
        <h3 className="section-title">
          Группы · {list.length} · учеников {list.reduce((t, g) => t + count(g), 0)}
        </h3>
        {list.length ? (
          <div className="trial-grid">
            {list.map((g) => (
              <button key={g.id} className="card trial-card tile" onClick={() => setGroup(g)}>
                <h3>{g.name}</h3>
                <div className="muted small">{g.branch?.name}</div>
                <div className="small">{slotText(g) || 'дни не заданы'} · {g.duration_min} мин</div>
                <div className="tile-num">
                  {count(g)}
                  {g.capacity ? <span className="muted"> / {g.capacity}</span> : null} <small className="muted">учеников</small>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <Empty text="У тренера нет групп" icon="layers" />
        )}
      </>
    )
  }

  const cards = [...(trainers ?? []).map((t) => ({ id: t.id, p: t as Profile | null })), ...(groupsOf(NONE).length ? [{ id: NONE, p: null }] : [])]
  return (
    <State loading={loading} error={error}>
      <TrainerTiles
        items={cards.map((c) => {
          const list = groupsOf(c.id)
          return { ...c, line: `Групп: ${list.length} · учеников: ${list.reduce((t, g) => t + count(g), 0)}` }
        })}
        onPick={setTrainer}
      />
    </State>
  )
}

// Действующие тренеры (директор — все, офис — своих филиалов по RLS).
export const useTrainers = () =>
  useLoad(async () => must(await sb.from('profiles').select('*').eq('role', 'trainer').eq('status', 'active').order('full_name')) as Profile[], [])

// Плитки тренеров: фото, имя, стаж и строка-сводка. p = null — «Без тренера».
export function TrainerTiles({ items, onPick }: { items: { id: string; p: Profile | null; line: string }[]; onPick: (id: string) => void }) {
  if (!items.length) return <Empty text="Тренеров пока нет" icon="users" />
  return (
    <div className="trial-grid">
      {items.map(({ id, p, line }) => (
        <button key={id} className="card tile person-tile" onClick={() => onPick(id)}>
          <span className="avatar xl">{p?.photo_url ? <img src={p.photo_url} alt="" /> : p ? initials(p.full_name) : '—'}</span>
          <div>
            <h3>{p?.full_name ?? 'Без тренера'}</h3>
            {p && <small className="muted block">{tenure(p.hired_at) ? `Стаж: ${tenure(p.hired_at)}` : 'Стаж не указан'}</small>}
            <small className="block">{line}</small>
          </div>
        </button>
      ))}
    </div>
  )
}

type Pupil = { id: string; full_name: string; birth_date: string | null; photo_path: string | null; status: string; parent: { full_name: string; phone: string } | null }

function GroupView({ g, onBack, limited }: { g: BrowseGroup; onBack: () => void; limited?: boolean }) {
  const pilot = useTrainerEdit()
  const [adding, setAdding] = useState(false)
  const [v, setV] = useState(0) // перезагрузить список учеников после добавления
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <button className="btn ghost sm" style={{ width: "fit-content" }} onClick={onBack}>
          ← {limited ? 'Мои группы' : 'Группы тренера'}
        </button>
        {limited && pilot && (
          <button className="btn sm" style={{ width: 'fit-content' }} onClick={() => setAdding(true)}>
            <Icon name="plus" /> Добавить ученика
          </button>
        )}
      </div>
      {adding && (
        <AttachPupil
          g={g}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false)
            setV(v + 1)
          }}
        />
      )}
      <section className="card" style={{ marginTop: 12 }}>
        <h2 style={{ margin: '0 0 4px' }}>{g.name}</h2>
        <div className="muted">
          {g.branch?.name} · {slotText(g) || 'дни не заданы'} · {g.duration_min} мин
        </div>
        <div className="tile-num" style={{ marginTop: 8 }}>
          {count(g)}
          {g.capacity ? <span className="muted"> / {g.capacity}</span> : null} <small className="muted">учеников</small>
        </div>
      </section>
      <GroupPupils key={v} groupId={g.id} limited={limited} />
    </>
  )
}

type Found = { id: string; full_name: string; birth_date: string | null; status: string; group_id: string | null; group_name: string | null }

// Тренер прикрепляет к своей группе уже существующего ученика: поиск по филиалу группы (миграция 0048).
function AttachPupil({ g, onClose, onDone }: { g: BrowseGroup; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState('')
  const { data, loading } = useLoad(async () => (q.trim().length < 2 ? [] : (must(await sb.rpc('trainer_find_students', { p_group: g.id, p_q: q })) as Found[])), [q])
  async function attach(s: Found) {
    if (s.group_id && !confirm(`Перевести «${s.full_name}» из группы «${s.group_name}» в «${g.name}»?`)) return
    if (await act(async () => must(await sb.rpc('trainer_attach_student', { p_student: s.id, p_group: g.id })), 'Ученик прикреплён к группе')) onDone()
  }
  return (
    <Modal title={`Добавить в группу · ${g.name}`} onClose={onClose}>
      <input autoFocus placeholder="Имя ученика" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск ученика" />
      {q.trim().length < 2 ? (
        <p className="muted small">Начните вводить имя — покажем учеников вашего филиала</p>
      ) : loading && !data?.length ? (
        <p className="muted small">Поиск…</p>
      ) : data?.length ? (
        <table>
          <tbody>
            {data.map((s) => (
              <tr key={s.id}>
                <td>
                  <b>{s.full_name}</b>
                  <small className="muted block">{[s.birth_date && years(age(s.birth_date)!), STUDENT_STATUS[s.status], s.group_name ?? 'без группы'].filter(Boolean).join(' · ')}</small>
                </td>
                <td className="act">
                  {s.group_id === g.id ? (
                    <span className="badge ok">уже в группе</span>
                  ) : (
                    <button className="btn sm" onClick={() => attach(s)}>
                      Прикрепить
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">Никого не нашли</p>
      )}
    </Modal>
  )
}

// Ученики группы плитками; нажатие — профиль ученика окном (без перехода в «Ученики»).
export function GroupPupils({ groupId, limited }: { groupId: string; limited?: boolean }) {
  const { data, loading, error } = useLoad(async () => {
    const m = must(await sb.from('group_members').select('student_id').eq('group_id', groupId).is('left_at', null)) as { student_id: string }[]
    if (!m.length) return [] as Pupil[]
    return must(
      await sb.from('students').select('id, full_name, birth_date, photo_path, status, parent:parents(full_name, phone)').in('id', m.map((x) => x.student_id)).order('full_name'),
    ) as unknown as Pupil[]
  }, [groupId])
  const [open, setOpen] = useState<string | null>(null)
  const active = (data ?? []).filter((s) => s.status !== 'frozen')
  const frozen = (data ?? []).filter((s) => s.status === 'frozen')
  const tiles = (list: Pupil[]) => (
    <div className="trial-grid">
      {list.map((s) => (
        <button key={s.id} className="card tile person-tile" onClick={() => setOpen(s.id)}>
          <PupilAvatar s={s} />
          <div>
            <h3>{s.full_name}</h3>
            <small className="muted block">
              {s.birth_date ? years(age(s.birth_date)!) : 'возраст не указан'} · {STUDENT_STATUS[s.status]}
            </small>
            {s.parent && !limited && (
              <small className="block">
                {s.parent.full_name}, {s.parent.phone}
              </small>
            )}
          </div>
        </button>
      ))}
    </div>
  )
  return (
    <State loading={loading} error={error}>
      {open && <StudentModal id={open} groupId={groupId} limited={limited} onClose={() => setOpen(null)} />}
      {active.length ? (
        tiles(active)
      ) : !frozen.length ? (
        <Empty text="В группе пока нет учеников" icon="users" />
      ) : (
        <Empty text="Занимающихся учеников нет — все в заморозке" icon="users" />
      )}
      {frozen.length > 0 && (
        <>
          <h3 className="section-title">Заморозка · {frozen.length}</h3>
          {tiles(frozen)}
        </>
      )}
    </State>
  )
}

function PupilAvatar({ s }: { s: Pupil }) {
  const { data: url } = useLoad(() => studentPhotoUrl(s.photo_path), [s.photo_path])
  return <span className="avatar xl">{url ? <img src={url} alt="" /> : initials(s.full_name)}</span>
}

// Профиль ученика прямо в «Группах»: те же данные, что в «Учениках», продажа абонемента и «Изменить».
export function StudentModal({ id, groupId, onClose, limited }: { id: string; groupId: string; onClose: () => void; limited?: boolean }) {
  const { data: s, reload } = useLoad(async () => must(await sb.from('students').select(STUDENT_SELECT).eq('id', id).single()) as unknown as StudentRow, [id])
  const [selling, setSelling] = useState(false)
  const [editing, setEditing] = useState(false)
  const pilot = useTrainerEdit()
  if (editing && s)
    return (
      <StudentForm
        row={s}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false)
          reload()
        }}
      />
    )
  if (selling && s)
    return (
      <SaleModal
        studentId={s.id}
        branchId={s.branch_id}
        groupId={groupId}
        title={s.full_name}
        onClose={() => setSelling(false)}
        onDone={() => {
          setSelling(false)
          reload()
        }}
      />
    )
  return (
    <Modal
      title="Карточка ученика"
      onClose={onClose}
      footer={
        !limited ? (
          <>
            <button className="btn ghost" onClick={() => setSelling(true)} disabled={!s}>
              Продать абонемент
            </button>
            <button className="btn" onClick={() => setEditing(true)} disabled={!s}>
              <Icon name="edit" /> Изменить
            </button>
          </>
        ) : (
          pilot && (
            <button className="btn" onClick={() => setEditing(true)} disabled={!s}>
              <Icon name="edit" /> Изменить
            </button>
          )
        )
      }
    >
      {s ? <StudentInfo s={s} canEdit={!limited} photo={!limited || pilot} showParent={!limited} onPhoto={() => reload()} /> : <p className="muted">Загрузка…</p>}
    </Modal>
  )
}
