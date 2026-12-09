import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View, Platform } from 'react-native';
import { IconButton } from '@/components/IconButton';
import { SegmentedControl } from '@/components/SegmentedControl';
import { PostCard } from '@/components/PostCard';
import { Screen } from '@/components/Screen';
import { T } from '@/components/T';
import { TopBar } from '@/components/TopBar';
import { TopicsSheet } from '@/components/TopicsSheet';
import { useActingAs } from '@/lib/actingAs';
import { activateAllInterests, listInterests, type Actor } from '@/lib/actorInterests';
import { muteInDebate, normalize } from '@/lib/posts';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import type { PostCard as Post } from '@/lib/types';
import { color, radius, TAB_SPACE, TAP } from '@/theme/tokens';
import { PostSkeleton } from '@/components/Skeleton';
import { readCacheSync, writeCache } from '@/lib/cache';

type Interest = { topic: string; active: boolean };

/**
 * Offentlig debat: opslag om dine interesser.
 * Øverst søgefelt og filter-ikon (som Søg og Beskeder). Filteret vælger, hvilke interesser der vises,
 * og "Rediger interesser" tilføjer og fjerner emner. Sider deltager ikke i debatten.
 */
/** Offentlig debat: personer og sider (som siden skrives og stemmes der som siden) */
export default function Debate() {
  return <PersonDebate />;
}

