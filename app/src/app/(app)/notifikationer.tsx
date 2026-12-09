import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { PageHeader } from '@/components/PageHeader';
import { MintTile } from '@/components/CreateFlow';
import { Icon } from '@/components/Icon';
import { usePush } from '@/lib/webPush';
import { loadMyPages, roleLabel } from '@/lib/actingAs';
import { SmallButton } from '@/components/SmallButton';
import { follow } from '@/lib/profiles';
import { T } from '@/components/T';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import type { NotificationRow } from '@/lib/types';
import { color, radius } from '@/theme/tokens';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RowSkeleton } from '@/components/Skeleton';

type Row = NotificationRow & { event?: { title: string } | null; group?: { name: string } | null };

type InviteState = 'aktiv' | 'godkendt' | 'afvist' | 'trukket';

/** Rollen og evt. udfaldet gemt i detail, fx "redaktoer:godkendt" */
const inviteDetail = (d?: string | null) => {
  const [role, state] = (d ?? '').split(':');
  return { role, state: state as 'godkendt' | 'afvist' | undefined };
};

/** Like, kommentar eller følg givet som en side */
const asPageActor = (n: Row) => (n.type === 'like' || n.type === 'comment' || n.type === 'follow') && !!n.page_id && !!n.page;

/** Teksten efter navnet (prototypen: "Mette Lund kommenterede dit opslag.") */
function sentence(n: Row, requestOpen: boolean, accepted: boolean, invite?: InviteState) {
  const who = n.actor?.name ?? '';
  const page = n.page?.name ?? 'en side';
  switch (n.type) {
    case 'follow':
      // En side, der følger dig (siden er sin egen aktør)
      return `${n.page_id && n.page ? n.page.name : who} begyndte at følge dig.`;
    case 'follow_request':
      return accepted ? `${who} følger dig nu.` : requestOpen ? `${who} vil gerne følge dig.` : `${who} bad om at følge dig.`;
    // Liket eller kommenteret som en side: siden står som afsender
    case 'like':
      return `${n.page_id && n.page ? n.page.name : who} synes godt om dit opslag.`;
    case 'comment':
      return `${n.page_id && n.page ? n.page.name : who} kommenterede dit opslag.`;
    case 'note':
      return 'Læsere har tilføjet kontekst til dit opslag.';
    case 'message':
      return `${who} sendte dig en besked.`;
    case 'group_request':
      return n.group?.name ? `${who} vil være med i ${n.group.name}.` : `${who} vil være med i din gruppe.`;
    case 'event_invite':
      return n.event?.title ? `${who} inviterede dig til ${n.event.title}.` : `${who} inviterede dig til en begivenhed.`;
    case 'mention':
      return `${who} taggede dig i et opslag.`;
    case 'mention_bio':
      return `${who} taggede dig i sin bio.`;
    case 'page_role':
      return `${who} tilføjede dig som ${roleLabel(n.detail).toLowerCase()} på ${page}.`;
    case 'page_invite': {
      const role = roleLabel(inviteDetail(n.detail).role).toLowerCase();
      if (invite === 'godkendt') return `Du er nu ${role} på ${page}.`;
      if (invite === 'afvist') return `Du afviste invitationen til at være ${role} på ${page}.`;
      if (invite === 'trukket') return `Invitationen fra ${who} til ${page} er ikke længere aktiv.`;
      return `${who} inviterer dig til at være ${role} på ${page}.`;
    }
    case 'page_invite_accepted':
      return `${who} er nu ${roleLabel(n.detail).toLowerCase()} på ${page}.`;
    // Fra ciircle (ingen afsender): en anmeldelse, du har lavet, er behandlet
    case 'report_resolved':
      return n.detail === 'fjernet'
        ? 'Tak for din anmeldelse. Vi har fjernet opslaget.'
        : n.detail === 'udelukket'
          ? 'Tak for din anmeldelse. Vi har udelukket brugeren.'
          : 'Tak for din anmeldelse. Vi har set på det, og indholdet bryder ikke reglerne.';
  }
}

