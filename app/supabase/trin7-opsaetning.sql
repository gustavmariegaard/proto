-- ciircle trin 7: invitationer til sider (godkend eller afvis).
-- Kør trin6-opsaetning.sql først, hvis du ikke allerede har gjort det.
-- Kopiér HELE filen ind i Supabase → SQL Editor → New query, og tryk Run. Den kan køres flere gange uden skade.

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
