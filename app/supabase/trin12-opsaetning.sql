-- ciircle trin 12: slet kommentarer (hold inde), kategorisider, og sider som selvstændig enhed (eget feed, følger, interesser).
-- Kør trin11-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.


-- ===== 20261208300000_comment_delete.sql =====
-- Slet kommentarer (hold fingeren på kommentaren): man må slette sine egne kommentarer,
-- alle kommentarer på sine egne opslag, og – for sider – kommentarer på sidens opslag og kommentarer skrevet som siden.

drop policy if exists "comments: slet" on public.comments;
create policy "comments: slet" on public.comments for delete to authenticated
  using (
    author_id = auth.uid()
    or exists (select 1 from posts p where p.id = post_id and p.author_id = auth.uid())
    or exists (select 1 from posts p where p.id = post_id and p.page_id is not null and public.is_page_admin(p.page_id, auth.uid()))
    or (page_id is not null and public.is_page_admin(page_id, auth.uid()))
  );


-- ===== 20261208400000_category_feed.sql =====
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


-- ===== 20261208500000_page_actor.sql =====
-- Sider som selvstændige aktører (som sider på Facebook):
-- en side følger selv profiler og andre sider, har sine egne interesser og sit eget feed.
-- Når man bruger appen som en side, vises sidens verden, aldrig personens.

-- ============================================================
-- Hvem siden følger (offentlige profiler og andre sider)
-- ============================================================
create table if not exists public.page_following (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.pages (id) on delete cascade,
  followee_user_id uuid references public.profiles (id) on delete cascade,
  followee_page_id uuid references public.pages (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check ((followee_user_id is null) <> (followee_page_id is null)),
  check (followee_page_id is null or followee_page_id <> page_id)
);
create unique index if not exists page_following_user on public.page_following (page_id, followee_user_id) where followee_user_id is not null;
create unique index if not exists page_following_page on public.page_following (page_id, followee_page_id) where followee_page_id is not null;
create index if not exists page_following_followee_user on public.page_following (followee_user_id) where followee_user_id is not null;
alter table public.page_following enable row level security;

drop policy if exists "page_following: se" on public.page_following;
create policy "page_following: se" on public.page_following for select to authenticated using (true);
drop policy if exists "page_following: følg" on public.page_following;
create policy "page_following: følg" on public.page_following for insert to authenticated
  with check (public.is_page_admin(page_id, auth.uid()) and public.page_is_live(page_id));
drop policy if exists "page_following: stop" on public.page_following;
create policy "page_following: stop" on public.page_following for delete to authenticated
  using (public.is_page_admin(page_id, auth.uid()));
grant select, insert, delete on public.page_following to authenticated;

-- Kun offentlige profiler og synlige sider kan følges af en side, og ikke ved blokering
create or replace function public.check_page_following() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.followee_user_id is not null then
    if (select is_private from profiles where id = new.followee_user_id) then
      raise exception 'En side kan kun følge offentlige profiler' using errcode = '42501';
    end if;
    if is_blocked(new.followee_user_id, auth.uid()) then
      raise exception 'Profilen kan ikke følges' using errcode = '42501';
    end if;
  end if;
  if new.followee_page_id is not null and not page_is_live(new.followee_page_id) then
    raise exception 'Siden kan ikke følges' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists page_following_check on public.page_following;
create trigger page_following_check before insert on public.page_following for each row execute function public.check_page_following();

-- "<Side> følger dig" (notifikationen bærer sidens id)
create or replace function public.on_page_following() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.followee_user_id is not null then
    perform notify_as_page(new.followee_user_id, coalesce(new.created_by, auth.uid()), 'follow', null, new.page_id);
  end if;
  return new;
end $$;
drop trigger if exists page_following_notify on public.page_following;
create trigger page_following_notify after insert on public.page_following for each row execute function public.on_page_following();

-- ============================================================
-- Sidens egne interesser (bruges i Offentlig debat og Flicks, når man er siden)
-- ============================================================
create table if not exists public.page_interests (
  page_id uuid not null references public.pages (id) on delete cascade,
  topic text not null check (char_length(topic) between 1 and 40),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (page_id, topic)
);
alter table public.page_interests enable row level security;
drop policy if exists "page_interests: se" on public.page_interests;
create policy "page_interests: se" on public.page_interests for select to authenticated using (public.is_page_admin(page_id, auth.uid()));
drop policy if exists "page_interests: ret" on public.page_interests;
create policy "page_interests: ret" on public.page_interests for all to authenticated
  using (public.is_page_admin(page_id, auth.uid())) with check (public.is_page_admin(page_id, auth.uid()));
grant select, insert, update, delete on public.page_interests to authenticated;

-- ============================================================
-- Sidens feeds. Kun for dem, der er med på siden (ellers tomt).
-- ============================================================

-- Hjem → Profiler: opslag fra profiler, siden følger, og sidens egne opslag
create or replace function public.feed_page_home(as_page uuid, before timestamptz default now(), max_rows int default 20)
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
    )
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Hjem → Sider: opslag fra sider, siden følger, og sidens egne opslag
create or replace function public.feed_page_pages(as_page uuid, before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where is_page_admin(as_page, auth.uid())
    and pc.kind = 'feed'
    and pc.page_id is not null
    and pc.created_at < before
    and (pc.page_id = as_page or pc.page_id in (select followee_page_id from page_following where page_id = as_page and followee_page_id is not null))
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Offentlig debat og Flicks som siden: Interesser (sidens egne) eller Følger (sidens netværk)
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
          or not exists (select 1 from page_interests i where i.page_id = as_page and i.active)
          or pc.tags && array(select topic from page_interests i where i.page_id = as_page and i.active)
        )
      )
    )
  order by pc.created_at desc
  limit max_rows;
$$;

-- Moments-rækken som siden: sidens eget moment ("Dig") og moments fra profiler og sider, siden følger
create or replace function public.page_network_rings(as_page uuid)
returns table (kind text, id uuid, handle text, name text, avatar_path text, unseen boolean, latest timestamptz, mine boolean)
language sql stable security invoker set search_path = public as $$
  with net as (
    select mc.* from moment_cards mc
    where is_page_admin(as_page, auth.uid())
      and mc.expires_at > now()
      and (
        mc.page_id = as_page
        or mc.page_id in (select followee_page_id from page_following where page_id = as_page and followee_page_id is not null)
        or (mc.page_id is null and mc.author_id in (select followee_user_id from page_following where page_id = as_page and followee_user_id is not null))
      )
  )
  select 'side', page_id, page_handle::text, page_name, page_avatar_path, bool_or(not seen and page_id <> as_page), max(created_at), page_id = as_page
  from net where page_id is not null
  group by page_id, page_handle, page_name, page_avatar_path
  union all
  select 'person', author_id, author_username::text, author_name, author_avatar_path, bool_or(not seen), max(created_at), false
  from net where page_id is null
  group by author_id, author_username, author_name, author_avatar_path
  order by 8 desc, 6 desc, 7 desc;
$$;

grant execute on function public.feed_page_home(uuid, timestamptz, int), public.feed_page_pages(uuid, timestamptz, int),
  public.feed_page_kind(uuid, text, text, timestamptz, int), public.page_network_rings(uuid) to authenticated;
revoke all on public.page_following, public.page_interests from anon;
