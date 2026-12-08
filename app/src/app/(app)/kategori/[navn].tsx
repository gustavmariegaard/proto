import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MintTile } from '@/components/CreateFlow';
import { Icon } from '@/components/Icon';
import { PageHeader } from '@/components/PageHeader';
import { PostCard } from '@/components/PostCard';
import { SegmentedControl } from '@/components/SegmentedControl';
import { SmallButton } from '@/components/SmallButton';
import { T } from '@/components/T';
import { normalize } from '@/lib/posts';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { fmtNumber } from '@/lib/time';
import type { PostCard as Post } from '@/lib/types';
import { color, radius } from '@/theme/tokens';

const PAGE = 20;
type Kind = 'debat' | 'feed';

/**
 * En kategori: alle opslag i kategorien (debat og almindelige opslag), nyeste først.
 * Åbnes ved tryk på en kategori under et opslag; tilbage-pilen fører til det sted, man kom fra.
 */
export default function Category() {
  const { navn } = useLocalSearchParams<{ navn: string }>();
  const name = String(navn ?? '');
  const me = useMe();
  const insets = useSafeAreaInsets();
  const [counts, setCounts] = useState<{ debat: number; feed: number } | null>(null);
  const [flicks, setFlicks] = useState(0);
  const [kind, setKind] = useState<Kind>('debat');
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [more, setMore] = useState(false);
  const loadingMore = useRef(false);
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  // Tal, om du følger kategorien, og om der også er flicks
  useEffect(() => {
    if (!name) return;
    (async () => {
      const [{ data: c }, { data: i }, { count: f }] = await Promise.all([
        supabase.rpc('category_counts', { category: name }),
        supabase.from('interests').select('topic').eq('user_id', me.id),
        supabase.from('posts').select('id', { count: 'exact', head: true }).eq('kind', 'flick').contains('tags', [name]),
      ]);
      const rows = (c ?? []) as { kind: Kind; n: number }[];
      const n = { debat: Number(rows.find((r) => r.kind === 'debat')?.n ?? 0), feed: Number(rows.find((r) => r.kind === 'feed')?.n ?? 0) };
      setCounts(n);
      // Start på den slags, der findes (debat først)
      setKind(n.debat > 0 || n.feed === 0 ? 'debat' : 'feed');
      setFollowing(((i ?? []) as { topic: string }[]).some((x) => x.topic.toLowerCase() === name.toLowerCase()));
      setFlicks(f ?? 0);
    })();
  }, [name, me.id]);

  const load = useCallback(async () => {
    if (!name || !counts) return;
    const { data } = await supabase.rpc('feed_category', { category: name, kind, before: new Date().toISOString(), max_rows: PAGE });
    const list = ((data ?? []) as Post[]).map(normalize);
    setPosts(list);
    setMore(list.length === PAGE);
  }, [name, kind, counts]);
  useEffect(() => {
    setPosts(null);
    load();
  }, [load]);

  const loadMore = async () => {
    if (!posts?.length || !more || loadingMore.current) return;
    loadingMore.current = true;
    const { data } = await supabase.rpc('feed_category', { category: name, kind, before: posts[posts.length - 1].created_at, max_rows: PAGE });
    const list = ((data ?? []) as Post[]).map(normalize);
    setPosts((p) => [...(p ?? []), ...list.filter((x) => !p?.some((y) => y.id === x.id))]);
    setMore(list.length === PAGE);
    loadingMore.current = false;
  };

  // Følg kategorien = den bliver en af dine interesser (samme som Rediger interesser)
  const toggleFollow = async () => {
    if (following === null) return;
    setBusy(true);
    if (following) {
      const { data: rows } = await supabase.from('interests').select('topic').eq('user_id', me.id);
      const match = ((rows ?? []) as { topic: string }[]).filter((x) => x.topic.toLowerCase() === name.toLowerCase()).map((x) => x.topic);
      if (match.length) await supabase.from('interests').delete().eq('user_id', me.id).in('topic', match);
      setFollowing(false);
    } else {
      await supabase.from('interests').upsert({ user_id: me.id, topic: name, active: true });
      setFollowing(true);
    }
    setBusy(false);
  };

  const total = counts ? counts.debat + counts.feed : null;
  const both = !!counts && counts.debat > 0 && counts.feed > 0;

  const header = (
    <View style={s.head}>
      <View style={s.top}>
        <MintTile icon="compass" size={48} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T v="titleL" numberOfLines={2}>
            {name}
          </T>
          <T v="caption" c={color.textSecondary}>
            {total === null ? ' ' : `Opslag i kategorien ${name} · ${fmtNumber(total)} ${total === 1 ? 'opslag' : 'opslag'}`}
          </T>
        </View>
        {following !== null && (
          <SmallButton title={following ? 'Følger' : 'Følg'} dark={!following} onPress={() => !busy && toggleFollow()} />
        )}
      </View>
      {both && (
        <SegmentedControl
          glass
          label="Vis i kategorien"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'debat', label: 'Debat' },
            { value: 'feed', label: 'Opslag' },
          ]}
        />
      )}
      {flicks > 0 && (
        <Pressable
          accessibilityRole="link"
          onPress={() => router.push({ pathname: '/flicks/tag/[tag]', params: { tag: name } })}
          style={({ pressed }) => [s.flicks, pressed && { opacity: 0.85 }]}
        >
          <Icon name="clip" size={18} />
          <T v="label" style={{ flex: 1 }}>
            Se flicks i kategorien
          </T>
          <T v="caption" c={color.textSecondary}>
            {fmtNumber(flicks)}
          </T>
          <Icon name="chevron-right" size={16} color={color.textSecondary} />
        </Pressable>
      )}
    </View>
  );

  return (
    <View style={s.root}>
      <PageHeader title={name || 'Kategori'} />
      <FlatList
        data={posts ?? []}
        keyExtractor={(p) => p.id}
        initialNumToRender={4}
        maxToRenderPerBatch={4}
        windowSize={7}
        removeClippedSubviews={Platform.OS !== 'web'}
        contentContainerStyle={[s.list, { paddingBottom: 32 + insets.bottom }]}
        ListHeaderComponent={header}
        ListHeaderComponentStyle={{ marginBottom: 14 }}
        ItemSeparatorComponent={() => <View style={{ height: 14 }} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        renderItem={({ item }) => <PostCard post={item} onRemoved={() => setPosts((l) => l?.filter((x) => x.id !== item.id) ?? null)} />}
        ListEmptyComponent={
          posts === null ? (
            <ActivityIndicator color={color.textPrimary} style={{ marginTop: 24 }} />
          ) : (
            <T v="bodyS" c={color.textSecondary} style={{ textAlign: 'center', marginTop: 16 }}>
              Der er ingen opslag i kategorien endnu.
            </T>
          )
        }
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bgApp },
  list: { paddingHorizontal: 20, paddingTop: 4 },
  head: { gap: 14 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flicks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: color.borderDefault,
    borderRadius: radius.lg,
    backgroundColor: color.bgSurface,
  },
});
