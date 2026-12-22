-- Aldersgrænse 15 år (som regeringens lovforslag), og forældrekontrol er taget ud af appen.
-- Eksisterende forældre-tilknytninger fjernes, så ingen er begrænset af en funktion, der ikke længere findes.
-- Kan køres flere gange uden skade.
create or replace function public.min_age() returns int language sql immutable as $$ select 15 $$;
delete from public.guardian_links;
