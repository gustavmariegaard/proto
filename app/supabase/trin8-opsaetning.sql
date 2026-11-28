-- ciircle trin 8: sider kan synes godt om og kommentere som siden.
-- Kør trin7-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

-- Sider kan like og kommentere som siden (når man bruger appen som en side).
-- Den rigtige person gemmes altid (ansvar og moderation), men siden vises udadtil.

-- ============================================================
-- Kommentarer som siden
-- ============================================================
alter table public.comments add column if not exists page_id uuid references public.pages (id) on delete cascade;

drop policy if exists "comments: skriv" on public.comments;
create policy "comments: skriv" on public.comments for insert to authenticated
  with check (
    author_id = auth.uid()
    and public.can_see_post(auth.uid(), post_id)
    and (page_id is null or public.is_page_admin(page_id, auth.uid()))
  );

-- Kommentarkort med siden (nye kolonner står sidst i viewet)
create or replace view public.comment_cards with (security_invoker = true) as
select
  c.id, c.post_id, c.author_id, c.parent_id, c.text, c.created_at,
  a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  (select count(*) from comment_likes l where l.comment_id = c.id) as likes,
  exists (select 1 from comment_likes l where l.comment_id = c.id and l.user_id = auth.uid()) as liked,
  (select count(*) from comments r where r.parent_id = c.id) as replies,
  c.page_id, pg.name as page_name, pg.handle::text as page_handle, pg.avatar_path as page_avatar_path
from comments c
join profiles a on a.id = c.author_id
left join pages pg on pg.id = c.page_id;
revoke all on public.comment_cards from anon;
grant select on public.comment_cards to authenticated;

-- ============================================================
-- Likes som siden (én pr. side pr. opslag; user_id er den, der trykkede)
-- ============================================================
create table if not exists public.page_post_likes (
  post_id uuid not null references public.posts (id) on delete cascade,
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, page_id)
);
alter table public.page_post_likes enable row level security;
drop policy if exists "page_likes: se" on public.page_post_likes;
create policy "page_likes: se" on public.page_post_likes for select to authenticated using (public.can_see_post(auth.uid(), post_id));
drop policy if exists "page_likes: giv" on public.page_post_likes;
create policy "page_likes: giv" on public.page_post_likes for insert to authenticated
  with check (user_id = auth.uid() and public.is_page_admin(page_id, auth.uid()) and public.can_see_post(auth.uid(), post_id));
drop policy if exists "page_likes: fjern" on public.page_post_likes;
create policy "page_likes: fjern" on public.page_post_likes for delete to authenticated using (public.is_page_admin(page_id, auth.uid()));
grant select, insert, delete on public.page_post_likes to authenticated;
revoke all on public.page_post_likes from anon;

-- Opslagskort: antal likes tæller både personer og sider (samme kolonner og rækkefølge som før)
create or replace view public.post_cards with (security_invoker = true) as
select
  p.id, p.kind, p.text, p.image_paths, p.tags, p.allow_share, p.created_at, p.media_type,
  p.author_id, a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  a.public_kind as author_public_kind,
  p.group_id, g.name as group_name, g.avatar_path as group_avatar_path,
  p.event_id, e.title as event_title,
  p.page_id, pg.handle as page_handle, pg.name as page_name, pg.avatar_path as page_avatar_path,
  (select count(*) from post_likes l where l.post_id = p.id) + (select count(*) from page_post_likes pl where pl.post_id = p.id) as likes,
  (select count(*) from comments c where c.post_id = p.id) as comments,
  exists (select 1 from post_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked,
  exists (select 1 from saves s where s.post_id = p.id and s.user_id = auth.uid()) as saved,
  (select stance from post_stances s where s.post_id = p.id and s.user_id = auth.uid()) as my_stance,
  p.shared_post_id
from posts p
join profiles a on a.id = p.author_id
left join groups g on g.id = p.group_id
left join events e on e.id = p.event_id
left join pages pg on pg.id = p.page_id;
grant select on public.post_cards to authenticated;

-- De af opslagene, som siden har liket (når man bruger appen som siden)
create or replace function public.page_liked(ids uuid[], page uuid)
returns setof uuid language sql stable security invoker set search_path = public as $$
  select post_id from page_post_likes where page_id = page and post_id = any (ids);
$$;
grant execute on function public.page_liked(uuid[], uuid) to authenticated;

-- ============================================================
-- Notifikationer: siden står som afsender (page_id), personen gemmes som actor.
-- Ingen besked, når en side liker eller kommenterer sit eget opslag.
-- ============================================================
create or replace function public.notify_as_page(recipient uuid, actor uuid, kind text, p_id uuid, page uuid)
returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, actor_id, type, post_id, page_id)
  select recipient, actor, kind, p_id, page
  where recipient is not null
    and not is_blocked(recipient, actor)
    and not exists (select 1 from posts p where p.id = p_id and p.page_id = page)
    -- Er modtageren selv med på siden, er det ikke nyt for dem
    and not is_page_admin(page, recipient);
$$;

create or replace function public.on_page_like() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform notify_as_page((select author_id from posts where id = new.post_id), new.user_id, 'like', new.post_id, new.page_id);
  return new;
end $$;
drop trigger if exists page_likes_notify on public.page_post_likes;
create trigger page_likes_notify after insert on public.page_post_likes for each row execute function public.on_page_like();

create or replace function public.on_comment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.page_id is not null then
    perform notify_as_page((select author_id from posts where id = new.post_id), new.author_id, 'comment', new.post_id, new.page_id);
  else
    perform notify((select author_id from posts where id = new.post_id), new.author_id, 'comment', new.post_id);
  end if;
  return new;
end $$;
