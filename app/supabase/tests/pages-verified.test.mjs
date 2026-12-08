// Tester sider med CVR-/organisationsnummer: formatkontrol, synlighed, at appen ikke selv kan bekræfte, og at bekræftede sider kan skrive i debatten.
// Kør: node supabase/tests/pages-verified.test.mjs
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

// Formatkontrol i databasen
const { data: fmt } = await admin.rpc('org_number_valid', { country: 'dk', nr: '10150817' });
check('gyldigt CVR godkendes', fmt === true, JSON.stringify(fmt));
const { data: bad } = await admin.rpc('org_number_valid', { country: 'dk', nr: '10150818' });
check('forkert kontrolciffer afvises', bad === false);
const { data: no } = await admin.rpc('org_number_valid', { country: 'no', nr: '923609016' });
check('norsk org.nr. godkendes', no === true);
const { data: se } = await admin.rpc('org_number_valid', { country: 'se', nr: '556036-0793' });
check('svensk org.nr. godkendes', se === true);

const h = `test${Date.now() % 100000}`;
// Et tilfældigt, gyldigt CVR-nummer (modulus 11), så testen kan køres flere gange
function randomCvr() {
  for (;;) {
    const d = Array.from({ length: 7 }, (_, i) => (i === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10)));
    const w = [2, 7, 6, 5, 4, 3, 2];
    const r = d.reduce((s, x, i) => s + x * w[i], 0) % 11;
    const c = (11 - r) % 11;
    if (c < 10) return d.join('') + c;
  }
}
const cvr = randomCvr();
const { error: badNr } = await anna.c.from('pages').insert({ handle: `${h}x`, name: 'Forkert', created_by: anna.id, org_country: 'dk', org_number: '12345678' });
check('side med ugyldigt CVR afvises', !!badNr);

// Appen kan ikke selv bekræfte en side
const { data: page, error: pe } = await anna.c
  .from('pages')
  .insert({ handle: h, name: 'Annas Café', created_by: anna.id, org_type: 'virksomhed', org_country: 'dk', org_number: cvr, verification: 'register', verified_at: new Date().toISOString() })
  .select('id, verification, verified_at')
  .single();
check('side oprettes', !pe && !!page, pe?.message);
check('appen kan ikke sætte siden som bekræftet', page?.verification === 'afventer' && !page?.verified_at, JSON.stringify(page));
await anna.c.from('pages').update({ verified_at: new Date().toISOString(), verification: 'register' }).eq('id', page.id);
const { data: still } = await admin.from('pages').select('verified_at').eq('id', page.id).single();
check('heller ikke ved at rette siden bagefter', !still.verified_at);

// Ubekræftet: kun for dem, der står bag
const { data: hidden } = await bo.c.from('page_cards').select('id').eq('id', page.id);
check('ubekræftet side er skjult for andre', (hidden ?? []).length === 0, JSON.stringify(hidden));
const { data: mine } = await anna.c.from('page_cards').select('id, verification').eq('id', page.id);
check('… men synlig for administratoren', (mine ?? []).length === 1);
const { error: early } = await anna.c.from('posts').insert({ author_id: anna.id, page_id: page.id, text: 'For tidligt' });
check('kan ikke dele som ubekræftet side', !!early);

// Bekræftelse (som Edge Function "cvr" gør med service role)
await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString(), org_name: 'Erhvervsstyrelsen' }).eq('id', page.id);
const { data: visible } = await bo.c.from('page_cards').select('id, org_number, org_name').eq('id', page.id);
check('bekræftet side er synlig for alle', (visible ?? []).length === 1 && visible[0].org_name === 'Erhvervsstyrelsen', JSON.stringify(visible));
const { error: post } = await anna.c.from('posts').insert({ author_id: anna.id, page_id: page.id, text: 'Hej fra caféen' });
check('bekræftet side kan dele opslag', !post, post?.message);
const { error: deb } = await anna.c.from('posts').insert({ author_id: anna.id, page_id: page.id, kind: 'debat', text: 'Flere cykelstier!', tags: ['Klima'] });
check('sider kan skrive i Offentlig debat', !deb, deb?.message);
const { error: mom } = await anna.c.from('moments').insert({ author_id: anna.id, page_id: page.id, text: 'Nyt fra caféen' });
check('sider kan dele moments', !mom, mom?.message);

// Samme nummer kan ikke bekræftes to gange
const { data: page2 } = await bo.c.from('pages').insert({ handle: `${h}b`, name: 'Kopi', created_by: bo.id, org_country: 'dk', org_number: cvr }).select('id').single();
check('en anden kan oprette en ubekræftet side med samme nummer', !!page2);
const { error: dup } = await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString() }).eq('id', page2.id);
check('… men den kan ikke bekræftes med samme nummer', !!dup);

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
