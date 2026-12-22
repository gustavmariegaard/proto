-- ciircle: hele databasen i én fil. Kopiér alt og kør det i Supabase → SQL Editor.
-- Genereret fra supabase/migrations. Kør kun én gang på et nyt projekt.

-- ===== 20261126000000_init.sql =====
-- ciircle: første database (trin 1).
-- Alle tabeller har Row Level Security (RLS): reglerne nederst i hver blok
-- bestemmer, hvem der må se og ændre hvad. Appen kan ikke komme uden om dem.

create extension if not exists citext;

-- ============================================================
-- Profiler
-- ============================================================
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username citext not null unique check (username ~ '^[a-z0-9._æøå]{2,30}$'),
  name text not null check (char_length(name) between 1 and 60),
  bio text not null default '' check (char_length(bio) <= 150),
  avatar_path text,
  is_private boolean not null default false,
  -- Offentlig person eller side (godkendes af ciircle, ikke af brugeren selv)
  public_kind text check (public_kind in ('person', 'side')),
  created_at timestamptz not null default now()
);

-- Følger: accepted, eller pending når profilen er privat
create table public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'accepted' check (status in ('accepted', 'pending')),
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);

-- Blokering: gælder begge veje, overalt
create table public.blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

-- Skjult i Offentlig debat: kun dine egne debatopslag-visninger påvirkes
create table public.debate_mutes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  muted_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, muted_id)
);

-- Interesser (de emner, man følger i Offentlig debat)
create table public.interests (
  user_id uuid not null references public.profiles (id) on delete cascade,
  topic text not null check (char_length(topic) between 1 and 40),
  active boolean not null default true,
  primary key (user_id, topic)
);

-- Hjælpefunktioner (security definer, så de kan læse på tværs af RLS uden at lække data)
create or replace function public.is_blocked(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from blocks
    where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a)
  );
$$;

create or replace function public.follows_accepted(viewer uuid, owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from follows where follower_id = viewer and followee_id = owner and status = 'accepted'
  );
$$;

-- Må viewer se owners indhold i feedet? (ikke blokeret, og offentlig eller fulgt)
create or replace function public.can_see_content(viewer uuid, owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select viewer = owner or (
    not is_blocked(viewer, owner)
    and (
      not (select is_private from profiles where id = owner)
      or follows_accepted(viewer, owner)
    )
  );
$$;

alter table public.profiles enable row level security;
-- Navn, brugernavn og billede kan alle loggede ind se (også private profiler), men ikke blokerede
create policy "profiles: se" on public.profiles for select to authenticated
  using (id = auth.uid() or not public.is_blocked(auth.uid(), id));
create policy "profiles: opret egen" on public.profiles for insert to authenticated
  with check (id = auth.uid() and public_kind is null);
create policy "profiles: ret egen" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- public_kind må kun ændres af ciircle (service role), aldrig af brugeren
create or replace function public.protect_public_kind()
returns trigger language plpgsql as $$
begin
  if new.public_kind is distinct from old.public_kind and auth.role() <> 'service_role' then
    new.public_kind := old.public_kind;
  end if;
  return new;
end $$;
create trigger profiles_protect_public_kind before update on public.profiles
  for each row execute function public.protect_public_kind();

alter table public.follows enable row level security;
create policy "follows: se" on public.follows for select to authenticated
  using (
    follower_id = auth.uid() or followee_id = auth.uid()
    or (status = 'accepted' and public.can_see_content(auth.uid(), followee_id))
  );
-- Man kan kun følge på egne vegne. Privat profil → pending (sættes af trigger).
create policy "follows: følg" on public.follows for insert to authenticated
  with check (follower_id = auth.uid() and not public.is_blocked(follower_id, followee_id));
-- Kun den, der bliver fulgt, kan godkende
create policy "follows: godkend" on public.follows for update to authenticated
  using (followee_id = auth.uid()) with check (followee_id = auth.uid());
-- Stop med at følge, eller fjern en følger
create policy "follows: stop" on public.follows for delete to authenticated
  using (follower_id = auth.uid() or followee_id = auth.uid());

create or replace function public.follow_status_on_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.status := case when (select is_private from profiles where id = new.followee_id) then 'pending' else 'accepted' end;
  return new;
end $$;
create trigger follows_status before insert on public.follows
  for each row execute function public.follow_status_on_insert();

alter table public.blocks enable row level security;
create policy "blocks: egne" on public.blocks for select to authenticated using (blocker_id = auth.uid());
create policy "blocks: bloker" on public.blocks for insert to authenticated with check (blocker_id = auth.uid());
create policy "blocks: fjern" on public.blocks for delete to authenticated using (blocker_id = auth.uid());

-- Blokering fjerner følgerskab begge veje
create or replace function public.unfollow_on_block()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from follows
  where (follower_id = new.blocker_id and followee_id = new.blocked_id)
     or (follower_id = new.blocked_id and followee_id = new.blocker_id);
  return new;
end $$;
create trigger blocks_unfollow after insert on public.blocks
  for each row execute function public.unfollow_on_block();

alter table public.debate_mutes enable row level security;
create policy "mutes: egne" on public.debate_mutes for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table public.interests enable row level security;
create policy "interests: egne" on public.interests for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ============================================================
-- Opslag, hjerter, enig/uenig, kommentarer, gemt
-- ============================================================
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  -- feed = almindeligt opslag (følgere/offentlig profil), debat = Offentlig debat (alle)
  kind text not null default 'feed' check (kind in ('feed', 'debat')),
  text text not null default '' check (char_length(text) <= 2200),
  image_paths text[] not null default '{}' check (cardinality(image_paths) <= 10),
  tags text[] not null default '{}' check (cardinality(tags) <= 5),
  allow_share boolean not null default true,
  created_at timestamptz not null default now(),
  check (char_length(text) > 0 or cardinality(image_paths) > 0),
  check (kind = 'feed' or cardinality(tags) between 1 and 5)
);
create index posts_author_created on public.posts (author_id, created_at desc);
create index posts_kind_created on public.posts (kind, created_at desc);
create index posts_tags on public.posts using gin (tags);

-- Opslag i debatten kan alle se (undtagen ved blokering). Andre opslag følger profilens synlighed.
create or replace function public.can_see_post(viewer uuid, post_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from posts p
    where p.id = post_id
      and (
        p.author_id = viewer
        or (p.kind = 'debat' and not is_blocked(viewer, p.author_id))
        or (p.kind = 'feed' and can_see_content(viewer, p.author_id))
      )
  );
$$;

alter table public.posts enable row level security;
-- Bruger felterne direkte (ikke can_see_post), så et nyt opslag kan returneres med det samme
create policy "posts: se" on public.posts for select to authenticated
  using (
    author_id = auth.uid()
    or (kind = 'debat' and not public.is_blocked(auth.uid(), author_id))
    or (kind = 'feed' and public.can_see_content(auth.uid(), author_id))
  );
create policy "posts: opret" on public.posts for insert to authenticated with check (author_id = auth.uid());
create policy "posts: ret" on public.posts for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "posts: slet" on public.posts for delete to authenticated using (author_id = auth.uid());

create table public.post_likes (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table public.post_likes enable row level security;
create policy "likes: se" on public.post_likes for select to authenticated using (public.can_see_post(auth.uid(), post_id));
create policy "likes: giv" on public.post_likes for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_post(auth.uid(), post_id));
create policy "likes: fjern" on public.post_likes for delete to authenticated using (user_id = auth.uid());

-- Enig/uenig: hvem der stemte hvad er privat. Kun tal deles (via post_stance_counts).
create table public.post_stances (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  stance text not null check (stance in ('enig', 'uenig')),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table public.post_stances enable row level security;
create policy "stances: egne" on public.post_stances for select to authenticated using (user_id = auth.uid());
create policy "stances: stem" on public.post_stances for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_post(auth.uid(), post_id));
create policy "stances: skift" on public.post_stances for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "stances: fjern" on public.post_stances for delete to authenticated using (user_id = auth.uid());

create table public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  -- Svar på en anden kommentar (én tråd-dybde)
  parent_id uuid references public.comments (id) on delete cascade,
  text text not null check (char_length(text) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index comments_post on public.comments (post_id, created_at);
alter table public.comments enable row level security;
create policy "comments: se" on public.comments for select to authenticated
  using (public.can_see_post(auth.uid(), post_id) and not public.is_blocked(auth.uid(), author_id));
create policy "comments: skriv" on public.comments for insert to authenticated
  with check (author_id = auth.uid() and public.can_see_post(auth.uid(), post_id));
create policy "comments: slet" on public.comments for delete to authenticated
  using (author_id = auth.uid() or exists (select 1 from posts p where p.id = post_id and p.author_id = auth.uid()));

create table public.comment_likes (
  comment_id uuid not null references public.comments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (comment_id, user_id)
);
alter table public.comment_likes enable row level security;
create policy "comment_likes: se" on public.comment_likes for select to authenticated using (true);
create policy "comment_likes: giv" on public.comment_likes for insert to authenticated with check (user_id = auth.uid());
create policy "comment_likes: fjern" on public.comment_likes for delete to authenticated using (user_id = auth.uid());

-- Gemt er privat
create table public.saves (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);
alter table public.saves enable row level security;
create policy "saves: egne" on public.saves for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Skjult ("Ikke interesseret") er privat
create table public.hidden_posts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  primary key (user_id, post_id)
);
alter table public.hidden_posts enable row level security;
create policy "hidden: egne" on public.hidden_posts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ============================================================
-- Fællesskabsnoter (Offentlig debat)
-- ============================================================
create table public.notes (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  text text not null check (char_length(text) between 10 and 280),
  sources text[] not null check (cardinality(sources) >= 1),
  created_at timestamptz not null default now()
);
alter table public.notes enable row level security;
-- Noter er anonyme i appen: forfatteren vises kun for forfatteren selv (via notes_for_post)
create policy "notes: se" on public.notes for select to authenticated using (public.can_see_post(auth.uid(), post_id));
create policy "notes: skriv" on public.notes for insert to authenticated
  with check (
    author_id = auth.uid()
    and exists (select 1 from posts p where p.id = post_id and p.kind = 'debat' and p.author_id <> auth.uid())
  );
create policy "notes: ret" on public.notes for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "notes: slet" on public.notes for delete to authenticated using (author_id = auth.uid());

create table public.note_ratings (
  note_id uuid not null references public.notes (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  rating text not null check (rating in ('ja', 'lidt', 'nej')),
  reasons text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (note_id, user_id)
);
alter table public.note_ratings enable row level security;
create policy "ratings: egne" on public.note_ratings for select to authenticated using (user_id = auth.uid());
create policy "ratings: giv" on public.note_ratings for insert to authenticated
  with check (user_id = auth.uid() and not exists (select 1 from notes n where n.id = note_id and n.author_id = auth.uid()));
create policy "ratings: skift" on public.note_ratings for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "ratings: fjern" on public.note_ratings for delete to authenticated using (user_id = auth.uid());

-- Testfase: nye noter vises med det samme (som i prototypen).
-- Sæt til false for den rigtige regel: noten vises, når folk med forskellig holdning finder den hjælpsom.
create or replace function public.notes_show_immediately()
returns boolean language sql immutable as $$ select true $$;

-- Status pr. note: 'vist', 'forslag' eller 'ikke'.
-- Rigtig regel (forenklet "bridging"): mindst 2 hjælpsomme vurderinger fra både en, der er enig,
-- og en, der er uenig i opslaget, og mindst 2/3 af vurderingerne er hjælpsomme.
create or replace function public.note_status(n_id uuid)
returns text language sql stable security definer set search_path = public as $$
  with r as (
    select nr.rating, ps.stance
    from note_ratings nr
    join notes n on n.id = nr.note_id
    left join post_stances ps on ps.post_id = n.post_id and ps.user_id = nr.user_id
    where nr.note_id = n_id
  ),
  agg as (
    select
      count(*) as total,
      count(*) filter (where rating in ('ja', 'lidt')) as helpful,
      bool_or(rating in ('ja', 'lidt') and stance = 'enig') as helpful_enig,
      bool_or(rating in ('ja', 'lidt') and stance = 'uenig') as helpful_uenig
    from r
  )
  select case
    when total >= 5 and helpful * 3 < total then 'ikke'
    when notes_show_immediately() then 'vist'
    when helpful >= 2 and helpful * 3 >= total * 2 and coalesce(helpful_enig, false) and coalesce(helpful_uenig, false) then 'vist'
    else 'forslag'
  end
  from agg;
$$;

-- Alle noter på et opslag med status, antal vurderinger og din egen vurdering.
-- security definer for at kunne tælle vurderinger uden at vise, hvem der vurderede.
create or replace function public.notes_for_post(p_id uuid)
returns table (
  id uuid, text text, sources text[], created_at timestamptz, status text,
  ratings bigint, mine boolean, my_rating text, my_reasons text[]
)
language sql stable security definer set search_path = public as $$
  select
    n.id, n.text, n.sources, n.created_at, note_status(n.id),
    (select count(*) from note_ratings c where c.note_id = n.id),
    n.author_id = auth.uid(),
    nr.rating, coalesce(nr.reasons, '{}')
  from notes n
  left join note_ratings nr on nr.note_id = n.id and nr.user_id = auth.uid()
  where n.post_id = p_id and can_see_post(auth.uid(), p_id)
  order by n.created_at desc;
$$;

-- ============================================================
-- Rapporter
-- ============================================================
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid references public.posts (id) on delete set null,
  profile_id uuid references public.profiles (id) on delete set null,
  reason text not null check (reason in ('kategori', 'had', 'ulovligt', 'svindel', 'misinformation', 'boern', 'andet')),
  wrong_tags text[] not null default '{}',
  details text not null default '' check (char_length(details) <= 1000),
  status text not null default 'ny' check (status in ('ny', 'behandlet')),
  created_at timestamptz not null default now(),
  check (post_id is not null or profile_id is not null)
);
alter table public.reports enable row level security;
-- Man kan kun indsende. Moderatorer læser via service role (Supabase-dashboardet).
create policy "reports: indsend" on public.reports for insert to authenticated with check (reporter_id = auth.uid());

-- ============================================================
-- Beskeder
-- ============================================================
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  is_group boolean not null default false,
  name text,
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);

create table public.conversation_members (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Anmodning: modtageren følger ikke afsenderen. Skal accepteres, før man svarer.
  is_request boolean not null default false,
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create or replace function public.is_member(c_id uuid, u_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from conversation_members where conversation_id = c_id and user_id = u_id);
$$;

alter table public.conversations enable row level security;
create policy "conv: se" on public.conversations for select to authenticated using (public.is_member(id, auth.uid()));
-- Oprettes via start_conversation()

alter table public.conversation_members enable row level security;
create policy "members: se" on public.conversation_members for select to authenticated
  using (public.is_member(conversation_id, auth.uid()));
create policy "members: ret egen" on public.conversation_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "members: forlad" on public.conversation_members for delete to authenticated using (user_id = auth.uid());

-- OBS: beskeder er endnu IKKE end-to-end-krypterede (se plan). De er beskyttet af RLS og kryptering på serveren.
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index messages_conv on public.messages (conversation_id, created_at desc);
alter table public.messages enable row level security;
create policy "messages: se" on public.messages for select to authenticated using (public.is_member(conversation_id, auth.uid()));
create policy "messages: send" on public.messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_member(conversation_id, auth.uid())
    -- Ingen beskeder til eller fra blokerede
    and not exists (
      select 1 from conversation_members m
      where m.conversation_id = messages.conversation_id and m.user_id <> auth.uid() and public.is_blocked(auth.uid(), m.user_id)
    )
  );

create or replace function public.touch_conversation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update conversations set last_message_at = new.created_at where id = new.conversation_id;
  -- Svarer man, er anmodningen accepteret
  update conversation_members set is_request = false where conversation_id = new.conversation_id and user_id = new.sender_id;
  return new;
end $$;
create trigger messages_touch after insert on public.messages for each row execute function public.touch_conversation();

