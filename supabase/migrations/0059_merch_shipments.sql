-- DJIGIT TAU CRM · 0059 · Мерч: поставки «Заказано → Едет → Приехало» (31.12).
-- lines: [{id, item_id|null, kind, name, size, qty, w (г за шт.), got|null}]. Запись — только через RPC ниже.
create table public.merch_shipments (
  id         uuid primary key,
  branch_id  uuid not null references public.branches(id),
  name       text not null check (length(trim(name)) between 1 and 120),
  status     text not null default 'ordered' check (status in ('ordered', 'transit', 'arrived', 'cancelled')),
  due        date,
  lines      jsonb not null check (jsonb_typeof(lines) = 'array'),
  arrived_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index merch_shipments_branch_idx on public.merch_shipments (branch_id, status);
-- Деньги поставки — отдельно, их видит только директор. lines: {"<id строки>": {"buy": 2500, "price": 8000}}.
create table public.merch_shipment_money (
  id    uuid primary key references public.merch_shipments(id) on delete cascade,
  mode  text not null default 'kg' check (mode in ('kg', 'all')),
  rate  numeric(12,2) not null default 0 check (rate >= 0),
  other numeric(12,2) not null default 0 check (other >= 0),
  lines jsonb not null default '{}' check (jsonb_typeof(lines) = 'object')
);
alter table public.merch_shipments enable row level security;
alter table public.merch_shipment_money enable row level security;
revoke all on public.merch_shipments, public.merch_shipment_money from anon, authenticated;
grant select on public.merch_shipments, public.merch_shipment_money to authenticated;
create policy merch_shipments_select on public.merch_shipments for select to authenticated using (private.merch_ok(branch_id));
create policy merch_shipment_money_select on public.merch_shipment_money for select to authenticated using ((select private.is_director()));
create trigger audit after insert or update or delete on public.merch_shipments for each row execute function private.audit();
create trigger audit after insert or update or delete on public.merch_shipment_money for each row execute function private.audit();
create trigger touch before update on public.merch_shipments for each row execute function private.touch();

-- Себестоимость товара = все затраты принятых поставок / сколько штук приехало. Доставка делится по весу.
create function private.merch_apply_costs(p_items uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  with l as (
    select s.id as sid, (x ->> 'item_id')::uuid as item, (x ->> 'qty')::numeric as qty, (x ->> 'got')::numeric as got, (x ->> 'w')::numeric as w,
           (m.lines -> (x ->> 'id') ->> 'buy')::numeric as buy, m.mode, m.rate, m.other
    from public.merch_shipments s join public.merch_shipment_money m on m.id = s.id cross join lateral jsonb_array_elements(s.lines) x
    where s.status = 'arrived'
  ), t as (select sid, sum(qty * w) as tw, sum(qty) as tn from l group by sid),
  c as (
    select l.item, round(sum(l.qty * l.buy + ((case l.mode when 'kg' then l.rate * t.tw / 1000 else l.rate end) + l.other)
             * (case when t.tw > 0 then l.qty * l.w / t.tw else l.qty / t.tn end)) / nullif(sum(l.got), 0), 2) as cost
    from l join t on t.sid = l.sid where l.item = any(p_items) and l.buy is not null group by l.item
  )
  insert into public.merch_costs (id, cost) select item, cost from c where cost is not null
  on conflict (id) do update set cost = excluded.cost, updated_at = now() where public.merch_costs.cost <> excluded.cost;
  insert into public.merch_sale_costs (id, cost)
  select s.id, k.cost from public.merch_sales s join public.merch_costs k on k.id = s.item_id where s.item_id = any(p_items)
  on conflict (id) do nothing;
end $$;

create function public.save_merch_shipment(p_id uuid, p_branch uuid, p_name text, p_due date, p_status text, p_lines jsonb, p_money jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments; b uuid; x jsonb; i public.merch_items; res jsonb := '[]'; q numeric; g numeric; nm text; kd text;
begin
  select * into s from public.merch_shipments where id = p_id for update;
  b := coalesce(s.branch_id, p_branch);
  if b is null then raise exception 'Выберите филиал'; end if;
  if not private.merch_ok(b) then raise exception 'Нет доступа к поставке' using errcode = '42501'; end if;
  if p_money is not null and not coalesce(private.is_director(), false) then raise exception 'Деньги поставки меняет только директор' using errcode = '42501'; end if;
  if s.status = 'cancelled' then raise exception 'Поставка отменена'; end if;
  if s.status = 'arrived' then -- товар уже на складе: состав не меняется
    update public.merch_shipments set name = trim(p_name), due = p_due where id = p_id;
  else
    if p_status is null or p_status not in ('ordered', 'transit', 'cancelled') then raise exception 'Неверный шаг поставки'; end if;
    if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'Добавьте хотя бы один товар'; end if;
    for x in select value from jsonb_array_elements(p_lines) loop
      i := null;
      if nullif(x ->> 'item_id', '') is not null then
        select * into i from public.merch_items where id = (x ->> 'item_id')::uuid and branch_id = b;
        if i.id is null then raise exception 'Товар не из этого филиала'; end if;
      end if;
      kd := coalesce(i.kind, trim(x ->> 'kind')); nm := coalesce(i.name, left(trim(x ->> 'name'), 120));
      if coalesce(kd, '') = '' or coalesce(nm, '') = '' then raise exception 'Напишите название товара'; end if;
      q := (x ->> 'qty')::numeric; g := coalesce(nullif(x ->> 'w', '')::numeric, 0);
      if q is null or q < 1 or q > 100000 or q <> trunc(q) then raise exception '«%»: сколько штук заказали?', nm; end if;
      if g < 0 or g > 1000000 then raise exception '«%»: проверьте вес', nm; end if;
      res := res || jsonb_build_object('id', (x ->> 'id')::uuid, 'item_id', i.id, 'kind', left(kd, 40), 'name', nm, 'size', left(trim(coalesce(x ->> 'size', '')), 20), 'qty', q::int, 'w', g, 'got', null);
    end loop;
    insert into public.merch_shipments (id, branch_id, name, status, due, lines) values (p_id, b, trim(p_name), p_status, p_due, res)
    on conflict (id) do update set name = excluded.name, status = excluded.status, due = excluded.due, lines = excluded.lines;
  end if;
  if p_money is not null then
    if exists (select 1 from jsonb_each(coalesce(p_money -> 'lines', '{}')) e where (e.value ->> 'buy')::numeric < 0 or (e.value ->> 'price')::numeric <= 0) then
      raise exception 'Проверьте закупку и цену продажи';
    end if;
    insert into public.merch_shipment_money (id, mode, rate, other, lines)
    values (p_id, coalesce(p_money ->> 'mode', 'kg'), coalesce((p_money ->> 'rate')::numeric, 0), coalesce((p_money ->> 'other')::numeric, 0), coalesce(p_money -> 'lines', '{}'))
    on conflict (id) do update set mode = excluded.mode, rate = excluded.rate, other = excluded.other, lines = excluded.lines;
    if s.status = 'arrived' then
      perform private.merch_apply_costs(array(select (e ->> 'item_id')::uuid from jsonb_array_elements(s.lines) e));
    end if;
  end if;
end $$;

-- Приёмка: p_got = {"<id строки>": сколько приехало}. Товар попадает в остатки; нового товара нет — создаётся.
create function public.receive_merch_shipment(p_id uuid, p_got jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments; x jsonb; i public.merch_items; res jsonb := '[]'; g numeric; z text; pr numeric; ids uuid[] := '{}';
begin
  select * into s from public.merch_shipments where id = p_id for update;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к поставке' using errcode = '42501'; end if;
  if s.status = 'arrived' then return; end if; -- повторное нажатие
  if s.status = 'cancelled' then raise exception 'Поставка отменена'; end if;
  for x in select value from jsonb_array_elements(s.lines) loop
    g := (p_got ->> (x ->> 'id'))::numeric; z := x ->> 'size';
    if g is null or g < 0 or g > 100000 or g <> trunc(g) then raise exception '«%»: сколько приехало?', x ->> 'name'; end if;
    i := null;
    if x ->> 'item_id' is not null then
      select * into i from public.merch_items where id = (x ->> 'item_id')::uuid for update;
    else
      select * into i from public.merch_items where branch_id = s.branch_id and is_active and kind = x ->> 'kind' and lower(trim(name)) = lower(x ->> 'name') order by created_at limit 1 for update;
    end if;
    if i.id is null then
      select (m.lines -> (x ->> 'id') ->> 'price')::numeric into pr from public.merch_shipment_money m where m.id = p_id;
      if pr is null then raise exception '«%» — новый товар: сначала директор указывает цену продажи', x ->> 'name'; end if;
      insert into public.merch_items (branch_id, kind, name, price, stock) values (s.branch_id, x ->> 'kind', x ->> 'name', pr, jsonb_build_object(z, g::int)) returning * into i;
    else
      if z = '' and exists (select 1 from jsonb_object_keys(i.stock) k where k <> '') then raise exception '«%»: впишите размер', i.name; end if;
      if z <> '' and coalesce((i.stock ->> '')::int, 0) > 0 then raise exception '«%» хранится без размеров: уберите размер в поставке', i.name; end if;
      update public.merch_items set is_active = true,
        stock = (case when z <> '' then stock - '' else stock end) || jsonb_build_object(z, coalesce((stock ->> z)::int, 0) + g::int) where id = i.id;
    end if;
    ids := ids || i.id;
    res := res || (x || jsonb_build_object('item_id', i.id, 'got', g::int));
  end loop;
  update public.merch_shipments set status = 'arrived', arrived_at = now(), lines = res where id = p_id;
  perform private.merch_apply_costs(ids);
end $$;

-- Приняли по ошибке: товар снимается с остатка, если его ещё не продали.
create function public.unreceive_merch_shipment(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments; x jsonb; i public.merch_items; have int;
begin
  select * into s from public.merch_shipments where id = p_id for update;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к поставке' using errcode = '42501'; end if;
  if s.status <> 'arrived' then return; end if;
  for x in select value from jsonb_array_elements(s.lines) loop
    select * into i from public.merch_items where id = (x ->> 'item_id')::uuid for update;
    have := coalesce((i.stock ->> (x ->> 'size'))::int, 0);
    if have < (x ->> 'got')::int then raise exception 'Вернуть нельзя: «%» уже продан или остаток изменён', i.name; end if;
    update public.merch_items set stock = stock || jsonb_build_object(x ->> 'size', have - (x ->> 'got')::int) where id = i.id;
  end loop;
  update public.merch_shipments set status = 'transit', arrived_at = null where id = p_id;
  perform private.merch_apply_costs(array(select (e ->> 'item_id')::uuid from jsonb_array_elements(s.lines) e));
end $$;

revoke all on function public.save_merch_shipment(uuid, uuid, text, date, text, jsonb, jsonb), public.receive_merch_shipment(uuid, jsonb), public.unreceive_merch_shipment(uuid) from public, anon;
grant execute on function public.save_merch_shipment(uuid, uuid, text, date, text, jsonb, jsonb), public.receive_merch_shipment(uuid, jsonb), public.unreceive_merch_shipment(uuid) to authenticated;
