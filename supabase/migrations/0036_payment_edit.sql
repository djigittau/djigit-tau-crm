-- DJIGIT TAU CRM · 0036 · Исправлять оплату (сумма, способ, дата, комментарий) могут директор, управляющий и администратор
-- своих филиалов (по просьбе заказчика 08.12.2026). Раньше — только директор. Каждое изменение пишется в журнал (триггер audit).
-- Удалять оплаты по-прежнему нельзя — только возврат.
alter policy payments_update on public.payments
  using ((select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]))
  with check ((select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
