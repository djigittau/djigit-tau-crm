-- DJIGIT TAU CRM · 0033 · Продление по остатку занятий для всех учеников; даты «сегодня» по Алматы.

-- 1. «Продление абонемента»: текущий абонемент ученика (последний по дате начала) кончается в ближайшие 7 дней,
--    кончился за последние 14 или осталось ≤ 2 занятий (посещения «был» и «отработка» с даты начала).
--    Отдел продаж видит закреплённых за собой и незакреплённых в своих филиалах; офис — свои филиалы. Льготники не попадают.
drop function public.renewals();
create function public.renewals()
returns table (student_id uuid, full_name text, parent_name text, phone text, branch text, valid_to date, lessons_left int, manager text)
language sql stable security definer set search_path = '' as $$
  with cur as (
    select distinct on (s.student_id) s.student_id, s.valid_from, s.valid_to, s.lessons_total
    from public.sales s where s.status = 'active'
    order by s.student_id, s.valid_from desc, s.created_at desc
  ),
  x as (
    select st.id, st.full_name, st.branch_id, st.parent_id, st.sales_manager_id, c.valid_to,
           case when c.lessons_total is null then null else c.lessons_total - (
             select count(*) from public.attendance a join public.lessons l on l.id = a.lesson_id
             where a.student_id = st.id and a.status in ('present', 'makeup') and private.local_date(l.starts_at) >= c.valid_from)::int end as lessons_left
    from public.students st join cur c on c.student_id = st.id
    where st.status = 'active' and (st.pay_exempt_until is null or st.pay_exempt_until < private.local_date(now()))
  )
  select x.id, x.full_name, pa.full_name, pa.phone, b.name, x.valid_to, x.lessons_left, m.full_name
  from x
  join public.branches b on b.id = x.branch_id
  left join public.parents pa on pa.id = x.parent_id
  left join public.profiles m on m.id = x.sales_manager_id
  where ((x.valid_to between private.local_date(now()) - 14 and private.local_date(now()) + 7)
         or (x.lessons_left is not null and x.lessons_left <= 2 and (x.valid_to is null or x.valid_to >= private.local_date(now()))))
    and ((private.my_role() = 'sales' and private.has_branch(x.branch_id) and (x.sales_manager_id = auth.uid() or x.sales_manager_id is null))
         or private.office(x.branch_id))
  order by x.valid_to nulls last, x.full_name
$$;
revoke all on function public.renewals() from public, anon;
grant execute on function public.renewals() to authenticated;

-- 2. Перевод/выход из группы — датой по Алматы (раньше после полуночи до 5 утра ставилась вчерашняя).
create or replace function public.move_student_group(p_student uuid, p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.students; g public.groups; cnt int; d date := private.local_date(now());
begin
  select * into s from public.students where id = p_student;
  if s.id is null or not private.clients(s.branch_id) then raise exception 'Нет доступа к ученику' using errcode = '42501'; end if;
  if p_group is not null then
    select * into g from public.groups where id = p_group;
    if g.id is null or g.branch_id <> s.branch_id then raise exception 'Группа должна быть в филиале ученика'; end if;
    if g.status <> 'active' then raise exception 'Группа в архиве'; end if;
    if exists (select 1 from public.group_members where student_id = p_student and group_id = p_group and left_at is null) then
      return;
    end if;
    select count(*) into cnt from public.group_members where group_id = p_group and left_at is null;
    if g.capacity is not null and cnt >= g.capacity then raise exception 'Группа заполнена (% из %)', cnt, g.capacity; end if;
  end if;
  update public.group_members set left_at = d where student_id = p_student and left_at is null
    and (p_group is null or group_id <> p_group);
  if p_group is not null then
    insert into public.group_members (group_id, student_id, joined_at) values (p_group, p_student, d);
  end if;
end $$;

-- 3. Даты «по умолчанию сегодня» в таблицах — тоже по Алматы.
alter table public.profiles      alter column hired_at   set default ((now() at time zone 'Asia/Almaty')::date);
alter table public.students      alter column start_date set default ((now() at time zone 'Asia/Almaty')::date);
alter table public.group_members alter column joined_at  set default ((now() at time zone 'Asia/Almaty')::date);
alter table public.sales         alter column valid_from set default ((now() at time zone 'Asia/Almaty')::date);
alter table public.fines         alter column fined_on   set default ((now() at time zone 'Asia/Almaty')::date);
