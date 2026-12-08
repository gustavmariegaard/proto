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
