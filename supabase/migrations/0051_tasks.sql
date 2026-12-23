-- DJIGIT TAU CRM · 0051 · Задачи сотрудникам (по просьбе заказчика 23.12.2026).
-- Директор (сам или через ассистента), управляющий, админ и отдел продаж поручают задачу сотруднику.
-- Видят: исполнитель, автор, директор; управляющий и админ — задачи своих филиалов. Новая таблица, старые данные не меняются.

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  note text,
  assignee_id uuid not null references public.profiles(id),
  author_id uuid not null default auth.uid() references public.profiles(id),
  branch_id uuid references public.branches(id),
  trial_lead_id uuid references public.trial_leads(id),
  student_id uuid references public.students(id),
  due_at timestamptz,
  done_at timestamptz,
  source text not null default 'manual' check (source in ('manual', 'assistant')),
  created_at timestamptz not null default now()
);
create index tasks_assignee_open on public.tasks (assignee_id) where done_at is null;
create index tasks_author on public.tasks (author_id);

alter table public.tasks enable row level security;

create policy tasks_select on public.tasks for select to authenticated using (
  assignee_id = (select auth.uid())
  or author_id = (select auth.uid())
  or (select private.is_director())
  or (branch_id is not null and (select private.role_in('{manager,admin}')) and private.has_branch(branch_id)));

-- Поручать может директор, управляющий, админ и отдел продаж — только от своего имени.
create policy tasks_insert on public.tasks for insert to authenticated with check (
  author_id = (select auth.uid())
  and (select private.role_in('{director,manager,admin,sales}')));

-- Отметить «Готово» или поправить — исполнитель, автор, директор. Удаления нет.
create policy tasks_update on public.tasks for update to authenticated
  using (assignee_id = (select auth.uid()) or author_id = (select auth.uid()) or (select private.is_director()))
  with check (assignee_id = (select auth.uid()) or author_id = (select auth.uid()) or (select private.is_director()));

create trigger audit after insert or update or delete on public.tasks
  for each row execute function private.audit();
