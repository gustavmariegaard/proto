// Tester likes og kommentarer som en side: tæller med, kun sidens personer kan, siden vises, og notifikationer.
// Kør: node supabase/tests/page-actions.test.mjs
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


const anna = await user('Anna Holm', 'anna'); // står bag siden
const bo = await user('Bo Krogh', 'bo'); // skriver opslag
const cille = await user('Cille Dal', 'cille'); // moderator på siden
const dan = await user('Dan Lund', 'dan'); // ingen rolle

const { data: page, error: pe } = await anna.c.from('pages').insert({ handle: `cykel${Date.now() % 100000}`, name: 'Cykelnørderne', created_by: anna.id }).select().single();
// Sider skal bekræftes med CVR-nummer (gøres af Edge Function "cvr" med service role)
if (page) await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString() }).eq('id', page.id);
check('side oprettet', !pe && !!page, pe?.message);
await admin.from('page_admins').insert({ page_id: page.id, user_id: cille.id, role: 'moderator' });

const { data: post } = await bo.c.from('posts').insert({ author_id: bo.id, text: 'Ny cykelsti åbnet' }).select().single();
await dan.c.from('post_likes').insert({ post_id: post.id, user_id: dan.id });

const { error: l1 } = await anna.c.from('page_post_likes').insert({ post_id: post.id, page_id: page.id, user_id: anna.id });
check('admin kan like som siden', !l1, l1?.message);
const { error: l2 } = await dan.c.from('page_post_likes').insert({ post_id: post.id, page_id: page.id, user_id: dan.id });
check('andre kan ikke like som siden', !!l2);
const { data: card } = await bo.c.from('post_cards').select('likes').eq('id', post.id).single();
check('likes tæller både personer og sider', Number(card?.likes) === 2, JSON.stringify(card));
const { data: liked } = await cille.c.rpc('page_liked', { ids: [post.id], page: page.id });
check('page_liked kender sidens like', (liked ?? []).map(String).includes(post.id), JSON.stringify(liked));

const { error: c1 } = await cille.c.from('comments').insert({ post_id: post.id, author_id: cille.id, page_id: page.id, text: 'Fedt!' });
check('moderator kan kommentere som siden', !c1, c1?.message);
const { error: c2 } = await dan.c.from('comments').insert({ post_id: post.id, author_id: dan.id, page_id: page.id, text: 'Snyd' });
check('andre kan ikke kommentere som siden', !!c2);
const { data: cc } = await bo.c.from('comment_cards').select('page_id, page_name, author_id').eq('post_id', post.id);
check('kommentaren viser siden', (cc ?? []).some((c) => c.page_name === 'Cykelnørderne' && c.author_id === cille.id), JSON.stringify(cc));

const { data: notes } = await admin.from('notifications').select('type, page_id, actor_id').eq('user_id', bo.id).eq('post_id', post.id);
check('Bo får like og kommentar fra siden', ['like', 'comment'].every((t) => (notes ?? []).some((n) => n.type === t && n.page_id === page.id)), JSON.stringify(notes));

// Siden liker sit eget opslag: ingen notifikation
const { data: own } = await anna.c.from('posts').insert({ author_id: anna.id, page_id: page.id, text: 'Tur på søndag' }).select().single();
await cille.c.from('page_post_likes').insert({ post_id: own.id, page_id: page.id, user_id: cille.id });
const { count } = await admin.from('notifications').select('*', { count: 'exact', head: true }).eq('post_id', own.id);
check('ingen besked, når siden liker sit eget opslag', count === 0, String(count));

const { error: un } = await anna.c.from('page_post_likes').delete().eq('post_id', post.id).eq('page_id', page.id);
const { data: card2 } = await bo.c.from('post_cards').select('likes').eq('id', post.id).single();
check('siden kan fjerne sit like', !un && Number(card2?.likes) === 1, JSON.stringify(card2));

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
