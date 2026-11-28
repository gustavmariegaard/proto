import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { MintTile } from '@/components/CreateFlow';
import { Choice, parts, RadioDot } from '@/components/CreateParts';
import type { IconName } from '@/components/Icon';
import { MoreScreen } from '@/components/MoreParts';
import { Sheet } from '@/components/Sheet';
import { T } from '@/components/T';
import { TextField } from '@/components/TextField';
import { loadMyPages, pageRoles, roleLabel, switchTo, useActingAs, type PageRole } from '@/lib/actingAs';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { color, radius } from '@/theme/tokens';

type Member = { user_id: string; role: PageRole; name: string; username: string; avatar_path: string | null };
type Person = { id: string; name: string; username: string; avatar_path: string | null };

const roleIcon: Record<PageRole, IconName> = { admin: 'settings', redaktoer: 'edit', moderator: 'eye' };

/** Fejlbeskeder fra databasen er allerede på dansk; ellers en generel tekst */
const say = (e: { message?: string } | null | undefined, fallback: string) => (e?.message && /[æøå]|siden|personen|administrator/i.test(e.message) ? e.message : fallback);

/**
 * Roller og adgang (som på Facebook): hvem der står bag siden, og hvad de må.
 * Admin tilføjer personer, ændrer roller og fjerner personer. Alle kan forlade siden (undtagen den sidste admin).
 */
