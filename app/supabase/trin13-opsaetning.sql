-- ciircle trin 13: ét samlet feed for sider, og sidens admins kan fjerne følgere.
-- Kør trin12-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

-- Sider ser ét samlet feed: sidens egne opslag + opslag fra profiler og sider, som siden følger.
-- Og en sides admins kan fjerne en følger fra siden.

create or replace function public.feed_page_all(as_page uuid, before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where is_page_admin(as_page, auth.uid())
    and pc.kind = 'feed'
    and pc.group_id is null
    and pc.event_id is null
    and pc.created_at < before
    and (
      pc.page_id = as_page
      or (pc.page_id is null and pc.author_id in (select followee_user_id from page_following where page_id = as_page and followee_user_id is not null))
      or (pc.page_id is not null and pc.page_id in (select followee_page_id from page_following where page_id = as_page and followee_page_id is not null))
    )
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;
grant execute on function public.feed_page_all(uuid, timestamptz, int) to authenticated;

-- Fjern en følger fra siden (kun sidens admins)
drop policy if exists "page_follows: fjern som side" on public.page_follows;
create policy "page_follows: fjern som side" on public.page_follows for delete to authenticated
  using (page_role(page_id, auth.uid()) = 'admin');
