-- DJIGIT TAU CRM · 0055 · Управляющий и админ меняют филиалы тренеров (25.12.2026, по просьбе директора).
-- Функция вместо политики на employee_branches: иначе вместе с филиалами открылись бы оклады и назначения управляющих, админов, продаж.
-- Меняются только филиалы самого вызывающего; филиалы тренера, которые он не ведёт, не трогаются.
create function public.set_trainer_branches(p_trainer uuid, p_branches uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare mine uuid[] := private.my_branch_ids();
begin
  if not private.role_in('{director,manager,admin}') then
    raise exception 'Нет прав менять филиалы тренеров' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_trainer and role = 'trainer') then
    raise exception 'Менять филиалы можно только у тренера' using errcode = '42501';
  end if;
  if not private.is_director() and not exists (select 1 from public.employee_branches where profile_id = p_trainer and branch_id = any(mine)) then
    raise exception 'Тренер не работает в ваших филиалах' using errcode = '42501';
  end if;
  if p_branches is null or array_position(p_branches, null) is not null or not p_branches <@ mine then
    raise exception 'Можно назначать только свои филиалы' using errcode = '42501';
  end if;
  if cardinality(p_branches) = 0 then
    raise exception 'Оставьте тренеру хотя бы один филиал';
  end if;
  delete from public.employee_branches where profile_id = p_trainer and branch_id = any(mine) and not branch_id = any(p_branches);
  insert into public.employee_branches (profile_id, branch_id) select p_trainer, b from unnest(p_branches) b on conflict (profile_id, branch_id) do nothing;
end $$;
revoke execute on function public.set_trainer_branches(uuid, uuid[]) from public, anon;
grant execute on function public.set_trainer_branches(uuid, uuid[]) to authenticated;