export default function PageRoles() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const me = useMe();
  const { acting } = useActingAs(me.id);
  const [page, setPage] = useState<{ name: string; avatar_path: string | null; my_role: PageRole | null } | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [invited, setInvited] = useState<Member[]>([]);
  const [toast, setToast] = useState('');

  const load = useCallback(async () => {
    const [{ data: p }, { data: m }] = await Promise.all([
      supabase.from('page_cards').select('name, avatar_path, my_role').eq('id', id).maybeSingle(),
      supabase.rpc('page_members', { page: id }),
    ]);
    setPage(p as typeof page);
    setMembers((m ?? []) as Member[]);
    // Ventende invitationer (kun synlige for administratorer)
    const { data: inv } = await supabase.rpc('page_pending_invites', { page: id });
    setInvited((inv ?? []) as Member[]);
  }, [id]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const withdraw = async (m: Member) => {
    setInvited((l) => l.filter((x) => x.user_id !== m.user_id));
    const { error: e } = await supabase.from('page_invites').delete().eq('page_id', id).eq('user_id', m.user_id);
    if (e) {
      setError('Invitationen kunne ikke trækkes tilbage. Prøv igen.');
      load();
    } else setToast(`Invitationen til ${m.name.split(' ')[0]} er trukket tilbage`);
  };
  useEffect(() => {
    load();
  }, [load]);

  const isAdmin = page?.my_role === 'admin';
  const admins = (members ?? []).filter((m) => m.role === 'admin').length;

  const leave = async () => {
    setError('');
    const { error: e } = await supabase.from('page_admins').delete().eq('page_id', id).eq('user_id', me.id);
    if (e) return setError(say(e, 'Du kunne ikke forlade siden. Prøv igen.'));
    if (acting.kind === 'side' && acting.id === id) await switchTo(me.id, null);
    await loadMyPages(me.id);
    router.replace('/profil');
  };

  return (
    <MoreScreen title="Roller og adgang" fallback="/indstillinger">
      {page && (
        <View style={s.head}>
          <Avatar name={page.name} path={page.avatar_path} size="L" />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <T v="headingM" numberOfLines={1}>
              {page.name}
            </T>
            <T v="caption" c={color.textSecondary}>
              {page.my_role ? `Du er ${roleLabel(page.my_role).toLowerCase()} på siden` : 'Du har ingen rolle på siden'}
            </T>
          </View>
        </View>
      )}

      {isAdmin ? (
        <Button variant="accent" icon="user-plus" block onPress={() => setAdding(true)}>
          Invitér person
        </Button>
      ) : (
        page?.my_role && (
          <View style={s.note}>
            <MintTile icon="lock" />
            <T v="bodyS" style={{ flex: 1 }}>
              Kun administratorer kan tilføje personer og ændre roller.
            </T>
          </View>
        )
      )}

      <T v="headingS" accessibilityRole="header" style={{ marginTop: 4 }}>
        Personer med adgang
      </T>
      <View style={s.list}>
        {(members ?? []).map((m, i) => {
          const self = m.user_id === me.id;
          const can = isAdmin || self;
          return (
            <Pressable
              key={m.user_id}
              accessibilityRole={can ? 'button' : undefined}
              accessibilityLabel={`${m.name}, ${roleLabel(m.role)}${self ? ', dig' : ''}`}
              disabled={!can}
              onPress={() => setEditing(m)}
              style={({ pressed }) => [s.row, i > 0 && s.rowLine, pressed && { opacity: 0.8 }]}
            >
              <Avatar name={m.name} path={m.avatar_path} />
              <View style={parts.choiceText}>
                <T v="label" numberOfLines={1}>
                  {m.name}
                  {self ? ' (dig)' : ''}
                </T>
                <T v="caption" c={color.textSecondary} numberOfLines={1}>
                  @{m.username}
                </T>
              </View>
              <View style={[s.pill, m.role === 'admin' && s.pillAdmin]}>
                <T v="captionStrong" c={m.role === 'admin' ? color.accentNoteText : color.textSecondary}>
                  {roleLabel(m.role)}
                </T>
              </View>
            </Pressable>
          );
        })}
      </View>
      {isAdmin && invited.length > 0 && (
        <>
          <T v="headingS" accessibilityRole="header" style={{ marginTop: 4 }}>
            Inviteret
          </T>
          <View style={s.list}>
            {invited.map((m, i) => (
              <View key={m.user_id} style={[s.row, i > 0 && s.rowLine]} accessibilityLabel={`${m.name}, inviteret som ${roleLabel(m.role)}. Venter på svar`}>
                <Avatar name={m.name} path={m.avatar_path} />
                <View style={parts.choiceText}>
                  <T v="label" numberOfLines={1}>
                    {m.name}
                  </T>
                  <T v="caption" c={color.textSecondary} numberOfLines={1}>
                    Venter på svar · {roleLabel(m.role)}
                  </T>
                </View>
                <Pressable accessibilityRole="button" onPress={() => withdraw(m)} hitSlop={8} style={s.withdraw}>
                  <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
                    Træk tilbage
                  </T>
                </Pressable>
              </View>
            ))}
          </View>
        </>
      )}
      {!!error && (
        <T v="bodyS" c={color.danger} accessibilityLiveRegion="polite">
          {error}
        </T>
      )}

      <T v="headingS" accessibilityRole="header" style={{ marginTop: 4 }}>
        Hvad må rollerne?
      </T>
      <View style={s.list}>
        {pageRoles.map((r, i) => (
          <View key={r.value} style={[s.row, i > 0 && s.rowLine]}>
            <MintTile icon={roleIcon[r.value]} />
            <View style={parts.choiceText}>
              <T v="label">{r.label}</T>
              <T v="caption" c={color.textSecondary}>
                {r.hint}
              </T>
            </View>
          </View>
        ))}
      </View>

      <AddSheet
        open={adding}
        pageId={id}
        existing={(members ?? []).map((m) => m.user_id)}
        onClose={() => setAdding(false)}
        onAdded={(name) => {
          setAdding(false);
          setToast(`Invitation sendt til ${name}. ${name} skal godkende den.`);
          load();
        }}
      />
      <MemberSheet
        member={editing}
        pageId={id}
        isAdmin={isAdmin}
        self={editing?.user_id === me.id}
        lastAdmin={editing?.role === 'admin' && admins <= 1}
        onClose={() => setEditing(null)}
        onChanged={() => {
          setEditing(null);
          load();
          loadMyPages(me.id);
        }}
        onLeave={leave}
      />
      {!!toast && (
        <View style={s.toast} accessibilityRole="alert">
          <T v="captionStrong" c={color.textOnAction}>
            {toast}
          </T>
        </View>
      )}
    </MoreScreen>
  );
}

/** Vælg en rolle: samme udtryk som filtrene (mint ikon, titel, kort forklaring og valgprik) */
function RolePicker({ value, onChange }: { value: PageRole; onChange: (r: PageRole) => void }) {
  return (
    <View style={s.choices} accessibilityRole="radiogroup" accessibilityLabel="Rolle">
      {pageRoles.map((r) => (
        <Choice key={r.value} role="radio" on={value === r.value} label={r.label} onPress={() => onChange(r.value)}>
          <MintTile icon={roleIcon[r.value]} />
          <View style={parts.choiceText}>
            <T v="label">{r.label}</T>
            <T v="caption" c={color.textSecondary}>
              {r.hint}
            </T>
          </View>
          <RadioDot on={value === r.value} />
        </Choice>
      ))}
    </View>
  );
}

