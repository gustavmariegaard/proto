// Måler appens vigtigste forespørgsler som en rigtig, logget ind bruger (med alle databaseregler),
// mod den LOKALE database (kør e2e/setup.mjs og e2e/seed-volume.mjs først).
// Kør: node e2e/bench.mjs [label]   → skriver tider i ms (bedste af 3 kørsler)
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const creds = JSON.parse(fs.readFileSync(new URL('./.creds.json', import.meta.url), 'utf8'));
const psql = (sql) => execSync('docker exec -i supabase_db_app psql -U postgres -d postgres -tA -v ON_ERROR_STOP=1', { input: sql, encoding: 'utf8', maxBuffer: 1 << 26 });
const one = (sql) => psql(sql).trim().split('\n')[0];

// BENCH_USER=vol5 måler som en aktiv volumen-bruger (følger ~50)
const me = process.env.BENCH_USER ? one(`select id from profiles where username = '${process.env.BENCH_USER}'`) : one(`select id from auth.users where email = '${creds.email}'`);
const page = one(`select page_id from page_admins where user_id = '${me}' limit 1`) || one(`select id from pages where handle like 'volside%' limit 1`);
const busy = one(`select author_id from posts where page_id is null group by author_id order by count(*) desc limit 1`);
const post = one(`select post_id from comments group by post_id order by count(*) desc limit 1`);
const debate = one(`select id from posts where kind = 'debat' order by created_at desc limit 1`);
const ids = one(`select string_agg(quote_literal(id::text), ',') from (select id from posts order by created_at desc limit 20) x`);

const Q = {
  feed_home: `select * from feed_home(now(), 20)`,
  feed_interests: `select * from feed_interests(now(), 20)`,
  feed_debate: `select * from feed_debate(now(), 50)`,
  feed_debate_network: `select * from feed_debate_network(now(), 50)`,
  feed_flicks_interesser: `select * from feed_flicks('interesser', now(), 20)`,
  feed_flicks_foelger: `select * from feed_flicks('foelger', now(), 20)`,
  feed_category: `select * from feed_category('Klima', null, now(), 20)`,
  category_counts: `select * from category_counts('Klima')`,
  feed_page_all: `select * from feed_page_all('${page}', now(), 20)`,
  feed_page_kind: `select * from feed_page_kind('${page}', 'debat', 'interesser', now(), 50)`,
  post_cards_by_author: `select * from post_cards where author_id = '${busy}' order by created_at desc limit 60`,
  post_cards_one: `select * from post_cards where id = '${post}'`,
  comment_cards: `select * from comment_cards where post_id = '${post}' order by created_at`,
  my_conversations: `select * from my_conversations()`,
  notifications: `select n.*, p.name from notifications n left join pages p on p.id = n.page_id where n.type <> 'message' order by n.created_at desc limit 100`,
  unread_notifications: `select count(*) from notifications where read_at is null`,
  search_profiles: `select id, username, name, avatar_path from profiles where name ilike '%anna%' or username ilike '%anna%' limit 50`,
  search_posts: `select * from search_posts('cykler', 30)`,
  search_posts_old: `select id, author_name, text from post_cards where kind in ('feed','debat') and (text ilike '%cykler%' or author_name ilike '%cykler%') order by created_at desc limit 30`,
  search_listings: `select * from search_listings('cykel', 55.7, 12.5, 60)`,
  listings_near: `select * from listings_near(55.7, 12.5, 100, null, now(), 120)`,
  moment_rings: `select * from moment_rings()`,
  page_moment_rings: `select * from page_moment_rings()`,
  page_network_rings: `select * from page_network_rings('${page}')`,
  profile_view: `select * from profile_view((select username from profiles where id = '${busy}'))`,
  my_insights: `select my_insights(30)`,
  stance_counts: `select * from stance_counts('${debate}')`,
  post_view_counts: `select * from post_view_counts(array[${ids}]::uuid[])`,
  page_liked: `select * from page_liked(array[${ids}]::uuid[], '${page}')`,
  notes_for_post: `select * from notes_for_post('${debate}')`,
  suggest_people: `select * from suggest_people(20)`,
  page_cards: `select * from page_cards where i_admin`,
  follows_list: `select f.*, p.name from follows f join profiles p on p.id = f.follower_id where f.followee_id = '${me}' and f.status = 'accepted' limit 100`,
};

const claims = JSON.stringify({ sub: me, role: 'authenticated' });
const out = {};
for (const [name, sql] of Object.entries(Q)) {
  const times = [];
  for (let i = 0; i < 3; i++) {
    try {
      const res = psql(`begin; set local role authenticated; set local request.jwt.claims = '${claims}'; explain (analyze, format json) ${sql}; rollback;`);
      const json = JSON.parse(res.slice(res.indexOf('['), res.lastIndexOf(']') + 1));
      times.push(json[0]['Execution Time'] + json[0]['Planning Time']);
    } catch (e) {
      times.push(NaN);
      if (i === 0) console.error(name, String(e.stderr || e.message).split('\n')[0]);
    }
  }
  out[name] = Math.round(Math.min(...times) * 10) / 10;
  console.log(name.padEnd(24), String(out[name]).padStart(9), 'ms');
}
const label = process.argv[2];
if (label) fs.writeFileSync(new URL(`./bench-${label}.json`, import.meta.url), JSON.stringify(out, null, 2));