-- Start (eller find) en direkte samtale, eller opret en gruppe ("cirkel")
create or replace function public.start_conversation(member_ids uuid[], group_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  others uuid[] := array(select distinct unnest(member_ids) except select me);
  c_id uuid;
  o uuid;
begin
  if me is null then raise exception 'Ikke logget ind'; end if;
  if cardinality(others) = 0 then raise exception 'Vælg mindst én'; end if;
  foreach o in array others loop
    if is_blocked(me, o) then raise exception 'Blokeret'; end if;
  end loop;
  -- Direkte samtale: genbrug den, der findes
  if cardinality(others) = 1 and group_name is null then
    select c.id into c_id from conversations c
    where not c.is_group
      and exists (select 1 from conversation_members where conversation_id = c.id and user_id = me)
      and exists (select 1 from conversation_members where conversation_id = c.id and user_id = others[1])
    limit 1;
    if c_id is not null then return c_id; end if;
  end if;
  insert into conversations (is_group, name, created_by)
    values (cardinality(others) > 1 or group_name is not null, group_name, me)
    returning id into c_id;
  insert into conversation_members (conversation_id, user_id) values (c_id, me);
  -- Er man ikke fulgt af modtageren, lander beskeden som anmodning
  insert into conversation_members (conversation_id, user_id, is_request)
    select c_id, x, not follows_accepted(x, me) from unnest(others) x;
  return c_id;
end $$;

-- Realtime for beskeder og notifikationer
alter publication supabase_realtime add table public.messages;

-- ============================================================
-- Notifikationer og push
-- ============================================================
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete cascade,
  type text not null check (type in ('follow', 'follow_request', 'like', 'comment', 'note', 'message')),
  post_id uuid references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
create policy "notif: egne" on public.notifications for select to authenticated using (user_id = auth.uid());
create policy "notif: læst" on public.notifications for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
alter publication supabase_realtime add table public.notifications;

create table public.push_tokens (
  user_id uuid not null references public.profiles (id) on delete cascade,
  token text not null,
  platform text,
  updated_at timestamptz not null default now(),
  primary key (user_id, token)
);
alter table public.push_tokens enable row level security;
create policy "push: egne" on public.push_tokens for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public.notify(recipient uuid, actor uuid, kind text, p_id uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, actor_id, type, post_id)
  select recipient, actor, kind, p_id
  where recipient <> actor and not is_blocked(recipient, actor);
$$;

create or replace function public.on_follow() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform notify(new.followee_id, new.follower_id, case when new.status = 'pending' then 'follow_request' else 'follow' end);
  return new;
end $$;
create trigger follows_notify after insert on public.follows for each row execute function public.on_follow();

create or replace function public.on_like() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform notify((select author_id from posts where id = new.post_id), new.user_id, 'like', new.post_id);
  return new;
end $$;
create trigger likes_notify after insert on public.post_likes for each row execute function public.on_like();

create or replace function public.on_comment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform notify((select author_id from posts where id = new.post_id), new.author_id, 'comment', new.post_id);
  return new;
end $$;
create trigger comments_notify after insert on public.comments for each row execute function public.on_comment();

create or replace function public.on_note() returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Noter er anonyme: forfatteren af opslaget får besked uden afsender
  insert into notifications (user_id, type, post_id)
  select author_id, 'note', new.post_id from posts where id = new.post_id;
  return new;
end $$;
create trigger notes_notify after insert on public.notes for each row execute function public.on_note();

-- ============================================================
-- Feeds (én forespørgsel giver opslag + forfatter + tal + dine valg)
-- ============================================================
create or replace view public.post_cards with (security_invoker = true) as
select
  p.id, p.kind, p.text, p.image_paths, p.tags, p.allow_share, p.created_at,
  p.author_id, a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  a.public_kind as author_public_kind,
  (select count(*) from post_likes l where l.post_id = p.id) as likes,
  (select count(*) from comments c where c.post_id = p.id) as comments,
  exists (select 1 from post_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked,
  exists (select 1 from saves s where s.post_id = p.id and s.user_id = auth.uid()) as saved,
  (select stance from post_stances s where s.post_id = p.id and s.user_id = auth.uid()) as my_stance
from posts p
join profiles a on a.id = p.author_id;

-- Enig/uenig-tal (uden at afsløre hvem)
create or replace function public.stance_counts(p_id uuid)
returns table (agree bigint, disagree bigint)
language sql stable security definer set search_path = public as $$
  select
    count(*) filter (where stance = 'enig'),
    count(*) filter (where stance = 'uenig')
  from post_stances
  where post_id = p_id and can_see_post(auth.uid(), p_id);
$$;

-- Hjem: dine egne og dem, du følger
create or replace function public.feed_home(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'feed'
    and pc.created_at < before
    and (pc.author_id = auth.uid() or follows_accepted(auth.uid(), pc.author_id))
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Offentlig debat: opslag om dine aktive interesser, uden dem du har skjult
create or replace function public.feed_debate(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'debat'
    and pc.created_at < before
    and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id)
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (
      pc.author_id = auth.uid()
      or not exists (select 1 from interests i where i.user_id = auth.uid() and i.active)
      or pc.tags && array(select topic from interests i where i.user_id = auth.uid() and i.active)
    )
  order by pc.created_at desc
  limit max_rows;
$$;

-- ============================================================
-- Billeder (privat bucket: kun loggede ind kan hente, og kun ejeren kan uploade i sin mappe)
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

create policy "media: hent" on storage.objects for select to authenticated using (bucket_id = 'media');
create policy "media: upload i egen mappe" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "media: slet egne" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================================
-- Slet konto (fjerner brugeren og alt indhold via cascade)
-- ============================================================
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from anon;

-- ===== 20261126010000_feed.sql =====
-- Kommentarer med forfatter, antal hjerter, antal svar og om du selv har givet hjerte.
-- security_invoker: reglerne på comments/profiles gælder stadig (blokerede vises ikke).
create or replace view public.comment_cards with (security_invoker = true) as
select
  c.id, c.post_id, c.author_id, c.parent_id, c.text, c.created_at,
  a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  (select count(*) from comment_likes l where l.comment_id = c.id) as likes,
  exists (select 1 from comment_likes l where l.comment_id = c.id and l.user_id = auth.uid()) as liked,
  (select count(*) from comments r where r.parent_id = c.id) as replies
from comments c
join profiles a on a.id = c.author_id;

revoke all on public.comment_cards from anon;
grant select on public.comment_cards to authenticated;

-- ===== 20261126030000_messages.sql =====
-- Beskeder: én forespørgsel til samtalelisten.
-- security invoker: RLS gælder, så man kun ser egne samtaler.
create or replace function public.my_conversations()
returns table (
  id uuid,
  is_group boolean,
  name text,
  last_message_at timestamptz,
  last_body text,
  last_sender_id uuid,
  last_read_at timestamptz,
  is_request boolean,
  has_messages boolean,
  members jsonb
)
language sql stable security invoker set search_path = public as $$
  select
    c.id, c.is_group, c.name, c.last_message_at,
    lm.body, lm.sender_id,
    me.last_read_at, me.is_request,
    lm.id is not null,
    coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'name', p.name, 'avatar_path', p.avatar_path) order by p.name)
      from conversation_members m join profiles p on p.id = m.user_id
      where m.conversation_id = c.id and m.user_id <> auth.uid()
    ), '[]'::jsonb)
  from conversations c
  join conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
  left join lateral (
    select ms.id, ms.body, ms.sender_id from messages ms
    where ms.conversation_id = c.id order by ms.created_at desc limit 1
  ) lm on true
  order by c.last_message_at desc;
$$;

-- Beskeder giver ikke en notifikation i listen (de har deres egen ulæst-prik).
-- Push for beskeder sendes af Edge Function "push" via en webhook på messages-tabellen.
drop trigger if exists messages_notify on public.messages;
drop function if exists public.on_message();

-- ===== 20261126040000_profile.sql =====
-- Profilsider: ét kald giver hovedet (tal, følgestatus, blokering).

-- Profil efter brugernavn. Har de blokeret dig, findes de ikke. Har du blokeret dem, får du kun navnet.
create or replace function public.profile_view(uname text)
returns table (
  id uuid, username text, name text, bio text, avatar_path text, is_private boolean, public_kind text,
  i_blocked boolean, follows_me boolean, my_follow text, can_see boolean,
  posts bigint, debate_posts bigint, followers bigint, following bigint
)
language sql stable security definer set search_path = public as $$
  select
    p.id, p.username::text, p.name, p.bio, p.avatar_path, p.is_private, p.public_kind,
    exists (select 1 from blocks b where b.blocker_id = auth.uid() and b.blocked_id = p.id),
    follows_accepted(p.id, auth.uid()),
    (select f.status from follows f where f.follower_id = auth.uid() and f.followee_id = p.id),
    can_see_content(auth.uid(), p.id),
    (select count(*) from posts x where x.author_id = p.id and x.kind = 'feed'),
    (select count(*) from posts x where x.author_id = p.id and x.kind = 'debat'),
    (select count(*) from follows f where f.followee_id = p.id and f.status = 'accepted'),
    (select count(*) from follows f where f.follower_id = p.id and f.status = 'accepted')
  from profiles p
  where p.username = uname::citext
    and not exists (select 1 from blocks b where b.blocker_id = p.id and b.blocked_id = auth.uid());
$$;

-- Dem, du har blokeret (profiles-reglen skjuler dem ellers)
create or replace function public.my_blocked()
returns table (id uuid, username text, name text, avatar_path text)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, p.name, p.avatar_path
  from blocks b join profiles p on p.id = b.blocked_id
  where b.blocker_id = auth.uid()
  order by b.created_at desc;
$$;

-- ===== 20261126050000_grants.sql =====
-- Adgang for loggede ind brugere til tabeller og funktioner.
-- Hvad de faktisk må se og ændre, styres af reglerne (RLS) på hver tabel.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on all functions in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ===== 20261127000000_signup.sql =====
-- Rigtig tilmelding: navn, brugernavn og fødselsdato vælges ved oprettelsen.
-- Profilen oprettes af databasen i samme øjeblik som kontoen (trigger på auth.users),
-- så der aldrig findes en konto uden profil.

-- Fødselsdato er privat: kun brugeren selv kan læse den
create table if not exists public.profile_private (
  id uuid primary key references public.profiles (id) on delete cascade,
  birthdate date not null
);
alter table public.profile_private enable row level security;
drop policy if exists "private: egen" on public.profile_private;
create policy "private: egen" on public.profile_private for select to authenticated using (id = auth.uid());
revoke all on public.profile_private from anon;
grant select on public.profile_private to authenticated;

-- Mindstealder (Danmark: digitalt samtykke fra 13 år)
create or replace function public.min_age() returns int language sql immutable as $$ select 13 $$;

-- Er brugernavnet ledigt? Må kaldes før login (afslører kun ja/nej).
create or replace function public.username_available(u text)
returns boolean language sql stable security definer set search_path = public as $$
  select lower(u) ~ '^[a-z0-9._æøå]{2,30}$' and not exists (select 1 from profiles where username = lower(u));
$$;
grant execute on function public.username_available(text) to anon, authenticated;

-- Når en konto oprettes med navn, brugernavn og fødselsdato, laves profilen med det samme.
-- Fejler noget (fx brugernavn taget eller for ung), fejler tilmeldingen også.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  bd date;
begin
  if m ? 'username' then
    bd := (m->>'birthdate')::date;
    if bd is null or bd > (current_date - make_interval(years => min_age())) or bd < date '1900-01-01' then
      raise exception 'ugyldig fødselsdato' using errcode = '22023';
    end if;
    insert into profiles (id, username, name) values (new.id, lower(m->>'username'), trim(m->>'name'));
    insert into profile_private (id, birthdate) values (new.id, bd);
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ===== 20261127100000_shared.sql =====
-- Fælles fundament for trin 2: sider, grupper, begivenheder og flere slags opslag.
-- Hver del (moments, flicks, torvet, begivenheder/grupper/sider, indstillinger) bygger videre i egne migrationer.

