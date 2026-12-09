-- ciircle trin 16: hastighed (indekser, tællere og hurtigere feeds). Tæller likes og kommentarer op én gang (tager et par sekunder).
-- Kør trin15-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

-- Hastighed: tællere i stedet for optælling, adgangsregler der kun læser brugeren én gang,
-- de rigtige indeks og feeds der starter fra det, man følger (i stedet for at gennemgå alle opslag).
-- Alle funktioner og views har præcis samme navne, parametre og kolonner som før.
-- Kan køres flere gange uden skade.

-- ============================================================
-- 1. Tællere på opslag (likes, sidelikes, kommentarer), holdt ved lige af triggere
--    (før: hvert opslag talte alle sine likes én for én med adgangsregler)
-- ============================================================
alter table public.posts add column if not exists like_count integer not null default 0;
alter table public.posts add column if not exists page_like_count integer not null default 0;
alter table public.posts add column if not exists comment_count integer not null default 0;

create or replace function public.count_post_like() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update posts set like_count = like_count + 1 where id = new.post_id;
  else
    update posts set like_count = greatest(0, like_count - 1) where id = old.post_id;
  end if;
  return null;
end $$;
drop trigger if exists post_likes_count on public.post_likes;
create trigger post_likes_count after insert or delete on public.post_likes for each row execute function public.count_post_like();

create or replace function public.count_page_post_like() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update posts set page_like_count = page_like_count + 1 where id = new.post_id;
  else
    update posts set page_like_count = greatest(0, page_like_count - 1) where id = old.post_id;
  end if;
  return null;
end $$;
drop trigger if exists page_post_likes_count on public.page_post_likes;
create trigger page_post_likes_count after insert or delete on public.page_post_likes for each row execute function public.count_page_post_like();

create or replace function public.count_comment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update posts set comment_count = comment_count + 1 where id = new.post_id;
  else
    update posts set comment_count = greatest(0, comment_count - 1) where id = old.post_id;
  end if;
  return null;
end $$;
drop trigger if exists comments_count on public.comments;
create trigger comments_count after insert or delete on public.comments for each row execute function public.count_comment();

-- Tæl op fra bunden (rigtige tal, også hvis filen køres igen)
update public.posts p set
  like_count = coalesce((select count(*) from public.post_likes l where l.post_id = p.id), 0),
  page_like_count = coalesce((select count(*) from public.page_post_likes l where l.post_id = p.id), 0),
  comment_count = coalesce((select count(*) from public.comments c where c.post_id = p.id), 0)
where p.like_count <> coalesce((select count(*) from public.post_likes l where l.post_id = p.id), 0)
   or p.page_like_count <> coalesce((select count(*) from public.page_post_likes l where l.post_id = p.id), 0)
   or p.comment_count <> coalesce((select count(*) from public.comments c where c.post_id = p.id), 0);

-- ============================================================
-- 2. post_cards: samme kolonner og rækkefølge; tal fra tællerne, "dig" læses én gang
-- ============================================================
create or replace view public.post_cards with (security_invoker = true) as
select
  p.id, p.kind, p.text, p.image_paths, p.tags, p.allow_share, p.created_at, p.media_type,
  p.author_id, a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  a.public_kind as author_public_kind,
  p.group_id, g.name as group_name, g.avatar_path as group_avatar_path,
  p.event_id, e.title as event_title,
  p.page_id, pg.handle as page_handle, pg.name as page_name, pg.avatar_path as page_avatar_path,
  (p.like_count + p.page_like_count)::bigint as likes,
  p.comment_count::bigint as comments,
  exists (select 1 from post_likes l where l.post_id = p.id and l.user_id = (select auth.uid())) as liked,
  exists (select 1 from saves s where s.post_id = p.id and s.user_id = (select auth.uid())) as saved,
  (select s.stance from post_stances s where s.post_id = p.id and s.user_id = (select auth.uid())) as my_stance,
  p.shared_post_id
from posts p
join profiles a on a.id = p.author_id
left join groups g on g.id = p.group_id
left join events e on e.id = p.event_id
left join pages pg on pg.id = p.page_id
where p.removed_at is null;
grant select on public.post_cards to authenticated;

