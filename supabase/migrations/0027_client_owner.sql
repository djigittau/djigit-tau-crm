-- DJIGIT TAU CRM · 0027 · Клиент, купивший абонемент, закрепляется за менеджером отдела продаж.
-- Правило: берём ответственного из пробника, по которому куплен абонемент (если он активный сотрудник отдела продаж);
-- нет пробника или он не из отдела продаж — тому из отдела продаж филиала, за кем закреплено меньше всего клиентов.
-- Уже закреплённых не трогаем. Старых клиентов (до этой миграции) не закрепляем: ответственный пустой, пока не назначат.

alter table public.students add column sales_manager_id uuid references public.profiles(id) on delete set null;
create index students_sales_manager_idx on public.students(sales_manager_id);

create function private.assign_sales_manager() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m uuid;
begin
  if new.status <> 'active' then return new; end if;
  if exists (select 1 from public.students where id = new.student_id and sales_manager_id is not null) then return new; end if;

  select p.id into m from public.trial_leads t join public.profiles p on p.id = t.manager_id
  where t.id = new.trial_lead_id and p.role = 'sales' and p.status = 'active';

  if m is null then
    select p.id into m from public.profiles p
    where p.role = 'sales' and p.status = 'active'
      and exists (select 1 from public.employee_branches eb where eb.profile_id = p.id and eb.branch_id = new.branch_id)
    order by (select count(*) from public.students s where s.sales_manager_id = p.id), p.id
    limit 1;
  end if;

  if m is not null then update public.students set sales_manager_id = m where id = new.student_id; end if;
  return new;
end $$;

create trigger assign_sales_manager after insert on public.sales
  for each row execute function private.assign_sales_manager();

revoke all on function private.assign_sales_manager() from public, anon;
