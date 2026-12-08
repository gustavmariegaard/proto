// Laver testdata til røgtesten i en lokal (midlertidig) Supabase:
// en bruger med en side, opslag, en debat, en følger og en samtale. Skriver login til e2e/.creds.json.
// Kør: node e2e/setup.mjs
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const env = JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8' }).replace(/^[^{]*/, ''));
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const stamp = Date.now() % 1_000_000;

async function user(name, username) {
  const email = `${username}${stamp}@e2e.local`;
  const password = 'e2e-password-123';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const c = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { error: le } = await c.auth.signInWithPassword({ email, password });
  if (le) throw le;
  await admin.from('profiles').upsert({ id: data.user.id, username: `${username}${stamp}`, name });
  return { id: data.user.id, c, email, password, username: `${username}${stamp}` };
}

const a = await user('Test Testesen', 'test');
const b = await user('Bo Bruger', 'bo');
const must = (r, what) => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

must(await b.c.from('follows').insert({ follower_id: b.id, followee_id: a.id }), 'følg');
must(await a.c.from('follows').insert({ follower_id: a.id, followee_id: b.id }), 'følg tilbage');
must(await a.c.from('interests').upsert([{ user_id: a.id, topic: 'Klima', active: true }]), 'interesse');
const post = must(await b.c.from('posts').insert({ author_id: b.id, text: 'Hej fra Bo' }).select().single(), 'opslag');
must(await b.c.from('posts').insert({ author_id: b.id, kind: 'debat', text: 'Skal vi have flere cykelstier?', tags: ['Klima'] }), 'debat');
must(await a.c.from('comments').insert({ post_id: post.id, author_id: a.id, text: 'Fedt!' }), 'kommentar');
const page = must(await a.c.from('pages').insert({ handle: `testside${stamp}`, name: 'Testsiden', category: 'Sport', bio: 'En side til test', created_by: a.id }).select().single(), 'side');
// Sider bekræftes med CVR-nummer (Edge Function "cvr" gør det med service role)
must(await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString(), org_name: 'Testsiden ApS' }).eq('id', page.id).select(), 'bekræft side');
must(await a.c.from('posts').insert({ author_id: a.id, page_id: page.id, text: 'Første opslag fra siden' }), 'sideopslag');
const conv = must(await a.c.rpc('start_conversation', { member_ids: [b.id] }), 'samtale');
must(await b.c.from('messages').insert({ conversation_id: conv, sender_id: b.id, body: 'Hej Test!' }), 'besked');

// Testbrugeren er moderator, og der ligger en anmeldelse af et (andet) opslag fra Bo
const reported = must(await b.c.from('posts').insert({ author_id: b.id, text: 'Anmeldt testopslag' }).select().single(), 'anmeldt opslag');
must(await admin.from('app_moderators').upsert({ user_id: a.id }), 'moderator');
must(await a.c.from('reports').insert({ reporter_id: a.id, post_id: reported.id, reason: 'andet', details: 'Test' }), 'anmeldelse');

fs.writeFileSync(new URL('./.creds.json', import.meta.url), JSON.stringify({ email: a.email, password: a.password, postId: post.id, pageHandle: page.handle, conversationId: conv }, null, 2));
console.log('Testdata klar:', a.username);
