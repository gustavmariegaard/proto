-- ciircle trin 10: gruppeopkald (tilføj personer til et opkald).
-- Kør trin9-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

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