-- ============================================================
-- Sider (fx foreninger, virksomheder, kommunen). Følges i Hjem → Interesser.
-- ============================================================
create table if not exists public.pages (
  id uuid primary key default gen_random_uuid(),
  handle citext not null unique check (handle ~ '^[a-z0-9._æøå]{2,30}$'),
  name text not null check (char_length(name) between 1 and 80),
  bio text not null default '' check (char_length(bio) <= 300),
  category text not null default '' check (char_length(category) <= 40),
  avatar_path text,
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.page_admins (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (page_id, user_id)
);
create table if not exists public.page_follows (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (page_id, user_id)
);

create or replace function public.is_page_admin(p uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from page_admins where page_id = p and user_id = u);
$$;

alter table public.pages enable row level security;
drop policy if exists "pages: se" on public.pages;
create policy "pages: se" on public.pages for select to authenticated using (true);
drop policy if exists "pages: opret" on public.pages;
create policy "pages: opret" on public.pages for insert to authenticated with check (created_by = auth.uid());
drop policy if exists "pages: ret" on public.pages;
create policy "pages: ret" on public.pages for update to authenticated using (public.is_page_admin(id, auth.uid()));
drop policy if exists "pages: slet" on public.pages;
create policy "pages: slet" on public.pages for delete to authenticated using (public.is_page_admin(id, auth.uid()));

-- Den, der opretter en side, bliver administrator
create or replace function public.page_creator_admin() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into page_admins (page_id, user_id) values (new.id, new.created_by) on conflict do nothing;
  return new;
end $$;
drop trigger if exists pages_creator_admin on public.pages;
create trigger pages_creator_admin after insert on public.pages for each row execute function public.page_creator_admin();

alter table public.page_admins enable row level security;
drop policy if exists "page_admins: se" on public.page_admins;
create policy "page_admins: se" on public.page_admins for select to authenticated using (true);
drop policy if exists "page_admins: tilføj" on public.page_admins;
create policy "page_admins: tilføj" on public.page_admins for insert to authenticated with check (public.is_page_admin(page_id, auth.uid()));
drop policy if exists "page_admins: fjern" on public.page_admins;
create policy "page_admins: fjern" on public.page_admins for delete to authenticated using (public.is_page_admin(page_id, auth.uid()));

alter table public.page_follows enable row level security;
drop policy if exists "page_follows: se" on public.page_follows;
create policy "page_follows: se" on public.page_follows for select to authenticated using (true);
drop policy if exists "page_follows: følg" on public.page_follows;
create policy "page_follows: følg" on public.page_follows for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "page_follows: stop" on public.page_follows;
create policy "page_follows: stop" on public.page_follows for delete to authenticated using (user_id = auth.uid());

-- ============================================================
-- Grupper (offentlige eller private)
-- ============================================================
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  avatar_path text,
  privacy text not null default 'offentlig' check (privacy in ('offentlig', 'privat')),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'medlem' check (role in ('admin', 'medlem')),
  status text not null default 'medlem' check (status in ('medlem', 'anmodet', 'inviteret')),
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create or replace function public.is_group_member(g uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = g and user_id = u and status = 'medlem');
$$;
create or replace function public.is_group_admin(g uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = g and user_id = u and status = 'medlem' and role = 'admin');
$$;

alter table public.groups enable row level security;
-- Navn og beskrivelse kan alle se (også private grupper, så man kan anmode om at blive medlem)
drop policy if exists "groups: se" on public.groups;
create policy "groups: se" on public.groups for select to authenticated using (true);
drop policy if exists "groups: opret" on public.groups;
create policy "groups: opret" on public.groups for insert to authenticated with check (created_by = auth.uid());
drop policy if exists "groups: ret" on public.groups;
create policy "groups: ret" on public.groups for update to authenticated using (public.is_group_admin(id, auth.uid()));
drop policy if exists "groups: slet" on public.groups;
create policy "groups: slet" on public.groups for delete to authenticated using (public.is_group_admin(id, auth.uid()));

create or replace function public.group_creator_admin() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into group_members (group_id, user_id, role, status) values (new.id, new.created_by, 'admin', 'medlem') on conflict do nothing;
  return new;
end $$;
drop trigger if exists groups_creator_admin on public.groups;
create trigger groups_creator_admin after insert on public.groups for each row execute function public.group_creator_admin();

alter table public.group_members enable row level security;
drop policy if exists "group_members: se" on public.group_members;
create policy "group_members: se" on public.group_members for select to authenticated
  using (
    user_id = auth.uid()
    or public.is_group_member(group_id, auth.uid())
    or (status = 'medlem' and (select privacy from groups where id = group_id) = 'offentlig')
  );
-- Bliv medlem (offentlig) eller anmod (privat). Admins kan invitere.
drop policy if exists "group_members: tilmeld" on public.group_members;
create policy "group_members: tilmeld" on public.group_members for insert to authenticated
  with check (
    (user_id = auth.uid() and role = 'medlem' and (
      (status = 'medlem' and (select privacy from groups where id = group_id) = 'offentlig')
      or status = 'anmodet'
    ))
    or (public.is_group_admin(group_id, auth.uid()) and status = 'inviteret')
  );
-- Admins godkender anmodninger og gør andre til admin. Inviterede kan selv takke ja.
drop policy if exists "group_members: ret" on public.group_members;
create policy "group_members: ret" on public.group_members for update to authenticated
  using (public.is_group_admin(group_id, auth.uid()) or (user_id = auth.uid() and status = 'inviteret'));
drop policy if exists "group_members: forlad" on public.group_members;
create policy "group_members: forlad" on public.group_members for delete to authenticated
  using (user_id = auth.uid() or public.is_group_admin(group_id, auth.uid()));

-- ============================================================
-- Begivenheder
-- ============================================================
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  starts_at timestamptz not null,
  ends_at timestamptz,
  location text not null default '' check (char_length(location) <= 200),
  cover_path text,
  privacy text not null default 'offentlig' check (privacy in ('offentlig', 'inviterede')),
  group_id uuid references public.groups (id) on delete cascade,
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.event_rsvps (
  event_id uuid not null references public.events (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  status text not null check (status in ('interesseret', 'deltager', 'maaske', 'deltager_ikke')),
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
create table if not exists public.event_invites (
  event_id uuid not null references public.events (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  invited_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

create or replace function public.can_see_event(e uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from events ev where ev.id = e and (
      ev.created_by = u
      or (ev.privacy = 'offentlig' and (ev.group_id is null or (select privacy from groups where id = ev.group_id) = 'offentlig' or is_group_member(ev.group_id, u)))
      or exists (select 1 from event_invites i where i.event_id = e and i.user_id = u)
      or (ev.group_id is not null and is_group_member(ev.group_id, u))
    )
  );
$$;

create or replace function public.is_event_owner(e uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from events where id = e and created_by = u);
$$;

alter table public.events enable row level security;
drop policy if exists "events: se" on public.events;
create policy "events: se" on public.events for select to authenticated using (created_by = auth.uid() or public.can_see_event(id, auth.uid()));
drop policy if exists "events: opret" on public.events;
create policy "events: opret" on public.events for insert to authenticated
  with check (created_by = auth.uid() and (group_id is null or public.is_group_member(group_id, auth.uid())));
drop policy if exists "events: ret" on public.events;
create policy "events: ret" on public.events for update to authenticated using (created_by = auth.uid());
drop policy if exists "events: slet" on public.events;
create policy "events: slet" on public.events for delete to authenticated using (created_by = auth.uid());

alter table public.event_rsvps enable row level security;
drop policy if exists "rsvps: se" on public.event_rsvps;
create policy "rsvps: se" on public.event_rsvps for select to authenticated using (public.can_see_event(event_id, auth.uid()));
drop policy if exists "rsvps: svar" on public.event_rsvps;
create policy "rsvps: svar" on public.event_rsvps for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_see_event(event_id, auth.uid()));

alter table public.event_invites enable row level security;
drop policy if exists "invites: se" on public.event_invites;
create policy "invites: se" on public.event_invites for select to authenticated
  using (user_id = auth.uid() or invited_by = auth.uid() or public.is_event_owner(event_id, auth.uid()));
drop policy if exists "invites: inviter" on public.event_invites;
create policy "invites: inviter" on public.event_invites for insert to authenticated
  with check (invited_by = auth.uid() and public.can_see_event(event_id, auth.uid()));
drop policy if exists "invites: fjern" on public.event_invites;
create policy "invites: fjern" on public.event_invites for delete to authenticated using (user_id = auth.uid() or invited_by = auth.uid());

-- ============================================================
-- Opslag: i en gruppe, en begivenhed, som en side, og flicks (video)
-- ============================================================
alter table public.posts add column if not exists group_id uuid references public.groups (id) on delete cascade;
alter table public.posts add column if not exists event_id uuid references public.events (id) on delete cascade;
alter table public.posts add column if not exists page_id uuid references public.pages (id) on delete cascade;
alter table public.posts add column if not exists media_type text not null default 'image' check (media_type in ('image', 'video'));
alter table public.posts drop constraint if exists posts_kind_check;
alter table public.posts add constraint posts_kind_check check (kind in ('feed', 'debat', 'flick'));
create index if not exists posts_group on public.posts (group_id, created_at desc) where group_id is not null;
create index if not exists posts_event on public.posts (event_id, created_at desc) where event_id is not null;
create index if not exists posts_page on public.posts (page_id, created_at desc) where page_id is not null;

-- Synlighed: gruppe → medlemmer (eller alle ved offentlig gruppe), begivenhed → dem der kan se den, side → alle
create or replace function public.can_see_post(viewer uuid, post_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from posts p
    where p.id = post_id
      and not is_blocked(viewer, p.author_id)
      and (
        p.author_id = viewer
        or (p.group_id is not null and (is_group_member(p.group_id, viewer) or (select privacy from groups where id = p.group_id) = 'offentlig'))
        or (p.group_id is null and p.event_id is not null and can_see_event(p.event_id, viewer))
        or (p.group_id is null and p.event_id is null and p.page_id is not null)
        or (p.group_id is null and p.event_id is null and p.page_id is null and p.kind = 'debat')
        or (p.group_id is null and p.event_id is null and p.page_id is null and p.kind in ('feed', 'flick') and can_see_content(viewer, p.author_id))
      )
  );
$$;

drop policy if exists "posts: se" on public.posts;
create policy "posts: se" on public.posts for select to authenticated
  using (
    author_id = auth.uid()
    or (
      not public.is_blocked(auth.uid(), author_id)
      and (
        (group_id is not null and (public.is_group_member(group_id, auth.uid()) or (select privacy from public.groups g where g.id = group_id) = 'offentlig'))
        or (group_id is null and event_id is not null and public.can_see_event(event_id, auth.uid()))
        or (group_id is null and event_id is null and page_id is not null)
        or (group_id is null and event_id is null and page_id is null and kind = 'debat')
        or (group_id is null and event_id is null and page_id is null and kind in ('feed', 'flick') and public.can_see_content(auth.uid(), author_id))
      )
    )
  );
-- Kun medlemmer kan skrive i en gruppe, kun admins som en side, kun dem der kan se en begivenhed
drop policy if exists "posts: opret" on public.posts;
create policy "posts: opret" on public.posts for insert to authenticated
  with check (
    author_id = auth.uid()
    and (group_id is null or public.is_group_member(group_id, auth.uid()))
    and (page_id is null or public.is_page_admin(page_id, auth.uid()))
    and (event_id is null or public.can_see_event(event_id, auth.uid()))
  );

-- post_cards med gruppe, begivenhed, side og medietype (opdaterer viewet fra trin 1)
drop view if exists public.post_cards cascade;
create view public.post_cards with (security_invoker = true) as
select
  p.id, p.kind, p.text, p.image_paths, p.tags, p.allow_share, p.created_at, p.media_type,
  p.author_id, a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  a.public_kind as author_public_kind,
  p.group_id, g.name as group_name, g.avatar_path as group_avatar_path,
  p.event_id, e.title as event_title,
  p.page_id, pg.handle as page_handle, pg.name as page_name, pg.avatar_path as page_avatar_path,
  (select count(*) from post_likes l where l.post_id = p.id) as likes,
  (select count(*) from comments c where c.post_id = p.id) as comments,
  exists (select 1 from post_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked,
  exists (select 1 from saves s where s.post_id = p.id and s.user_id = auth.uid()) as saved,
  (select stance from post_stances s where s.post_id = p.id and s.user_id = auth.uid()) as my_stance
from posts p
join profiles a on a.id = p.author_id
left join groups g on g.id = p.group_id
left join events e on e.id = p.event_id
left join pages pg on pg.id = p.page_id;
grant select on public.post_cards to authenticated;

-- Hjem → Brugere: dine egne, dem du følger og dine grupper (ikke sider)
create or replace function public.feed_home(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'feed'
    and pc.page_id is null
    and pc.event_id is null
    and pc.created_at < before
    and (
      (pc.group_id is null and (pc.author_id = auth.uid() or follows_accepted(auth.uid(), pc.author_id)))
      or (pc.group_id is not null and is_group_member(pc.group_id, auth.uid()))
    )
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Hjem → Interesser: opslag fra sider, du følger
create or replace function public.feed_interests(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'feed'
    and pc.page_id in (select page_id from page_follows where user_id = auth.uid())
    and pc.created_at < before
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- feed_debate genskabes (viewet blev genskabt)
create or replace function public.feed_debate(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'debat'
    and pc.created_at < before
    and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id)
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (
      pc.author_id = auth.uid()
      or not exists (select 1 from interests i where i.user_id = auth.uid() and i.active)
      or pc.tags && array(select topic from interests i where i.user_id = auth.uid() and i.active)
    )
  order by pc.created_at desc
  limit max_rows;
$$;

-- Videoer i media-mappen (flicks og moments), op til 50 MB
update storage.buckets
  set file_size_limit = 52428800,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'video/mp4', 'video/quicktime', 'video/webm']
  where id = 'media';

grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on all functions in schema public to authenticated;

-- ===== 20261127110000_moments.sql =====
-- Moments (forsvinder efter 24 timer), set/likes og highlights (moments gemt på profilen).

create table if not exists public.moments (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  -- Moment fra en side (vises under Hjem → Interesser)
  page_id uuid references public.pages (id) on delete cascade,
  media_path text,
  media_type text not null default 'image' check (media_type in ('image', 'video')),
  -- "Del opslag som moment"
  post_id uuid references public.posts (id) on delete cascade,
  text text not null default '' check (char_length(text) <= 300),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  check (media_path is not null or post_id is not null or char_length(text) > 0)
);
create index if not exists moments_author on public.moments (author_id, created_at);
create index if not exists moments_page on public.moments (page_id, created_at) where page_id is not null;

create table if not exists public.moment_views (
  moment_id uuid not null references public.moments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (moment_id, user_id)
);
create table if not exists public.moment_likes (
  moment_id uuid not null references public.moments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (moment_id, user_id)
);

create table if not exists public.highlights (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 40),
  created_at timestamptz not null default now()
);
create table if not exists public.highlight_items (
  highlight_id uuid not null references public.highlights (id) on delete cascade,
  moment_id uuid not null references public.moments (id) on delete cascade,
  position int not null default 0,
  primary key (highlight_id, moment_id)
);

-- Må viewer se dette moment? Aktivt (24 t) eller gemt i en highlight, og ejeren kan ses.
create or replace function public.can_see_moment(m uuid, viewer uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from moments mo
    where mo.id = m
      and (
        mo.author_id = viewer
        or (
          not is_blocked(viewer, mo.author_id)
          and (mo.page_id is not null or can_see_content(viewer, mo.author_id))
          and (mo.post_id is null or can_see_post(viewer, mo.post_id))
          and (mo.expires_at > now() or exists (select 1 from highlight_items hi where hi.moment_id = mo.id))
        )
      )
  );
$$;

alter table public.moments enable row level security;
drop policy if exists "moments: se" on public.moments;
create policy "moments: se" on public.moments for select to authenticated
  using (author_id = auth.uid() or public.can_see_moment(id, auth.uid()));
drop policy if exists "moments: opret" on public.moments;
create policy "moments: opret" on public.moments for insert to authenticated
  with check (
    author_id = auth.uid()
    and (page_id is null or public.is_page_admin(page_id, auth.uid()))
    and (post_id is null or public.can_see_post(auth.uid(), post_id))
  );
drop policy if exists "moments: slet" on public.moments;
create policy "moments: slet" on public.moments for delete to authenticated using (author_id = auth.uid());

alter table public.moment_views enable row level security;
-- Ejeren kan se, hvem der har set; man kan selv markere som set
drop policy if exists "moment_views: se" on public.moment_views;
create policy "moment_views: se" on public.moment_views for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from moments m where m.id = moment_id and m.author_id = auth.uid()));
drop policy if exists "moment_views: set" on public.moment_views;
create policy "moment_views: set" on public.moment_views for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_moment(moment_id, auth.uid()));

alter table public.moment_likes enable row level security;
drop policy if exists "moment_likes: se" on public.moment_likes;
create policy "moment_likes: se" on public.moment_likes for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from moments m where m.id = moment_id and m.author_id = auth.uid()));
drop policy if exists "moment_likes: giv" on public.moment_likes;
create policy "moment_likes: giv" on public.moment_likes for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_moment(moment_id, auth.uid()));
drop policy if exists "moment_likes: fjern" on public.moment_likes;
create policy "moment_likes: fjern" on public.moment_likes for delete to authenticated using (user_id = auth.uid());

alter table public.highlights enable row level security;
drop policy if exists "highlights: se" on public.highlights;
create policy "highlights: se" on public.highlights for select to authenticated
  using (owner_id = auth.uid() or public.can_see_content(auth.uid(), owner_id));
drop policy if exists "highlights: egne" on public.highlights;
create policy "highlights: egne" on public.highlights for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create or replace function public.owns_highlight(h uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from highlights where id = h and owner_id = u);
$$;

alter table public.highlight_items enable row level security;
drop policy if exists "highlight_items: se" on public.highlight_items;
create policy "highlight_items: se" on public.highlight_items for select to authenticated
  using (exists (select 1 from highlights h where h.id = highlight_id and (h.owner_id = auth.uid() or public.can_see_content(auth.uid(), h.owner_id))));
drop policy if exists "highlight_items: egne" on public.highlight_items;
create policy "highlight_items: egne" on public.highlight_items for all to authenticated
  using (public.owns_highlight(highlight_id, auth.uid()))
  with check (
    public.owns_highlight(highlight_id, auth.uid())
    and exists (select 1 from moments m where m.id = moment_id and m.author_id = auth.uid())
  );

-- Ét moment med alt, viseren skal bruge
create or replace view public.moment_cards with (security_invoker = true) as
select
  m.id, m.author_id, m.page_id, m.media_path, m.media_type, m.post_id, m.text, m.created_at, m.expires_at,
  a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  pg.handle as page_handle, pg.name as page_name, pg.avatar_path as page_avatar_path,
  exists (select 1 from moment_views v where v.moment_id = m.id and v.user_id = auth.uid()) as seen,
  exists (select 1 from moment_likes l where l.moment_id = m.id and l.user_id = auth.uid()) as liked,
  case when m.author_id = auth.uid() then (select count(*) from moment_views v where v.moment_id = m.id and v.user_id <> m.author_id) end as views
from moments m
join profiles a on a.id = m.author_id
left join pages pg on pg.id = m.page_id;
grant select on public.moment_cards to authenticated;

-- Hjem → Brugere: rækken med moments (dig først, så usete, så nyeste). Kun personlige moments.
create or replace function public.moment_rings()
returns table (author_id uuid, username text, name text, avatar_path text, count bigint, unseen boolean, latest timestamptz, mine boolean)
language sql stable security invoker set search_path = public as $$
  select
    mc.author_id, mc.author_username::text, mc.author_name, mc.author_avatar_path,
    count(*), bool_or(not mc.seen and mc.author_id <> auth.uid()), max(mc.created_at), mc.author_id = auth.uid()
  from moment_cards mc
  where mc.page_id is null
    and mc.expires_at > now()
    and (mc.author_id = auth.uid() or follows_accepted(auth.uid(), mc.author_id))
  group by mc.author_id, mc.author_username, mc.author_name, mc.author_avatar_path
  order by (mc.author_id = auth.uid()) desc, bool_or(not mc.seen and mc.author_id <> auth.uid()) desc, max(mc.created_at) desc;
