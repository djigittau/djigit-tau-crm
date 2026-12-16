-- Пилот (0045): тренер из crm_settings.trainer_edit_students может добавить ученика — только в свою группу.
-- Филиал берётся из группы, родителя тренер не указывает (контакты добавит администратор).
create or replace function public.trainer_add_student(p_full_name text, p_birth date, p_gender public.gender, p_group uuid,
  p_dance uuid, p_start date, p_comment text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare g public.groups; cnt int; sid uuid;
begin
  if not private.trainer_pilot() then raise exception 'Нет доступа' using errcode = '42501'; end if;
  if coalesce(trim(p_full_name), '') = '' then raise exception 'Введите ФИО ученика'; end if;
  select * into g from public.groups where id = p_group;
  if g.id is null or not exists (select 1 from public.group_trainers t where t.group_id = p_group and t.trainer_id = auth.uid()) then
    raise exception 'Выберите свою группу';
  end if;
  if g.status <> 'active' then raise exception 'Группа в архиве'; end if;
  select count(*) into cnt from public.group_members where group_id = p_group and left_at is null;
  if g.capacity is not null and cnt >= g.capacity then raise exception 'Группа заполнена (% из %)', cnt, g.capacity; end if;
  insert into public.students (full_name, birth_date, gender, branch_id, dance_type_id, start_date, status, comment)
  values (trim(p_full_name), p_birth, p_gender, g.branch_id, p_dance, coalesce(p_start, private.local_date(now())), 'active', nullif(trim(p_comment), ''))
  returning id into sid;
  insert into public.group_members (group_id, student_id, joined_at) values (p_group, sid, private.local_date(now()));
  return sid;
end $$;
