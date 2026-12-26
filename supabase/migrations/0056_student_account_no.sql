-- DJIGIT TAU CRM · 0056 · Лицевой счёт ученика (26.12.2026): пятизначный номер для оплаты через Kaspi.
-- Даёт база: порядковый номер (4 цифры) + контрольная цифра. Ошибка в одной цифре не попадает на другого ученика.
-- Вручную не вводится и не меняется. shortcut: 9000 номеров, дальше станут шестизначными.
alter table public.students add column account_seq integer generated always as identity (start with 1000);
alter table public.students add column account_no integer generated always as (
  account_seq * 10 + (account_seq / 1000 + (account_seq / 100 % 10) * 3 + (account_seq / 10 % 10) * 7 + (account_seq % 10) * 9) % 10) stored;
alter table public.students add constraint students_account_no_key unique (account_no);
