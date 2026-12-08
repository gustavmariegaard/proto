-- Kategorier: alle opslag i én kategori (tryk på en kategori under et opslag).
-- Både debatindlæg og almindelige opslag; ikke opslag i grupper eller begivenheder.

create or replace function public.feed_category(category text, kind text default null, before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind in ('feed', 'debat')
    and (feed_category.kind is null or pc.kind = feed_category.kind)
    and exists (select 1 from unnest(pc.tags) t where lower(t) = lower(feed_category.category))
    and pc.group_id is null
    and pc.event_id is null
    -- Sider, der ikke er bekræftet endnu, vises kun for deres egne folk
    and (pc.page_id is null or page_is_live(pc.page_id) or is_page_admin(pc.page_id, auth.uid()))
    and pc.created_at < before
    and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id and pc.kind = 'debat')
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit greatest(1, least(max_rows, 100));
$$;
grant execute on function public.feed_category(text, text, timestamptz, int) to authenticated;

-- Antal opslag pr. slags i en kategori (til overskriften og valget Debat/Opslag)
create or replace function public.category_counts(category text)
returns table (kind text, n bigint) language sql stable security invoker set search_path = public as $$
  select pc.kind, count(*) from post_cards pc
  where pc.kind in ('feed', 'debat')
    and exists (select 1 from unnest(pc.tags) t where lower(t) = lower(category_counts.category))
    and pc.group_id is null
    and pc.event_id is null
    and (pc.page_id is null or page_is_live(pc.page_id) or is_page_admin(pc.page_id, auth.uid()))
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  group by pc.kind;
$$;
grant execute on function public.category_counts(text) to authenticated;
