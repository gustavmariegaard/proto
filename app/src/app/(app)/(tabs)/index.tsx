import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, RefreshControl, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, Platform } from 'react-native';
import { Glass } from '@/components/Glass';
import { MomentBubble } from '@/components/MomentBubble';
import { PostCard } from '@/components/PostCard';
import { SegmentedControl } from '@/components/SegmentedControl';
import { T } from '@/components/T';
import { TopBar } from '@/components/TopBar';
import { useActingAs } from '@/lib/actingAs';
import { pageNetworkRings, pageRings, personRings, type Ring } from '@/lib/moments';
import { normalize } from '@/lib/posts';
import { readCache, readCacheSync, writeCache } from '@/lib/cache';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import type { PostCard as Post } from '@/lib/types';
import { color, shadow, TAB_SPACE } from '@/theme/tokens';
import { PostSkeleton } from '@/components/Skeleton';

/** Animationer af flytning og gennemsigtighed kører på telefonens egen tråd (web understøtter det ikke) */
const NATIVE = Platform.OS !== 'web';

const PAGE = 20;
type Feed = 'venner' | 'interesser';
/** Feed/Sider-vælgeren: 52 høj + 8 luft under (prototypens .home__switch) */
/**
 * Feed/Sider: 8 px luft over, 40 px kontakt, 4 px under.
 * Indholdet ligger over topbaren, så skyggen aldrig skæres af. Ved rul toner kontakten ud med et lille løft.
 */
const SWITCH_H = 52;

