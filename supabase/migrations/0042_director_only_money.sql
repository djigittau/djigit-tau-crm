-- 14.12: ответственный за расход (аренда, коммунальные, доп. расходы) — только директор;
-- утверждать начисления зарплаты и выплачивать зарплату — только директор.
-- Старые расходы с другим ответственным не трогаем: проверка только при вставке или смене ответственного.

create or replace function private.expense_responsible_director() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.responsible_id is not null
     and (tg_op = 'INSERT' or new.responsible_id is distinct from old.responsible_id)
     and not exists (select 1 from public.profiles p where p.id = new.responsible_id and p.role = 'director') then
    raise exception 'Ответственным за расход может быть только директор';
  end if;
  return new;
end $$;

drop trigger if exists expense_responsible_director on public.expenses;
create trigger expense_responsible_director before insert or update of responsible_id on public.expenses
  for each row execute function private.expense_responsible_director();

-- начисления: менять статус (утвердить) — только директор; черновики считает accrue_salaries (security definer)
drop policy if exists salary_accruals_update on public.salary_accruals;
create policy salary_accruals_update on public.salary_accruals for update to authenticated
  using ((select private.is_director())) with check ((select private.is_director()));

-- выплаты зарплаты — только директор
drop policy if exists salary_payments_insert on public.salary_payments;
create policy salary_payments_insert on public.salary_payments for insert to authenticated
  with check ((select private.is_director()) and paid_by = (select auth.uid()));