$$;

-- Hjem → Interesser: moments fra sider, du følger
create or replace function public.page_moment_rings()
returns table (page_id uuid, handle text, name text, avatar_path text, count bigint, unseen boolean, latest timestamptz)
language sql stable security invoker set search_path = public as $$
  select
    mc.page_id, mc.page_handle::text, mc.page_name, mc.page_avatar_path,
    count(*), bool_or(not mc.seen), max(mc.created_at)
  from moment_cards mc
  where mc.page_id in (select page_id from page_follows where user_id = auth.uid())
    and mc.expires_at > now()
  group by mc.page_id, mc.page_handle, mc.page_name, mc.page_avatar_path
  order by bool_or(not mc.seen) desc, max(mc.created_at) desc;
$$;

-- Delt opslag i en besked (Del → Besked)
alter table public.messages add column if not exists post_id uuid references public.posts (id) on delete set null;

grant select, insert, update, delete on public.moments, public.moment_views, public.moment_likes, public.highlights, public.highlight_items to authenticated;
grant execute on function public.can_see_moment(uuid, uuid), public.owns_highlight(uuid, uuid), public.moment_rings(), public.page_moment_rings() to authenticated;
revoke all on public.moments, public.moment_views, public.moment_likes, public.highlights, public.highlight_items, public.moment_cards from anon;

-- ===== 20261127120000_flicks.sql =====
-- Flicks: korte lodrette videoer og billeder (opslag med kind = 'flick').
-- Interesser: flicks om dine aktive interesser (alle, hvis du ingen har valgt).
-- Følger: flicks fra dem, du følger.

create or replace function public.feed_flicks(mode text default 'interesser', before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'flick'
    and pc.created_at < before
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (
      (mode = 'foelger' and follows_accepted(auth.uid(), pc.author_id))
      or (
        mode = 'interesser'
        and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id)
        and (
          pc.author_id = auth.uid()
          or not exists (select 1 from interests i where i.user_id = auth.uid() and i.active)
          or pc.tags && array(select topic from interests i where i.user_id = auth.uid() and i.active)
        )
      )
    )
  order by pc.created_at desc
  limit max_rows;
$$;

revoke all on function public.feed_flicks(text, timestamptz, int) from anon;
grant execute on function public.feed_flicks(text, timestamptz, int) to authenticated;

-- Flicks skal have en video eller et billede og højst 5 tags
alter table public.posts drop constraint if exists posts_flick_media;
alter table public.posts add constraint posts_flick_media check (kind <> 'flick' or cardinality(image_paths) >= 1);

-- ===== 20261127130000_market.sql =====
-- Torvet: annoncer i nærheden, "Til dig" ud fra sete annoncer, gemte annoncer og besked med annoncen som kontekst.
-- Placering gemmes kun afrundet (ca. 1 km), og kun brugeren selv kan læse sin egen.

-- ============================================================
-- Din placering (kun din egen række)
-- ============================================================
create table if not exists public.user_locations (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  city text not null default '' check (char_length(city) <= 80),
  updated_at timestamptz not null default now()
);
alter table public.user_locations enable row level security;
drop policy if exists "locations: egen" on public.user_locations;
create policy "locations: egen" on public.user_locations for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Afrund til ca. 1 km (2 decimaler), før det gemmes
create or replace function public.round_location() returns trigger language plpgsql as $$
begin
  new.lat := round(new.lat::numeric, 2)::double precision;
  new.lng := round(new.lng::numeric, 2)::double precision;
  return new;
end $$;
drop trigger if exists user_locations_round on public.user_locations;
create trigger user_locations_round before insert or update on public.user_locations for each row execute function public.round_location();

-- ============================================================
-- Annoncer
-- ============================================================
create table if not exists public.listings (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) between 2 and 80),
  description text not null default '' check (char_length(description) <= 2000),
  price integer not null check (price >= 0 and price <= 10000000),
  category text not null default 'Fritid' check (category in ('Møbler', 'Cykler', 'Børn', 'Elektronik', 'Fritid')),
  condition text not null default 'God' check (condition in ('Ny', 'Som ny', 'God', 'Brugt')),
  image_paths text[] not null check (cardinality(image_paths) between 1 and 10),
  city text not null default '' check (char_length(city) <= 80),
  lat double precision not null,
  lng double precision not null,
  shipping boolean not null default false,
  sold boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists listings_created on public.listings (created_at desc) where not sold;
create index if not exists listings_seller on public.listings (seller_id, created_at desc);

drop trigger if exists listings_round on public.listings;
create trigger listings_round before insert or update on public.listings for each row execute function public.round_location();

alter table public.listings enable row level security;
-- Alle loggede ind ser annoncer, der ikke er solgt (undtagen ved blokering). Sælgeren ser altid sine egne.
drop policy if exists "listings: se" on public.listings;
create policy "listings: se" on public.listings for select to authenticated
  using (seller_id = auth.uid() or (not sold and not public.is_blocked(auth.uid(), seller_id)));
drop policy if exists "listings: opret" on public.listings;
create policy "listings: opret" on public.listings for insert to authenticated with check (seller_id = auth.uid());
drop policy if exists "listings: ret" on public.listings;
create policy "listings: ret" on public.listings for update to authenticated using (seller_id = auth.uid()) with check (seller_id = auth.uid());
drop policy if exists "listings: slet" on public.listings;
create policy "listings: slet" on public.listings for delete to authenticated using (seller_id = auth.uid());

