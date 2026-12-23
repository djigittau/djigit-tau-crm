-- DJIGIT TAU CRM · 0053 · Кому можно поручить задачу (поле «Кому» в «Задачах» и в помощнике).
-- Только id, имя, роль активных сотрудников. Директор — все; управляющий и админ — сотрудники своих филиалов и директор;
-- отдел продаж — отдел продаж. Нужна, потому что профили коллег закрыты RLS (продажи видят только себя).

create function public.task_assignees() returns table (id uuid, full_name text, role public.app_role, photo_url text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.role, p.photo_url from public.profiles p
  where p.status = 'active' and p.id <> auth.uid()
    and (
      private.is_director()
      or (private.role_in('{manager,admin}') and (p.role = 'director' or exists (
            select 1 from public.employee_branches a where a.profile_id = p.id and a.branch_id = any(private.my_branch_ids()::uuid[]))))
      or (private.my_role() = 'sales' and p.role = 'sales'))
  order by p.full_name
$$;
revoke execute on function public.task_assignees() from public, anon;
grant execute on function public.task_assignees() to authenticated;
