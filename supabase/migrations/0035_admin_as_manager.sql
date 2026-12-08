-- DJIGIT TAU CRM · 0035 · Администратор получает те же права, что управляющий (по просьбе заказчика 08.12.2026):
-- возвраты, правка продаж, удаление расходов и страховок, правка штрафов и бонусов, журнал действий своих филиалов.

create or replace function private.boss(b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_director() or (private.role_in('{manager,admin}') and private.has_branch(b))
$$;

alter policy audit_logs_select on public.audit_logs using (
  (select private.is_director())
  or ((select private.role_in('{manager,admin}')) and branch_id is not null and branch_id = any((select private.my_branch_ids())::uuid[])));
