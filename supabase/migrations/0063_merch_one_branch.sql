-- DJIGIT TAU CRM · 0063 · Мерч хранится в одном филиале — Айнабулак (31.12, просьба заказчика).
-- Филиал — в crm_settings.merch_branch; интерфейс предлагает только его. Прошлые продажи, предзаказы и поставки остаются за своими филиалами.
insert into public.crm_settings (key, value) select 'merch_branch', to_jsonb(id) from public.branches where name = 'Айнабулак'
on conflict (key) do update set value = excluded.value;

do $$
declare hub uuid := (select (value #>> '{}')::uuid from public.crm_settings where key = 'merch_branch'); g record; keep uuid; s0 numeric; c0 numeric; q0 bigint; s1 numeric; c1 numeric; q1 bigint;
begin
  if hub is null then raise exception 'Нет филиала Айнабулак'; end if;
  select coalesce(sum(s.amount), 0), coalesce(sum(c.cost * s.qty), 0) into s0, c0 from public.merch_sales s left join public.merch_sale_costs c on c.id = s.id;
  select coalesce(sum(v::int), 0) into q0 from public.merch_items i cross join lateral jsonb_each_text(i.stock) t(k, v) where i.is_active;
  for g in select kind, lower(trim(name)) as nm, array_agg(id order by (branch_id = hub) desc, created_at, id) as ids from public.merch_items where is_active group by 1, 2 loop
    keep := g.ids[1];
    update public.merch_items set branch_id = hub,
      stock = (select jsonb_object_agg(k, n) from (select t.k, sum(t.v::int) as n from public.merch_items i cross join lateral jsonb_each_text(i.stock) t(k, v) where i.id = any(g.ids) group by t.k) z)
    where id = keep;
    update public.merch_sales set item_id = keep where item_id = any(g.ids[2:]);
    update public.merch_orders set item_id = keep where item_id = any(g.ids[2:]);
    update public.merch_shipments s set lines = (select jsonb_agg(case when (x ->> 'item_id')::uuid = any(g.ids[2:]) then x || jsonb_build_object('item_id', keep) else x end order by o) from jsonb_array_elements(s.lines) with ordinality t(x, o))
    where exists (select 1 from jsonb_array_elements(s.lines) x where (x ->> 'item_id')::uuid = any(g.ids[2:]));
    update public.merch_items set is_active = false, stock = (select jsonb_object_agg(k, 0) from jsonb_object_keys(stock) k) where id = any(g.ids[2:]);
  end loop;
  select coalesce(sum(s.amount), 0), coalesce(sum(c.cost * s.qty), 0) into s1, c1 from public.merch_sales s left join public.merch_sale_costs c on c.id = s.id;
  select coalesce(sum(v::int), 0) into q1 from public.merch_items i cross join lateral jsonb_each_text(i.stock) t(k, v) where i.is_active;
  if (s0, c0, q0) is distinct from (s1, c1, q1) then raise exception 'Суммы изменились'; end if;
end $$;
