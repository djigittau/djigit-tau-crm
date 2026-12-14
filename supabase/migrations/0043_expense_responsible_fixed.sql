-- 14.12: ответственный за любой расход — всегда директор из настройки crm_settings.expense_responsible
-- (сейчас Халилов Камран). База ставит его сама при вставке и изменении расхода; выбор в форме убран.

insert into public.crm_settings (key, value)
select 'expense_responsible', to_jsonb(p.id::text) from public.profiles p
where p.email = 'djigittau56@gmail.com' and p.role = 'director'
on conflict (key) do update set value = excluded.value, updated_at = now();

create or replace function private.expense_responsible_director() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r uuid := (select (value #>> '{}')::uuid from public.crm_settings where key = 'expense_responsible');
begin
  if r is null then raise exception 'Не задан ответственный за расходы (crm_settings.expense_responsible)'; end if;
  new.responsible_id := r;
  return new;
end $$;

drop trigger if exists expense_responsible_director on public.expenses;
create trigger expense_responsible_director before insert or update on public.expenses
  for each row execute function private.expense_responsible_director();
