-- DJIGIT TAU CRM · 0031 · Проверка даты приёма сотрудника: с 2000 года и не дальше года вперёд.
-- Срабатывает только когда дату вводят или меняют — старые ошибочные записи (например, 1904) не блокируют
-- остальные изменения профиля, но сохранить можно только правильную дату.
create function private.guard_hired_at() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.hired_at is not null and (tg_op = 'INSERT' or new.hired_at is distinct from old.hired_at)
     and (new.hired_at < date '2000-01-01' or new.hired_at > private.local_date(now()) + 365) then
    raise exception 'Проверьте дату приёма: %', to_char(new.hired_at, 'DD.MM.YYYY');
  end if;
  return new;
end $$;
create trigger guard_hired_at before insert or update of hired_at on public.profiles
  for each row execute function private.guard_hired_at();
revoke all on function private.guard_hired_at() from public, anon;
