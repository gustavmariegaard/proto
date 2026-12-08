// Tester moderation: kun moderatorer ser og behandler anmeldelser; fjernede opslag forsvinder; udelukkede kan ikke skrive.
// Kør: node supabase/tests/moderation.test.mjs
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


const anna = await user('Anna Holm', 'anna'); // skriver et grimt opslag
const bo = await user('Bo Krogh', 'bo'); // anmelder
const mod = await user('Mia Moderator', 'mia'); // moderator
const { error: me } = await admin.from('app_moderators').insert({ user_id: mod.id });
check('moderator kan udpeges med service role', !me, me?.message);

const { error: selfMod } = await bo.c.from('app_moderators').insert({ user_id: bo.id });
check('man kan ikke gøre sig selv til moderator', !!selfMod);

const { data: amI } = await bo.c.rpc('am_i_moderator');
const { data: amMod } = await mod.c.rpc('am_i_moderator');
check('am_i_moderator: nej for Bo, ja for Mia', amI === false && amMod === true, JSON.stringify({ amI, amMod }));

const { data: post } = await anna.c.from('posts').insert({ author_id: anna.id, text: 'Grimt opslag' }).select().single();
const { error: re } = await bo.c.from('reports').insert({ reporter_id: bo.id, post_id: post.id, reason: 'had', details: 'Det er hadefuldt' });
check('Bo kan anmelde', !re, re?.message);

const { data: boSees } = await bo.c.rpc('mod_reports');
check('almindelige brugere ser ingen anmeldelser', (boSees ?? []).length === 0);
const { data: queue } = await mod.c.rpc('mod_reports');
const item = (queue ?? []).find((q) => q.post_id === post.id);
check('moderatoren ser anmeldelsen med årsag og antal', !!item && item.reporters === 1 && item.reasons.includes('had'), JSON.stringify(item));

const { error: boResolve } = await bo.c.rpc('mod_resolve', { p_post: post.id, action: 'fjern' });
check('almindelige brugere kan ikke behandle', !!boResolve);

const { error: hide } = await anna.c.from('posts').update({ removed_at: new Date().toISOString() }).eq('id', post.id);
const { data: stillShown } = await anna.c.from('post_cards').select('id').eq('id', post.id);
check('forfatteren kan ikke selv sætte "fjernet" (felt beskyttet)', !hide && (stillShown ?? []).length === 1);

const { error: fe } = await mod.c.rpc('mod_resolve', { p_post: post.id, action: 'fjern' });
check('moderatoren fjerner opslaget', !fe, fe?.message);
const { data: gone } = await anna.c.from('post_cards').select('id').eq('id', post.id);
check('opslaget er væk for alle, også forfatteren', (gone ?? []).length === 0);
const { data: n } = await bo.c.from('notifications').select('type, detail').eq('type', 'report_resolved');
check('Bo får besked om, at opslaget er fjernet', (n ?? []).some((x) => x.detail === 'fjernet'), JSON.stringify(n));
const { data: q2 } = await mod.c.rpc('mod_reports');
check('anmeldelsen er ude af køen', !(q2 ?? []).some((q) => q.post_id === post.id));

// Udeluk Anna via en profil-anmeldelse
await bo.c.from('reports').insert({ reporter_id: bo.id, profile_id: anna.id, reason: 'andet' });
const { error: ub } = await mod.c.rpc('mod_resolve', { p_profile: anna.id, action: 'udeluk' });
check('moderatoren udelukker Anna', !ub, ub?.message);
const { error: pe } = await anna.c.from('posts').insert({ author_id: anna.id, text: 'Prøver igen' });
check('udelukkede kan ikke skrive opslag', !!pe && /udelukket/.test(pe.message), pe?.message);
const { error: ce } = await anna.c.from('comments').insert({ post_id: post.id, author_id: anna.id, text: 'hej' });
check('udelukkede kan ikke kommentere', !!ce);
await anna.c.from('profiles').update({ banned_at: null }).eq('id', anna.id);
const { data: still } = await admin.from('profiles').select('banned_at').eq('id', anna.id).single();
check('man kan ikke ophæve sin egen udelukkelse', !!still.banned_at);
const { error: un } = await mod.c.rpc('mod_unban', { p_profile: anna.id });
const { data: free } = await admin.from('profiles').select('banned_at').eq('id', anna.id).single();
check('moderatoren kan ophæve udelukkelsen', !un && free.banned_at === null, un?.message);

// Afvis
const { data: ok } = await anna.c.from('posts').insert({ author_id: anna.id, text: 'Helt fint opslag' }).select().single();
await bo.c.from('reports').insert({ reporter_id: bo.id, post_id: ok.id, reason: 'andet' });
await mod.c.rpc('mod_resolve', { p_post: ok.id, action: 'afvis' });
const { data: okShown } = await bo.c.from('post_cards').select('id').eq('id', ok.id);
check('en afvist anmeldelse lader opslaget blive', (okShown ?? []).length === 1);

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
