-- Пилот: тренеры из настройки crm_settings.trainer_edit_students (сейчас — тренер Дарья) могут менять своих учеников:
-- ФИО, дату рождения, пол, фото, направление, дату начала, статус, комментарий, перевод между своими группами.
-- Филиал, родитель, продавец и освобождение от оплаты тренеру недоступны (триггер возвращает старые значения).
insert into public.crm_settings (key, value) values ('trainer_edit_students', '["0e7622e4-888c-4a6d-bd94-e03c9075a177"]')
  on conflict (key) do update set value = excluded.value;

create or replace function private.trainer_pilot() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.my_role() = 'trainer'
    and exists (select 1 from public.crm_settings c where c.key = 'trainer_edit_students' and c.value ? auth.uid()::text)
$$;

create or replace function private.trainer_edits(s uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.trainer_pilot() and s = any(private.my_student_ids())
$$;

drop policy if exists students_update_trainer on public.students;
create policy students_update_trainer on public.students for update to authenticated
  using (private.trainer_edits(id)) with check (private.trainer_edits(id));

create or replace function private.trainer_student_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if private.my_role() = 'trainer' then
    new.branch_id := old.branch_id; new.parent_id := old.parent_id; new.sales_manager_id := old.sales_manager_id;
    new.pay_exempt_until := old.pay_exempt_until; new.pay_exempt_reason := old.pay_exempt_reason; new.created_at := old.created_at;
  end if;
  return new;
end $$;
drop trigger if exists trainer_student_guard on public.students;
create trigger trainer_student_guard before update on public.students for each row execute function private.trainer_student_guard();

-- Перевод в группу: тренеру-пилоту — только своих учеников и только в свои группы.
create or replace function public.move_student_group(p_student uuid, p_group uuid)
 returns void language plpgsql security definer set search_path to '' as $function$
declare s public.students; g public.groups; cnt int; d date := private.local_date(now());
begin
  select * into s from public.students where id = p_student;
  if s.id is null or not (private.clients(s.branch_id) or private.trainer_edits(s.id)) then raise exception 'Нет доступа к ученику' using errcode = '42501'; end if;
  if p_group is not null and not private.clients(s.branch_id)
     and not exists (select 1 from public.group_trainers t where t.group_id = p_group and t.trainer_id = auth.uid()) then
    raise exception 'Можно перевести только в свою группу' using errcode = '42501';
  end if;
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
end $function$;

-- Направление: тренеру-пилоту — только выбор существующего, без создания новых.
create or replace function public.dance_id(p_name text)
 returns uuid language plpgsql security definer set search_path to '' as $function$
declare n text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'); r uuid;
begin
  if private.trainer_pilot() then
    if n = '' then return null; end if;
    select id into r from public.dance_types where lower(name) = lower(n);
    if r is null then raise exception 'Такого направления нет — выберите из списка'; end if;
    return r;
  end if;
  if not private.role_in('{director,manager,admin,sales}') then raise exception 'Нет доступа' using errcode = '42501'; end if;
  if n = '' then return null; end if;
  if length(n) > 60 then raise exception 'Название направления — до 60 символов'; end if;
  select id into r from public.dance_types where lower(name) = lower(n);
  if r is null then
    insert into public.dance_types (name) values (upper(left(n, 1)) || substr(n, 2)) returning id into r;
  else
    update public.dance_types set is_active = true where id = r and not is_active;
  end if;
  return r;
end $function$;

-- Фото: тренеру-пилоту — для своих учеников.
drop policy students_photo_insert on storage.objects;
create policy students_photo_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'students' and exists (select 1 from public.students s where s.id::text = (storage.foldername(name))[1] and (private.clients(s.branch_id) or private.trainer_edits(s.id))));
drop policy students_photo_update on storage.objects;
create policy students_photo_update on storage.objects for update to authenticated using (
  bucket_id = 'students' and exists (select 1 from public.students s where s.id::text = (storage.foldername(name))[1] and (private.clients(s.branch_id) or private.trainer_edits(s.id))));
