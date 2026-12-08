// Tester kommentarer: billede uden tekst, og at links afvises (http, www. og domæner), mens almindelig tekst med punktummer er ok.
// Kør: node supabase/tests/comment-media.test.mjs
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
await bo.c.from('follows').insert({ follower_id: bo.id, followee_id: anna.id });
const { data: post } = await anna.c.from('posts').insert({ author_id: anna.id, text: 'Hej' }).select().single();

const add = (fields) => bo.c.from('comments').insert({ post_id: post.id, author_id: bo.id, text: '', ...fields }).select().single();

const { data: img, error: e1 } = await add({ image_path: `${bo.id}/billede.jpg` });
check('kommentar med kun et billede', !e1 && !!img, e1?.message);
const { data: card } = await anna.c.from('comment_cards').select('image_path').eq('id', img?.id).maybeSingle();
check('billedet står i comment_cards', card?.image_path === `${bo.id}/billede.jpg`, JSON.stringify(card));
const { error: e2 } = await add({});
check('tom kommentar uden billede afvises', !!e2);

for (const t of ['Se https://eksempel.dk', 'www.dr.dk', 'læs dr.dk/nyheder', 'Kig på eksempel.com']) {
  const { error } = await add({ text: t });
  check(`link afvises: "${t}"`, !!error && /Links er ikke tilladt/.test(error.message), error?.message);
}
for (const t of ['Vi ses kl. 12.30', 'Fx f.eks. cykler', 'Skriv til mette@gmail.com', 'Hej.Det er godt']) {
  const { error } = await add({ text: t });
  check(`almindelig tekst er ok: "${t}"`, !error, error?.message);
}

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