function PersonDebate() {
  const me = useMe();
  const [interests, setInterests] = useState<Interest[]>([]);
  // Skift mellem Interesser/Følger og mellem dig/side: sidst viste debat vises med det samme og opdateres i baggrunden
  const cacheKey = (m: string, pid: string | null) => `debat.${me.id}.${pid ?? 'p'}.${m}`;
  // (Ikke ved første start: der vides endnu ikke, om man er sig selv eller en side)
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [muted, setMuted] = useState<{ id: string; name: string } | null>(null);
  const [editing, setEditing] = useState(false);
  // Interesser: debatten om dine emner. Følger: det, dit netværk skriver, kommenterer og stemmer på (som Flicks).
  const [mode, setMode] = useState<'interesser' | 'foelger'>('interesser');

  // Som side: sidens egne interesser og sidens netværk (siden er sin egen aktør)
  const { acting } = useActingAs(me.id);
  const pageId = acting.kind === 'side' ? acting.id : null;
  const actor: Actor = pageId ? { kind: 'side', pageId } : { kind: 'person', userId: me.id };

  const load = useCallback(async () => {
    const before = new Date().toISOString();
    const [i, { data: p }] = await Promise.all([
      listInterests(actor),
      pageId
        ? supabase.rpc('feed_page_kind', { as_page: pageId, post_kind: 'debat', mode, before, max_rows: 50 })
        : supabase.rpc(mode === 'foelger' ? 'feed_debate_network' : 'feed_debate', { before, max_rows: 50 }),
    ]);
    setInterests(i as Interest[]);
    const list = ((p ?? []) as Post[]).map(normalize);
    setPosts(list);
    writeCache(cacheKey(mode, pageId), list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.id, mode, pageId]);

  // Skifter man mellem sig selv og en side, vises den rigtige debat (aldrig den forrige aktørs)
  const lastActor = useRef(pageId);
  useEffect(() => {
    if (lastActor.current === pageId) return;
    lastActor.current = pageId;
    setPosts(readCacheSync<Post[]>(cacheKey(mode, pageId)) ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const showAll = async () => {
    setInterests((l) => l.map((x) => ({ ...x, active: true })));
    await activateAllInterests(actor);
    load();
  };

  const undoMute = async () => {
    if (!muted) return;
    await muteInDebate(me.id, muted.id, false);
    setMuted(null);
    load();
  };

  const off = interests.filter((t) => !t.active);

  const header = (
    <View style={s.head}>
      {/* Titel med filter-ikon til højre (samme filter-udtryk som Søg) */}
      <View style={s.titleRow}>
        <T v="titleXl" accessibilityRole="header" style={{ flex: 1 }}>
          Offentlig debat
        </T>
        <IconButton
          icon="sliders"
          label="Rediger interesser"
          dot={off.length > 0}
          // Direkte til dine interesser (som på Flicks)
          onPress={() => setEditing(true)}
        />
      </View>
      <SegmentedControl
        glass
        label="Vis debat fra"
        value={mode}
        onChange={(m) => {
          setPosts(readCacheSync<Post[]>(cacheKey(m, pageId)) ?? null);
          setMode(m);
        }}
        options={[
          { value: 'interesser', label: 'Interesser' },
          { value: 'foelger', label: 'Følger' },
        ]}
      />
      {mode === 'interesser' && off.length > 0 && (
        <View style={s.filtered}>
          <T v="caption" c={color.textSecondary} style={{ flex: 1 }} numberOfLines={1}>
            Viser {interests.length - off.length} af {interests.length} interesser
          </T>
          <Pressable accessibilityRole="button" onPress={showAll} hitSlop={8}>
            <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
              Vis alle
            </T>
          </Pressable>
        </View>
      )}
      {muted && (
        <View style={s.notice} accessibilityRole="alert">
          <T v="bodyS" style={{ flex: 1 }}>
            Du ser ikke længere opslag fra {muted.name} i debatten.
          </T>
          <Pressable accessibilityRole="button" onPress={undoMute} style={s.undo}>
            <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
              Fortryd
            </T>
          </Pressable>
        </View>
      )}
    </View>
  );

  return (
    <Screen edges={[]} scroll={false}>
      <TopBar />
      <FlatList
        data={posts ?? []}
        keyExtractor={(p) => p.id}
        initialNumToRender={4}
        maxToRenderPerBatch={4}
        windowSize={7}
        removeClippedSubviews={Platform.OS !== 'web'}
        contentContainerStyle={s.list}
        ListHeaderComponent={header}
        ListHeaderComponentStyle={{ marginBottom: 14 }}
        ItemSeparatorComponent={() => <View style={{ height: 14 }} />}
        ListEmptyComponent={
          posts === null ? (
            <PostSkeleton />
          ) : (
            <T v="bodyS" c={color.textSecondary}>
              {mode === 'foelger'
                ? pageId
                  ? 'Dem, siden følger, har ikke deltaget i debatten endnu.'
                  : 'Dem, du følger, har ikke deltaget i debatten endnu.'
                : pageId
                  ? interests.some((i) => i.active)
                    ? 'Ingen opslag om sidens interesser lige nu. Tilføj flere interesser til siden.'
                    : 'Siden har ingen interesser endnu. Tryk på ikonet øverst for at vælge, hvad siden vil følge med i.'
                  : 'Ingen opslag om dine interesser lige nu. Prøv at følge flere.'}
            </T>
          )
        }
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
        renderItem={({ item }) => (
          <PostCard
            post={item}
            onRemoved={(why) => {
              if (why === 'muted') {
                setPosts((l) => (l ?? []).filter((p) => p.author_id !== item.author_id));
                setMuted({ id: item.author_id, name: item.author_name });
              } else setPosts((l) => (l ?? []).filter((p) => p.id !== item.id));
            }}
          />
        )}
      />
      <TopicsSheet
        open={editing}
        onClose={() => {
          setEditing(false);
          load();
        }}
      />
    </Screen>
  );
}

const s = StyleSheet.create({
  list: { paddingHorizontal: 20, paddingBottom: TAB_SPACE },
  head: { gap: 14 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginRight: -10 },
  filtered: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: -6, paddingHorizontal: 4 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.borderDefault,
    backgroundColor: color.bgSurface,
  },
  undo: { minHeight: TAP, justifyContent: 'center', paddingHorizontal: 12 },
});