/** Tilføj person: søg på navn eller brugernavn, vælg personen, vælg rolle */
function AddSheet({ open, pageId, existing, onClose, onAdded }: { open: boolean; pageId: string; existing: string[]; onClose: () => void; onAdded: (name: string) => void }) {
  const me = useMe();
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [picked, setPicked] = useState<Person | null>(null);
  const [role, setRole] = useState<PageRole>('redaktoer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setQuery('');
      setPicked(null);
      setRole('redaktoer');
      setError('');
    }
  }, [open]);

  useEffect(() => {
    const t = setTimeout(async () => {
      const q = query.trim().replace(/^@/, '').replace(/[%_,()*]/g, '');
      if (!q) {
        // Uden søgning: dem du følger
        const { data } = await supabase.from('follows').select('p:profiles!follows_followee_id_fkey(id, name, username, avatar_path)').eq('follower_id', me.id).eq('status', 'accepted').limit(20);
        setPeople(((data ?? []) as any[]).map((r) => r.p).filter(Boolean));
        return;
      }
      const { data } = await supabase.from('profiles').select('id, name, username, avatar_path').or(`name.ilike.%${q}%,username.ilike.%${q}%`).neq('id', me.id).limit(20);
      setPeople((data ?? []) as Person[]);
    }, 200);
    return () => clearTimeout(t);
  }, [query, me.id]);

  const add = async () => {
    if (!picked) return;
    setBusy(true);
    setError('');
    const { error: e } = await supabase.rpc('add_page_member', { page: pageId, username: picked.username, role });
    setBusy(false);
    if (e) return setError(say(e, 'Invitationen kunne ikke sendes. Prøv igen.'));
    onAdded(picked.name.split(' ')[0]);
  };

  const list = people.filter((p) => !existing.includes(p.id));
  return (
    <Sheet open={open} onClose={onClose} title={picked ? `Rolle for ${picked.name.split(' ')[0]}` : 'Invitér person'} dim initialSize={picked ? 'auto' : 'full'}>
      <View style={s.sheet}>
        {picked ? (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel="Vælg en anden person" onPress={() => setPicked(null)} style={s.picked}>
              <Avatar name={picked.name} path={picked.avatar_path} size="S" />
              <View style={parts.choiceText}>
                <T v="label" numberOfLines={1}>
                  {picked.name}
                </T>
                <T v="caption" c={color.textSecondary}>
                  @{picked.username}
                </T>
              </View>
              <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
                Skift
              </T>
            </Pressable>
            <RolePicker value={role} onChange={setRole} />
            {!!error && (
              <T v="bodyS" c={color.danger} accessibilityLiveRegion="polite">
                {error}
              </T>
            )}
            <Button block loading={busy} onPress={add}>
              {`Invitér som ${roleLabel(role).toLowerCase()}`}
            </Button>
          </>
        ) : (
          <>
            <TextField label="Søg efter navn eller brugernavn" showLabel={false} autoCapitalize="none" autoCorrect={false} value={query} onChangeText={setQuery} />
            <View style={s.choices}>
              {list.map((p) => (
                <Choice key={p.id} on={false} label={p.name} onPress={() => setPicked(p)}>
                  <Avatar name={p.name} path={p.avatar_path} />
                  <View style={parts.choiceText}>
                    <T v="label" numberOfLines={1}>
                      {p.name}
                    </T>
                    <T v="caption" c={color.textSecondary} numberOfLines={1}>
                      @{p.username}
                    </T>
                  </View>
                </Choice>
              ))}
              {list.length === 0 && (
                <T v="bodyS" c={color.textSecondary}>
                  {query.trim() ? `Ingen hedder “${query.trim()}”.` : 'Søg efter den person, du vil give adgang til siden.'}
                </T>
              )}
            </View>
          </>
        )}
      </View>
    </Sheet>
  );
}

