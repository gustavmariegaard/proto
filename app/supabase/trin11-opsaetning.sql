-- ciircle trin 11: billeder i kommentarer, ingen links i kommentarer, og sider med CVR-/organisationsnummer.
-- Kør trin10-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.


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
