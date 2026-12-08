// Tester invitationer til roller på sider: invitér, godkend, afvis, træk tilbage og rettigheder.
// Kør: node supabase/tests/page-invites.test.mjs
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
const cille = await user('Cille Dal', 'cille');
const dan = await user('Dan Ravn', 'dan');
const { data: page } = await anna.c.from('pages').insert({ handle: `inv${Date.now() % 100000}`, name: 'Invitationsklubben', created_by: anna.id }).select().single();
// Sider skal bekræftes med CVR-nummer (gøres af Edge Function "cvr" med service role)
if (page) await admin.from('pages').update({ verification: 'register', verified_at: new Date().toISOString() }).eq('id', page.id);

// Invitér: ingen rolle endnu, men en invitation og en notifikation
const { error: i1 } = await anna.c.rpc('add_page_member', { page: page.id, username: bo.username, role: 'redaktoer' });
check('Admin kan invitere', !i1, i1?.message);
const { count: m0 } = await admin.from('page_admins').select('*', { count: 'exact', head: true }).eq('page_id', page.id).eq('user_id', bo.id);
check('Den inviterede har ikke en rolle endnu', m0 === 0);
const { data: binv } = await bo.c.from('page_invites').select('role').eq('page_id', page.id);
check('Den inviterede kan se sin invitation', binv?.[0]?.role === 'redaktoer', JSON.stringify(binv));
const { data: cinv } = await cille.c.from('page_invites').select('*').eq('page_id', page.id);
check('Andre kan ikke se invitationen', (cinv ?? []).length === 0);
const { data: pend } = await anna.c.rpc('page_pending_invites', { page: page.id });
check('Admin ser ventende invitationer', pend?.length === 1 && pend[0].user_id === bo.id, JSON.stringify(pend));
const { data: n1 } = await admin.from('notifications').select('type, detail').eq('user_id', bo.id).eq('page_id', page.id);
check('Notifikation af typen page_invite', n1?.[0]?.type === 'page_invite' && n1[0].detail === 'redaktoer', JSON.stringify(n1));
const { error: ins } = await bo.c.from('page_invites').insert({ page_id: page.id, user_id: bo.id, role: 'admin', invited_by: bo.id });
check('Man kan ikke selv lave en invitation', !!ins);
const { error: acc0 } = await cille.c.rpc('accept_page_invite', { page: page.id });
check('Man kan ikke godkende uden invitation', !!acc0);

// Ny invitation til samme person erstatter den gamle (kun én notifikation)
await anna.c.rpc('add_page_member', { page: page.id, username: bo.username, role: 'moderator' });
const { data: n2 } = await admin.from('notifications').select('detail').eq('user_id', bo.id).eq('type', 'page_invite').eq('page_id', page.id);
check('Ny invitation erstatter den gamle', n2?.length === 1 && n2[0].detail === 'moderator', JSON.stringify(n2));

// Godkend
const { data: role, error: acc } = await bo.c.rpc('accept_page_invite', { page: page.id });
check('Bo godkender og får rollen', !acc && role === 'moderator', acc?.message);
const { data: brole } = await admin.from('page_admins').select('role').eq('page_id', page.id).eq('user_id', bo.id).single();
check('Rollen er gemt', brole?.role === 'moderator');
const { count: left } = await admin.from('page_invites').select('*', { count: 'exact', head: true }).eq('page_id', page.id).eq('user_id', bo.id);
check('Invitationen er væk efter godkendelse', left === 0);
const { data: n3 } = await admin.from('notifications').select('detail').eq('user_id', bo.id).eq('type', 'page_invite').eq('page_id', page.id).single();
check('Notifikationen husker svaret', n3?.detail === 'moderator:godkendt', JSON.stringify(n3));
const { data: n4 } = await admin.from('notifications').select('type, actor_id').eq('user_id', anna.id).eq('type', 'page_invite_accepted');
check('Admin får besked om godkendelsen', n4?.[0]?.actor_id === bo.id, JSON.stringify(n4));
const { error: again } = await anna.c.rpc('add_page_member', { page: page.id, username: bo.username, role: 'admin' });
check('Medlemmer kan ikke inviteres igen', !!again);
const { error: modinv } = await bo.c.rpc('add_page_member', { page: page.id, username: dan.username, role: 'moderator' });
check('Kun admin kan invitere', !!modinv);

// Afvis
await anna.c.rpc('add_page_member', { page: page.id, username: cille.username, role: 'admin' });
const { error: dec } = await cille.c.rpc('decline_page_invite', { page: page.id });
const { count: cm } = await admin.from('page_admins').select('*', { count: 'exact', head: true }).eq('page_id', page.id).eq('user_id', cille.id);
const { data: n5 } = await admin.from('notifications').select('detail').eq('user_id', cille.id).eq('type', 'page_invite').single();
check('Cille afviser: ingen rolle, svaret huskes', !dec && cm === 0 && n5?.detail === 'admin:afvist', dec?.message ?? JSON.stringify(n5));

// Træk tilbage
await anna.c.rpc('add_page_member', { page: page.id, username: dan.username, role: 'redaktoer' });
const { data: other } = await bo.c.from('page_invites').delete().eq('page_id', page.id).eq('user_id', dan.id).select();
check('Moderator kan ikke trække en invitation tilbage', (other ?? []).length === 0);
const { data: wd, error: wde } = await anna.c.from('page_invites').delete().eq('page_id', page.id).eq('user_id', dan.id).select();
check('Admin kan trække invitationen tilbage', !wde && wd?.length === 1, wde?.message);
const { error: late } = await dan.c.rpc('accept_page_invite', { page: page.id });
check('En tilbagetrukket invitation kan ikke godkendes', !!late);

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
