import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { IconButton } from '@/components/IconButton';
import { SegmentedControl } from '@/components/SegmentedControl';
import { PageOnlyNotice } from '@/components/PageOnlyNotice';
import { useActingAs } from '@/lib/actingAs';
import { PostCard } from '@/components/PostCard';
import { Screen } from '@/components/Screen';
import { T } from '@/components/T';
import { TopBar } from '@/components/TopBar';
import { TopicsSheet } from '@/components/TopicsSheet';
import { muteInDebate, normalize } from '@/lib/posts';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import type { PostCard as Post } from '@/lib/types';
import { color, radius, TAB_SPACE, TAP } from '@/theme/tokens';

type Interest = { topic: string; active: boolean };

/**
 * Offentlig debat: opslag om dine interesser.
 * Øverst søgefelt og filter-ikon (som Søg og Beskeder). Filteret vælger, hvilke interesser der vises,
 * og "Rediger interesser" tilføjer og fjerner emner. Sider deltager ikke i debatten.
 */
export default function Debate() {
  const me = useMe();
  const { acting } = useActingAs(me.id);
  if (acting.kind === 'side') {
    return (
      <Screen edges={[]} scroll={false}>
        <TopBar />
        <View style={s.pageOnly}>
          <T v="titleXl" accessibilityRole="header">
            Offentlig debat
          </T>
          <PageOnlyNotice
            icon="compass"
            title="Debatten er for personer"
            text="Sider deltager ikke i Offentlig debat. Som side deler du opslag, der vises under Interesser hos dem, der følger siden."
          />
        </View>
      </Screen>
    );
  }
  return <PersonDebate />;
}

function PersonDebate() {
  const me = useMe();
  const [interests, setInterests] = useState<Interest[]>([]);
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [muted, setMuted] = useState<{ id: string; name: string } | null>(null);
  // Skifter ved hver indlæsning, så kortene (stemmer og noter) hentes på ny, når man kommer tilbage
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState(false);
  // Interesser: debatten om dine emner. Følger: det, dit netværk skriver, kommenterer og stemmer på (som Flicks).
  const [mode, setMode] = useState<'interesser' | 'foelger'>('interesser');

  const load = useCallback(async () => {
    const [{ data: i }, { data: p }] = await Promise.all([
      supabase.from('interests').select('topic, active').eq('user_id', me.id).order('topic'),
      supabase.rpc(mode === 'foelger' ? 'feed_debate_network' : 'feed_debate', { before: new Date().toISOString(), max_rows: 50 }),
    ]);
    setInterests((i ?? []) as Interest[]);
    setPosts(((p ?? []) as Post[]).map(normalize));
    setTick((t) => t + 1);
  }, [me.id, mode]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const showAll = async () => {
    setInterests((l) => l.map((x) => ({ ...x, active: true })));
    await supabase.from('interests').update({ active: true }).eq('user_id', me.id);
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
          setPosts(null);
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
        keyExtractor={(p) => `${p.id}-${tick}`}
        contentContainerStyle={s.list}
        ListHeaderComponent={header}
        ListHeaderComponentStyle={{ marginBottom: 14 }}
        ItemSeparatorComponent={() => <View style={{ height: 14 }} />}
        ListEmptyComponent={
          posts === null ? (
            <ActivityIndicator color={color.textPrimary} style={{ marginTop: 24 }} />
          ) : (
            <T v="bodyS" c={color.textSecondary}>
              {mode === 'foelger' ? 'Dem, du følger, har ikke deltaget i debatten endnu.' : 'Ingen opslag om dine interesser lige nu. Prøv at følge flere.'}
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
  pageOnly: { gap: 14, paddingHorizontal: 20 },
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
