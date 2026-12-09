import { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import { color, radius } from '@/theme/tokens';

const NATIVE = Platform.OS !== 'web';

/** En rolig, pulserende flade i appens farver, mens indholdet hentes */
function usePulse() {
  const v = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(v, { toValue: 0.55, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return v;
}

function Bar({ w, h = 12, r = 6, style }: { w: number | `${number}%`; h?: number; r?: number; style?: ViewStyle }) {
  return <View style={[{ width: w, height: h, borderRadius: r, backgroundColor: color.bgSubtle }, style]} />;
}

/** Pladsholder for et opslagskort (samme form som PostCard) */
export function PostSkeleton({ count = 3 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <Animated.View style={{ gap: 14, opacity: pulse }} accessibilityLabel="Henter opslag" accessibilityRole="progressbar">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={s.card}>
          <View style={s.head}>
            <View style={s.avatar} />
            <View style={{ gap: 6, flex: 1 }}>
              <Bar w="45%" h={13} />
              <Bar w="30%" h={10} />
            </View>
          </View>
          <Bar w="92%" />
          <Bar w="70%" />
          {i === 0 && <View style={s.media} />}
          <View style={s.actions}>
            {[0, 1, 2, 3].map((k) => (
              <View key={k} style={s.pill} />
            ))}
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

/** Pladsholder for rækker (samtaler, notifikationer, personer) */
export function RowSkeleton({ count = 6 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <Animated.View style={{ gap: 8, opacity: pulse }} accessibilityLabel="Henter" accessibilityRole="progressbar">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={s.row}>
          <View style={s.avatar} />
          <View style={{ gap: 6, flex: 1 }}>
            <Bar w={i % 2 ? '55%' : '40%'} h={13} />
            <Bar w={i % 2 ? '75%' : '85%'} h={10} />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  card: { gap: 10, padding: 14, borderWidth: 1, borderColor: color.borderDefault, borderRadius: radius.xl, backgroundColor: color.bgSurface },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 2 },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: color.bgSubtle },
  media: { height: 180, borderRadius: radius.md, backgroundColor: color.bgSubtle },
  actions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  pill: { width: 44, height: 36, borderRadius: 18, backgroundColor: color.bgSubtle },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 4 },
});
