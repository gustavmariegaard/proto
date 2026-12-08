// Tester sletning af kommentarer: egne, alle på eget opslag, og på sidens opslag for sidens folk – men ikke andres.
// Kør: node supabase/tests/comment-delete.test.mjs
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
const cecilie = await user('Cecilie Dal', 'cecilie');
const gone = async (id) => (await admin.from('comments').select('id').eq('id', id)).data?.length === 0;
const comment = async (u, post, text) => (await u.c.from('comments').insert({ post_id: post, author_id: u.id, text }).select('id').single()).data.id;

const { data: post } = await anna.c.from('posts').insert({ author_id: anna.id, text: 'Annas opslag' }).select('id').single();

// Egen kommentar
const c1 = await comment(bo, post.id, 'Bos kommentar');
await bo.c.from('comments').delete().eq('id', c1);
check('man kan slette sin egen kommentar', await gone(c1));

// Andres kommentar på andres opslag: nej
const c2 = await comment(bo, post.id, 'Endnu en');
await cecilie.c.from('comments').delete().eq('id', c2);
check('man kan ikke slette andres kommentar på andres opslag', !(await gone(c2)));

// Opslagets ejer må slette alle kommentarer på sit opslag
await anna.c.from('comments').delete().eq('id', c2);
check('opslagets ejer kan slette andres kommentar', await gone(c2));

// Side: Anna opretter en side og gør Cecilie til redaktør; Bo skriver på sidens opslag
const { data: page } = await anna.c.from('pages').insert({ handle: `slet${Date.now() % 100000}`, name: 'Sletsiden', created_by: anna.id }).select('id').single();
await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString() }).eq('id', page.id);
await admin.from('page_admins').insert({ page_id: page.id, user_id: cecilie.id, role: 'redaktoer' });
const { data: pagePost, error: ppe } = await anna.c.from('posts').insert({ author_id: anna.id, page_id: page.id, text: 'Fra siden' }).select('id').single();
check('sideopslag oprettet', !ppe, ppe?.message);
const c3 = await comment(bo, pagePost.id, 'Til siden');
await cecilie.c.from('comments').delete().eq('id', c3);
check('sidens folk kan slette kommentarer på sidens opslag', await gone(c3));

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
