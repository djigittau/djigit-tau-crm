-- DJIGIT TAU CRM · 0026 · Переписка WhatsApp (официальный Meta Cloud API) в карточке пробника.
-- Сообщения пишет только Edge Function `whatsapp` (service role): входящие из webhook Meta, исходящие после отправки.
-- Читают те, кому доступен пробник (private.trial_ok): офис филиала, отдел продаж — только свои.

create table public.wa_messages (
  id             uuid primary key default gen_random_uuid(),
  trial_lead_id  uuid references public.trial_leads(id) on delete set null,
  phone          text not null,                       -- номер клиента, вид 7XXXXXXXXXX
  direction      text not null check (direction in ('in', 'out')),
  body           text not null,
  wa_msg_id      text unique,                         -- id сообщения в WhatsApp (для статусов и защиты от повторов)
  status         text not null default 'sent' check (status in ('received', 'sent', 'delivered', 'read', 'failed')),
  error          text,
  author_id      uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now()
);
create index wa_messages_lead_idx on public.wa_messages(trial_lead_id, created_at);
create index wa_messages_phone_idx on public.wa_messages(phone, created_at);
create index wa_messages_author_idx on public.wa_messages(author_id);

alter table public.wa_messages enable row level security;
create policy wa_messages_select on public.wa_messages for select to authenticated
  using (trial_lead_id is not null and private.trial_ok(trial_lead_id));
-- insert/update/delete для пользователей нет: только через функцию `whatsapp`.
