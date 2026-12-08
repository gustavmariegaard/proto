import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { activeMoments } from '@/lib/moments';
import { orgLine } from '@/lib/orgNumber';
import { color, radius } from '@/theme/tokens';
import { MintTile } from './CreateFlow';
import { Icon } from './Icon';
import { T } from './T';
import { postsWhere, setFollowPage, type PageCard } from '@/lib/community';
import { markSeen } from '@/lib/moreActivity';
import { canPost, roleLabel, useActingAs } from '@/lib/actingAs';
import { pageFollowingCount, pageFollows, setPageFollow } from '@/lib/pageFollow';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import type { PostCard as Post } from '@/lib/types';
import { AccountSwitcher } from './AccountSwitcher';
import { Button } from './Button';
import { Glass } from './Glass';
import { IconButton } from './IconButton';
import { ProfileBadge, ProfileCard } from './ProfileCard';
import { ProfilePosts } from './ProfilePosts';

type Props = {
  page: PageCard;
  /** Du bruger appen som siden (Profil-fanen): skift-knap ved navnet og knapper til at lave nyt */
  acting?: boolean;
  onChanged?: () => void;
};

/**
 * En side vist med samme profilkort som personer, men tilpasset:
 * "Side"-mærke, "Bekræftet" med CVR-/organisationsnummer, kategori, tallene Opslag og Følgere,
 * moment-ring og fanerne Opslag · Debat · Flicks (sider har adgang til alt undtagen Torvet, Grupper og Udvid cirkel).
 * - Besøgende: Følg og Besked.
 * - Admin, der bruger appen som sig selv: "Skift til siden" og "Rediger side".
 * - Som siden: navnet skifter profil, og knapperne laver nyt opslag og moment som siden.
 */