/** "Lige nu", "5 min.", "1 time", "2 timer", "I går", "3 dage", ellers dato (som prototypens tider) */
function when(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'Lige nu';
  if (s < 3600) return `${Math.floor(s / 60)} min.`;
  const h = Math.floor(s / 3600);
  if (h < 24) return h === 1 ? '1 time' : `${h} timer`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'I går';
  if (d < 7) return `${d} dage`;
  return new Date(iso).toLocaleDateString('da-DK', { day: 'numeric', month: 'short' });
}

/** Notifikationer: nye øverst, tidligere nedenunder. Åbnes fra klokken i topbaren. Følgeanmodninger besvares her. */
export default function Notifications() {
  const me = useMe();
  const [rows, setRows] = useState<Row[] | null>(null);
  // Ulæste, da listen blev åbnet (vises under "Nye" med prik)
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  // Sider, du har en åben invitation til, og hvad du har svaret her
  const [invites, setInvites] = useState<Set<string>>(new Set());
  const [answered, setAnswered] = useState<Record<string, 'godkendt' | 'afvist' | 'busy'>>({});
  const [inviteError, setInviteError] = useState<Record<string, string>>({});
  // Dem, du følger (eller har bedt om at følge): til "Følg tilbage"
  const [myFollows, setMyFollows] = useState<Record<string, 'accepted' | 'pending'>>({});
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const base = 'id, type, post_id, group_id, event_id, created_at, read_at, actor:profiles!notifications_actor_id_fkey(id, username, name, avatar_path, is_private), event:events(title), group:groups(name)';
    const query = (cols: string) => supabase.from('notifications').select(cols).neq('type', 'message').order('created_at', { ascending: false }).limit(100);
    const [res, { data: req }] = await Promise.all([
      // Med side og rolle ("X tilføjede dig som redaktør på Siden")
      query(`${base}, detail, page_id, page:pages(name, handle, avatar_path)`),
      supabase.from('follows').select('follower_id').eq('followee_id', me.id).eq('status', 'pending'),
    ]);
    // Databasen kender endnu ikke sider på notifikationer: hent uden
    const data = res.error ? (await query(base)).data : res.data;
    const list = (data ?? []) as unknown as Row[];
    setRows(list);
    setFresh((prev) => new Set([...prev, ...list.filter((n) => !n.read_at).map((n) => n.id)]));
    setPending(new Set((req ?? []).map((r) => r.follower_id)));
    // Åbne invitationer til sider og din følge-status for dem, der har fulgt dig
    const followers = [...new Set(list.filter((n) => n.type === 'follow' && n.actor).map((n) => n.actor!.id))];
    const [inv, fol] = await Promise.all([
      list.some((n) => n.type === 'page_invite') ? supabase.from('page_invites').select('page_id').eq('user_id', me.id) : Promise.resolve({ data: [] as { page_id: string }[] }),
      followers.length ? supabase.from('follows').select('followee_id, status').eq('follower_id', me.id).in('followee_id', followers) : Promise.resolve({ data: [] as { followee_id: string; status: string }[] }),
    ]);
    setInvites(new Set(((inv.data ?? []) as { page_id: string }[]).map((r) => r.page_id)));
    setMyFollows(Object.fromEntries(((fol.data ?? []) as { followee_id: string; status: 'accepted' | 'pending' }[]).map((r) => [r.followee_id, r.status])));
    // Alt er set, når listen er åbnet
    await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
  }, [me.id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const answer = async (actorId: string, approve: boolean) => {
    setPending((p) => {
      const n = new Set(p);
      n.delete(actorId);
      return n;
    });
    if (approve) {
      setAccepted((a) => new Set(a).add(actorId));
      await supabase.from('follows').update({ status: 'accepted' }).eq('follower_id', actorId).eq('followee_id', me.id);
    } else await supabase.from('follows').delete().eq('follower_id', actorId).eq('followee_id', me.id);
  };

  const answerInvite = async (n: Row, approve: boolean) => {
    if (!n.page_id) return;
    setAnswered((a) => ({ ...a, [n.id]: 'busy' }));
    setInviteError((e) => ({ ...e, [n.id]: '' }));
    const { error } = await supabase.rpc(approve ? 'accept_page_invite' : 'decline_page_invite', { page: n.page_id });
    if (error) {
      setAnswered((a) => {
        const x = { ...a };
        delete x[n.id];
        return x;
      });
      setInviteError((e) => ({ ...e, [n.id]: error.message || 'Det lykkedes ikke. Prøv igen.' }));
      return;
    }
    setAnswered((a) => ({ ...a, [n.id]: approve ? 'godkendt' : 'afvist' }));
    // Siden dukker op i "Skift profil" med det samme
    if (approve) loadMyPages(me.id);
  };

  const followBack = async (actor: NonNullable<Row['actor']>) => {
    const priv = !!(actor as { is_private?: boolean }).is_private;
    setMyFollows((f) => ({ ...f, [actor.id]: priv ? 'pending' : 'accepted' }));
    const { error } = await follow(me.id, actor.id);
    if (error)
      setMyFollows((f) => {
        const x = { ...f };
        delete x[actor.id];
        return x;
      });
  };

  const inviteState = (n: Row): InviteState | undefined => {
    if (n.type !== 'page_invite') return undefined;
    const local = answered[n.id];
    if (local === 'godkendt' || local === 'afvist') return local;
    const saved = inviteDetail(n.detail).state;
    if (saved) return saved;
    return n.page_id && invites.has(n.page_id) ? 'aktiv' : 'trukket';
  };

  const open = (n: Row) => {
    setFresh((f) => {
      const x = new Set(f);
      x.delete(n.id);
      return x;
    });
    if (n.type === 'group_request' && n.group_id) router.push(`/grupper/${n.group_id}/medlemmer`);
    else if (n.type === 'event_invite' && n.event_id) router.push(`/begivenheder/${n.event_id}`);
    else if ((n.type === 'page_role' || n.type === 'page_invite' || n.type === 'page_invite_accepted') && n.page?.handle) router.push(`/sider/${n.page.handle}`);
    else if (n.post_id) router.push(`/opslag/${n.post_id}`);
    else if (n.type === 'follow' && n.page_id && n.page?.handle) router.push(`/sider/${n.page.handle}`);
    else if (n.actor) router.push(`/bruger/${n.actor.username}`);
  };

  // Afviste og ignorerede anmodninger forsvinder fra listen (som i prototypen)
  const visible = (rows ?? []).filter((n) => !ignored.has(n.id));
  const groups = [
    { id: 'nye', title: 'Nye', items: visible.filter((n) => fresh.has(n.id)) },
    { id: 'tidligere', title: 'Tidligere', items: visible.filter((n) => !fresh.has(n.id)) },
  ].filter((g) => g.items.length > 0);

  const card = (n: Row) => {
    const isRequest = n.type === 'follow_request' && !!n.actor && pending.has(n.actor.id);
    const inv = inviteState(n);
    const text = sentence(n, isRequest, n.type === 'follow_request' && !!n.actor && accepted.has(n.actor.id), inv);
    // "Følg tilbage", når nogen er begyndt at følge dig, og du ikke følger dem
    const fb = n.type === 'follow' && !n.page_id && n.actor && n.actor.id !== me.id ? myFollows[n.actor.id] : undefined;
    const showFollowBack = n.type === 'follow' && !n.page_id && !!n.actor && n.actor.id !== me.id;
    const row = (
      <View style={s.row}>
        {n.type === 'report_resolved' ? (
          <MintTile icon="check" />
        ) : asPageActor(n) ? (
          <Avatar name={n.page!.name} path={n.page!.avatar_path ?? null} />
        ) : (
          <Avatar name={n.actor?.name ?? 'ciircle'} path={n.actor?.avatar_path} />
        )}
        <View style={s.text}>
          <T v="bodyS">{text}</T>
          <T v="caption" c={color.textSecondary}>
            {when(n.created_at)}
          </T>
        </View>
        {showFollowBack &&
          (fb ? (
            <View style={s.following}>
              <T v="label" c={color.textSecondary}>
                {fb === 'pending' ? 'Anmodet' : 'Følger'}
              </T>
            </View>
          ) : (
            <SmallButton dark title="Følg tilbage" onPress={() => followBack(n.actor!)} />
          ))}
        <View style={[s.dot, fresh.has(n.id) && s.dotOn]} accessibilityLabel={fresh.has(n.id) ? 'Ulæst' : undefined} />
      </View>
    );
    if (inv === 'aktiv' || answered[n.id] === 'busy')
      return (
        <View key={n.id} style={s.card}>
          {row}
          {!!inviteError[n.id] && (
            <T v="caption" c={color.danger}>
              {inviteError[n.id]}
            </T>
          )}
          <View style={s.buttons}>
            <Button loading={answered[n.id] === 'busy'} onPress={() => answerInvite(n, true)}>
              Godkend
            </Button>
            <Button variant="secondary" disabled={answered[n.id] === 'busy'} onPress={() => answerInvite(n, false)}>
              Afvis
            </Button>
          </View>
        </View>
      );
    if (isRequest)
      return (
        <View key={n.id} style={s.card}>
          {row}
          <View style={s.buttons}>
            <Button onPress={() => answer(n.actor!.id, true)}>Accepter</Button>
            <Button
              variant="secondary"
              onPress={() => {
                setIgnored((x) => new Set(x).add(n.id));
                answer(n.actor!.id, false);
              }}
            >
              Afvis
            </Button>
            <Button variant="ghost" onPress={() => setIgnored((x) => new Set(x).add(n.id))}>
              Ignorer
            </Button>
          </View>
        </View>
      );
    return (
      <Pressable key={n.id} accessibilityRole="link" onPress={() => open(n)} style={({ pressed }) => [s.card, pressed && { opacity: 0.8 }]}>
        {row}
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={s.root} edges={['bottom']}>
      <PageHeader title="Notifikationer" />
      <ScrollView
        contentContainerStyle={s.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        <PushPrompt />
        {rows === null && <RowSkeleton />}
        {rows && groups.length === 0 && (
          <T v="bodyS" c={color.textSecondary} style={{ textAlign: 'center' }}>
            Du har ingen notifikationer
          </T>
        )}
        {groups.map((g) => (
          <View key={g.id} style={s.list}>
            <T v="headingS" accessibilityRole="header">
              {g.title}
            </T>
            <View style={s.list}>{g.items.map(card)}</View>
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  following: { minHeight: 36, paddingHorizontal: 12, justifyContent: 'center' },
  prompt: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, paddingRight: 8, borderWidth: 1, borderColor: color.accentBg, borderRadius: radius.xl, backgroundColor: color.bgSurface },
  promptBtn: { minHeight: 36, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: color.accent },
  promptX: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  root: { flex: 1, backgroundColor: color.bgApp },
  content: { gap: 14, paddingTop: 4, paddingHorizontal: 20, paddingBottom: 24 },
  list: { gap: 14 },
  card: {
    gap: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: color.borderDefault,
    borderRadius: radius.xl,
    backgroundColor: color.bgSurface,
  },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  text: { flex: 1, minWidth: 0, gap: 3 },
  dot: { width: 10, height: 10, borderRadius: 5, flexShrink: 0 },
  dotOn: { backgroundColor: color.accentHighlight },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

/** Lille kort øverst: slå push til (eller læg appen på hjemmeskærmen). Kan lukkes. */
function PushPrompt() {
  const me = useMe();
  const push = usePush(me.id);
  const [hidden, setHidden] = useState(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('ciircle.pushPrompt') === 'skjult';
    } catch {
      return false;
    }
  });
  if (hidden || (push.state !== 'off' && push.state !== 'needs-install')) return null;
  const hide = () => {
    setHidden(true);
    try {
      localStorage.setItem('ciircle.pushPrompt', 'skjult');
    } catch {}
  };
  const install = push.state === 'needs-install';
  return (
    <View style={s.prompt}>
      <MintTile icon="bell" />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T v="headingS">{install ? 'Få notifikationer på telefonen' : 'Få besked med det samme'}</T>
        <T v="caption" c={color.textSecondary}>
          {install ? 'Læg ciircle på hjemmeskærmen for at få push.' : 'Også når appen er lukket.'}
        </T>
        {!!push.error && (
          <T v="caption" c={color.danger}>
            {push.error}
          </T>
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={install ? () => router.push('/indstillinger/notifikationer') : push.enable}
        style={({ pressed }) => [s.promptBtn, pressed && { opacity: 0.85 }]}
      >
        <T v="label" c={color.textOnHighlight}>
          {install ? 'Sådan' : 'Slå til'}
        </T>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Luk" onPress={hide} hitSlop={8} style={s.promptX}>
        <Icon name="close" size={16} color={color.textSecondary} />
      </Pressable>
    </View>
  );
}
