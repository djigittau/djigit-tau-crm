-- DJIGIT TAU CRM · 0024 · Постоянные статьи расходов «Маркетолог» и «Таргетолог» (видны в списке статей всегда).
-- «Таргетолог» уже был вписан вручную — становится постоянной статьёй, записи расходов остаются на ней.
insert into public.expense_categories (code, name, is_system) values ('marketer', 'Маркетолог', true), ('targetologist', 'Таргетолог', true)
on conflict (name) do update set code = excluded.code, is_system = true;