-- Sete annoncer (til "Til dig") – private
create table if not exists public.listing_views (
  user_id uuid not null references public.profiles (id) on delete cascade,
  listing_id uuid not null references public.listings (id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (user_id, listing_id)
);
alter table public.listing_views enable row level security;
drop policy if exists "views: egne" on public.listing_views;
create policy "views: egne" on public.listing_views for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Gemte annoncer – private
create table if not exists public.listing_saves (
  user_id uuid not null references public.profiles (id) on delete cascade,
  listing_id uuid not null references public.listings (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, listing_id)
);
alter table public.listing_saves enable row level security;
drop policy if exists "listing_saves: egne" on public.listing_saves;
create policy "listing_saves: egne" on public.listing_saves for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Besked kan pege på en annonce (vises som kort i samtalen)
alter table public.messages add column if not exists listing_id uuid references public.listings (id) on delete set null;

-- Rapportér en annonce
alter table public.reports add column if not exists listing_id uuid references public.listings (id) on delete set null;
alter table public.reports drop constraint if exists reports_check;
alter table public.reports add constraint reports_check check (post_id is not null or profile_id is not null or listing_id is not null);

-- ============================================================
-- Afstand (haversine, km) og annoncer i nærheden
-- ============================================================
create or replace function public.km_between(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 6371 * 2 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;

-- Kort til lister: annonce + sælger + afstand + gemt
drop function if exists public.listings_near(double precision, double precision, double precision, text, timestamptz, int);
create or replace function public.listings_near(
  lat double precision,
  lng double precision,
  km double precision default null,   -- null = hele landet
  category text default null,
  before timestamptz default now(),
  max_rows int default 40
)
returns table (
  id uuid, seller_id uuid, title text, description text, price integer, category text, condition text,
  image_paths text[], city text, shipping boolean, created_at timestamptz, distance_km double precision,
  seller_name text, seller_username text, seller_avatar_path text, saved boolean
)
language sql stable security invoker set search_path = public as $$
  select l.id, l.seller_id, l.title, l.description, l.price, l.category, l.condition,
    l.image_paths, l.city, l.shipping, l.created_at,
    round(km_between(listings_near.lat, listings_near.lng, l.lat, l.lng)::numeric, 1)::double precision,
    p.name, p.username, p.avatar_path,
    exists (select 1 from listing_saves s where s.listing_id = l.id and s.user_id = auth.uid())
  from listings l
  join profiles p on p.id = l.seller_id
  where not l.sold
    and l.seller_id <> auth.uid()
    and l.created_at < before
    and (listings_near.category is null or l.category = listings_near.category)
    and (km is null or km_between(listings_near.lat, listings_near.lng, l.lat, l.lng) <= km)
  order by l.created_at desc
  limit max_rows;
$$;

-- Kategorier, du senest har kigget på (nyeste først) – til "Til dig"
create or replace function public.my_recent_listing_categories()
returns table (category text) language sql stable security invoker set search_path = public as $$
  select l.category from listing_views v join listings l on l.id = v.listing_id
  where v.user_id = auth.uid()
  group by l.category
  order by max(v.viewed_at) desc;
$$;

grant select, insert, update, delete on public.user_locations, public.listings, public.listing_views, public.listing_saves to authenticated;
grant execute on function public.km_between(double precision, double precision, double precision, double precision) to authenticated;
grant execute on function public.listings_near(double precision, double precision, double precision, text, timestamptz, int) to authenticated;
grant execute on function public.my_recent_listing_categories() to authenticated;
revoke all on public.user_locations, public.listings, public.listing_views, public.listing_saves from anon;

-- ===== 20261127140000_community.sql =====
-- Begivenheder, grupper og sider: kort med tal og dine egne valg (til lister i appen).
-- Alle views er security_invoker, så tabellernes regler (RLS) gælder.

-- Begivenheder: arrangør, dit svar, om du er inviteret, og antal deltagere
create or replace view public.event_cards with (security_invoker = true) as
select
  e.id, e.title, e.description, e.starts_at, e.ends_at, e.location, e.cover_path, e.privacy, e.group_id, e.created_at,
  e.created_by, p.name as organizer_name, p.username as organizer_username, p.avatar_path as organizer_avatar_path,
  (select status from event_rsvps r where r.event_id = e.id and r.user_id = auth.uid()) as my_status,
  exists (select 1 from event_invites i where i.event_id = e.id and i.user_id = auth.uid()) as invited_me,
  (select count(*) from event_rsvps r where r.event_id = e.id and r.status = 'deltager') as going
from events e
join profiles p on p.id = e.created_by;
grant select on public.event_cards to authenticated;

-- Antal medlemmer skal kunne ses, også for private grupper (uden at vise hvem)
create or replace function public.group_member_count(g uuid)
returns bigint language sql stable security definer set search_path = public as $$
  select count(*) from group_members where group_id = g and status = 'medlem';
$$;

-- Grupper: antal medlemmer og din status/rolle
create or replace view public.group_cards with (security_invoker = true) as
select
  g.id, g.name, g.description, g.avatar_path, g.privacy, g.created_by, g.created_at,
  public.group_member_count(g.id) as members,
  (select status from group_members m where m.group_id = g.id and m.user_id = auth.uid()) as my_status,
  (select role from group_members m where m.group_id = g.id and m.user_id = auth.uid()) as my_role
from groups g;
grant select on public.group_cards to authenticated;

-- Sider: antal følgere, om du følger, og om du er administrator
create or replace view public.page_cards with (security_invoker = true) as
select
  pg.id, pg.handle, pg.name, pg.bio, pg.category, pg.avatar_path, pg.created_by, pg.created_at,
  (select count(*) from page_follows f where f.page_id = pg.id) as followers,
  exists (select 1 from page_follows f where f.page_id = pg.id and f.user_id = auth.uid()) as i_follow,
  exists (select 1 from page_admins a where a.page_id = pg.id and a.user_id = auth.uid()) as i_admin
from pages pg;
grant select on public.page_cards to authenticated;

-- Notifikationer: anmodning om at blive medlem af en gruppe → gruppens admins
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('follow', 'follow_request', 'like', 'comment', 'note', 'message', 'group_request', 'event_invite'));

create or replace function public.on_group_request() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'anmodet' then
    insert into notifications (user_id, actor_id, type)
    select m.user_id, new.user_id, 'group_request' from group_members m
    where m.group_id = new.group_id and m.role = 'admin' and m.status = 'medlem' and m.user_id <> new.user_id;
  end if;
  return new;
end $$;
drop trigger if exists group_members_notify on public.group_members;
create trigger group_members_notify after insert on public.group_members for each row execute function public.on_group_request();

create or replace function public.on_event_invite() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform notify(new.user_id, new.invited_by, 'event_invite');
  return new;
end $$;
drop trigger if exists event_invites_notify on public.event_invites;
create trigger event_invites_notify after insert on public.event_invites for each row execute function public.on_event_invite();

grant execute on function public.group_member_count(uuid) to authenticated;

-- ===== 20261127150000_settings.sql =====
-- Trin 2 (E): indstillinger, offentlig person, forældrekontrol, Udvid cirkel og Skaber.

-- ============================================================
-- Brugerens indstillinger (sprog og oversættelse, aktiv-status)
-- ============================================================
create table if not exists public.user_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  language text not null default 'da' check (char_length(language) between 2 and 5),
  translate_posts boolean not null default true,
  translate_messages boolean not null default true,
  hide_active boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.user_settings enable row level security;
drop policy if exists "settings: egne" on public.user_settings;
create policy "settings: egne" on public.user_settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ============================================================
-- Offentlig person: ansøgning med 3 bilag. Godkendes af ciircle (service role / dashboard).
-- ============================================================
create table if not exists public.public_figure_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  category text not null check (char_length(category) between 1 and 40),
  links text[] not null check (cardinality(links) = 3),
  attachment_paths text[] not null check (cardinality(attachment_paths) = 3),
  status text not null default 'behandles' check (status in ('behandles', 'godkendt', 'afvist')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists pfa_user on public.public_figure_applications (user_id, created_at desc);
alter table public.public_figure_applications enable row level security;
drop policy if exists "pfa: se egne" on public.public_figure_applications;
create policy "pfa: se egne" on public.public_figure_applications for select to authenticated using (user_id = auth.uid());
-- Man kan kun sende en ny ansøgning med status "behandles" (aldrig godkende sig selv)
drop policy if exists "pfa: send" on public.public_figure_applications;
create policy "pfa: send" on public.public_figure_applications for insert to authenticated
  with check (user_id = auth.uid() and status = 'behandles' and decided_at is null);
-- Man kan trække en ansøgning tilbage, mens den behandles
drop policy if exists "pfa: træk tilbage" on public.public_figure_applications;
create policy "pfa: træk tilbage" on public.public_figure_applications for delete to authenticated
  using (user_id = auth.uid() and status = 'behandles');

-- Godkendt ansøgning → globus ved navnet (public_kind = 'person'). Kun service role kan ændre status.
create or replace function public.on_pfa_decided() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    new.decided_at := now();
    if new.status = 'godkendt' then
      update profiles set public_kind = 'person' where id = new.user_id;
    elsif old.status = 'godkendt' then
      update profiles set public_kind = null where id = new.user_id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists pfa_decided on public.public_figure_applications;
create trigger pfa_decided before update on public.public_figure_applications for each row execute function public.on_pfa_decided();

-- Privat mappe til bilag: kun ejeren kan uploade og se sine egne filer
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dokumenter', 'dokumenter', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'])
on conflict (id) do nothing;
drop policy if exists "dokumenter: egne" on storage.objects;
create policy "dokumenter: egne" on storage.objects for select to authenticated
  using (bucket_id = 'dokumenter' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "dokumenter: upload" on storage.objects;
create policy "dokumenter: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'dokumenter' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "dokumenter: slet" on storage.objects;
create policy "dokumenter: slet" on storage.objects for delete to authenticated
  using (bucket_id = 'dokumenter' and (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================================
-- Forældrekontrol: forælderen laver en kode, barnet skriver den ind på sin egen profil
-- ============================================================
create table if not exists public.guardian_links (
  id uuid primary key default gen_random_uuid(),
  guardian_id uuid not null references public.profiles (id) on delete cascade,
  child_id uuid references public.profiles (id) on delete cascade,
  code text not null unique check (code ~ '^[A-Z0-9]{6}$'),
  status text not null default 'afventer' check (status in ('afventer', 'aktiv')),
  created_at timestamptz not null default now(),
  check (child_id is null or child_id <> guardian_id)
);
create unique index if not exists guardian_links_pair on public.guardian_links (guardian_id, child_id) where child_id is not null;

create or replace function public.is_guardian_of(g uuid, c uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from guardian_links where guardian_id = g and child_id = c and status = 'aktiv');
$$;

alter table public.guardian_links enable row level security;
drop policy if exists "guardian: se" on public.guardian_links;
create policy "guardian: se" on public.guardian_links for select to authenticated using (guardian_id = auth.uid() or child_id = auth.uid());
drop policy if exists "guardian: fjern" on public.guardian_links;
create policy "guardian: fjern" on public.guardian_links for delete to authenticated using (guardian_id = auth.uid());

-- Forælder: lav en kode (gyldig til den bruges eller slettes)
create or replace function public.create_guardian_code()
returns text language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if auth.uid() is null then raise exception 'Ikke logget ind'; end if;
  delete from guardian_links where guardian_id = auth.uid() and status = 'afventer';
  loop
    c := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when length(c) = 6 and not exists (select 1 from guardian_links where code = c);
  end loop;
  insert into guardian_links (guardian_id, code) values (auth.uid(), c);
  return c;
end $$;

-- Barn: skriv koden. Returnerer forælderens navn.
create or replace function public.accept_guardian_code(c text)
returns text language plpgsql security definer set search_path = public as $$
declare l guardian_links;
begin
  select * into l from guardian_links where code = upper(trim(c)) and status = 'afventer';
  if l.id is null then raise exception 'Koden findes ikke' using errcode = 'P0002'; end if;
  if l.guardian_id = auth.uid() then raise exception 'Du kan ikke tilknytte dig selv' using errcode = '22023'; end if;
  update guardian_links set child_id = auth.uid(), status = 'aktiv' where id = l.id;
  insert into child_settings (child_id) values (auth.uid()) on conflict (child_id) do nothing;
  return (select name from profiles where id = l.guardian_id);
end $$;

create table if not exists public.child_settings (
  child_id uuid primary key references public.profiles (id) on delete cascade,
  areas jsonb not null default '{"moments":true,"flicks":true,"debat":false,"sider":true,"grupper":true,"torvet":false,"begivenheder":true}',
  sensitive boolean not null default true,
  blocked_topics text[] not null default '{}',
  approve_followers boolean not null default true,
  screen_time text not null default '60 min.',
  bedtime boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.child_settings enable row level security;
drop policy if exists "child: se" on public.child_settings;
create policy "child: se" on public.child_settings for select to authenticated
  using (child_id = auth.uid() or public.is_guardian_of(auth.uid(), child_id));
-- Kun forælderen ændrer barnets indstillinger
drop policy if exists "child: ret" on public.child_settings;
create policy "child: ret" on public.child_settings for update to authenticated
  using (public.is_guardian_of(auth.uid(), child_id)) with check (public.is_guardian_of(auth.uid(), child_id));

-- Forælder: gør barnets profil privat/offentlig (profiler kan ellers kun ændres af ejeren)
create or replace function public.set_child_private(c uuid, p boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_guardian_of(auth.uid(), c) then raise exception 'Ikke forælder' using errcode = '42501'; end if;
  update profiles set is_private = p where id = c;
end $$;

-- Barnets profil og ventende følgere (for forælderen)
create or replace function public.my_children()
returns table (id uuid, username text, name text, avatar_path text, is_private boolean, birthdate date)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, p.name, p.avatar_path, p.is_private, pp.birthdate
  from guardian_links l join profiles p on p.id = l.child_id left join profile_private pp on pp.id = p.id
  where l.guardian_id = auth.uid() and l.status = 'aktiv';
$$;

create or replace function public.child_follow_requests(c uuid)
returns table (id uuid, username text, name text, avatar_path text)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, p.name, p.avatar_path
  from follows f join profiles p on p.id = f.follower_id
  where f.followee_id = c and f.status = 'pending' and is_guardian_of(auth.uid(), c);
$$;

create or replace function public.answer_child_follow(c uuid, follower uuid, ok boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_guardian_of(auth.uid(), c) then raise exception 'Ikke forælder' using errcode = '42501'; end if;
  if ok then update follows set status = 'accepted' where follower_id = follower and followee_id = c;
  else delete from follows where follower_id = follower and followee_id = c; end if;
end $$;

-- "Godkend nye følgere": følg et barn med den indstilling slået til → anmodning (som privat profil)
create or replace function public.follow_status_on_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.status := case
    when (select is_private from profiles where id = new.followee_id) then 'pending'
    when coalesce((select approve_followers from child_settings where child_id = new.followee_id), false) then 'pending'
    else 'accepted'
  end;
  return new;
end $$;

-- ============================================================
-- Udvid cirkel: forslag (venners venner og folk fra dine grupper)
-- ============================================================
create or replace function public.suggest_people(max_rows int default 20)
returns table (id uuid, username text, name text, avatar_path text, reason text, score int)
language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  mine as (select followee_id from follows, me where follower_id = me.id and status = 'accepted'),
  fof as (
    select f.followee_id as id, count(*)::int as n, min(p.name) as via
    from follows f join mine m on m.followee_id = f.follower_id join profiles p on p.id = f.follower_id
    where f.status = 'accepted'
    group by f.followee_id
  ),
  grp as (
    select gm2.user_id as id, min(g.name) as gname
    from group_members gm1 join group_members gm2 on gm1.group_id = gm2.group_id
    join groups g on g.id = gm1.group_id, me
    where gm1.user_id = me.id and gm1.status = 'medlem' and gm2.status = 'medlem'
    group by gm2.user_id
  ),
  cand as (
    select coalesce(fof.id, grp.id) as id,
      coalesce(fof.n, 0) * 2 + (case when grp.id is not null then 1 else 0 end) as score,
      case
        when fof.n > 1 then fof.n || ' fælles'
        when fof.n = 1 then 'Følges af ' || split_part(fof.via, ' ', 1)
        else 'Medlem af ' || grp.gname
      end as reason
    from fof full join grp on grp.id = fof.id
  )
  select p.id, p.username::text, p.name, p.avatar_path, c.reason, c.score
  from cand c join profiles p on p.id = c.id, me
  where c.id <> me.id
    and not exists (select 1 from follows f where f.follower_id = me.id and f.followee_id = c.id)
    and not is_blocked(me.id, c.id)
  order by c.score desc, p.name
  limit max_rows;
$$;

-- ============================================================
-- Skaber: samlede tal for dine egne opslag (aldrig hvem enkeltpersoner er)
-- ============================================================
create or replace function public.creator_stats()
returns table (posts bigint, likes bigint, comments bigint, saves bigint, followers bigint, new_followers_30d bigint, stances bigint)
language sql stable security definer set search_path = public as $$
  select
    (select count(*) from posts where author_id = auth.uid()),
    (select count(*) from post_likes l join posts p on p.id = l.post_id where p.author_id = auth.uid()),
    (select count(*) from comments c join posts p on p.id = c.post_id where p.author_id = auth.uid() and c.author_id <> auth.uid()),
    (select count(*) from saves s join posts p on p.id = s.post_id where p.author_id = auth.uid()),
    (select count(*) from follows where followee_id = auth.uid() and status = 'accepted'),
    (select count(*) from follows where followee_id = auth.uid() and status = 'accepted' and created_at > now() - interval '30 days'),
    (select count(*) from post_stances s join posts p on p.id = s.post_id where p.author_id = auth.uid());
$$;

-- Dine opslag med flest reaktioner (hjerter + kommentarer + gemt + stemmer)
create or replace function public.creator_top_posts(max_rows int default 5)
returns table (id uuid, text text, kind text, image_paths text[], created_at timestamptz, reactions bigint)
language sql stable security definer set search_path = public as $$
  select p.id, p.text, p.kind, p.image_paths, p.created_at,
    (select count(*) from post_likes where post_id = p.id)
    + (select count(*) from comments where post_id = p.id)
    + (select count(*) from saves where post_id = p.id)
    + (select count(*) from post_stances where post_id = p.id) as reactions
  from posts p where p.author_id = auth.uid()
  order by reactions desc, p.created_at desc
  limit max_rows;
$$;

grant select, insert, update, delete on public.user_settings, public.public_figure_applications, public.guardian_links, public.child_settings to authenticated;
revoke all on public.user_settings, public.public_figure_applications, public.guardian_links, public.child_settings from anon;
grant execute on function public.create_guardian_code(), public.accept_guardian_code(text), public.set_child_private(uuid, boolean),
  public.my_children(), public.child_follow_requests(uuid), public.answer_child_follow(uuid, uuid, boolean),
  public.suggest_people(int), public.creator_stats(), public.creator_top_posts(int), public.is_guardian_of(uuid, uuid) to authenticated;
revoke execute on function public.create_guardian_code(), public.accept_guardian_code(text), public.set_child_private(uuid, boolean),
  public.my_children(), public.child_follow_requests(uuid), public.answer_child_follow(uuid, uuid, boolean),
  public.suggest_people(int), public.creator_stats(), public.creator_top_posts(int) from anon, public;

-- ===== 20261127160000_integration.sql =====
-- Samling af trin 2: notifikationer peger på den rigtige gruppe/begivenhed, og opslag kan deles som opslag.

-- Notifikationer: hvilken gruppe eller begivenhed handler det om?
alter table public.notifications add column if not exists group_id uuid references public.groups (id) on delete cascade;
alter table public.notifications add column if not exists event_id uuid references public.events (id) on delete cascade;

create or replace function public.on_group_request() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'anmodet' then
    insert into notifications (user_id, actor_id, type, group_id)
    select m.user_id, new.user_id, 'group_request', new.group_id from group_members m
    where m.group_id = new.group_id and m.role = 'admin' and m.status = 'medlem' and m.user_id <> new.user_id;
  end if;
  return new;
end $$;

create or replace function public.on_event_invite() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, actor_id, type, event_id)
  select new.user_id, new.invited_by, 'event_invite', new.event_id
  where new.user_id <> new.invited_by and not is_blocked(new.user_id, new.invited_by);
  return new;
end $$;

-- Del som opslag: et nyt opslag, der viser det oprindelige indeni
alter table public.posts add column if not exists shared_post_id uuid references public.posts (id) on delete set null;

-- Man kan kun dele et opslag, man selv kan se, og som tillader deling
create or replace function public.check_shared_post() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.shared_post_id is not null then
    if not can_see_post(new.author_id, new.shared_post_id)
       or not (select allow_share from posts where id = new.shared_post_id) then
      raise exception 'Opslaget kan ikke deles' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists posts_check_shared on public.posts;
create trigger posts_check_shared before insert on public.posts for each row execute function public.check_shared_post();

-- Et opslag, der kun deler et andet opslag, må gerne være uden tekst og billeder
alter table public.posts drop constraint if exists posts_check;
alter table public.posts drop constraint if exists posts_text_or_media;
alter table public.posts add constraint posts_text_or_media
  check (char_length(text) > 0 or cardinality(image_paths) > 0 or shared_post_id is not null);

-- post_cards får det delte opslags id til sidst (nye kolonner skal stå sidst i et view)
create or replace view public.post_cards with (security_invoker = true) as
select
  p.id, p.kind, p.text, p.image_paths, p.tags, p.allow_share, p.created_at, p.media_type,
  p.author_id, a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  a.public_kind as author_public_kind,
  p.group_id, g.name as group_name, g.avatar_path as group_avatar_path,
  p.event_id, e.title as event_title,
  p.page_id, pg.handle as page_handle, pg.name as page_name, pg.avatar_path as page_avatar_path,
  (select count(*) from post_likes l where l.post_id = p.id) as likes,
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

-- ===== 20261128000000_insights_mentions.sql =====
-- Trin 3: analytics på egen profil, tagging (@) af personer og sider, og deling altid tilladt.

-- ============================================================
-- Deling: andres opslag kan altid deles videre (kun synlighed tæller)
-- ============================================================
create or replace function public.check_shared_post() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.shared_post_id is not null and not can_see_post(new.author_id, new.shared_post_id) then
    raise exception 'Opslaget kan ikke deles' using errcode = '42501';
  end if;
  return new;
end $$;

-- ============================================================
-- Visninger og profilbesøg (højst én pr. person pr. dag). Kun til analytics.
-- Ingen kan læse tabellerne direkte; ejeren ser kun samlede tal via my_insights().
-- ============================================================
create table if not exists public.post_views (
  post_id uuid not null references public.posts (id) on delete cascade,
  viewer_id uuid not null references public.profiles (id) on delete cascade,
  day date not null default current_date,
  primary key (post_id, viewer_id, day)
);
create index if not exists post_views_day on public.post_views (day);
alter table public.post_views enable row level security;

create table if not exists public.profile_visits (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  visitor_id uuid not null references public.profiles (id) on delete cascade,
  day date not null default current_date,
  primary key (profile_id, visitor_id, day)
);
create index if not exists profile_visits_day on public.profile_visits (profile_id, day);
alter table public.profile_visits enable row level security;

-- Appen melder, hvilke opslag man har set (egne tæller ikke)
create or replace function public.record_views(ids uuid[])
returns void language sql security definer set search_path = public as $$
  insert into post_views (post_id, viewer_id)
  select p.id, auth.uid() from posts p
  where p.id = any (ids) and p.author_id <> auth.uid() and can_see_post(auth.uid(), p.id)
  on conflict do nothing;
$$;

create or replace function public.record_profile_visit(p uuid)
returns void language sql security definer set search_path = public as $$
  insert into profile_visits (profile_id, visitor_id)
  select p, auth.uid() where p <> auth.uid() and not is_blocked(p, auth.uid())
  on conflict do nothing;
$$;

grant execute on function public.record_views(uuid[]) to authenticated;
grant execute on function public.record_profile_visit(uuid) to authenticated;

-- Samlede tal for de seneste `days` dage og perioden før (til sammenligning)
create or replace function public.my_insights(days int default 30)
returns json language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  d int := greatest(1, least(days, 365));
  since date := current_date - (d - 1);
  prev date := current_date - (2 * d - 1);
  result json;
begin
  if me is null then
    return null;
  end if;

  with mine as (select id from posts where author_id = me),
  v as (select pv.* from post_views pv join mine m on m.id = pv.post_id where pv.day >= prev),
  pv as (select * from profile_visits where profile_id = me and day >= prev),
  lk as (select l.created_at::date as day from post_likes l join mine m on m.id = l.post_id where l.created_at >= prev and l.user_id <> me),
  cm as (select c.created_at::date as day from comments c join mine m on m.id = c.post_id where c.created_at >= prev and c.author_id <> me),
  sv as (select s.created_at::date as day from saves s join mine m on m.id = s.post_id where s.created_at >= prev and s.user_id <> me),
  sh as (select p.created_at::date as day from posts p join mine m on m.id = p.shared_post_id where p.created_at >= prev and p.author_id <> me),
  fo as (select created_at::date as day from follows where followee_id = me and status = 'accepted' and created_at >= prev),
  followers_now as (select follower_id from follows where followee_id = me and status = 'accepted')
  select json_build_object(
    'days', d,
    'reach', (select count(distinct viewer_id) from v where day >= since),
    'reach_prev', (select count(distinct viewer_id) from v where day < since),
    'views', (select count(*) from v where day >= since),
    'views_prev', (select count(*) from v where day < since),
    'visits', (select count(*) from pv where day >= since),
    'visits_prev', (select count(*) from pv where day < since),
    'likes', (select count(*) from lk where day >= since),
    'comments', (select count(*) from cm where day >= since),
    'saves', (select count(*) from sv where day >= since),
    'shares', (select count(*) from sh where day >= since),
    'interactions_prev', (select count(*) from lk where day < since) + (select count(*) from cm where day < since)
                       + (select count(*) from sv where day < since) + (select count(*) from sh where day < since),
    'followers', (select count(*) from followers_now),
    'new_followers', (select count(*) from fo where day >= since),
    'new_followers_prev', (select count(*) from fo where day < since),
    -- Andel af dem, der så dine opslag, som følger dig
    'reach_followers', (select count(distinct v.viewer_id) from v join followers_now f on f.follower_id = v.viewer_id where v.day >= since),
    -- Visninger og nye følgere pr. dag
    'series', (
      select coalesce(json_agg(json_build_object(
        'day', g.day,
        'views', (select count(*) from v where v.day = g.day),
        'followers', (select count(*) from fo where fo.day = g.day)
      ) order by g.day), '[]'::json)
      from (select generate_series(since, current_date, interval '1 day')::date as day) g
    ),
    -- De opslag, der klarede sig bedst i perioden
    'top', (
      select coalesce(json_agg(t order by t.score desc, t.created_at desc), '[]'::json)
      from (
        select p.id, p.kind, p.text, p.image_paths, p.media_type, p.created_at,
               (select count(*) from v where v.post_id = p.id and v.day >= since) as views,
               (select count(*) from post_likes l where l.post_id = p.id) as likes,
               (select count(*) from comments c where c.post_id = p.id) as comments,
               (select count(*) from v where v.post_id = p.id and v.day >= since)
                 + 3 * (select count(*) from post_likes l where l.post_id = p.id and l.created_at >= since)
                 + 5 * (select count(*) from comments c where c.post_id = p.id and c.created_at >= since) as score
        from posts p where p.author_id = me
        order by score desc, p.created_at desc
        limit 5
      ) t
      where t.score > 0
    )
  ) into result;
  return result;
end $$;
grant execute on function public.my_insights(int) to authenticated;

-- ============================================================
-- Tagging: @brugernavn eller @side i opslag og bio giver en notifikation
-- ============================================================
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('follow', 'follow_request', 'like', 'comment', 'note', 'message', 'group_request', 'event_invite', 'mention', 'mention_bio'));

-- Alle @navne i en tekst (små bogstaver, uden @)
create or replace function public.mentions_in(t text)
returns setof text language sql immutable as $$
  select distinct lower(m[1]) from regexp_matches(coalesce(t, ''), '@([A-Za-z0-9._æøåÆØÅ]{2,30})', 'g') as m;
$$;

create or replace function public.on_post_mention() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, actor_id, type, post_id)
  select pr.id, new.author_id, 'mention', new.id
  from profiles pr
  where pr.username in (select mentions_in(new.text))
    and pr.id <> new.author_id
    and not is_blocked(pr.id, new.author_id)
    and can_see_post(pr.id, new.id);
  return new;
end $$;
drop trigger if exists posts_mention on public.posts;
create trigger posts_mention after insert on public.posts for each row execute function public.on_post_mention();

-- Bio: kun nye tags giver besked
create or replace function public.on_bio_mention() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, actor_id, type)
  select pr.id, new.id, 'mention_bio'
  from profiles pr
  where pr.username in (select mentions_in(new.bio) except select mentions_in(case when tg_op = 'UPDATE' then old.bio else '' end))
    and pr.id <> new.id
    and not is_blocked(pr.id, new.id);
  return new;
end $$;
drop trigger if exists profiles_bio_mention on public.profiles;
create trigger profiles_bio_mention after insert or update of bio on public.profiles for each row execute function public.on_bio_mention();

-- ============================================================
-- Alle opslag: antal personer, der har set opslaget (vises med et øje). Kun antallet, aldrig hvem.
-- ============================================================
create or replace function public.post_view_counts(ids uuid[])
returns table (post_id uuid, views bigint) language sql stable security definer set search_path = public as $$
  select p.id, (select count(distinct v.viewer_id) from post_views v where v.post_id = p.id)
  from posts p
  where p.id = any (ids) and can_see_post(auth.uid(), p.id);
$$;
grant execute on function public.post_view_counts(uuid[]) to authenticated;

-- ===== 20261128100000_moment_layout.sql =====
-- Trin 4: "Del som moment" med eget udseende (formatering, placering og tekst henover),
-- og flicks kan ikke længere deles som opslag (kun som moment eller besked).

-- ============================================================
-- Moments: opslagets udseende og tekster gemmes som ét lille JSON-objekt
-- ============================================================
alter table public.moments add column if not exists layout jsonb;
alter table public.moments drop constraint if exists moments_layout_size;
alter table public.moments add constraint moments_layout_size check (layout is null or octet_length(layout::text) <= 8000);

-- Viseren skal kende udseendet (kolonnen tilføjes sidst i viewet)
create or replace view public.moment_cards with (security_invoker = true) as
select
  m.id, m.author_id, m.page_id, m.media_path, m.media_type, m.post_id, m.text, m.created_at, m.expires_at,
  a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  pg.handle as page_handle, pg.name as page_name, pg.avatar_path as page_avatar_path,
  exists (select 1 from moment_views v where v.moment_id = m.id and v.user_id = auth.uid()) as seen,
  exists (select 1 from moment_likes l where l.moment_id = m.id and l.user_id = auth.uid()) as liked,
  case when m.author_id = auth.uid() then (select count(*) from moment_views v where v.moment_id = m.id and v.user_id <> m.author_id) end as views,
  m.layout
from moments m
join profiles a on a.id = m.author_id
left join pages pg on pg.id = m.page_id;
grant select on public.moment_cards to authenticated;
revoke all on public.moment_cards from anon;

-- ============================================================
-- Deling: flicks kan ikke deles som opslag (de havner aldrig i dit gitter)
-- ============================================================
create or replace function public.check_shared_post() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.shared_post_id is not null then
    if not can_see_post(new.author_id, new.shared_post_id) then
      raise exception 'Opslaget kan ikke deles' using errcode = '42501';
    end if;
    if (select kind from posts where id = new.shared_post_id) = 'flick' then
      raise exception 'Flicks kan kun deles som moment eller besked' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- ===== 20261129000000_web_push.sql =====
-- Trin 5: push-notifikationer i browseren (også på iPhone, når appen er lagt på hjemmeskærmen).
-- Alt er gratis: browseren leverer selv beskeden (Apple/Google/Mozilla), og nøglerne laves af
-- Edge Function "push" første gang og gemmes her i databasen, så ingen skal håndtere hemmeligheder.

create extension if not exists pg_net with schema extensions;

-- ============================================================
-- Hvilke enheder (browsere) en bruger vil have push på
-- ============================================================
create table if not exists public.web_push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists web_push_user on public.web_push_subscriptions (user_id);
alter table public.web_push_subscriptions enable row level security;
drop policy if exists "webpush: egne" on public.web_push_subscriptions;
create policy "webpush: egne" on public.web_push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.web_push_subscriptions to authenticated;

-- Hvad man vil have push om (tom = alt slået til)
alter table public.user_settings add column if not exists push_prefs jsonb not null default '{}'::jsonb;

-- ============================================================
-- Opsætning, som kun databasen og Edge Function kan se (ingen adgang fra appen)
-- ============================================================
create table if not exists public.push_config (
  id int primary key default 1 check (id = 1),
  function_url text not null,
  hook_secret text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  vapid_public text,
  vapid_private text
);
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;
insert into public.push_config (function_url)
values ('https://pgxpcrynivyvfivxalxr.supabase.co/functions/v1/push')
on conflict (id) do nothing;

-- Appen må kun kende den offentlige nøgle
create or replace function public.push_public_key()
returns text language sql stable security definer set search_path = public as $$
  select vapid_public from push_config where id = 1;
$$;
grant execute on function public.push_public_key() to authenticated;

-- ============================================================
-- Ny notifikation eller besked: bed Edge Function om at sende push (i baggrunden)
-- ============================================================
create or replace function public.push_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare
  cfg push_config;
begin
  select * into cfg from push_config where id = 1;
  if cfg.function_url is null then
    return new;
  end if;
  perform net.http_post(
    url := cfg.function_url,
    body := jsonb_build_object('type', 'INSERT', 'table', tg_table_name, 'record', to_jsonb(new)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', cfg.hook_secret),
    timeout_milliseconds := 5000
  );
  return new;
exception when others then
  -- Push må aldrig forhindre, at selve notifikationen eller beskeden gemmes
  return new;
end $$;

drop trigger if exists notifications_push on public.notifications;
create trigger notifications_push after insert on public.notifications for each row execute function public.push_notify();
drop trigger if exists messages_push on public.messages;
create trigger messages_push after insert on public.messages for each row execute function public.push_notify();

-- ===== 20261129100000_calls.sql =====
-- Beskeder og opkald: opkald logges i samtalen, man kan slette sine egne beskeder,
-- og man kan se, hvornår den anden sidst har læst (til "Set").

-- ============================================================
-- Opkald som en særlig slags besked ("Opkald · 2:13", "Ubesvaret opkald")
-- ============================================================
alter table public.messages add column if not exists kind text not null default 'text';
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages add constraint messages_kind_check check (kind in ('text', 'call'));
-- { video: bool, status: 'ended' | 'missed' | 'declined' | 'busy', seconds: int }
alter table public.messages add column if not exists call jsonb;
alter table public.messages drop constraint if exists messages_call_check;
alter table public.messages add constraint messages_call_check check (
  (kind = 'text' and call is null)
  or (kind = 'call' and call is not null and octet_length(call::text) <= 300 and call->>'status' in ('ended', 'missed', 'declined', 'busy'))
);

-- Opkald kun i samtaler med præcis én anden (ikke cirkler)
create or replace function public.check_call_message() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'call' then
    if (select is_group from conversations where id = new.conversation_id)
       or (select count(*) from conversation_members where conversation_id = new.conversation_id) <> 2 then
      raise exception 'Opkald kun mellem to personer' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists messages_call_check on public.messages;
create trigger messages_call_check before insert on public.messages for each row execute function public.check_call_message();

-- ============================================================
-- Slet egne beskeder
-- ============================================================
drop policy if exists "messages: slet egen" on public.messages;
create policy "messages: slet egen" on public.messages for delete to authenticated using (sender_id = auth.uid());
grant delete on public.messages to authenticated;

-- Samtalelisten: seneste besked kan være et opkald
drop function if exists public.my_conversations();
create or replace function public.my_conversations()
returns table (
  id uuid,
  is_group boolean,
  name text,
  last_message_at timestamptz,
  last_body text,
  last_sender_id uuid,
  last_read_at timestamptz,
  is_request boolean,
  has_messages boolean,
  members jsonb,
  last_kind text,
  last_call jsonb
)
language sql stable security invoker set search_path = public as $$
  select
    c.id, c.is_group, c.name, c.last_message_at,
    lm.body, lm.sender_id,
    me.last_read_at, me.is_request,
    lm.id is not null,
    coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'name', p.name, 'avatar_path', p.avatar_path) order by p.name)
      from conversation_members m join profiles p on p.id = m.user_id
      where m.conversation_id = c.id and m.user_id <> auth.uid()
    ), '[]'::jsonb),
    lm.kind, lm.call
  from conversations c
  join conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
  left join lateral (
    select ms.id, ms.body, ms.sender_id, ms.kind, ms.call from messages ms
    where ms.conversation_id = c.id order by ms.created_at desc limit 1
  ) lm on true
  order by c.last_message_at desc;
