-- DJIGIT TAU CRM · 0054 · «Гонка недели» и «Давно не ходят» (идеи 5 и 6, 24.12.2026). Только чтение, таблицы не меняются.

-- Гонка: имена и количества за неделю с понедельника p_from. Без денег. Продажи видят продажи, тренеры — тренеров, директор — всех.
-- security definer: по RLS сотрудник видит только свои продажи и занятия, а сравнить нужно весь отдел.
create function public.week_race(p_from date) returns table (kind text, id uuid, full_name text, n integer, total integer)
language sql stable security definer set search_path = '' as $$
  with w as (select p_from::timestamp at time zone private.tz() as t0, (p_from + 7)::timestamp at time zone private.tz() as t1)
  select 'sales', p.id, p.full_name, count(s.id)::int, count(s.id)::int
  from public.profiles p cross join w
  left join public.sales s on s.manager_id = p.id and s.status = 'active' and s.created_at >= w.t0 and s.created_at < w.t1
  where p.role = 'sales' and p.status = 'active' and private.role_in('{director,sales}')
  group by p.id, p.full_name
  union all
  select 'trainer', p.id, p.full_name, count(*) filter (where m.same_day)::int, count(*)::int
  from w join public.lessons l on l.starts_at >= w.t0 and l.starts_at < least(w.t1, now()) and l.status <> 'cancelled'
  join public.profiles p on p.id = l.trainer_id and p.status = 'active'
  cross join lateral (
    select coalesce(private.local_date(min(a.marked_at)) = private.local_date(l.starts_at), false) as same_day
    from public.attendance a where a.lesson_id = l.id) m
  where private.role_in('{director,trainer}')
  group by p.id, p.full_name
$$;
revoke execute on function public.week_race(date) from public, anon;
grant execute on function public.week_race(date) to authenticated;

-- Давно не ходят: занимаются, абонемент действует, в группе 14+ дней, но 14 дней ни одного «был».
-- last_seen пусто — нет ни одной отметки; unmarked — занятия групп ученика без отметок за 14 дней (мог ходить, но не отметили).
-- security invoker: права обычные (RLS), управляющий и админ видят свои филиалы.
create function public.absent_students() returns table (
  id uuid, full_name text, parent_name text, phone text, branch_id uuid, branch text, groups text, valid_to date, last_seen date, unmarked integer)
language sql stable security invoker set search_path = '' as $$
  with st as (
    select s.id, s.full_name, s.parent_id, s.branch_id,
      (select max(x.valid_to) from public.sales x where x.student_id = s.id and x.status = 'active' and x.valid_from <= private.local_date(now())) as valid_to,
      (select max(l.starts_at) from public.attendance a join public.lessons l on l.id = a.lesson_id
        where a.student_id = s.id and a.status in ('present', 'makeup')) as seen
    from public.students s where s.status = 'active'),
  gm as (
    select m.student_id, string_agg(distinct g.name, ', ') as groups, min(m.joined_at) as joined, array_agg(m.group_id) as ids
    from public.group_members m join public.groups g on g.id = m.group_id where m.left_at is null group by m.student_id)
  select st.id, st.full_name, pa.full_name, pa.phone, st.branch_id, b.name, gm.groups, st.valid_to, private.local_date(st.seen),
    (select count(*)::int from public.lessons l where l.group_id = any(gm.ids) and l.status <> 'cancelled'
      and l.starts_at >= now() - interval '14 days' and l.starts_at < now()
      and not exists (select 1 from public.attendance a where a.lesson_id = l.id))
  from st join gm on gm.student_id = st.id
  join public.branches b on b.id = st.branch_id
  left join public.parents pa on pa.id = st.parent_id
  where st.valid_to >= private.local_date(now()) and gm.joined <= private.local_date(now()) - 14
    and (st.seen is null or private.local_date(st.seen) <= private.local_date(now()) - 14)
  order by st.seen nulls last, st.full_name
$$;
revoke execute on function public.absent_students() from public, anon;
grant execute on function public.absent_students() to authenticated;