/** Hjem: feed fra dem, du følger, eller fra dine interesser (prototypens Home). */
export default function Home() {
  const me = useMe();
  const params = useLocalSearchParams<{ feed?: string }>();
  const [feed, setFeed] = useState<Feed>(params.feed === 'interesser' ? 'interesser' : 'venner');
  // Som side er siden en selvstændig aktør: dens eget feed (profiler og sider, siden følger), aldrig personens
  const { acting } = useActingAs(me.id);
  const asPage = acting.kind === 'side' ? acting : null;
  // Sidst viste feed vises med det samme ved åbning og opdateres i baggrunden
  const cacheKey = (f: Feed) => (asPage ? `home.page.${asPage.id}.alle` : `home.${me.id}.${f}`);
  const initial = readCacheSync<{ posts: Post[]; rings: Ring[] }>(cacheKey(feed));
  const [posts, setPosts] = useState<Post[] | null>(initial?.posts ?? null);
  const [rings, setRings] = useState<Ring[]>(initial?.rings ?? []);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(true);
  const loadingMore = useRef(false);
  // Som side: ét samlet feed (sidens egne opslag + profiler og sider, siden følger)
  const rpc = asPage ? 'feed_page_all' : feed === 'interesser' ? 'feed_interests' : 'feed_home';
  const rpcArgs = (before: string) => (asPage ? { as_page: asPage.id, before, max_rows: PAGE } : { before, max_rows: PAGE });

  // Vælgeren glider væk, når man ruller ned, og kommer igen, når man ruller op
  const hide = useRef(new Animated.Value(0)).current;
  const hidden = useRef(false);
  const last = useRef(0);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const top = e.nativeEvent.contentOffset.y;
    const delta = top - last.current;
    if (Math.abs(delta) < 6) return;
    const h = delta > 0 && top > 120;
    last.current = top;
    if (h === hidden.current) return;
    hidden.current = h;
    Animated.timing(hide, { toValue: h ? 1 : 0, duration: 250, useNativeDriver: NATIVE }).start();
  };

  const load = useCallback(async () => {
    const [{ data }, r] = await Promise.all([
      supabase.rpc(rpc, rpcArgs(new Date().toISOString())),
      asPage ? pageNetworkRings(asPage.id) : feed === 'interesser' ? pageRings() : personRings(),
    ]);
    const list = ((data ?? []) as Post[]).map(normalize);
    setPosts(list);
    setRings(r);
    setMore(list.length === PAGE);
    writeCache(cacheKey(feed), { posts: list, rings: r });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, feed, me.id, asPage?.id]);

  // Telefon: gemt feed læses asynkront (web har det allerede fra første billede)
  useEffect(() => {
    if (posts !== null) return;
    readCache<{ posts: Post[]; rings: Ring[] }>(cacheKey(feed)).then((c) => {
      if (!c) return;
      setPosts((p) => p ?? c.posts);
      setRings((r) => (r.length ? r : c.rings));
    });
  }, [feed]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // Skift mellem dig og en side: vis straks det gemte feed for den, du nu er
  const actingKey = asPage?.id ?? 'person';
  const firstActing = useRef(actingKey);
  useEffect(() => {
    if (firstActing.current === actingKey) return;
    firstActing.current = actingKey;
    const c = readCacheSync<{ posts: Post[]; rings: Ring[] }>(cacheKey(feed));
    setPosts(c?.posts ?? null);
    setRings(c?.rings ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actingKey]);

  const switchFeed = (f: Feed) => {
    if (f === feed) return;
    const c = readCacheSync<{ posts: Post[]; rings: Ring[] }>(cacheKey(f));
    setPosts(c?.posts ?? null);
    setRings(c?.rings ?? []);
    setFeed(f);
    router.setParams({ feed: f === 'interesser' ? 'interesser' : undefined });
  };

  const loadMore = async () => {
    if (!posts?.length || !more || loadingMore.current) return;
    loadingMore.current = true;
    const { data } = await supabase.rpc(rpc, rpcArgs(posts[posts.length - 1].created_at));
    const list = ((data ?? []) as Post[]).map(normalize);
    setPosts((p) => [...(p ?? []), ...list.filter((x) => !p?.some((y) => y.id === x.id))]);
    setMore(list.length === PAGE);
    loadingMore.current = false;
  };

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  // Nye moments først, sete bagefter
  const isMine = (r: Ring) => !!r.mine;
  const myRing = rings.find(isMine);
  const others = rings.filter((r) => !isMine(r)).sort((a, b) => Number(!a.unseen) - Number(!b.unseen));
  const queue = (myRing ? [myRing, ...others] : others).map((r) => `${r.kind}:${r.id}`).join(',');
  const open = (r: Ring) => router.push({ pathname: '/moment/[id]', params: { id: r.id, type: r.kind, raekke: queue } });

  const header = (
    <View style={s.header}>
      {feed === 'interesser' && !asPage && (
        <View style={s.pages}>
          <T v="caption" c={color.textSecondary}>
            Nyt fra de sider, du følger
          </T>
        </View>
      )}
      {/* Profiler: personers moments med "Dig" først. Sider: moments fra sider, du følger. Som side står siden først. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={s.moments}
        contentContainerStyle={s.momentsContent}
        accessibilityLabel="Moments"
      >
        {asPage ? (
          // Sidens eget moment: "Dig", som på en personlig profil
          <MomentBubble
            name="Dig"
            fullName={asPage.name}
            state={myRing ? 'new' : 'add'}
            plus
            path={asPage.avatar_path}
            onPress={() => (myRing ? open(myRing) : router.push({ pathname: '/ny-moment', params: { side: asPage.id } }))}
            onPlus={() => router.push({ pathname: '/ny-moment', params: { side: asPage.id } })}
          />
        ) : feed === 'venner' && (
          <MomentBubble
            name="Dig"
            fullName={me.name || 'Dig'}
            // Har du et aktivt moment, får "Dig" ringen (som på profilen) – plusset bliver
            state={myRing ? 'new' : 'add'}
            plus
            path={me.avatar_path}
            onPress={() => (myRing ? open(myRing) : router.push('/ny-moment'))}
            onPlus={() => router.push('/ny-moment')}
          />
        )}
        {others.map((r) => (
          <MomentBubble
            key={r.id}
            name={r.handle}
            fullName={r.name}
            path={r.avatar_path}
            state={r.unseen ? 'new' : 'seen'}
            onPress={() => open(r)}
          />
        ))}
      </ScrollView>
    </View>
  );

  return (
    <View style={s.root}>
      <TopBar />
      {/* Over topbaren (z-index), så skyggen om Feed/Sider aldrig skæres af */}
      <View style={{ flex: 1, zIndex: 11 }}>
        <FlatList
          data={posts ?? []}
          keyExtractor={(p) => p.id}
          initialNumToRender={4}
          maxToRenderPerBatch={4}
          windowSize={7}
          removeClippedSubviews={Platform.OS !== 'web'}
          renderItem={({ item }) => <PostCard post={item} feed onRemoved={() => setPosts((l) => l?.filter((x) => x.id !== item.id) ?? null)} />}
          ListHeaderComponent={header}
          ListHeaderComponentStyle={{ marginBottom: 14 }}
          contentContainerStyle={s.list}
          ItemSeparatorComponent={() => <View style={{ height: 14 }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
          onScroll={onScroll}
          scrollEventThrottle={16}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          ListEmptyComponent={
            posts === null ? (
              <PostSkeleton />
            ) : (
              <T v="bodyS" c={color.textSecondary} style={s.empty}>
                {asPage
                  ? 'Følg profiler og sider som siden for at se deres opslag her.'
                  : feed === 'interesser'
                    ? 'Ingen opslag fra dine sider endnu.'
                    : 'Ingen opslag endnu.'}
              </T>
            )
          }
        />
        <Animated.View
          pointerEvents="box-none"
          style={[
            s.switch,
            {
              opacity: hide.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
              transform: [{ translateY: hide.interpolate({ inputRange: [0, 1], outputRange: [0, -10] }) }],
            },
          ]}
        >
          {asPage ? (
            // Som side: ét samlet feed, ingen valg
            <Glass style={s.asPage}>
              <View style={s.asPageIn} accessibilityRole="header">
                <T v="label">Feed</T>
              </View>
            </Glass>
          ) : (
            <SegmentedControl
              glass
              label="Vis opslag fra"
              value={feed}
              onChange={switchFeed}
              options={[
                { value: 'venner', label: 'Feed' },
                { value: 'interesser', label: 'Sider' },
              ]}
            />
          )}
        </Animated.View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bgApp },
  list: { paddingHorizontal: 20, paddingTop: SWITCH_H + 8, paddingBottom: TAB_SPACE },
  header: { gap: 12 },
  switch: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4, zIndex: 5 },
  pages: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  moments: { marginHorizontal: -20 },
  momentsContent: { gap: 6, paddingHorizontal: 16, paddingBottom: 2 },
  empty: { textAlign: 'center', paddingTop: 24 },
  // Samme skygge som Feed/Sider, så den skiller sig fra baggrunden
  asPage: { height: 40, borderRadius: 999, ...shadow.tabbar, shadowOffset: { width: 0, height: 0 }, shadowRadius: 12 },
  asPageIn: { height: '100%', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
});
