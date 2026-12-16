-- Редактирование и добавление своих учеников (0045, 0046) — всем тренерам, включая новых.
-- В crm_settings.trainer_edit_students "*" значит «все тренеры»; можно вернуть список id, чтобы снова ограничить.
create or replace function private.trainer_pilot() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.my_role() = 'trainer'
    and exists (select 1 from public.crm_settings c where c.key = 'trainer_edit_students' and (c.value ? '*' or c.value ? auth.uid()::text))
$$;
update public.crm_settings set value = '["*"]' where key = 'trainer_edit_students';
