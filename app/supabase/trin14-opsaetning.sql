-- ciircle trin 14: sider ser kun den debat, de selv har valgt (interesser eller følger).
-- Kør trin13-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

-- Sider: uden valgte interesser vises kun sidens egne indlæg i Offentlig debat og Flicks (ikke hele debatten).
-- Følger-fanen viser kun det, siden selv følger.
create or replace function public.feed_page_kind(as_page uuid, post_kind text, mode text default 'interesser', before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where is_page_admin(as_page, auth.uid())
    and pc.kind = post_kind
    and post_kind in ('debat', 'flick')
    and pc.created_at < before
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (
      (mode = 'foelger' and (
        (pc.page_id is null and pc.author_id in (select followee_user_id from page_following where page_id = as_page and followee_user_id is not null))
        or pc.page_id in (select followee_page_id from page_following where page_id = as_page and followee_page_id is not null)
      ))
      or (
        mode = 'interesser'
        and (
          pc.page_id = as_page
          or exists (
            select 1 from page_interests i, unnest(pc.tags) t
            where i.page_id = as_page and i.active and lower(i.topic) = lower(t)
          )
        )
      )
    )
  order by pc.created_at desc
  limit max_rows;
$$;