$$;
grant execute on function public.my_conversations() to authenticated;

-- ===== 20261129200000_market_search.sql =====
-- Torvet: søgning der virker. Hele landet, også dine egne annoncer, fuldtekst på dansk,
-- begyndelsen af ord ("pole" finder Polestar), stavefejl ("polstar") og kategorier som synonymer ("bil").

create extension if not exists pg_trgm with schema extensions;

-- ============================================================
-- Nye kategorier: Biler og Tøj
-- ============================================================
alter table public.listings drop constraint if exists listings_category_check;
alter table public.listings add constraint listings_category_check
  check (category in ('Møbler', 'Cykler', 'Børn', 'Elektronik', 'Fritid', 'Biler', 'Tøj'));

-- Eksisterende annoncer, der ligner biler, flyttes til Biler
update public.listings set category = 'Biler'
where category = 'Fritid'
  and lower(title || ' ' || description) ~ '(\m(bil|biler|elbil|stationcar|varebil|hybridbil|personbil|polestar|tesla|volvo|vw|volkswagen|toyota|skoda|škoda|audi|bmw|mercedes|ford|peugeot|kia|hyundai|renault|citroën|citroen|opel|nissan|mazda|fiat|seat|cupra|mg|byd|honda|suzuki|dacia|mini|lexus|jaguar|porsche|subaru|mitsubishi|jeep|land rover|xpeng|nio|lynk)\M)';

-- ============================================================
-- Søgetekst: titel, kategori (med synonymer) og beskrivelse
-- ============================================================
create or replace function public.listing_category_words(c text) returns text language sql immutable as $$
  select case c
    when 'Biler' then 'bil biler auto elbil køretøj'
    when 'Cykler' then 'cykel cykler'
    when 'Tøj' then 'tøj beklædning'
    when 'Elektronik' then 'elektronik'
    when 'Møbler' then 'møbel møbler'
    when 'Børn' then 'børn barn baby'
    when 'Fritid' then 'fritid'
    else '' end;
$$;

alter table public.listings drop column if exists search;
alter table public.listings add column search tsvector generated always as (
  setweight(to_tsvector('danish'::regconfig, coalesce(title, '')), 'A') ||
  setweight(to_tsvector('danish'::regconfig, coalesce(category, '') || ' ' || public.listing_category_words(category)), 'B') ||
  setweight(to_tsvector('danish'::regconfig, coalesce(description, '')), 'C')
) stored;
create index if not exists listings_search on public.listings using gin (search);
create index if not exists listings_title_trgm on public.listings using gin (lower(title) extensions.gin_trgm_ops);

-- ============================================================
-- Søg: hele landet, sorteret efter hvor godt det passer, derefter afstand
-- ============================================================
drop function if exists public.search_listings(text, double precision, double precision, int);
create or replace function public.search_listings(
  q text,
  lat double precision default null,
  lng double precision default null,
  max_rows int default 60
)
returns table (
  id uuid, seller_id uuid, title text, description text, price integer, category text, condition text,
  image_paths text[], city text, shipping boolean, created_at timestamptz, distance_km double precision,
  seller_name text, seller_username text, seller_avatar_path text, saved boolean, score real
)
language sql stable security invoker set search_path = public, extensions as $$
  with input as (
    select lower(trim(coalesce(q, ''))) as raw
  ),
  words as (
    select array_agg(w) as ws
    from input, regexp_split_to_table(input.raw, '[^[:alnum:]æøåäöüé]+') as w
    where w <> ''
  ),
  query as (
    select input.raw,
      -- Hvert ord som begyndelse af et ord: "pole 2" -> pole:* & 2:*
      case when words.ws is null then null
        else to_tsquery('danish', array_to_string(array(select quote_literal(w) || ':*' from unnest(words.ws) w), ' & '))
      end as prefix,
      websearch_to_tsquery('danish', input.raw) as web
    from input, words
  )
  select l.id, l.seller_id, l.title, l.description, l.price, l.category, l.condition,
    l.image_paths, l.city, l.shipping, l.created_at,
    case when search_listings.lat is null or search_listings.lng is null then null
      else round(km_between(search_listings.lat, search_listings.lng, l.lat, l.lng)::numeric, 1)::double precision end,
    p.name, p.username, p.avatar_path,
    exists (select 1 from listing_saves s where s.listing_id = l.id and s.user_id = auth.uid()),
    (
      coalesce(ts_rank(l.search, query.web), 0) * 4
      + coalesce(ts_rank(l.search, query.prefix), 0) * 2
      + case when lower(l.title) like '%' || query.raw || '%' then 1.5 else 0 end
      + case when lower(l.title) like query.raw || '%' then 1 else 0 end
      + word_similarity(query.raw, lower(l.title))
    )::real as score
  from listings l
  join profiles p on p.id = l.seller_id
  cross join query
  where not l.sold
    and length(query.raw) > 0
    and (
      (query.web is not null and l.search @@ query.web)
      or (query.prefix is not null and l.search @@ query.prefix)
      or lower(l.title) like '%' || query.raw || '%'
      or lower(l.description) like '%' || query.raw || '%'
      or (length(query.raw) >= 4 and word_similarity(query.raw, lower(l.title)) > 0.5)
    )
  order by score desc,
    case when search_listings.lat is null then 0 else km_between(search_listings.lat, search_listings.lng, l.lat, l.lng) end asc,
    l.created_at desc
  limit greatest(1, least(max_rows, 100));
