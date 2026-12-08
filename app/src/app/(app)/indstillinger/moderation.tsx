import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { AccScreen } from '@/components/AccountParts';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { MintTile } from '@/components/CreateFlow';
import { Sheet } from '@/components/Sheet';
import { T } from '@/components/T';
import { imageSource } from '@/lib/media';
import { reportReasons } from '@/lib/profiles';
import { supabase } from '@/lib/supabase';
import { ago } from '@/lib/time';
import { color, radius } from '@/theme/tokens';

type Report = {
  post_id: string | null;
  profile_id: string | null;
  post_text: string | null;
  post_image: string | null;
  post_media_type: string | null;
  post_kind: string | null;
  author_id: string | null;
  author_name: string | null;
  author_username: string | null;
  author_avatar_path: string | null;
  author_banned: boolean;
  reasons: string[];
  details: string[];
  reporters: number;
  last_at: string;
};
type Action = 'fjern' | 'afvis' | 'udeluk';

const reasonLabel = (r: string) => (r === 'kategori' ? 'Forkert kategori' : (reportReasons.find((x) => x.id === r)?.title ?? r));

/**
 * Moderation (kun for moderatorer, som udpeges i Supabase): anmeldte opslag og profiler samlet,
 * flest anmeldelser først. Skjul opslaget, afvis anmeldelsen eller udeluk brugeren.
 * Den, der anmeldte, får besked, når det er behandlet.
 */
