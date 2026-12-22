-- ciircle trin 17: aldersgrænse 15 år, og forældrekontrol fjernes.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

-- Kan køres flere gange uden skade.
create or replace function public.min_age() returns int language sql immutable as $$ select 15 $$;
delete from public.guardian_links;
