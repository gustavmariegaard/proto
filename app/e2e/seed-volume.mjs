// Fylder den LOKALE database med realistisk mængde data, så hastighed kan måles:
// 2.000 brugere, 50.000 opslag (feed, debat, flicks, sider), 200.000 likes, 100.000 kommentarer,
// ~50 følger pr. bruger, 5.000 notifikationer og 200 samtaler til testbrugeren, 300 annoncer.
// Alle data har brugernavne der starter med "vol" og slettes igen, når scriptet køres på ny.
// Kør: node e2e/setup.mjs && node e2e/seed-volume.mjs   (kun lokalt – aldrig mod den rigtige database)
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const raw = execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const env = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
if (!/127\.0\.0\.1|localhost/.test(env.API_URL)) throw new Error('Kun mod den lokale database');

const creds = JSON.parse(fs.readFileSync(new URL('./.creds.json', import.meta.url), 'utf8'));
const psql = (sql) => execSync('docker exec -i supabase_db_app psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q', { input: sql, encoding: 'utf8', maxBuffer: 1 << 26 });

const t0 = Date.now();
psql(`
-- Ryd op efter en tidligere kørsel (med triggere slået til, så alt tilhørende slettes med)
delete from pages where handle like 'volside%';
delete from conversations where id in (select conversation_id from conversation_members m join profiles p on p.id = m.user_id where p.username like 'vol%');
delete from notifications where actor_id in (select id from profiles where username like 'vol%');
delete from profiles where username like 'vol%';
delete from auth.users where email like 'vol%@vol.local';
set session_replication_role = replica;  -- ingen triggere (notifikationer, push) under indlæsning
begin;

create temp table vu as
  select gen_random_uuid() as id, n from generate_series(1, 2000) n;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', id, 'authenticated', 'authenticated', 'vol' || n || '@vol.local', '', now(), now(), now(), '{}', '{}' from vu;

insert into profiles (id, username, name, bio, is_private)
select id, 'vol' || n, (array['Anna','Bo','Carla','Dan','Emma','Frederik','Gry','Hans','Ida','Jonas','Karla','Lars','Mette','Niels','Olivia','Peter'])[1 + n % 16] || ' ' || (array['Holm','Krogh','Lund','Berg','Dal','Nielsen','Jensen','Hansen'])[1 + n % 8], 'Hej, jeg er bruger ' || n, n % 10 = 0
from vu;

-- Følger: ~50 pr. bruger
insert into follows (follower_id, followee_id, status, created_at)
select a.id, b.id, 'accepted', now() - random() * interval '300 days'
from vu a
join lateral (select id from vu where vu.id <> a.id order by random() limit 50) b on true
on conflict do nothing;

-- Testbrugeren følger 80 af dem, og 300 følger testbrugeren
insert into follows (follower_id, followee_id, status)
select (select id from profiles where id = (select id from auth.users where email = '${creds.email}')), id, 'accepted' from vu where n <= 80
on conflict do nothing;
insert into follows (follower_id, followee_id, status)
select id, (select id from auth.users where email = '${creds.email}'), 'accepted' from vu where n between 100 and 400
on conflict do nothing;

-- Interesser
insert into interests (user_id, topic, active)
select id, t, true from vu, unnest(array['Klima','Sport','Politik','Film','Musik']) t where (n + length(t)) % 3 = 0
on conflict do nothing;

-- 50 bekræftede sider
create temp table vp as
  select gen_random_uuid() as id, n, (select id from vu where vu.n = 1 + (s.n * 37) % 2000) as owner from generate_series(1, 50) s(n);
insert into pages (id, handle, name, bio, category, created_by, verified_at, verification)
select id, 'volside' || n, 'Volumen-side ' || n, 'Side til test', 'Sport', owner, now(), 'register' from vp;
insert into page_admins (page_id, user_id, role) select id, owner, 'admin' from vp on conflict do nothing;
insert into page_follows (page_id, user_id)
select p.id, u.id from vp p join lateral (select id from vu order by random() limit 200) u on true on conflict do nothing;

-- 50.000 opslag
insert into posts (author_id, kind, text, image_paths, tags, media_type, page_id, created_at)
select u.id,
  case when g % 10 < 7 then 'feed' when g % 10 < 9 then 'debat' else 'flick' end,
  'Volumenopslag nummer ' || g || ' om ' || (array['cykler','skolen','vejret','fodbold','koncerten','byrådet'])[1 + g % 6],
  case when g % 10 = 9 then array['vol/' || g || '.mp4'] when g % 4 = 0 then array['vol/' || g || '.jpg'] else '{}' end,
  case when g % 10 >= 7 then array[(array['Klima','Sport','Politik','Film','Musik','Skole'])[1 + g % 6], (array['Cykelstier','Trafik','Natur','Kultur'])[1 + g % 4]] else '{}' end,
  case when g % 10 = 9 then 'video' else 'image' end,
  null,
  now() - (random() * interval '365 days')
from generate_series(1, 47000) g
join vu u on u.n = 1 + (g::bigint * 7919) % 2000;
insert into posts (author_id, kind, text, tags, page_id, created_at)
select p.owner, case when g % 5 = 0 then 'debat' else 'feed' end, 'Sideopslag ' || g, case when g % 5 = 0 then array['Sport'] else '{}' end, p.id, now() - random() * interval '365 days'
from generate_series(1, 3000) g join vp p on p.n = 1 + g % 50;

create temp table vposts as select id, row_number() over () as rn from posts where author_id in (select id from vu) or page_id in (select id from vp);

-- 200.000 likes, 100.000 kommentarer, 50.000 holdninger
insert into post_likes (post_id, user_id, created_at)
select p.id, u.id, now() - random() * interval '200 days'
from generate_series(1, 200000) g
join vposts p on p.rn = 1 + (g::bigint * 104729) % (select count(*) from vposts)
join vu u on u.n = 1 + (g::bigint * 31 + g / 1000) % 2000
on conflict do nothing;
insert into comments (post_id, author_id, text, created_at)
select p.id, u.id, 'Kommentar ' || g, now() - random() * interval '200 days'
from generate_series(1, 100000) g
join vposts p on p.rn = 1 + (g::bigint * 7907) % (select count(*) from vposts)
join vu u on u.n = 1 + (g::bigint * 13) % 2000;
insert into post_stances (post_id, user_id, stance)
select p.id, u.id, case when g % 2 = 0 then 'enig' else 'uenig' end
from generate_series(1, 50000) g
join (select id, row_number() over () rn from posts where kind = 'debat') p on p.rn = 1 + (g::bigint * 17) % (select count(*) from posts where kind = 'debat')
join vu u on u.n = 1 + (g::bigint * 7) % 2000
on conflict do nothing;
insert into post_views (post_id, viewer_id, day)
select p.id, u.id, current_date - (g % 60)
from generate_series(1, 100000) g
join vposts p on p.rn = 1 + (g::bigint * 101) % (select count(*) from vposts)
join vu u on u.n = 1 + (g::bigint * 3) % 2000
on conflict do nothing;

-- 5.000 notifikationer til testbrugeren
insert into notifications (user_id, actor_id, type, post_id, created_at, read_at)
select (select id from auth.users where email = '${creds.email}'), u.id, (array['like','comment','follow'])[1 + g % 3],
  case when g % 3 = 2 then null else (select id from posts where author_id = (select id from auth.users where email = '${creds.email}') limit 1) end,
  now() - g * interval '1 hour', case when g > 20 then now() end
from generate_series(1, 5000) g join vu u on u.n = 1 + g % 2000;

-- 200 samtaler med testbrugeren, 20 beskeder hver
create temp table vc as select gen_random_uuid() as id, n from generate_series(1, 200) n;
insert into conversations (id, is_group, created_by, last_message_at)
select id, false, (select id from auth.users where email = '${creds.email}'), now() - n * interval '1 hour' from vc;
insert into conversation_members (conversation_id, user_id, last_read_at)
select vc.id, (select id from auth.users where email = '${creds.email}'), now() - vc.n * interval '2 hours' from vc
union all select vc.id, u.id, now() from vc join vu u on u.n = vc.n + 500;
insert into messages (conversation_id, sender_id, body, created_at)
select vc.id, case when m % 2 = 0 then u.id else (select id from auth.users where email = '${creds.email}') end, 'Besked ' || m, now() - vc.n * interval '1 hour' - m * interval '1 minute'
from vc join vu u on u.n = vc.n + 500, generate_series(1, 20) m;

-- 300 annoncer rundt i Danmark
insert into listings (seller_id, title, description, price, category, condition, image_paths, city, lat, lng)
select u.id, (array['Cykel','Sofa','Barnevogn','iPhone','Polestar 2','Jakke'])[1 + g % 6] || ' ' || g, 'Fin stand', 100 * g, (array['Cykler','Møbler','Børn','Elektronik','Biler','Tøj'])[1 + g % 6], 'God', array['vol/l' || g || '.jpg'], 'By', 54.8 + random() * 2.9, 8.1 + random() * 4.4
from generate_series(1, 300) g join vu u on u.n = 1 + g % 2000;

commit;
set session_replication_role = origin;
analyze;
`);
console.log(`Volumen-data klar på ${Math.round((Date.now() - t0) / 1000)} s`);