export function PageProfile({ page, acting = false, onChanged }: Props) {
  const me = useMe();
  const { pages, switchTo, acting: actingAs } = useActingAs(me.id);
  // Bruger du appen som en (anden) side, følger du som siden
  const asPage = actingAs.kind === 'side' && actingAs.id !== page.id ? actingAs : null;
  const [followingCount, setFollowingCount] = useState(0);
  const [posts, setPosts] = useState<Post[]>([]);
  const [followers, setFollowers] = useState(page.followers);
  const [following, setFollowing] = useState(page.i_follow);
  const [switching, setSwitching] = useState(false);
  const [moments, setMoments] = useState({ any: false, seen: true });

  const load = useCallback(async () => {
    markSeen(page.id);
    const [list, ms, fc] = await Promise.all([postsWhere('page_id', page.id), activeMoments(page.id, 'side'), pageFollowingCount(page.id)]);
    setPosts(list);
    setFollowingCount(fc);
    setMoments({ any: ms.length > 0, seen: ms.every((m) => m.seen) });
  }, [page.id]);
  useFocusEffect(
    useCallback(() => {
      load();
      setFollowers(page.followers);
      if (asPage) pageFollows(asPage.id, { pageId: page.id }).then(setFollowing);
      else setFollowing(page.i_follow);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load, page.followers, page.i_follow, asPage?.id]),
  );

  const toggle = async () => {
    setFollowing(!following);
    setFollowers((n) => n + (following ? -1 : 1));
    if (asPage) await setPageFollow(asPage.id, { pageId: page.id }, !following);
    else await setFollowPage(page.id, me.id, !following);
    onChanged?.();
  };
  // Beskeder til en side går til den, der har oprettet den
  const message = async () => {
    const { data, error } = await supabase.rpc('start_conversation', { member_ids: [page.created_by] });
    if (!error && data) router.push(`/samtale/${data}`);
  };
  const becomePage = async () => {
    const mine = pages.find((p) => p.id === page.id);
    if (!mine) return;
    await switchTo(mine);
    router.navigate('/profil');
  };

  const postCount = posts.filter((p) => !p.group_id && !p.event_id).length;
  const edit = () => router.push({ pathname: '/sider/rediger', params: { id: page.id } });
  const roles = () => router.push({ pathname: '/sider/roller', params: { id: page.id } });
  // Din rolle: Admin og Redaktør skriver og retter, Moderator kan kun se
  const role = page.my_role ?? (page.i_admin ? 'admin' : null);
  const writer = canPost(role);
  // Bekræftet i registret (eller manuelt). "tidligere" = oprettet før kravet om CVR-nummer.
  const verified = !!page.verified_at;
  const live = verified || page.verification === 'tidligere';
  const line = orgLine(page);

  return (
    <>
      <ProfileCard
        name={page.name}
        username={page.handle}
        avatarPath={page.avatar_path}
        ring={moments.any ? (acting || !moments.seen ? 'new' : 'seen') : 'none'}
        onRing={
          moments.any
            ? () => router.push({ pathname: '/moment/[id]', params: { id: page.id, type: 'side' } })
            : acting && writer && live
              ? () => router.push({ pathname: '/ny-moment', params: { side: page.id } })
              : undefined
        }
        plus={acting && writer && live && !moments.any}
        ringLabel={moments.any ? `Se moments fra ${page.name}` : 'Del et moment som siden'}
        onSwitch={acting ? () => setSwitching(true) : undefined}
        badges={
          <>
            <ProfileBadge icon="building">Side</ProfileBadge>
            {verified && <ProfileBadge icon="check" tone="note">Bekræftet</ProfileBadge>}
            {!!page.category.trim() && <ProfileBadge>{page.category.trim()}</ProfileBadge>}
          </>
        }
        bio={page.bio}
        stats={[
          { n: postCount, label: 'Opslag' },
          { n: followers, label: followers === 1 ? 'Følger' : 'Følgere', onPress: () => router.push({ pathname: '/forbindelser', params: { side: page.handle } }) },
          // Hvem siden selv følger (profiler og sider)
          { n: followingCount, label: 'Følger', onPress: () => router.push({ pathname: '/forbindelser', params: { side: page.handle, fane: 'foelger' } }) },
        ]}
        corner={
          // Som siden: tandhjulet er appens indstillinger (som på din personlige profil)
          acting ? (
            <Glass style={{ borderRadius: 999 }}>
              <IconButton icon="settings" label="Indstillinger" onPress={() => router.push('/indstillinger')} />
            </Glass>
          ) : undefined
        }
        action={
          acting ? (
            writer ? (
              <Button variant="secondary" icon="edit" onPress={edit} style={{ minHeight: 40, paddingHorizontal: 16 }}>
                Rediger side
              </Button>
            ) : (
              <ProfileBadge icon="lock">{roleLabel(role)}</ProfileBadge>
            )
          ) : undefined
        }
      >
        <View style={s.actions}>
          {acting ? (
            <>
              {writer ? (
                <Button block icon="plus" style={{ flex: 1 }} onPress={() => router.push({ pathname: '/opret', params: { side: page.id } })}>
                  Nyt opslag
                </Button>
              ) : (
                <Button block icon="user" style={{ flex: 1 }} onPress={roles}>
                  Roller
                </Button>
              )}
              <Button variant="secondary" block style={{ flex: 1 }} onPress={() => switchTo(null)}>
                Skift til dig
              </Button>
            </>
          ) : page.i_admin ? (
            <>
              <Button block style={{ flex: 1 }} onPress={becomePage}>
                Skift til siden
              </Button>
              <Button variant="secondary" block style={{ flex: 1 }} onPress={writer ? edit : roles}>
                {writer ? 'Rediger side' : 'Roller'}
              </Button>
            </>
          ) : (
            <>
              <Button variant={following ? 'secondary' : 'primary'} block style={{ flex: 1 }} accessibilityState={{ selected: following }} onPress={toggle}>
                {following ? 'Følger' : asPage ? `Følg som ${asPage.name}` : 'Følg'}
              </Button>
              <Button variant="secondary" block style={{ flex: 1 }} onPress={message}>
                Besked
              </Button>
            </>
          )}
        </View>
      </ProfileCard>

      {/* Til dem, der står bag: status på bekræftelsen */}
      {page.i_admin && !verified && (
        <Pressable accessibilityRole="link" onPress={edit} style={({ pressed }) => [s.banner, pressed && { opacity: 0.85 }]}>
          <MintTile icon={page.verification === 'tidligere' ? 'building' : 'info'} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <T v="headingS">
              {page.verification === 'tidligere' ? 'Bekræft siden med CVR-nummer' : page.verification === 'manuel' ? 'Afventer manuel godkendelse' : 'Siden er ikke bekræftet endnu'}
            </T>
            <T v="caption" c={color.textSecondary}>
              {page.verification === 'tidligere'
                ? 'Sider skal nu have et CVR- eller organisationsnummer. Tilføj det under Rediger side.'
                : page.verification === 'manuel'
                  ? 'Vi godkender nummeret manuelt. Indtil da kan andre ikke se siden, og der kan ikke deles som siden.'
                  : 'Andre kan ikke se siden, før nummeret er bekræftet. Tryk for at bekræfte.'}
            </T>
          </View>
        </Pressable>
      )}
      {!!line && verified && (
        <View style={s.org} accessible accessibilityLabel={`Bekræftet: ${line}`}>
          <Icon name="check" size={14} color={color.green700} stroke={2.5} />
          <T v="caption" c={color.textSecondary} numberOfLines={1} style={{ flexShrink: 1 }}>
            {line}
          </T>
        </View>
      )}

      <ProfilePosts page userId={page.id} posts={posts} own={writer} name={page.name} onChanged={load} />
      {acting && <AccountSwitcher open={switching} onClose={() => setSwitching(false)} />}
    </>
  );
}

const s = StyleSheet.create({
  actions: { flexDirection: 'row', gap: 8 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.xl, borderWidth: 1, borderColor: color.accentBg, backgroundColor: color.bgSurface },
  org: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -6, paddingHorizontal: 4 },
});
