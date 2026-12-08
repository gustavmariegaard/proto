// Tester kategorier: feed_category og category_counts (debat og opslag, uden store/små bogstaver, skjulte opslag og grupper).
// Kør: node supabase/tests/category-feed.test.mjs
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';

const env = JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8' }).replace(/^[^{]*/, ''));
const URL = env.API_URL;
const admin = createClient(URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : '  ' + extra}`);
  if (!ok) failed++;
};

async function user(name, username) {
  const email = `${username}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: 'test-password-123', email_confirm: true });
  if (error) throw error;
  const c = createClient(URL, env.ANON_KEY, { auth: { persistSession: false } });
  await c.auth.signInWithPassword({ email, password: 'test-password-123' });
  const uname = `${username}${Date.now() % 100000}${Math.floor(Math.random() * 90 + 10)}`;
  await admin.from('profiles').upsert({ id: data.user.id, username: uname, name });
  return { id: data.user.id, c, username: uname };
}


const anna = await user('Anna Holm', 'anna');
const bo = await user('Bo Krogh', 'bo');
const cat = `Kat${Date.now() % 100000}`;

const ins = async (u, extra) => {
  const { data, error } = await u.c.from('posts').insert({ author_id: u.id, text: 'Test', ...extra }).select().single();
  if (error) throw new Error(error.message);
  return data;
};
const d1 = await ins(anna, { kind: 'debat', tags: [cat, 'Klima'] });
const f1 = await ins(anna, { kind: 'feed', tags: [cat.toLowerCase()] });
const other = await ins(bo, { kind: 'debat', tags: ['Andet'] });

const { data: all, error: e1 } = await bo.c.rpc('feed_category', { category: cat });
check('kategorien viser debat og opslag', !e1 && all.some((p) => p.id === d1.id) && all.some((p) => p.id === f1.id), e1?.message);
check('små/store bogstaver er ligegyldige', all.some((p) => p.id === f1.id));
check('andre kategorier er ikke med', !all.some((p) => p.id === other.id));

const { data: deb } = await bo.c.rpc('feed_category', { category: cat, kind: 'debat' });
check('kun debat, når det er valgt', deb.length === 1 && deb[0].id === d1.id, JSON.stringify(deb?.map((p) => p.kind)));

const { data: counts } = await bo.c.rpc('category_counts', { category: cat });
const n = Object.fromEntries((counts ?? []).map((r) => [r.kind, Number(r.n)]));
check('antal pr. slags', n.debat === 1 && n.feed === 1, JSON.stringify(counts));

await bo.c.from('hidden_posts').insert({ user_id: bo.id, post_id: f1.id });
const { data: after } = await bo.c.rpc('feed_category', { category: cat });
check('skjulte opslag vises ikke', !after.some((p) => p.id === f1.id));

const { data: page1 } = await bo.c.rpc('feed_category', { category: cat, before: new Date(Date.parse(d1.created_at) + 1).toISOString(), max_rows: 1 });
check('bladring med before og max_rows', page1.length === 1);

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
