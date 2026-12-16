-- Тренер (0045/0047) прикрепляет к своей группе уже существующего ученика: поиск по филиалу группы и перевод.
-- Поиск отдаёт только имя, возраст, статус и текущую группу — без контактов.
create or replace function public.trainer_find_students(p_group uuid, p_q text)
returns table (id uuid, full_name text, birth_date date, status public.student_status, group_id uuid, group_name text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.full_name, s.birth_date, s.status, gm.group_id, g.name
  from public.students s
  left join public.group_members gm on gm.student_id = s.id and gm.left_at is null
  left join public.groups g on g.id = gm.group_id
  where private.trainer_pilot()
    and exists (select 1 from public.group_trainers t join public.groups x on x.id = t.group_id
                where t.group_id = p_group and t.trainer_id = auth.uid() and x.branch_id = s.branch_id)
    and length(trim(coalesce(p_q, ''))) >= 2
    and s.full_name ilike '%' || trim(p_q) || '%'
  order by s.full_name
  limit 20
$$;

create or replace function public.trainer_attach_student(p_student uuid, p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.students; g public.groups; cnt int; d date := private.local_date(now());
begin
  if not private.trainer_pilot() then raise exception 'Нет доступа' using errcode = '42501'; end if;
  select * into g from public.groups where id = p_group;
  if g.id is null or not exists (select 1 from public.group_trainers t where t.group_id = p_group and t.trainer_id = auth.uid()) then
    raise exception 'Выберите свою группу';
  end if;
  if g.status <> 'active' then raise exception 'Группа в архиве'; end if;
  select * into s from public.students where id = p_student;
  if s.id is null or s.branch_id <> g.branch_id then raise exception 'Ученик из другого филиала'; end if;
  if exists (select 1 from public.group_members where student_id = p_student and group_id = p_group and left_at is null) then return; end if;
  select count(*) into cnt from public.group_members where group_id = p_group and left_at is null;
  if g.capacity is not null and cnt >= g.capacity then raise exception 'Группа заполнена (% из %)', cnt, g.capacity; end if;
  -- ушедший возвращается — снова «занимается»; заморозку не трогаем
  if s.status = 'left' then update public.students set status = 'active' where id = p_student; end if;
  update public.group_members set left_at = d where student_id = p_student and left_at is null;
  insert into public.group_members (group_id, student_id, joined_at) values (p_group, p_student, d);
end $$;
