-- ciircle trin 15: slet konto (alt slettes), og moderation (skjul opslag, udeluk brugere, besked til den der anmeldte).
-- Kør trin14-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

-- Trin 15: Slet konto (App Store-krav) og moderation af anmeldelser (moderatorer, skjul opslag, udeluk brugere).
-- Kan køres flere gange uden skade.

-- ============================================================
-- Slet konto
-- Alt, brugeren ejer, slettes. Fælles ting overlever:
--  - Sider med andre på: en anden får ejerskabet (og bliver Admin, hvis der ikke er en anden Admin).
--  - Sider, hvor brugeren er alene: slettes (appen viser dem først).
--  - Grupper og samtaler med andre: en anden overtager.
-- ============================================================

-- Sider, der slettes sammen med kontoen (ingen andre er med på siden)
create or replace function public.pages_deleted_with_account()
returns table (id uuid, name text, handle text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.handle::text
  from pages p
  join page_admins pa on pa.page_id = p.id and pa.user_id = auth.uid()
  where not exists (select 1 from page_admins o where o.page_id = p.id and o.user_id <> auth.uid())
  order by p.name;
$$;
grant execute on function public.pages_deleted_with_account() to authenticated;

create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
declare
  me uuid := auth.uid();
  r record;
  heir uuid;
begin
  if me is null then
    raise exception 'Ikke logget ind' using errcode = '42501';
  end if;

  -- Sider: alene → slet siden. Med andre → giv siden videre.
  for r in select pa.page_id from page_admins pa where pa.user_id = me loop
    if not exists (select 1 from page_admins o where o.page_id = r.page_id and o.user_id <> me) then
      delete from pages where id = r.page_id;
    else
      if not exists (select 1 from page_admins o where o.page_id = r.page_id and o.user_id <> me and o.role = 'admin') then
        select o.user_id into heir from page_admins o where o.page_id = r.page_id and o.user_id <> me order by o.created_at limit 1;
        update page_admins set role = 'admin' where page_id = r.page_id and user_id = heir;
      end if;
      select o.user_id into heir from page_admins o where o.page_id = r.page_id and o.user_id <> me and o.role = 'admin' order by o.created_at limit 1;
      update pages set created_by = heir where id = r.page_id and created_by = me;
    end if;
  end loop;
  -- Sider, brugeren har oprettet, men ikke længere er med på: giv dem til en admin
  update pages p set created_by = (select o.user_id from page_admins o where o.page_id = p.id and o.role = 'admin' order by o.created_at limit 1)
  where p.created_by = me and exists (select 1 from page_admins o where o.page_id = p.id and o.role = 'admin' and o.user_id <> me);

  -- Grupper med andre medlemmer: en anden overtager (helst en admin)
  for r in select g.id from groups g where g.created_by = me loop
    select m.user_id into heir from group_members m
    where m.group_id = r.id and m.user_id <> me and m.status = 'medlem'
    order by (m.role = 'admin') desc, m.created_at limit 1;
    if heir is not null then
      update group_members set role = 'admin' where group_id = r.id and user_id = heir;
      update groups set created_by = heir where id = r.id;
    end if;
  end loop;

  -- Samtaler: de andre beholder samtalen
  for r in select c.id from conversations c where c.created_by = me loop
    select m.user_id into heir from conversation_members m where m.conversation_id = r.id and m.user_id <> me limit 1;
    if heir is not null then
      update conversations set created_by = heir where id = r.id;
    end if;
  end loop;

  -- Brugerens filer (billeder og videoer). Appen sletter dem også via Storage; dette fjerner resten.
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'media' and (storage.foldername(name))[1] = me::text;

  -- Resten (profil, opslag, kommentarer, beskeder, likes …) forsvinder via cascade
  delete from auth.users where id = me;
end $$;
revoke all on function public.delete_my_account() from anon, public;
grant execute on function public.delete_my_account() to authenticated;

-- ============================================================
-- Moderation
-- ============================================================

-- Moderatorer udpeges kun i Supabase (SQL Editor eller Table Editor), aldrig fra appen
create table if not exists public.app_moderators (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.app_moderators enable row level security;
revoke all on public.app_moderators from anon, authenticated;

create or replace function public.is_moderator(u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_moderators where user_id = u);
$$;
grant execute on function public.is_moderator(uuid) to authenticated;

create or replace function public.am_i_moderator()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_moderators where user_id = auth.uid());
$$;
grant execute on function public.am_i_moderator() to authenticated;

-- Anmeldelser: hvem og hvad
alter table public.reports add column if not exists resolved_at timestamptz;
alter table public.reports add column if not exists resolved_by uuid references public.profiles (id) on delete set null;
alter table public.reports add column if not exists resolution text;
alter table public.reports drop constraint if exists reports_resolution_check;
alter table public.reports add constraint reports_resolution_check check (resolution is null or resolution in ('fjernet', 'afvist', 'udelukket'));

-- Fjernede opslag og udelukkede brugere
alter table public.posts add column if not exists removed_at timestamptz;
alter table public.posts add column if not exists removed_by uuid references public.profiles (id) on delete set null;
alter table public.profiles add column if not exists banned_at timestamptz;

-- Kun moderatorer (via funktionerne herunder) kan udelukke eller fjerne. Ingen kan ophæve det selv.
create or replace function public.protect_moderation_fields() returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;
  if tg_table_name = 'profiles' then
    new.banned_at := old.banned_at;
  elsif tg_table_name = 'posts' then
    if tg_op = 'INSERT' then
      new.removed_at := null;
      new.removed_by := null;
    else
      new.removed_at := old.removed_at;
      new.removed_by := old.removed_by;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_protect_ban on public.profiles;
create trigger profiles_protect_ban before update on public.profiles for each row execute function public.protect_moderation_fields();
drop trigger if exists posts_protect_removed on public.posts;
create trigger posts_protect_removed before insert or update on public.posts for each row execute function public.protect_moderation_fields();

-- Udelukkede brugere kan ikke skrive opslag, kommentarer, beskeder, moments eller annoncer
create or replace function public.block_banned_writer() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from profiles where id = auth.uid() and banned_at is not null) then
    raise exception 'Din konto er udelukket' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists posts_block_banned on public.posts;