/** En person på siden: skift rolle eller fjern (admin), eller forlad siden (dig selv) */
function MemberSheet({
  member,
  pageId,
  isAdmin,
  self,
  lastAdmin,
  onClose,
  onChanged,
  onLeave,
}: {
  member: Member | null;
  pageId: string;
  isAdmin: boolean;
  self: boolean;
  lastAdmin: boolean;
  onClose: () => void;
  onChanged: () => void;
  onLeave: () => void;
}) {
  const [role, setRole] = useState<PageRole>('redaktoer');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (member) setRole(member.role);
    setConfirm(false);
    setError('');
  }, [member]);
  if (!member) return null;
  const first = member.name.split(' ')[0];

  const save = async () => {
    setBusy(true);
    setError('');
    const { error: e } = await supabase.from('page_admins').update({ role }).eq('page_id', pageId).eq('user_id', member.user_id);
    setBusy(false);
    if (e) return setError(say(e, 'Rollen kunne ikke ændres. Prøv igen.'));
    onChanged();
  };
  const remove = async () => {
    if (self) return onLeave();
    setBusy(true);
    const { error: e } = await supabase.from('page_admins').delete().eq('page_id', pageId).eq('user_id', member.user_id);
    setBusy(false);
    if (e) return setError(say(e, 'Personen kunne ikke fjernes. Prøv igen.'));
    onChanged();
  };

  return (
    <Sheet open={!!member} onClose={onClose} title={confirm ? undefined : self ? 'Din rolle' : first} dim initialSize="auto">
      {confirm ? (
        <View style={s.confirm}>
          <MintTile icon="user-minus" size={48} tone="danger" />
          <T v="titleL" style={s.center}>
            {self ? 'Forlad siden?' : `Fjern ${first} fra siden?`}
          </T>
          <T v="bodyS" c={color.textSecondary} style={s.center}>
            {self ? 'Du mister adgangen til siden. En administrator kan tilføje dig igen.' : `${first} mister adgangen til siden med det samme.`}
          </T>
          {!!error && (
            <T v="bodyS" c={color.danger} style={s.center}>
              {error}
            </T>
          )}
          <Button variant="danger" block loading={busy} onPress={remove}>
            {self ? 'Forlad siden' : 'Fjern'}
          </Button>
          <Button variant="secondary" block onPress={() => setConfirm(false)}>
            Annullér
          </Button>
        </View>
      ) : (
        <View style={s.sheet}>
          {isAdmin ? (
            <RolePicker value={role} onChange={setRole} />
          ) : (
            <T v="bodyS" c={color.textSecondary}>
              Du er {roleLabel(member.role).toLowerCase()}. {pageRoles.find((r) => r.value === member.role)?.hint}
            </T>
          )}
          {lastAdmin && (
            <T v="caption" c={color.textSecondary}>
              {self ? 'Du er den eneste administrator. Gør en anden til administrator, før du ændrer din egen rolle eller forlader siden.' : 'Siden skal have mindst én administrator.'}
            </T>
          )}
          {!!error && (
            <T v="bodyS" c={color.danger} accessibilityLiveRegion="polite">
              {error}
            </T>
          )}
          {isAdmin && (
            <Button block loading={busy} disabled={role === member.role || (lastAdmin && role !== 'admin')} onPress={save}>
              Gem rolle
            </Button>
          )}
          {!lastAdmin && (
            <Button variant="danger" block onPress={() => setConfirm(true)}>
              {self ? 'Forlad siden' : 'Fjern fra siden'}
            </Button>
          )}
        </View>
      )}
    </Sheet>
  );
}

const s = StyleSheet.create({
  withdraw: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 4 },
  toast: { alignSelf: 'center', marginTop: 8, paddingVertical: 10, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: color.ink900 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, alignSelf: 'stretch' },
  note: { flexDirection: 'row', alignItems: 'center', gap: 12, alignSelf: 'stretch', padding: 12, borderRadius: radius.lg, backgroundColor: color.bgSurface, borderWidth: 1, borderColor: color.borderDefault },
  list: { alignSelf: 'stretch', borderWidth: 1, borderColor: color.borderDefault, borderRadius: radius.xl, backgroundColor: color.bgSurface, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 10, paddingHorizontal: 14 },
  rowLine: { borderTopWidth: 1, borderTopColor: color.borderDefault },
  pill: { paddingVertical: 4, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: color.bgSubtle },
  pillAdmin: { backgroundColor: color.accentNoteBg },
  sheet: { gap: 12, paddingTop: 8, paddingHorizontal: 16, paddingBottom: 24 },
  choices: { gap: 10 },
  picked: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: radius.lg, backgroundColor: color.bgSunken },
  confirm: { alignItems: 'center', gap: 10, paddingTop: 8, paddingHorizontal: 20, paddingBottom: 24 },
  center: { textAlign: 'center' },
});
