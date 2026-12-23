-- DJIGIT TAU CRM · 0052 · Имена сотрудников для «Задач»: кто поручил, кому. Только id, имя и роль — без зарплат и контактов.
-- Нужно, потому что отдел продаж не видит профиль директора (у директора нет филиалов), а в задаче «от: директор» должно быть видно.

create function public.staff_names(p_ids uuid[]) returns table (id uuid, full_name text, role public.app_role)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.role from public.profiles p
  where p.id = any(p_ids) and private.my_role() is not null
$$;
revoke execute on function public.staff_names(uuid[]) from public, anon;
grant execute on function public.staff_names(uuid[]) to authenticated;
