import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { FlickGrid } from '@/components/FlickGrid';
import { PageHeader } from '@/components/PageHeader';
import { T } from '@/components/T';
import { normalize } from '@/lib/posts';
import { supabase } from '@/lib/supabase';
import { fmtNumber } from '@/lib/time';
import type { PostCard } from '@/lib/types';
import { color, radius } from '@/theme/tokens';

/** En kategori på Flicks: antal og alle flicks i kategorien (nyeste først), som et afrundet gitter med appens marginer */
export default function FlickTag() {
  const { tag } = useLocalSearchParams<{ tag: string }>();
  const [flicks, setFlicks] = useState<PostCard[] | null>(null);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!tag) return;
    supabase
      .from('post_cards')
      .select('*', { count: 'exact' })
      .eq('kind', 'flick')
      .contains('tags', [tag])
      .order('created_at', { ascending: false })
      .limit(90)
      .then(({ data, count: n }) => {
        setFlicks(((data ?? []) as PostCard[]).map(normalize));
        setCount(n ?? data?.length ?? 0);
      });
  }, [tag]);

  return (
    <View style={s.root}>
      <PageHeader title={tag ?? 'Kategori'} />
      <ScrollView contentContainerStyle={s.content}>
        <View style={s.head}>
          <T v="bodyS" c={color.textSecondary}>
            {count === null ? ' ' : count === 1 ? '1 flick' : `${fmtNumber(count)} flicks`}
          </T>
        </View>
        {flicks === null ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={color.textPrimary} />
        ) : flicks.length === 0 ? (
          <View style={s.empty}>
            <T v="bodyS" c={color.textSecondary} style={{ textAlign: 'center' }}>
              Ingen flicks i kategorien {tag} endnu.
            </T>
          </View>
        ) : (
          <FlickGrid flicks={flicks} />
        )}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bgApp },
  // Samme marginer som resten af appen (20 px i siderne)
  content: { paddingHorizontal: 20, paddingBottom: 40, gap: 14 },
  head: { gap: 2 },
  empty: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 16, borderWidth: 1, borderStyle: 'dashed', borderColor: color.borderStrong, borderRadius: radius.lg },
});
