-- DJIGIT TAU CRM · 0062 · Мерч: предзаказ сам попадает в поставку филиала на шаге «Заказано» (31.12).

-- Очередь по филиалу: два первых предзаказа одновременно не создадут две поставки.
create function private.merch_lock(p_branch uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('merch:' || p_branch, 0));
  perform 1 from public.merch_shipments where branch_id = p_branch and status = 'ordered' order by id for update;
end $$;

-- Ждущие предзаказы, которым не хватает остатка (он достаётся тем, кто раньше), — в последнюю поставку «Заказано»; нет её — создаётся.
create function private.merch_ship_need(p_branch uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare ids uuid[]; sid uuid; l jsonb; r record; k int;
begin
  with w as (
    select o.id, coalesce((i.stock ->> o.size)::int, 0) as have, sum(o.qty) over (partition by o.item_id, o.size order by o.created_at, o.id) as upto
    from public.merch_orders o join public.merch_items i on i.id = o.item_id left join public.merch_shipments s on s.id = o.shipment_id
    where o.branch_id = p_branch and o.status = 'waiting' and (s.id is null or s.status = 'cancelled')
  ) select array_agg(id) into ids from w where upto > have;
  if ids is null then return false; end if;
  select id, lines into sid, l from public.merch_shipments where branch_id = p_branch and status = 'ordered' order by created_at desc, id limit 1 for update;
  if sid is null then
    sid := gen_random_uuid(); l := '[]';
    insert into public.merch_shipments (id, branch_id, name, lines) values (sid, p_branch, 'Предзаказы ' || to_char(now() at time zone private.tz(), 'DD.MM.YYYY'), l);
  end if;
  for r in select o.item_id, o.size, sum(o.qty)::int as n, i.kind, i.name, coalesce(i.weight_g, 0) as w
           from public.merch_orders o join public.merch_items i on i.id = o.item_id where o.id = any(ids) group by o.item_id, o.size, i.kind, i.name, i.weight_g order by i.name, o.size loop
    select (t.ord - 1)::int into k from jsonb_array_elements(l) with ordinality t(x, ord) where t.x ->> 'item_id' = r.item_id::text and t.x ->> 'size' = r.size order by t.ord limit 1;
    if k is null then
      l := l || jsonb_build_object('id', gen_random_uuid(), 'item_id', r.item_id, 'kind', r.kind, 'name', r.name, 'size', r.size, 'qty', r.n, 'w', r.w, 'got', null);
    else
      l := jsonb_set(l, array[k::text, 'qty'], to_jsonb((l -> k ->> 'qty')::int + r.n));
    end if;
  end loop;
  update public.merch_shipments set lines = l where id = sid;
  update public.merch_orders set shipment_id = sid where id = any(ids);
  return true;
end $$;

-- Предзаказ отменён или выдан из остатка до отправки: в поставке становится меньше; пустая поставка убирается.
create function private.merch_ship_drop(p_id uuid, p_item uuid, p_size text, p_qty int) returns void
language plpgsql security definer set search_path = '' as $$
declare l jsonb; k int; n int;
begin
  select lines into l from public.merch_shipments where id = p_id and status = 'ordered' for update;
  if l is null then return; end if;
  select (t.ord - 1)::int, (t.x ->> 'qty')::int into k, n from jsonb_array_elements(l) with ordinality t(x, ord) where t.x ->> 'item_id' = p_item::text and t.x ->> 'size' = p_size order by t.ord limit 1;
  if k is null then return; end if;
  l := case when n > p_qty then jsonb_set(l, array[k::text, 'qty'], to_jsonb(n - p_qty)) else l - k end;
  if l = '[]'::jsonb then update public.merch_shipments set status = 'cancelled' where id = p_id;
  else update public.merch_shipments set lines = l where id = p_id; end if;
end $$;

-- Кнопка «Добавить в поставку» остаётся для предзаказов, чью поставку убрали.
create or replace function public.ship_merch_orders(p_id uuid, p_branch uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.merch_ok(p_branch) then raise exception 'Нет доступа к филиалу' using errcode = '42501'; end if;
  perform private.merch_lock(p_branch);
  if not private.merch_ship_need(p_branch) then raise exception 'Везти нечего: предзаказы уже в поставке или есть в остатке'; end if;
end $$;

-- Точечные правки функций 0060–0061; если текст не найден, миграция падает целиком.
do $do$
declare p record; def text;
begin
  for p in select * from (values
    ('order_merch', 'select * into i from public.merch_items where id = p_item for update;',
      'perform private.merch_lock((select branch_id from public.merch_items where id = p_item)); select * into i from public.merch_items where id = p_item for update;'),
    ('order_merch', 'who, sid, p_key) returning id into oid;', 'who, sid, p_key) returning id into oid; perform private.merch_ship_need(i.branch_id);'),
    ('receive_merch_shipment', 'select * into s from public.merch_shipments where id = p_id for update;',
      'perform private.merch_lock((select branch_id from public.merch_shipments where id = p_id)); select * into s from public.merch_shipments where id = p_id for update;'),
    -- предзаказ, чей товар убрали из состава, не считается приехавшим
    ('receive_merch_shipment', 'and w.item_id = any(ids) and (w.shipment_id = p_id or t.id is null or t.status = ''cancelled'')',
      'and (w.shipment_id = p_id or (w.item_id = any(ids) and (t.id is null or t.status = ''cancelled'')))'),
    ('receive_merch_shipment', 'perform private.merch_stock_if_done(p_id);', 'perform private.merch_stock_if_done(p_id); perform private.merch_ship_need(s.branch_id);'),
    ('issue_merch_order', 'update public.merch_orders set status = ''issued''',
      'if not here then perform private.merch_ship_drop(ship, o.item_id, o.size, o.qty); end if; update public.merch_orders set status = ''issued'''),
    ('cancel_merch_sale', 'update public.merch_orders set status = ''cancelled''',
      'perform private.merch_ship_drop(t.id, o.item_id, o.size, o.qty); update public.merch_orders set status = ''cancelled'''),
    ('cancel_merch_order', 'update public.merch_orders set status = ''cancelled''',
      'perform private.merch_ship_drop(t.id, o.item_id, o.size, o.qty); update public.merch_orders set status = ''cancelled''')
  ) v(fn, old, new) loop
    select pg_get_functiondef(f.oid) into strict def from pg_proc f where f.proname = p.fn and f.pronamespace = 'public'::regnamespace;
    if (length(def) - length(replace(def, p.old, ''))) <> length(p.old) then raise exception 'Не найдено ровно одно место в %: %', p.fn, p.old; end if;
    execute replace(def, p.old, p.new);
  end loop;
end $do$;