-- ============================================================
-- 3. Adgangsregler: auth.uid() beregnes én gang pr. forespørgsel i stedet for én gang pr. række
--    (Supabases anbefalede mønster). Reglernes indhold er uændret.
-- ============================================================
do $$
declare
  r record;
  q text;
  c text;
  stmt text;
begin
  for r in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (qual ~ 'auth\.uid\(\)' or with_check ~ 'auth\.uid\(\)')
  loop
    q := r.qual;
    c := r.with_check;
    -- Kun hvis den ikke allerede er pakket ind
    if q is not null and q !~* 'select auth\.uid\(\)' then
      q := regexp_replace(q, 'auth\.uid\(\)', '(select auth.uid())', 'g');
    end if;
    if c is not null and c !~* 'select auth\.uid\(\)' then
      c := regexp_replace(c, 'auth\.uid\(\)', '(select auth.uid())', 'g');
    end if;
    if q is distinct from r.qual or c is distinct from r.with_check then
      stmt := format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
      if q is not null then stmt := stmt || format(' using (%s)', q); end if;
      if c is not null then stmt := stmt || format(' with check (%s)', c); end if;
      execute stmt;
    end if;
  end loop;
end $$;

-- ============================================================
-- 4. Indeks
-- ============================================================
-- Kategorier uden hensyn til store/små bogstaver
create or replace function public.lower_tags(t text[]) returns text[] language sql immutable parallel safe as $$
  select coalesce(array(select lower(x) from unnest(t) x), '{}');
$$;
create index if not exists posts_lower_tags on public.posts using gin (public.lower_tags(tags));
-- Søgning i opslagstekst
create index if not exists posts_text_trgm on public.posts using gin (text gin_trgm_ops);
create index if not exists profiles_name_trgm on public.profiles using gin (name gin_trgm_ops);
-- Debat og flicks i tidsorden
create index if not exists posts_debate_recent on public.posts (created_at desc) where kind = 'debat' and removed_at is null;
create index if not exists posts_flick_recent on public.posts (created_at desc) where kind = 'flick' and removed_at is null;
create index if not exists posts_author_kind on public.posts (author_id, kind, created_at desc) where removed_at is null;
-- Følger-lister og netværk
create index if not exists follows_followee on public.follows (followee_id, status);
create index if not exists page_follows_user on public.page_follows (user_id, page_id);
create index if not exists comments_author on public.comments (author_id, created_at desc);
create index if not exists comments_parent on public.comments (parent_id) where parent_id is not null;
create index if not exists post_stances_user on public.post_stances (user_id, post_id);
create index if not exists page_post_likes_page on public.page_post_likes (page_id, post_id);
create index if not exists notifications_unread on public.notifications (user_id) where read_at is null;
create index if not exists conversation_members_user on public.conversation_members (user_id, conversation_id);
create index if not exists blocks_blocked on public.blocks (blocked_id, blocker_id);
create index if not exists group_members_user on public.group_members (user_id, status);
create index if not exists post_views_viewer on public.post_views (viewer_id, day);

-- ============================================================
-- 5. Feeds: find først de få kandidater hurtigt (ud fra hvem man følger, kategori, søgning),
--    og lad så de almindelige adgangsregler gælde for kun dem. Samme svar som før.
--    Kandidat-funktionerne giver kun id'er tilbage; post_cards' regler afgør, hvad man ser.
-- ============================================================

