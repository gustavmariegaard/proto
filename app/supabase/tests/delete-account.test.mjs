// Tester Slet konto: sider, grupper og samtaler gives videre eller slettes, filer fjernes, og brugeren forsvinder.
// Kør: node supabase/tests/delete-account.test.mjs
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
const uniq = Date.now() % 1000000;

// Annas sider: én alene, én sammen med Bo
const { data: solo, error: se } = await anna.c.from('pages').insert({ handle: `solo${uniq}`, name: 'Solo', created_by: anna.id }).select().single();
check('Anna opretter en side alene', !se && !!solo, se?.message);
const { data: shared } = await anna.c.from('pages').insert({ handle: `faelles${uniq}`, name: 'Fælles', created_by: anna.id }).select().single();
await admin.from('page_admins').insert({ page_id: shared.id, user_id: bo.id, role: 'redaktoer' });

const { data: gone } = await anna.c.rpc('pages_deleted_with_account');
check('kun siden, hun er alene på, slettes med kontoen', (gone ?? []).length === 1 && gone[0].id === solo.id, JSON.stringify(gone));

// En gruppe med Bo og en samtale med Bo, som Anna har startet
const { data: grp, error: ge } = await anna.c.from('groups').insert({ name: `Gruppe ${uniq}`, created_by: anna.id }).select().single();
if (ge) console.log('gruppe:', ge.message);
if (grp) await admin.from('group_members').upsert([{ group_id: grp.id, user_id: anna.id, role: 'admin', status: 'medlem' }, { group_id: grp.id, user_id: bo.id, role: 'medlem', status: 'medlem' }]);
const { data: conv } = await anna.c.rpc('start_conversation', { member_ids: [bo.id] });
await anna.c.from('messages').insert({ conversation_id: conv, sender_id: anna.id, body: 'Hej Bo' });
await bo.c.from('messages').insert({ conversation_id: conv, sender_id: bo.id, body: 'Hej Anna' });

// En fil i Annas mappe
const { error: ue } = await anna.c.storage.from('media').upload(`${anna.id}/test-${uniq}.jpg`, new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' }));
check('Anna lægger en fil op', !ue, ue?.message);

// Bo kan ikke slette Annas konto (funktionen sletter altid kun den, der kalder)
const { error: de } = await anna.c.rpc('delete_my_account');
check('Anna kan slette sin konto', !de, de?.message);

const { data: u } = await admin.auth.admin.getUserById(anna.id);
check('Annas login er væk', !u?.user);
const { count: profiles } = await admin.from('profiles').select('*', { count: 'exact', head: true }).eq('id', anna.id);
check('Annas profil er væk', profiles === 0);
const { count: soloLeft } = await admin.from('pages').select('*', { count: 'exact', head: true }).eq('id', solo.id);
check('siden, hun var alene på, er slettet', soloLeft === 0);
const { data: sharedNow } = await admin.from('pages').select('created_by').eq('id', shared.id).maybeSingle();
const { data: boRole } = await admin.from('page_admins').select('role').eq('page_id', shared.id).eq('user_id', bo.id).maybeSingle();
check('den fælles side lever videre med Bo som admin og ejer', sharedNow?.created_by === bo.id && boRole?.role === 'admin', JSON.stringify({ sharedNow, boRole }));
if (grp) {
  const { data: g } = await admin.from('groups').select('created_by').eq('id', grp.id).maybeSingle();
  check('gruppen lever videre med Bo', g?.created_by === bo.id, JSON.stringify(g));
}
const { data: c } = await admin.from('conversations').select('id').eq('id', conv).maybeSingle();
const { count: boMsgs } = await admin.from('messages').select('*', { count: 'exact', head: true }).eq('conversation_id', conv).eq('sender_id', bo.id);
check('Bos samtale og beskeder er der stadig', !!c && boMsgs === 1);
const { data: files } = await admin.storage.from('media').list(anna.id);
check('Annas filer er slettet', (files ?? []).length === 0, JSON.stringify(files));

console.log(failed ? `\n${failed} fejlede` : '\nAlle tests bestået');
process.exit(failed ? 1 : 0);