create trigger posts_block_banned before insert on public.posts for each row execute function public.block_banned_writer();
drop trigger if exists comments_block_banned on public.comments;
create trigger comments_block_banned before insert on public.comments for each row execute function public.block_banned_writer();
drop trigger if exists messages_block_banned on public.messages;
create trigger messages_block_banned before insert on public.messages for each row execute function public.block_banned_writer();
drop trigger if exists moments_block_banned on public.moments;
create trigger moments_block_banned before insert on public.moments for each row execute function public.block_banned_writer();
drop trigger if exists listings_block_banned on public.listings;
create trigger listings_block_banned before insert on public.listings for each row execute function public.block_banned_writer();

-- post_cards: fjernede opslag vises ikke for nogen (samme kolonner som før, kun et filter mere)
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
left join pages pg on pg.id = p.page_id
where p.removed_at is null;
grant select on public.post_cards to authenticated;

-- Notifikation til den, der anmeldte: "Tak for din anmeldelse"
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('follow', 'follow_request', 'like', 'comment', 'note', 'message', 'group_request', 'event_invite',
                  'mention', 'mention_bio', 'page_role', 'page_invite', 'page_invite_accepted', 'report_resolved'));

-- Åbne anmeldelser samlet pr. opslag/profil (kun moderatorer)
create or replace function public.mod_reports()
returns table (
  post_id uuid, profile_id uuid,
  post_text text, post_image text, post_media_type text, post_kind text,
  author_id uuid, author_name text, author_username text, author_avatar_path text, author_banned boolean,
  reasons text[], details text[], reporters bigint, last_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select
    r.post_id, case when r.post_id is null then r.profile_id end,
    p.text, p.image_paths[1], p.media_type, p.kind,
    coalesce(p.author_id, pr.id), coalesce(a.name, pr.name), coalesce(a.username, pr.username)::text, coalesce(a.avatar_path, pr.avatar_path),
    coalesce(a.banned_at, pr.banned_at) is not null,
    array_agg(distinct r.reason), array_remove(array_agg(distinct nullif(r.details, '')), null),
    count(distinct r.reporter_id), max(r.created_at)
  from reports r
  left join posts p on p.id = r.post_id
  left join profiles a on a.id = p.author_id
  left join profiles pr on pr.id = r.profile_id and r.post_id is null
  where is_moderator(auth.uid())
    and r.status = 'ny'
    and (r.post_id is not null or r.profile_id is not null)
    and (r.post_id is null or p.removed_at is null)
  group by r.post_id, case when r.post_id is null then r.profile_id end, p.text, p.image_paths, p.media_type, p.kind, p.author_id, pr.id, a.name, pr.name, a.username, pr.username, a.avatar_path, pr.avatar_path, a.banned_at, pr.banned_at
  order by count(distinct r.reporter_id) desc, max(r.created_at) desc;
$$;
grant execute on function public.mod_reports() to authenticated;

-- Behandl en anmeldelse: 'fjern' (skjul opslaget), 'afvis' eller 'udeluk' (udeluk forfatteren/profilen, og skjul opslaget)
create or replace function public.mod_resolve(p_post uuid default null, p_profile uuid default null, action text default 'afvis')
returns void language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  target uuid;
  res text;
begin
  if not is_moderator(me) then
    raise exception 'Kun moderatorer' using errcode = '42501';
  end if;
  if action not in ('fjern', 'afvis', 'udeluk') then
    raise exception 'Ukendt handling' using errcode = '22023';
  end if;
  if p_post is null and p_profile is null then
    raise exception 'Vælg et opslag eller en profil' using errcode = '22023';
  end if;
  target := coalesce((select author_id from posts where id = p_post), p_profile);

  if p_post is not null and action in ('fjern', 'udeluk') then
    update posts set removed_at = now(), removed_by = me where id = p_post and removed_at is null;
  end if;
  if action = 'udeluk' and target is not null then
    update profiles set banned_at = coalesce(banned_at, now()) where id = target;
  end if;
  res := case action when 'fjern' then 'fjernet' when 'udeluk' then 'udelukket' else 'afvist' end;

  -- Tak til dem, der anmeldte
  insert into notifications (user_id, actor_id, type, post_id, detail)
  select distinct r.reporter_id, null::uuid, 'report_resolved', null::uuid, res
  from reports r
  where r.status = 'ny'
    and ((p_post is not null and r.post_id = p_post) or (p_post is null and r.post_id is null and r.profile_id = p_profile));

  update reports set status = 'behandlet', resolved_at = now(), resolved_by = me, resolution = res
  where status = 'ny'
    and ((p_post is not null and post_id = p_post) or (p_post is null and post_id is null and profile_id = p_profile));
end $$;
grant execute on function public.mod_resolve(uuid, uuid, text) to authenticated;

-- Ophæv en udelukkelse (fx efter en fejl)
create or replace function public.mod_unban(p_profile uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_moderator(auth.uid()) then
    raise exception 'Kun moderatorer' using errcode = '42501';
  end if;
  update profiles set banned_at = null where id = p_profile;
end $$;
grant execute on function public.mod_unban(uuid) to authenticated;

-- Moderatorer kan læse anmeldelser direkte (fx i appen); alle andre kan kun indsende
drop policy if exists "reports: moderator" on public.reports;
create policy "reports: moderator" on public.reports for select to authenticated using (public.is_moderator(auth.uid()));