-- Hjem → Feed: egne opslag, dem man følger og ens grupper
create or replace function public.cand_home(before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  authors as (
    select id as a from me
    union
    select f.followee_id from follows f where f.follower_id = (select id from me) and f.status = 'accepted'
  )
  select x.id, x.created_at from (
    select p.id, p.created_at
    from authors au
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.author_id = au.a and p.kind = 'feed' and p.removed_at is null
        and p.page_id is null and p.event_id is null and p.group_id is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    union all
    select p.id, p.created_at
    from group_members gm
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.group_id = gm.group_id and p.kind = 'feed' and p.removed_at is null
        and p.page_id is null and p.event_id is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where gm.user_id = (select id from me) and gm.status = 'medlem'
  ) x
  order by x.created_at desc
  limit n;
$$;

create or replace function public.feed_home(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_home(before, max_rows * 3) c)
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Som side: sidens egne opslag og opslag fra profiler og sider, siden følger
create or replace function public.cand_page_all(as_page uuid, before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  select x.id, x.created_at from (
    select p.id, p.created_at from posts p
    where p.page_id = as_page and p.kind = 'feed' and p.removed_at is null and p.group_id is null and p.event_id is null and p.created_at < before
    union all
    select p.id, p.created_at
    from page_following pf
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.author_id = pf.followee_user_id and p.page_id is null and p.kind = 'feed' and p.removed_at is null
        and p.group_id is null and p.event_id is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where pf.page_id = as_page and pf.followee_user_id is not null
    union all
    select p.id, p.created_at
    from page_following pf
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.page_id = pf.followee_page_id and p.kind = 'feed' and p.removed_at is null
        and p.group_id is null and p.event_id is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where pf.page_id = as_page and pf.followee_page_id is not null
  ) x
  where is_page_admin(as_page, auth.uid())
  order by x.created_at desc
  limit n;
$$;

create or replace function public.feed_page_all(as_page uuid, before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_page_all(as_page, before, max_rows * 3) c)
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Offentlig debat → Følger: skrevet, kommenteret eller stemt på af dem, man følger, eller fra fulgte sider
create or replace function public.cand_debate_network(before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  fol as (select f.followee_id as u from follows f where f.follower_id = (select id from me) and f.status = 'accepted')
  select x.id, max(x.created_at) from (
    select p.id, p.created_at from fol
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.author_id = fol.u and p.kind = 'debat' and p.page_id is null and p.removed_at is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    union all
    select p.id, p.created_at from page_follows pfw
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.page_id = pfw.page_id and p.kind = 'debat' and p.removed_at is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where pfw.user_id = (select id from me)
    union all
    select p.id, p.created_at from fol
    join comments c on c.author_id = fol.u
    join posts p on p.id = c.post_id
    where p.kind = 'debat' and p.removed_at is null and p.created_at < before
    union all
    select p.id, p.created_at from fol
    join post_stances st on st.user_id = fol.u
    join posts p on p.id = st.post_id
    where p.kind = 'debat' and p.removed_at is null and p.created_at < before
  ) x
  group by x.id
  order by max(x.created_at) desc
  limit n;
$$;

create or replace function public.feed_debate_network(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_debate_network(before, max_rows * 3) c)
    and pc.kind = 'debat'
    and pc.author_id <> (select auth.uid())
    and not exists (select 1 from debate_mutes m where m.user_id = (select auth.uid()) and m.muted_id = pc.author_id)
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Flicks: Følger (fulgte profiler og sider) eller Interesser (egne interesser, ellers alle)
create or replace function public.cand_flicks(mode text, before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  topics as (select array(select topic from interests i where i.user_id = (select id from me) and i.active) as t)
  select x.id, x.created_at from (
    -- Følger
    select p.id, p.created_at from follows f
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.author_id = f.followee_id and p.kind = 'flick' and p.page_id is null and p.removed_at is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where mode = 'foelger' and f.follower_id = (select id from me) and f.status = 'accepted'
    union all
    select p.id, p.created_at from page_follows pfw
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.page_id = pfw.page_id and p.kind = 'flick' and p.removed_at is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where mode = 'foelger' and pfw.user_id = (select id from me)
    -- Interesser: flicks med et af ens emner, ens egne, eller alle hvis man ingen interesser har
    union all
    (select p.id, p.created_at from posts p, topics
     where mode = 'interesser' and p.kind = 'flick' and p.removed_at is null and p.created_at < before
       and (cardinality(topics.t) = 0 or p.tags && topics.t)
     order by p.created_at desc limit n)
    union all
    (select p.id, p.created_at from posts p
     where mode = 'interesser' and p.author_id = (select id from me) and p.kind = 'flick' and p.removed_at is null and p.created_at < before
     order by p.created_at desc limit n)
  ) x
  order by x.created_at desc
  limit n;
$$;

create or replace function public.feed_flicks(mode text default 'interesser', before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_flicks(mode, before, max_rows * 3) c)
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
    and (mode = 'foelger' or not exists (select 1 from debate_mutes m where m.user_id = (select auth.uid()) and m.muted_id = pc.author_id))
  order by pc.created_at desc
  limit max_rows;
$$;

-- Kategori: opslag og debat med kategorien (indeks på kategorier uden hensyn til store/små bogstaver)
create or replace function public.cand_category(category text, kind text, before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  select p.id, p.created_at from posts p
  where lower_tags(p.tags) @> array[lower(category)]
    and p.kind in ('feed', 'debat')
    and (cand_category.kind is null or p.kind = cand_category.kind)
    and p.group_id is null and p.event_id is null and p.removed_at is null
    and p.created_at < before
  order by p.created_at desc
  limit n;
$$;

create or replace function public.feed_category(category text, kind text default null, before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_category(feed_category.category, feed_category.kind, before, greatest(1, least(max_rows, 100)) * 3) c)
    -- Sider, der ikke er bekræftet endnu, vises kun for deres egne folk
    and (pc.page_id is null or page_is_live(pc.page_id) or is_page_admin(pc.page_id, (select auth.uid())))
    and not exists (select 1 from debate_mutes m where m.user_id = (select auth.uid()) and m.muted_id = pc.author_id and pc.kind = 'debat')
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
  order by pc.created_at desc
  limit greatest(1, least(max_rows, 100));
$$;

-- Antal pr. slags i en kategori (debatindlæg er offentlige; almindelige opslag tjekkes enkeltvis)
create or replace function public.category_counts(category text)
returns table (kind text, n bigint) language sql stable security definer set search_path = public as $$
  select p.kind, count(*) from posts p
  left join pages pg on pg.id = p.page_id
  where lower_tags(p.tags) @> array[lower(category_counts.category)]
    and p.kind in ('feed', 'debat')
    and p.group_id is null and p.event_id is null and p.removed_at is null
    and (p.page_id is null or pg.verified_at is not null or pg.verification = 'tidligere' or is_page_admin(p.page_id, auth.uid()))
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = p.id)
    and (p.kind = 'debat' and not is_blocked(auth.uid(), p.author_id) or p.kind = 'feed' and can_see_post(auth.uid(), p.id))
  group by p.kind;
$$;

-- Søg i opslag: tekst eller forfatterens navn (indeks på tekst og navne)
create or replace function public.cand_search_posts(q text, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  select x.id, x.created_at from (
    (select p.id, p.created_at from posts p
     where p.text ilike '%' || q || '%' and p.kind in ('feed', 'debat') and p.removed_at is null
     order by p.created_at desc limit n)
    union
    (select p.id, p.created_at from profiles a
     join posts p on p.author_id = a.id
     where a.name ilike '%' || q || '%' and p.kind in ('feed', 'debat') and p.removed_at is null
     order by p.created_at desc limit n)
  ) x
  order by x.created_at desc
  limit n;
$$;

create or replace function public.search_posts(q text, max_rows int default 30)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where length(trim(q)) > 0
    and pc.id in (select c.id from cand_search_posts(trim(q), greatest(1, least(max_rows, 60)) * 3) c)
  order by pc.created_at desc
  limit greatest(1, least(max_rows, 60));
$$;

-- Kandidat-funktionerne bruges kun af feeds (de giver kun id'er tilbage)
revoke all on function public.cand_home(timestamptz, int) from public, anon;
revoke all on function public.cand_page_all(uuid, timestamptz, int) from public, anon;
revoke all on function public.cand_debate_network(timestamptz, int) from public, anon;
revoke all on function public.cand_flicks(text, timestamptz, int) from public, anon;
revoke all on function public.cand_category(text, text, timestamptz, int) from public, anon;
revoke all on function public.cand_search_posts(text, int) from public, anon;
grant execute on function public.cand_home(timestamptz, int), public.cand_page_all(uuid, timestamptz, int),
  public.cand_debate_network(timestamptz, int), public.cand_flicks(text, timestamptz, int),
  public.cand_category(text, text, timestamptz, int), public.cand_search_posts(text, int) to authenticated;
grant execute on function public.search_posts(text, int) to authenticated;

-- Indeks til netværk og stemmer
create index if not exists post_stances_user_created on public.post_stances (user_id, created_at desc);

-- Hjem → Sider: opslag fra sider, man følger, og sider man står bag
create or replace function public.cand_interests(before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  pgs as (
    select page_id as pid from page_follows where user_id = (select id from me)
    union
    select page_id from page_admins where user_id = (select id from me)
  )
  select p.id, p.created_at from pgs
  cross join lateral (
    select p.id, p.created_at from posts p
    where p.page_id = pgs.pid and p.kind = 'feed' and p.removed_at is null and p.created_at < before
    order by p.created_at desc limit n
  ) p
  order by p.created_at desc
  limit n;
$$;

create or replace function public.feed_interests(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_interests(before, max_rows * 3) c)
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Som side: debat eller flicks ud fra sidens interesser eller det, siden følger
create or replace function public.cand_page_kind(as_page uuid, post_kind text, mode text, before timestamptz, n int)
returns table (id uuid, created_at timestamptz) language sql stable security definer set search_path = public as $$
  with topics as (select array(select lower(topic) from page_interests i where i.page_id = as_page and i.active) as t)
  select x.id, x.created_at from (
    -- Sidens egne
    (select p.id, p.created_at from posts p
     where mode = 'interesser' and p.page_id = as_page and p.kind = post_kind and p.removed_at is null and p.created_at < before
     order by p.created_at desc limit n)
    union all
    -- Sidens interesser
    (select p.id, p.created_at from posts p, topics
     where mode = 'interesser' and cardinality(topics.t) > 0 and lower_tags(p.tags) && topics.t
       and p.kind = post_kind and p.removed_at is null and p.created_at < before
     order by p.created_at desc limit n)
    union all
    -- Profiler, siden følger
    select p.id, p.created_at from page_following pf
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.author_id = pf.followee_user_id and p.page_id is null and p.kind = post_kind and p.removed_at is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where mode = 'foelger' and pf.page_id = as_page and pf.followee_user_id is not null
    union all
    -- Sider, siden følger
    select p.id, p.created_at from page_following pf
    cross join lateral (
      select p.id, p.created_at from posts p
      where p.page_id = pf.followee_page_id and p.kind = post_kind and p.removed_at is null and p.created_at < before
      order by p.created_at desc limit n
    ) p
    where mode = 'foelger' and pf.page_id = as_page and pf.followee_page_id is not null
  ) x
  where is_page_admin(as_page, auth.uid()) and post_kind in ('debat', 'flick')
  order by x.created_at desc
  limit n;
$$;

create or replace function public.feed_page_kind(as_page uuid, post_kind text, mode text default 'interesser', before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.id in (select c.id from cand_page_kind(as_page, post_kind, mode, before, max_rows * 3) c)
    and not exists (select 1 from hidden_posts h where h.user_id = (select auth.uid()) and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

revoke all on function public.cand_interests(timestamptz, int) from public, anon;
revoke all on function public.cand_page_kind(uuid, text, text, timestamptz, int) from public, anon;
grant execute on function public.cand_interests(timestamptz, int), public.cand_page_kind(uuid, text, text, timestamptz, int) to authenticated;

-- Fællesskabsnoter for mange opslag på én gang (feedet spørger ikke længere én gang pr. opslag)
create or replace function public.notes_for_posts(ids uuid[])
returns table (post_id uuid, id uuid, text text, sources text[], created_at timestamptz, status text, ratings bigint, mine boolean, my_rating text, my_reasons text[])
language sql stable security definer set search_path = public as $$
  select
    n.post_id, n.id, n.text, n.sources, n.created_at, note_status(n.id),
    (select count(*) from note_ratings c where c.note_id = n.id),
    n.author_id = auth.uid(),
    nr.rating, coalesce(nr.reasons, '{}')
  from notes n
  left join note_ratings nr on nr.note_id = n.id and nr.user_id = auth.uid()
  where n.post_id = any (ids[1:100]) and can_see_post(auth.uid(), n.post_id)
  order by n.created_at desc;
$$;
grant execute on function public.notes_for_posts(uuid[]) to authenticated;
create index if not exists notes_post on public.notes (post_id, created_at desc);

-- Prikkerne ved beskeder og klokken: begge tal i ét lille kald (i stedet for hele samtalelisten)
create or replace function public.unread_counts()
returns table (messages bigint, notifications bigint) language sql stable security definer set search_path = public as $$
  select
    (select count(*) from conversation_members me
      join conversations c on c.id = me.conversation_id
      join lateral (select m.sender_id from messages m where m.conversation_id = c.id order by m.created_at desc limit 1) lm on true
      where me.user_id = auth.uid() and lm.sender_id <> auth.uid() and c.last_message_at > me.last_read_at),
    (select count(*) from notifications where user_id = auth.uid() and read_at is null);
$$;
grant execute on function public.unread_counts() to authenticated;