$$;
grant execute on function public.search_listings(text, double precision, double precision, int) to authenticated;
grant execute on function public.listing_category_words(text) to authenticated;

-- ===== 20261129300000_pages_acting.sql =====
-- Sider: dine egne sider vises under Interesser (opslag og moments), og sider skriver ikke i Offentlig debat.

-- Hjem → Interesser: opslag fra sider, du følger, og sider, du selv står bag
create or replace function public.feed_interests(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'feed'
    and pc.page_id is not null
    and (
      pc.page_id in (select page_id from page_follows where user_id = auth.uid())
      or is_page_admin(pc.page_id, auth.uid())
    )
    and pc.created_at < before
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
  order by pc.created_at desc
  limit max_rows;
$$;

-- Hjem → Interesser: moments fra sider, du følger, og dine egne sider
create or replace function public.page_moment_rings()
returns table (page_id uuid, handle text, name text, avatar_path text, count bigint, unseen boolean, latest timestamptz)
language sql stable security invoker set search_path = public as $$
  select
    mc.page_id, mc.page_handle::text, mc.page_name, mc.page_avatar_path,
    count(*), bool_or(not mc.seen and mc.author_id <> auth.uid()), max(mc.created_at)
  from moment_cards mc
  where (mc.page_id in (select page_id from page_follows where user_id = auth.uid()) or is_page_admin(mc.page_id, auth.uid()))
    and mc.expires_at > now()
  group by mc.page_id, mc.page_handle, mc.page_name, mc.page_avatar_path
  order by is_page_admin(mc.page_id, auth.uid()) desc, bool_or(not mc.seen and mc.author_id <> auth.uid()) desc, max(mc.created_at) desc;
$$;

-- Sider deltager ikke i Offentlig debat (kun almindelige opslag og flicks)
alter table public.posts drop constraint if exists posts_page_not_debate;
alter table public.posts add constraint posts_page_not_debate check (page_id is null or kind <> 'debat') not valid;

-- ===== 20261129400000_call_push.sql =====
-- Opkald: "X ringer til dig" som push, så man kan tage opkaldet, selv om appen er lukket.
-- Appen kalder ring_push, når den ringer op. Kun mellem to personer i en fælles 1:1-samtale, og ikke ved blokering.

create or replace function public.ring_push(callee uuid, conversation uuid, video boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  cfg push_config;
begin
  if auth.uid() is null or callee = auth.uid() then
    return;
  end if;
  -- Samtalen skal være en 1:1-samtale mellem netop de to
  if not exists (
    select 1 from conversations c
    where c.id = conversation and not c.is_group
      and exists (select 1 from conversation_members m where m.conversation_id = c.id and m.user_id = auth.uid())
      and exists (select 1 from conversation_members m where m.conversation_id = c.id and m.user_id = callee)
  ) or is_blocked(callee, auth.uid()) then
    return;
  end if;
  select * into cfg from push_config where id = 1;
  if cfg.function_url is null then
    return;
  end if;
  perform net.http_post(
    url := cfg.function_url,
    body := jsonb_build_object('type', 'INSERT', 'table', 'ring', 'record',
      jsonb_build_object('caller', auth.uid(), 'callee', callee, 'conversation_id', conversation, 'video', video)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', cfg.hook_secret),
    timeout_milliseconds := 5000
  );
exception when others then
  return;
end $$;
grant execute on function public.ring_push(uuid, uuid, boolean) to authenticated;

-- ===== 20261129500000_page_roles.sql =====
-- Sider: roller som på Facebook (Admin, Redaktør, Moderator), og børn under forældrekontrol kan ikke oprette eller være med til at styre sider.
--   Admin:     alt (indstillinger, roller, slet side, opslag)
--   Redaktør:  skriv, ret og slet sidens opslag, ret sidens oplysninger
--   Moderator: brug appen som siden og se følgere, men ikke skrive opslag eller ændre siden

alter table public.page_admins add column if not exists role text not null default 'admin';
alter table public.page_admins add column if not exists created_at timestamptz not null default now();
alter table public.page_admins drop constraint if exists page_admins_role_check;
alter table public.page_admins add constraint page_admins_role_check check (role in ('admin', 'redaktoer', 'moderator'));

create or replace function public.page_role(p uuid, u uuid)
returns text language sql stable security definer set search_path = public as $$
  select role from page_admins where page_id = p and user_id = u;
$$;

create or replace function public.can_post_as_page(p uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select role in ('admin', 'redaktoer') from page_admins where page_id = p and user_id = u), false);
$$;

-- Er brugeren under forældrekontrol (tilknyttet en forælder)?
create or replace function public.is_under_guardian(u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from guardian_links where child_id = u and status = 'aktiv');
$$;

grant execute on function public.page_role(uuid, uuid), public.can_post_as_page(uuid, uuid), public.is_under_guardian(uuid) to authenticated;

-- ============================================================
-- Rettigheder
-- ============================================================
-- Skrive som siden: kun Admin og Redaktør
drop policy if exists "posts: opret" on public.posts;
create policy "posts: opret" on public.posts for insert to authenticated
  with check (
    author_id = auth.uid()
    and (group_id is null or public.is_group_member(group_id, auth.uid()))
    and (page_id is null or public.can_post_as_page(page_id, auth.uid()))
    and (event_id is null or public.can_see_event(event_id, auth.uid()))
  );
-- Admin og Redaktør kan rette og slette alle sidens opslag (også andres)
drop policy if exists "posts: side ret" on public.posts;
create policy "posts: side ret" on public.posts for update to authenticated
  using (page_id is not null and public.can_post_as_page(page_id, auth.uid()))
  with check (page_id is not null and public.can_post_as_page(page_id, auth.uid()));
drop policy if exists "posts: side slet" on public.posts;
create policy "posts: side slet" on public.posts for delete to authenticated
  using (page_id is not null and public.can_post_as_page(page_id, auth.uid()));

-- Sidens oplysninger: Admin og Redaktør. Slet siden: kun Admin.
drop policy if exists "pages: ret" on public.pages;
create policy "pages: ret" on public.pages for update to authenticated using (public.can_post_as_page(id, auth.uid()));
drop policy if exists "pages: slet" on public.pages;
create policy "pages: slet" on public.pages for delete to authenticated using (public.page_role(id, auth.uid()) = 'admin');

-- Roller: kun Admin kan tilføje, ændre og fjerne. Man kan selv forlade siden.
drop policy if exists "page_admins: tilføj" on public.page_admins;
create policy "page_admins: tilføj" on public.page_admins for insert to authenticated with check (public.page_role(page_id, auth.uid()) = 'admin');
drop policy if exists "page_admins: ret" on public.page_admins;
create policy "page_admins: ret" on public.page_admins for update to authenticated
  using (public.page_role(page_id, auth.uid()) = 'admin') with check (public.page_role(page_id, auth.uid()) = 'admin');
drop policy if exists "page_admins: fjern" on public.page_admins;
create policy "page_admins: fjern" on public.page_admins for delete to authenticated
  using (public.page_role(page_id, auth.uid()) = 'admin' or user_id = auth.uid());
grant update on public.page_admins to authenticated;

-- Siden skal altid have mindst én Admin
create or replace function public.keep_last_page_admin() returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Hele siden slettes: så må rollerne forsvinde
  if not exists (select 1 from pages where id = old.page_id) then
    return coalesce(new, old);
  end if;
  if old.role = 'admin' and (tg_op = 'DELETE' or new.role <> 'admin')
     and not exists (select 1 from page_admins where page_id = old.page_id and role = 'admin' and user_id <> old.user_id) then
    raise exception 'Siden skal have mindst én administrator' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists page_admins_keep_last on public.page_admins;
create trigger page_admins_keep_last before update or delete on public.page_admins for each row execute function public.keep_last_page_admin();

-- ============================================================
-- Forældrekontrol: børn kan ikke oprette sider eller få en rolle på en side
-- ============================================================
create or replace function public.pages_no_children() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if is_under_guardian(new.created_by) then
    raise exception 'Du kan ikke oprette en side, mens du er under forældrekontrol' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists pages_no_children on public.pages;
create trigger pages_no_children before insert on public.pages for each row execute function public.pages_no_children();

create or replace function public.page_admins_no_children() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if is_under_guardian(new.user_id) then
    raise exception 'Personen er under forældrekontrol og kan ikke få en rolle på en side' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists page_admins_no_children on public.page_admins;
create trigger page_admins_no_children before insert on public.page_admins for each row execute function public.page_admins_no_children();

-- ============================================================
-- Notifikation: "X tilføjede dig som redaktør på Siden"
-- ============================================================
alter table public.notifications add column if not exists page_id uuid references public.pages (id) on delete cascade;
alter table public.notifications add column if not exists detail text check (detail is null or char_length(detail) <= 40);
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('follow', 'follow_request', 'like', 'comment', 'note', 'message', 'group_request', 'event_invite', 'mention', 'mention_bio', 'page_role'));

-- Tilføj en person til siden med en rolle (kun Admin). Returnerer personens id.
create or replace function public.add_page_member(page uuid, username text, role text default 'redaktoer')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  target uuid;
begin
  if role not in ('admin', 'redaktoer', 'moderator') then
    raise exception 'Ukendt rolle' using errcode = '22023';
  end if;
  if page_role(page, me) is distinct from 'admin' then
    raise exception 'Kun administratorer kan tilføje personer' using errcode = '42501';
  end if;
  select id into target from profiles p where lower(p.username::text) = lower(ltrim(add_page_member.username, '@'));
  if target is null then
    raise exception 'Personen findes ikke' using errcode = 'P0002';
  end if;
  if target = me then
    raise exception 'Du er allerede med på siden' using errcode = '23505';
  end if;
  if is_blocked(me, target) then
    raise exception 'Personen kan ikke tilføjes' using errcode = '42501';
  end if;
  if is_under_guardian(target) then
    raise exception 'Personen er under forældrekontrol og kan ikke få en rolle på en side' using errcode = '42501';
  end if;
  if exists (select 1 from page_admins where page_id = page and user_id = target) then
    raise exception 'Personen er allerede med på siden' using errcode = '23505';
  end if;
  insert into page_admins (page_id, user_id, role) values (page, target, add_page_member.role);
  insert into notifications (user_id, actor_id, type, page_id, detail) values (target, me, 'page_role', page, add_page_member.role);
  return target;
end $$;
grant execute on function public.add_page_member(uuid, text, text) to authenticated;

-- Sidens personer med navn og rolle (alle kan se, hvem der står bag en side, som før)
create or replace function public.page_members(page uuid)
returns table (user_id uuid, role text, name text, username text, avatar_path text, created_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select a.user_id, a.role, p.name, p.username::text, p.avatar_path, a.created_at
  from page_admins a join profiles p on p.id = a.user_id
  where a.page_id = page
  order by case a.role when 'admin' then 0 when 'redaktoer' then 1 else 2 end, a.created_at;
$$;
grant execute on function public.page_members(uuid) to authenticated;

-- page_cards: din rolle på siden (tilføjet sidst)
create or replace view public.page_cards with (security_invoker = true) as
select
  pg.id, pg.handle, pg.name, pg.bio, pg.category, pg.avatar_path, pg.created_by, pg.created_at,
  (select count(*) from page_follows f where f.page_id = pg.id) as followers,
  exists (select 1 from page_follows f where f.page_id = pg.id and f.user_id = auth.uid()) as i_follow,
  exists (select 1 from page_admins a where a.page_id = pg.id and a.user_id = auth.uid()) as i_admin,
  (select a.role from page_admins a where a.page_id = pg.id and a.user_id = auth.uid()) as my_role
from pages pg;
grant select on public.page_cards to authenticated;

-- ===== 20261129600000_page_invites.sql =====
-- Roller på sider via invitation: en Admin inviterer, og personen godkender eller afviser fra sine notifikationer.

create table if not exists public.page_invites (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'redaktoer' check (role in ('admin', 'redaktoer', 'moderator')),
  invited_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (page_id, user_id)
);
alter table public.page_invites enable row level security;
drop policy if exists "page_invites: se" on public.page_invites;
create policy "page_invites: se" on public.page_invites for select to authenticated
  using (user_id = auth.uid() or public.page_role(page_id, auth.uid()) = 'admin');
-- Den inviterede kan afvise, en Admin kan trække tilbage. Oprettelse sker kun via add_page_member.
drop policy if exists "page_invites: slet" on public.page_invites;
create policy "page_invites: slet" on public.page_invites for delete to authenticated
  using (user_id = auth.uid() or public.page_role(page_id, auth.uid()) = 'admin');
grant select, delete on public.page_invites to authenticated;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('follow', 'follow_request', 'like', 'comment', 'note', 'message', 'group_request', 'event_invite',
                  'mention', 'mention_bio', 'page_role', 'page_invite', 'page_invite_accepted'));

-- Invitér en person til siden med en rolle (kun Admin). Returnerer personens id.
create or replace function public.add_page_member(page uuid, username text, role text default 'redaktoer')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  target uuid;
begin
  if role not in ('admin', 'redaktoer', 'moderator') then
    raise exception 'Ukendt rolle' using errcode = '22023';
  end if;
  if page_role(page, me) is distinct from 'admin' then
    raise exception 'Kun administratorer kan invitere personer' using errcode = '42501';
  end if;
  select id into target from profiles p where lower(p.username::text) = lower(ltrim(add_page_member.username, '@'));
  if target is null then
    raise exception 'Personen findes ikke' using errcode = 'P0002';
  end if;
  if target = me then
    raise exception 'Du er allerede med på siden' using errcode = '23505';
  end if;
  if is_blocked(me, target) then
    raise exception 'Personen kan ikke inviteres' using errcode = '42501';
  end if;
  if is_under_guardian(target) then
    raise exception 'Personen er under forældrekontrol og kan ikke få en rolle på en side' using errcode = '42501';
  end if;
  if exists (select 1 from page_admins where page_id = page and user_id = target) then
    raise exception 'Personen er allerede med på siden' using errcode = '23505';
  end if;
  insert into page_invites (page_id, user_id, role, invited_by) values (page, target, add_page_member.role, me)
  on conflict (page_id, user_id) do update set role = excluded.role, invited_by = excluded.invited_by, created_at = now();
  -- Én aktiv invitation-notifikation pr. side
  delete from notifications where user_id = target and type = 'page_invite' and page_id = page;
  insert into notifications (user_id, actor_id, type, page_id, detail) values (target, me, 'page_invite', page, add_page_member.role);
  return target;
end $$;
grant execute on function public.add_page_member(uuid, text, text) to authenticated;

-- Godkend: du får rollen, invitationen forsvinder, og den der inviterede får besked
create or replace function public.accept_page_invite(page uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  inv page_invites;
begin
  select * into inv from page_invites where page_id = page and user_id = me;
  if inv is null then
    raise exception 'Invitationen findes ikke længere' using errcode = 'P0002';
  end if;
  if is_under_guardian(me) then
    raise exception 'Du er under forældrekontrol og kan ikke få en rolle på en side' using errcode = '42501';
  end if;
  insert into page_admins (page_id, user_id, role) values (page, me, inv.role)
  on conflict (page_id, user_id) do nothing;
  delete from page_invites where page_id = page and user_id = me;
  update notifications set detail = inv.role || ':godkendt', read_at = coalesce(read_at, now())
  where user_id = me and type = 'page_invite' and page_id = page;
  if inv.invited_by <> me then
    insert into notifications (user_id, actor_id, type, page_id, detail) values (inv.invited_by, me, 'page_invite_accepted', page, inv.role);
  end if;
  return inv.role;
end $$;
grant execute on function public.accept_page_invite(uuid) to authenticated;

create or replace function public.decline_page_invite(page uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  r text;
begin
  delete from page_invites where page_id = page and user_id = me returning role into r;
  update notifications set detail = coalesce(r, split_part(detail, ':', 1)) || ':afvist', read_at = coalesce(read_at, now())
  where user_id = me and type = 'page_invite' and page_id = page;
end $$;
grant execute on function public.decline_page_invite(uuid) to authenticated;

-- Ventende invitationer til en side (kun for sidens administratorer)
create or replace function public.page_pending_invites(page uuid)
returns table (user_id uuid, role text, name text, username text, avatar_path text, created_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select i.user_id, i.role, p.name, p.username::text, p.avatar_path, i.created_at
  from page_invites i join profiles p on p.id = i.user_id
  where i.page_id = page
  order by i.created_at desc;
$$;
grant execute on function public.page_pending_invites(uuid) to authenticated;

-- ===== 20261129700000_page_actions.sql =====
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

-- ===== 20261129800000_debate_network.sql =====
-- Offentlig debat → Følger: debatindlæg, som dem du følger har skrevet, kommenteret eller taget stilling til.
-- Hvordan de har stemt, vises aldrig; kun at indlægget optager dit netværk.

create or replace function public.followed_engaged(p uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from follows f
    where f.follower_id = auth.uid() and f.status = 'accepted'
      and (
        exists (select 1 from comments c where c.post_id = p and c.author_id = f.followee_id)
        or exists (select 1 from post_stances st where st.post_id = p and st.user_id = f.followee_id)
      )
  );
$$;
grant execute on function public.followed_engaged(uuid) to authenticated;

create or replace function public.feed_debate_network(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'debat'
    and pc.created_at < before
    and pc.author_id <> auth.uid()
    and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id)
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (follows_accepted(auth.uid(), pc.author_id) or followed_engaged(pc.id))
  order by pc.created_at desc
  limit max_rows;
$$;
grant execute on function public.feed_debate_network(timestamptz, int) to authenticated;

-- ===== 20261129900000_group_calls.sql =====
-- Gruppeopkald: man kan tilføje folk til et opkald. Push "X ringer" må nu også sendes til en,
-- man følger (eller som følger en) eller deler en samtale med. Blokeringer respekteres altid.

create or replace function public.ring_push(callee uuid, conversation uuid, video boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  cfg push_config;
  conv uuid;
begin
  if auth.uid() is null or callee = auth.uid() then
    return;
  end if;
  if is_blocked(callee, auth.uid()) or is_blocked(auth.uid(), callee) then
    return;
  end if;
  -- Man må ringe til nogen, man følger, som følger en, eller som man deler en samtale med
  if not (
    exists (select 1 from follows f where f.status = 'accepted'
      and ((f.follower_id = auth.uid() and f.followee_id = callee) or (f.follower_id = callee and f.followee_id = auth.uid())))
    or exists (select 1 from conversation_members a join conversation_members b on b.conversation_id = a.conversation_id
      where a.user_id = auth.uid() and b.user_id = callee)
  ) then
    return;
  end if;
  -- Samtalen bruges kun som link i push'en, hvis modtageren selv er med i den
  select c.id into conv from conversations c
  where c.id = conversation
    and exists (select 1 from conversation_members m where m.conversation_id = c.id and m.user_id = callee);
  select * into cfg from push_config where id = 1;
  if cfg.function_url is null then
    return;
  end if;
  perform net.http_post(
    url := cfg.function_url,
    body := jsonb_build_object('type', 'INSERT', 'table', 'ring', 'record',
      jsonb_build_object('caller', auth.uid(), 'callee', callee, 'conversation_id', conv, 'video', video)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', cfg.hook_secret),
    timeout_milliseconds := 5000
  );
exception when others then
  return;
end $$;
grant execute on function public.ring_push(uuid, uuid, boolean) to authenticated;

-- ===== 20261208100000_comment_media.sql =====
-- Kommentarer: et billede kan sættes ind (med eller uden tekst), og links er ikke tilladt.
-- Gælder kommentarer på både opslag og flicks. Eksisterende kommentarer røres ikke.

-- ============================================================
-- Billede i kommentaren (i media-mappen, samme regler som opslagsbilleder)
-- ============================================================
alter table public.comments add column if not exists image_path text;
alter table public.comments drop constraint if exists comments_image_path_check;
alter table public.comments add constraint comments_image_path_check check (image_path is null or char_length(image_path) between 1 and 300);

-- Tekst eller billede (eller begge)
alter table public.comments drop constraint if exists comments_text_check;
alter table public.comments add constraint comments_text_check check (
  char_length(text) <= 1000 and (char_length(btrim(text)) >= 1 or image_path is not null)
);

-- Kommentarkort med billedet (nye kolonner står sidst i viewet)
create or replace view public.comment_cards with (security_invoker = true) as
select
  c.id, c.post_id, c.author_id, c.parent_id, c.text, c.created_at,
  a.username as author_username, a.name as author_name, a.avatar_path as author_avatar_path,
  (select count(*) from comment_likes l where l.comment_id = c.id) as likes,
  exists (select 1 from comment_likes l where l.comment_id = c.id and l.user_id = auth.uid()) as liked,
  (select count(*) from comments r where r.parent_id = c.id) as replies,
  c.page_id, pg.name as page_name, pg.handle::text as page_handle, pg.avatar_path as page_avatar_path,
  c.image_path
from comments c
join profiles a on a.id = c.author_id
left join pages pg on pg.id = c.page_id;
revoke all on public.comment_cards from anon;
grant select on public.comment_cards to authenticated;

-- ============================================================
-- Ingen links: http(s)://, www. og domæner som eksempel.dk (samme regel som i appen)
-- "kl. 12.30" og "f.eks." er ikke links; e-mailadresser tæller ikke.
-- ============================================================
create or replace function public.has_link(t text)
returns boolean language sql immutable as $$
  select coalesce(t, '') ~* '(https?://|www\.)'
      or coalesce(t, '') ~* '(^|[^[:alnum:]æøå_.@-])([[:alnum:]æøå-]+\.)+(dk|com|net|org|io|se|no|de|eu|info|co|uk|nu|app|dev|me|tv|ly|be|nl|fr|it|es|fi|is|at|ch|pl|biz|xyz|online|shop|site|store|link|page|ai)([^[:alnum:]æøå_]|$)';
$$;

create or replace function public.check_comment_link() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.text is not distinct from old.text then
    return new;
  end if;
  if public.has_link(new.text) then
    raise exception 'Links er ikke tilladt i kommentarer' using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists comments_no_links on public.comments;
create trigger comments_no_links before insert or update of text on public.comments
  for each row execute function public.check_comment_link();

-- ===== 20261208200000_pages_verified.sql =====
-- Sider er virksomheder og foreninger med et CVR-nummer (DK) eller organisationsnummer (NO/SE), som bekræftes.
-- Bekræftede sider har adgang til alt (opslag, Offentlig debat, flicks, moments) undtagen Torvet, Grupper og Udvid cirkel.
--
-- Bekræftelse: Edge Function "cvr" slår nummeret op i registret (DK: cvrapi.dk, NO: Brønnøysundregistrene)
-- og skriver resultatet med service role. Kan nummeret ikke slås op automatisk (fx Sverige),
-- står siden som 'manuel' og godkendes i Supabase → Table Editor → pages ved at sætte verified_at = now().
-- Eksisterende sider fra før (verification = 'tidligere') er fortsat synlige, men opfordres til at tilføje nummeret.

-- ============================================================
-- Formatkontrol af numrene (samme regler som i appen)
-- ============================================================
create or replace function public.org_number_valid(country text, nr text)
returns boolean language plpgsql immutable as $$
declare
  d int[];
  s int := 0;
  i int;
  x int;
  n text := regexp_replace(coalesce(nr, ''), '[^0-9]', '', 'g');
begin
  if country = 'dk' then
    if length(n) <> 8 then return false; end if;
    d := array[2, 7, 6, 5, 4, 3, 2, 1];
    for i in 1..8 loop s := s + substr(n, i, 1)::int * d[i]; end loop;
    return s % 11 = 0;
  elsif country = 'no' then
    if length(n) <> 9 then return false; end if;
    d := array[3, 2, 7, 6, 5, 4, 3, 2];
    for i in 1..8 loop s := s + substr(n, i, 1)::int * d[i]; end loop;
    x := 11 - (s % 11);
    if x = 11 then x := 0; end if;
    return x <> 10 and x = substr(n, 9, 1)::int;
  elsif country = 'se' then
    if length(n) = 12 then n := substr(n, 3); end if;
    if length(n) <> 10 then return false; end if;
    -- Luhn
    for i in 1..10 loop
      x := substr(n, i, 1)::int * (case when i % 2 = 1 then 2 else 1 end);
      s := s + (x / 10) + (x % 10);
    end loop;
    return s % 10 = 0;
  end if;
  return false;
end $$;

-- ============================================================
-- Nye kolonner på pages
-- ============================================================
alter table public.pages add column if not exists org_type text;
alter table public.pages add column if not exists org_country text;
alter table public.pages add column if not exists org_number text;
alter table public.pages add column if not exists org_name text;
alter table public.pages add column if not exists verified_at timestamptz;
alter table public.pages add column if not exists verification text;

-- Sider fra før reglen: synlige som hidtil
update public.pages set verification = 'tidligere' where verification is null;
alter table public.pages alter column verification set default 'afventer';
alter table public.pages alter column verification set not null;

alter table public.pages drop constraint if exists pages_org_type_check;
alter table public.pages add constraint pages_org_type_check check (org_type is null or org_type in ('virksomhed', 'forening'));
alter table public.pages drop constraint if exists pages_org_country_check;
alter table public.pages add constraint pages_org_country_check check (org_country is null or org_country in ('dk', 'no', 'se'));
alter table public.pages drop constraint if exists pages_verification_check;
alter table public.pages add constraint pages_verification_check check (verification in ('afventer', 'manuel', 'register', 'tidligere'));
alter table public.pages drop constraint if exists pages_org_number_check;
alter table public.pages add constraint pages_org_number_check check (org_number is null or (org_country is not null and public.org_number_valid(org_country, org_number)));

-- Et nummer kan kun høre til én bekræftet side (ubekræftede kan ikke "optage" et nummer)
drop index if exists pages_org_number_verified;
create unique index pages_org_number_verified on public.pages (org_country, org_number) where verified_at is not null;

-- Er siden synlig for alle? (bekræftet, eller fra før reglen)
create or replace function public.page_is_live(p uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from pages where id = p and (verified_at is not null or verification = 'tidligere'));
$$;
grant execute on function public.page_is_live(uuid) to authenticated;

-- Appen kan ikke selv bekræfte en side: kun service role (Edge Function "cvr") og databasens ejer (SQL Editor)
-- (Kører med den kaldendes rolle: authenticated fra appen, service_role fra Edge Function, postgres i SQL Editor)
create or replace function public.protect_page_verification() returns trigger language plpgsql security invoker set search_path = public as $$
declare
  trusted boolean := current_user in ('service_role', 'postgres', 'supabase_admin');
begin
  if trusted then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.verification := 'afventer';
    new.verified_at := null;
    new.org_name := null;
  else
    new.verification := old.verification;
    new.verified_at := old.verified_at;
    new.org_name := old.org_name;
    -- Nummeret kan ikke ændres, når siden er bekræftet
    if old.verified_at is not null then
      new.org_number := old.org_number;
      new.org_country := old.org_country;
      new.org_type := old.org_type;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists pages_protect_verification on public.pages;
create trigger pages_protect_verification before insert or update on public.pages for each row execute function public.protect_page_verification();

-- Ubekræftede sider ses kun af dem, der står bag
drop policy if exists "pages: se" on public.pages;
create policy "pages: se" on public.pages for select to authenticated
  using (verified_at is not null or verification = 'tidligere' or created_by = auth.uid() or public.is_page_admin(id, auth.uid()));

-- Sider kan nu også skrive i Offentlig debat
alter table public.posts drop constraint if exists posts_page_not_debate;

-- Først når siden er bekræftet, kan der deles som siden (opslag, flicks, moments)
create or replace function public.check_page_live() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.page_id is not null and not page_is_live(new.page_id) then
    raise exception 'Siden afventer bekræftelse af CVR-/organisationsnummer' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists posts_page_live on public.posts;
create trigger posts_page_live before insert on public.posts for each row execute function public.check_page_live();
drop trigger if exists moments_page_live on public.moments;
create trigger moments_page_live before insert on public.moments for each row execute function public.check_page_live();

-- ============================================================
-- Opslag i registrene (cache, så vi ikke rammer grænserne hos de gratis tjenester). Kun service role.
-- ============================================================
create table if not exists public.org_lookups (
  country text not null,
  number text not null,
  result jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key (country, number)
);
alter table public.org_lookups enable row level security;
revoke all on public.org_lookups from anon, authenticated;

-- ============================================================
-- page_cards med bekræftelsen (tilføjet sidst)
-- ============================================================
create or replace view public.page_cards with (security_invoker = true) as
select
  pg.id, pg.handle, pg.name, pg.bio, pg.category, pg.avatar_path, pg.created_by, pg.created_at,
  (select count(*) from page_follows f where f.page_id = pg.id) as followers,
  exists (select 1 from page_follows f where f.page_id = pg.id and f.user_id = auth.uid()) as i_follow,
  exists (select 1 from page_admins a where a.page_id = pg.id and a.user_id = auth.uid()) as i_admin,
  (select a.role from page_admins a where a.page_id = pg.id and a.user_id = auth.uid()) as my_role,
  pg.verification, pg.verified_at, pg.org_type, pg.org_country, pg.org_number, pg.org_name
from pages pg;
grant select on public.page_cards to authenticated;

-- ============================================================
-- Feeds: sider deltager nu i debatten og på Flicks
-- ============================================================
-- Flicks → Følger: også flicks fra sider, du følger
create or replace function public.feed_flicks(mode text default 'interesser', before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'flick'
    and pc.created_at < before
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (
      (mode = 'foelger' and (
        follows_accepted(auth.uid(), pc.author_id) and pc.page_id is null
        or pc.page_id in (select page_id from page_follows where user_id = auth.uid())
      ))
      or (
        mode = 'interesser'
        and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id)
        and (
          pc.author_id = auth.uid()
          or not exists (select 1 from interests i where i.user_id = auth.uid() and i.active)
          or pc.tags && array(select topic from interests i where i.user_id = auth.uid() and i.active)
        )
      )
    )
  order by pc.created_at desc
  limit max_rows;
$$;

-- Debat → Følger: også indlæg fra sider, du følger
create or replace function public.feed_debate_network(before timestamptz default now(), max_rows int default 20)
returns setof public.post_cards language sql stable security invoker set search_path = public as $$
  select pc.* from post_cards pc
  where pc.kind = 'debat'
    and pc.created_at < before
    and pc.author_id <> auth.uid()
    and not exists (select 1 from debate_mutes m where m.user_id = auth.uid() and m.muted_id = pc.author_id)
    and not exists (select 1 from hidden_posts h where h.user_id = auth.uid() and h.post_id = pc.id)
    and (
      (pc.page_id is null and follows_accepted(auth.uid(), pc.author_id))
      or pc.page_id in (select page_id from page_follows where user_id = auth.uid())
      or followed_engaged(pc.id)
    )
  order by pc.created_at desc
  limit max_rows;
$$;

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

-- ===== 20261208600000_page_feed_all.sql =====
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

-- ===== 20261208700000_page_debate_empty.sql =====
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

-- ===== 20261209100000_delete_account.sql =====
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

-- ===== 20261209200000_performance.sql =====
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

-- ===== 20261222100000_min_age_15.sql =====
-- Aldersgrænse 15 år (som regeringens lovforslag), og forældrekontrol er taget ud af appen.
-- Eksisterende forældre-tilknytninger fjernes, så ingen er begrænset af en funktion, der ikke længere findes.
-- Kan køres flere gange uden skade.
create or replace function public.min_age() returns int language sql immutable as $$ select 15 $$;
delete from public.guardian_links;
