// Tester sider som selvstændige aktører: siden følger profiler og sider, har egne interesser og eget feed.
// Kør: node supabase/tests/page-actor.test.mjs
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
const bo = await user('Bo Krogh', 'bo'); // offentlig profil
const cille = await user('Cille Dal', 'cille'); // privat profil
const dan = await user('Dan Ravn', 'dan'); // står ikke bag siden
await admin.from('profiles').update({ is_private: true }).eq('id', cille.id);

const mkPage = async (u, name) => {
  const { data } = await u.c.from('pages').insert({ handle: `${name.toLowerCase()}${Date.now() % 100000}`, name, created_by: u.id }).select().single();
  await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString() }).eq('id', data.id);
  return data;
};
const page = await mkPage(anna, 'Cykelklubben');
const other = await mkPage(bo, 'Bageriet');

// Anna følger Bo personligt, men det må IKKE vise sig i sidens feed
await anna.c.from('follows').insert({ follower_id: anna.id, followee_id: bo.id });
const { data: boPost } = await bo.c.from('posts').insert({ author_id: bo.id, text: 'Bo skriver' }).select().single();
const { data: ownPost } = await anna.c.from('posts').insert({ author_id: anna.id, page_id: page.id, text: 'Sidens opslag' }).select().single();
const { data: otherPost } = await bo.c.from('posts').insert({ author_id: bo.id, page_id: other.id, text: 'Bageriets opslag' }).select().single();

const ids = async (fn, args, c = anna.c) => ((await c.rpc(fn, args)).data ?? []).map((p) => p.id);

let home = await ids('feed_page_home', { as_page: page.id });
check('sidens feed viser sidens egne opslag', home.includes(ownPost.id), JSON.stringify(home));
check('sidens feed viser ikke personens netværk', !home.includes(boPost.id));

// Siden følger Bo og Bageriet
const { error: f1 } = await anna.c.from('page_following').insert({ page_id: page.id, followee_user_id: bo.id });
check('siden kan følge en offentlig profil', !f1, f1?.message);
const { error: f2 } = await anna.c.from('page_following').insert({ page_id: page.id, followee_page_id: other.id });
check('siden kan følge en anden side', !f2, f2?.message);
const { error: f3 } = await anna.c.from('page_following').insert({ page_id: page.id, followee_user_id: cille.id });
check('siden kan ikke følge en privat profil', !!f3);
const { error: f4 } = await dan.c.from('page_following').insert({ page_id: page.id, followee_user_id: dan.id });
check('kun dem bag siden kan følge som siden', !!f4);

home = await ids('feed_page_home', { as_page: page.id });
check('Profiler: opslag fra profiler, siden følger', home.includes(boPost.id));
const pages = await ids('feed_page_pages', { as_page: page.id });
check('Sider: opslag fra sider, siden følger', pages.includes(otherPost.id) && pages.includes(ownPost.id));
check('andre kan ikke læse sidens feed', (await ids('feed_page_home', { as_page: page.id }, dan.c)).length === 0);

// Ét samlet feed som side: egne + profiler og sider, siden følger (ikke personens netværk)
const all = await ids('feed_page_all', { as_page: page.id });
check('samlet feed: egne, fulgte profiler og fulgte sider', all.includes(ownPost.id) && all.includes(boPost.id) && all.includes(otherPost.id), JSON.stringify(all));
check('samlet feed: ingen dubletter', new Set(all).size === all.length);
check('samlet feed: andre kan ikke læse det', (await ids('feed_page_all', { as_page: page.id }, dan.c)).length === 0);

// Følgere af siden: sidens admin kan fjerne en følger, andre kan ikke
await dan.c.from('page_follows').insert({ page_id: page.id, user_id: dan.id });
await bo.c.from('page_follows').delete().eq('page_id', page.id).eq('user_id', dan.id);
let { count: still } = await admin.from('page_follows').select('*', { count: 'exact', head: true }).eq('page_id', page.id).eq('user_id', dan.id);
check('en anden kan ikke fjerne sidens følger', still === 1);
await anna.c.from('page_follows').delete().eq('page_id', page.id).eq('user_id', dan.id);
({ count: still } = await admin.from('page_follows').select('*', { count: 'exact', head: true }).eq('page_id', page.id).eq('user_id', dan.id));
check('sidens admin kan fjerne en følger', still === 0);

const { data: n } = await admin.from('notifications').select('type, page_id').eq('user_id', bo.id).eq('type', 'follow');
check('Bo får "Siden følger dig" med sidens id', (n ?? []).some((x) => x.page_id === page.id), JSON.stringify(n));

// Egne interesser og debat
const { data: deb } = await bo.c.from('posts').insert({ author_id: bo.id, kind: 'debat', text: 'Flere cykelstier?', tags: ['Cykling'] }).select().single();
const { data: deb2 } = await dan.c.from('posts').insert({ author_id: dan.id, kind: 'debat', text: 'Om bagværk', tags: ['Mad'] }).select().single();
const { error: ie } = await anna.c.from('page_interests').insert({ page_id: page.id, topic: 'Cykling' });
check('siden kan få egne interesser', !ie, ie?.message);
const { error: ie2 } = await dan.c.from('page_interests').insert({ page_id: page.id, topic: 'Mad' });
check('andre kan ikke ændre sidens interesser', !!ie2);
const intr = await ids('feed_page_kind', { as_page: page.id, post_kind: 'debat', mode: 'interesser' });
check('debat som side følger sidens interesser', intr.includes(deb.id) && !intr.includes(deb2.id), JSON.stringify(intr));
const net = await ids('feed_page_kind', { as_page: page.id, post_kind: 'debat', mode: 'foelger' });
check('debat → Følger som side: sidens netværk', net.includes(deb.id) && !net.includes(deb2.id));

// Moments: sidens eget moment står først som "mig"
await anna.c.from('moments').insert({ author_id: anna.id, page_id: page.id, text: 'Hej fra klubben' });
const { data: rings } = await anna.c.rpc('page_network_rings', { as_page: page.id });
check('moments-rækken: sidens eget moment først', rings?.[0]?.id === page.id && rings?.[0]?.mine === true, JSON.stringify(rings));

// Stop med at følge
const { error: un } = await anna.c.from('page_following').delete().eq('page_id', page.id).eq('followee_user_id', bo.id);
home = await ids('feed_page_home', { as_page: page.id });
check('siden kan stoppe med at følge', !un && !home.includes(boPost.id));

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