export default function Moderation() {
  const [items, setItems] = useState<Report[] | null>(null);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [confirm, setConfirm] = useState<{ item: Report; action: Action } | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');

  const load = useCallback(async () => {
    const { data: mod } = await supabase.rpc('am_i_moderator');
    setAllowed(mod === true);
    if (mod !== true) return setItems([]);
    const { data } = await supabase.rpc('mod_reports');
    setItems(((data ?? []) as Report[]).map((r) => ({ ...r, reporters: Number(r.reporters) })));
  }, []);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const run = async () => {
    if (!confirm) return;
    setBusy(true);
    const { item, action } = confirm;
    const { error } = await supabase.rpc('mod_resolve', { p_post: item.post_id, p_profile: item.post_id ? null : item.profile_id, action });
    setBusy(false);
    setConfirm(null);
    if (error) return setToast('Det lykkedes ikke. Prøv igen.');
    setItems((l) => (l ?? []).filter((x) => x !== item));
    setToast(action === 'afvis' ? 'Anmeldelsen er afvist' : action === 'fjern' ? 'Opslaget er skjult for alle' : 'Brugeren er udelukket');
    setTimeout(() => setToast(''), 2400);
  };

  const title = (a: Action, item: Report) =>
    a === 'fjern' ? 'Skjul opslaget for alle?' : a === 'udeluk' ? `Udeluk ${item.author_name ?? 'brugeren'}?` : 'Afvis anmeldelsen?';
  const text = (a: Action, item: Report) =>
    a === 'fjern'
      ? 'Opslaget forsvinder for alle, også forfatteren. Dem, der anmeldte det, får besked.'
      : a === 'udeluk'
        ? `${item.author_name ?? 'Brugeren'} kan ikke længere skrive opslag, kommentarer eller beskeder.${item.post_id ? ' Opslaget skjules også.' : ''}`
        : 'Indholdet bliver liggende. Dem, der anmeldte det, får besked om, at vi har set på det.';

  return (
    <AccScreen title="Moderation">
      {allowed === false && (
        <T v="bodyS" c={color.textSecondary}>
          Kun moderatorer har adgang her.
        </T>
      )}
      {items === null && <ActivityIndicator color={color.textPrimary} />}
      {allowed && items && items.length === 0 && (
        <View style={s.empty}>
          <MintTile icon="check" size={48} />
          <T v="headingS">Ingen åbne anmeldelser</T>
          <T v="bodyS" c={color.textSecondary} style={s.center}>
            Nye anmeldelser dukker op her.
          </T>
        </View>
      )}
      {(items ?? []).map((it) => (
        <View key={`${it.post_id ?? ''}-${it.profile_id ?? ''}`} style={s.card}>
          <View style={s.head}>
            <View style={[s.badge, it.reporters > 1 && s.badgeMany]}>
              <T v="captionStrong" c={color.danger}>
                {it.reporters} {it.reporters === 1 ? 'anmeldelse' : 'anmeldelser'}
              </T>
            </View>
            <T v="caption" c={color.textSecondary}>
              {it.post_id ? (it.post_kind === 'debat' ? 'Debatindlæg' : it.post_kind === 'flick' ? 'Flick' : 'Opslag') : 'Profil'} · {ago(it.last_at)}
            </T>
          </View>

          <Pressable
            accessibilityRole="link"
            onPress={() => router.push(it.post_id ? `/opslag/${it.post_id}` : `/bruger/${it.author_username}`)}
            style={({ pressed }) => [s.target, pressed && { opacity: 0.8 }]}
          >
            <Avatar name={it.author_name ?? '?'} path={it.author_avatar_path} size="S" />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <T v="label" numberOfLines={1}>
                {it.author_name ?? 'Slettet bruger'}
                {it.author_banned ? ' · udelukket' : ''}
              </T>
              <T v="caption" c={color.textSecondary} numberOfLines={1}>
                @{it.author_username}
              </T>
              {!!it.post_text && (
                <T v="bodyS" numberOfLines={4} style={{ marginTop: 4 }}>
                  {it.post_text}
                </T>
              )}
            </View>
            {!!it.post_image && it.post_media_type !== 'video' && <Image source={imageSource(it.post_image)} style={s.thumb} contentFit="cover" />}
          </Pressable>

          <View style={s.reasons}>
            {it.reasons.map((r) => (
              <View key={r} style={s.reason}>
                <T v="captionStrong">{reasonLabel(r)}</T>
              </View>
            ))}
          </View>
          {it.details.slice(0, 3).map((d, i) => (
            <T key={i} v="caption" c={color.textSecondary}>
              “{d}”
            </T>
          ))}

          <View style={s.actions}>
            {it.post_id && (
              <Button variant="secondary" style={{ flex: 1 }} onPress={() => setConfirm({ item: it, action: 'fjern' })}>
                Skjul opslaget
              </Button>
            )}
            <Button variant="secondary" style={{ flex: 1 }} onPress={() => setConfirm({ item: it, action: 'afvis' })}>
              Afvis
            </Button>
          </View>
          {!it.author_banned && (
            <Button variant="danger" block onPress={() => setConfirm({ item: it, action: 'udeluk' })}>
              Udeluk brugeren
            </Button>
          )}
        </View>
      ))}

      {!!toast && (
        <View style={s.toast} accessibilityRole="alert">
          <T v="captionStrong" c={color.textOnAction}>
            {toast}
          </T>
        </View>
      )}

      <Sheet open={!!confirm} onClose={() => !busy && setConfirm(null)} initialSize="auto" dim>
        {confirm && (
          <View style={s.confirm}>
            <MintTile icon={confirm.action === 'afvis' ? 'check' : 'flag'} size={48} tone={confirm.action === 'afvis' ? 'mint' : 'danger'} />
            <T v="titleL" style={s.center}>
              {title(confirm.action, confirm.item)}
            </T>
            <T v="bodyS" c={color.textSecondary} style={s.center}>
              {text(confirm.action, confirm.item)}
            </T>
            <Button variant={confirm.action === 'afvis' ? 'primary' : 'danger'} block loading={busy} onPress={run}>
              {confirm.action === 'fjern' ? 'Skjul opslaget' : confirm.action === 'udeluk' ? 'Udeluk' : 'Afvis anmeldelsen'}
            </Button>
            <Button variant="secondary" block disabled={busy} onPress={() => setConfirm(null)}>
              Annullér
            </Button>
          </View>
        )}
      </Sheet>
    </AccScreen>
  );
}

const s = StyleSheet.create({
  empty: { alignItems: 'center', gap: 8, paddingVertical: 32 },
  center: { textAlign: 'center' },
  card: { gap: 10, padding: 14, borderWidth: 1, borderColor: color.borderDefault, borderRadius: radius.xl, backgroundColor: color.bgSurface },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge: { paddingVertical: 3, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: color.dangerTint, borderWidth: 1, borderColor: color.dangerEdge },
  badgeMany: { borderColor: color.danger },
  target: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 10, borderRadius: radius.lg, backgroundColor: color.bgSunken },
  thumb: { width: 56, height: 56, borderRadius: radius.sm },
  reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  reason: { paddingVertical: 3, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: color.bgSubtle },
  actions: { flexDirection: 'row', gap: 8 },
  confirm: { alignItems: 'center', gap: 10, paddingTop: 8, paddingHorizontal: 20, paddingBottom: 24 },
  toast: { alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: color.actionPrimary },
});
