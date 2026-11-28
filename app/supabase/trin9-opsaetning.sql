-- ciircle trin 9: Offentlig debat → Følger (det, dit netværk skriver, kommenterer og stemmer på).
-- Kør trin8-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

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
