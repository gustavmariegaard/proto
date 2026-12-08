import { router } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Easing, PanResponder, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMe } from '@/lib/session';
import { useActingAs } from '@/lib/actingAs';
import { color, darkMode, radius, tabbarBar } from '@/theme/tokens';
import { Avatar } from './Avatar';
import { Icon, type IconName } from './Icon';
import { T } from './T';

/** Genveje i Mere-arket, to pr. række, i samme rækkefølge som i prototypen */
/** persons: kun for personer. Som side vises kun Begivenheder og Gemt. */
const tiles: { label: string; icon: IconName; to: string; persons?: boolean }[] = [
  { label: 'Begivenheder', icon: 'calendar', to: '/begivenheder' },
  { label: 'Torvet', icon: 'shop', to: '/torvet', persons: true },
  { label: 'Grupper', icon: 'circles', to: '/grupper', persons: true },
  { label: 'Sider', icon: 'flag', to: '/sider', persons: true },
  { label: 'Gemt', icon: 'bookmark', to: '/gemt' },
  { label: 'Udvid cirkel', icon: 'user-plus', to: '/find-folk', persons: true },
];

/**
 * Mere-arket (prototypens MoreSheet): glider op over Hjem, mens bundmenuen
 * bliver liggende ovenpå. Luk ved at trykke på hinden, trække arket ned
 * eller trykke på håndtaget.
 */
export function MoreSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const { acting, pages, switchTo } = useActingAs(me.id);
  const insets = useSafeAreaInsets();
  const slide = useRef(new Animated.Value(1)).current;
  const drag = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(0)).current;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Arket bliver vist, mens det glider ned igen, og først fjernet bagefter
  const [shown, setShown] = useState(open);
  const native = Platform.OS !== 'web';

  // Sæt startpositionen, før arket tegnes første gang (ellers blinker det helt fremme et øjeblik)
  useLayoutEffect(() => {
    if (!open) return;
    drag.setValue(0);
    slide.setValue(1);
    fade.setValue(0);
    setShown(true);
    Animated.parallel([
      Animated.timing(slide, { toValue: 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: native }),
      Animated.timing(fade, { toValue: 1, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: native }),
    ]).start();
  }, [open, slide, drag, fade, native]);

  // Luk med en kort, blød bevægelse ned
  const close = useCallback(() => {
    Animated.parallel([
      Animated.timing(slide, { toValue: 1, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: native }),
      Animated.timing(fade, { toValue: 0, duration: 180, useNativeDriver: native }),
    ]).start(() => {
      setShown(false);
      closeRef.current();
    });
  }, [slide, fade, native]);
  const closeAnim = useRef(close);
  closeAnim.current = close;

  useEffect(() => {
    if (!open) {
      setShown(false);
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeAnim.current();
      return true;
    });
    let off = () => {};
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeAnim.current();
      window.addEventListener('keydown', onKey);
      off = () => window.removeEventListener('keydown', onKey);
    }
    return () => {
      sub.remove();
      off();
    };
  }, [open]);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 80 || Math.abs(g.dy) < 6) {
          // Fortsæt bevægelsen ned derfra, hvor fingeren slap
          closeAnim.current();
        } else Animated.spring(drag, { toValue: 0, speed: 24, bounciness: 0, useNativeDriver: native }).start();
      },
      onPanResponderTerminate: () => drag.setValue(0),
    }),
  ).current;

  // Hooks skal kaldes før den tidlige return herunder
  if (!open && !shown) return null;

  const go = (to: string) => {
    onClose();
    router.push(to as never);
  };
  const asPage = acting.kind === 'side' ? acting : null;
  const name = asPage ? asPage.name : me.name.trim() || 'Dit navn';
  const translateY = Animated.add(drag, slide.interpolate({ inputRange: [0, 1], outputRange: [0, 700] }));

  return (
    <View style={s.layer}>
      <Animated.View style={[StyleSheet.absoluteFill, s.scrim, { opacity: fade }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessible={false} />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        accessibilityLabel="Mere"
        style={[s.sheet, Platform.OS === 'web' && ({ willChange: 'transform' } as object), { top: insets.top + 24, transform: [{ translateY }] }]}
        pointerEvents="box-none"
      >
        <View style={s.spacer} pointerEvents="none" />
        <ScrollView
          style={s.scroll}
          contentContainerStyle={[s.content, { paddingBottom: tabbarBar(insets.bottom) + 12 }]}
          bounces={false}
        >
          <View {...pan.panHandlers} accessibilityRole="button" accessibilityLabel="Luk Mere" style={s.handle}>
            <View style={s.bar} />
          </View>

          {/*
            Profilkortet. Har du sider, står de som små valg i bunden af kortet (fast højde),
            så man skifter med ét tryk uden at menuen hopper eller får et lag ovenpå.
          */}
          <View style={s.profileCard}>
            <Pressable accessibilityRole="link" onPress={() => go('/profil')} style={({ pressed }) => [s.profileRow, pressed && s.pressed]}>
              <Avatar name={name} path={asPage ? asPage.avatar_path : me.avatar_path} size="M" tone="blue" />
              <View style={s.profileText}>
                <T v="headingS" numberOfLines={1}>
                  {name}
                </T>
                <T v="caption" c={color.textSecondary} numberOfLines={1}>
                  {asPage ? 'Se sidens profil' : 'Se din profil'}
                </T>
              </View>
              <Icon name="chevron-right" size={18} />
            </Pressable>
            {pages.length > 0 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={s.ids}
                contentContainerStyle={s.idsIn}
                accessibilityRole="radiogroup"
                accessibilityLabel="Brug ciircle som"
              >
                <IdChip on={!asPage} name={me.name.split(' ')[0] || me.name} path={me.avatar_path} onPress={() => switchTo(null)} />
                {pages.map((p) => (
                  <IdChip key={p.id} on={asPage?.id === p.id} name={p.name} path={p.avatar_path} page onPress={() => switchTo(p)} />
                ))}
              </ScrollView>
            )}
          </View>

          <View style={s.tiles}>
            {tiles.filter((t) => !asPage || !t.persons).map((t) => (
              <Pressable key={t.to} accessibilityRole="link" onPress={() => go(t.to)} style={({ pressed }) => [s.tile, pressed && s.pressed]}>
                <View style={s.tileIcon}>
                  <Icon name={t.icon} size={20} />
                </View>
                <T v="label" numberOfLines={1}>
                  {t.label}
                </T>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  profileCard: { borderWidth: 1, borderColor: color.borderDefault, borderRadius: radius.lg, backgroundColor: color.sheetCard, overflow: 'hidden' },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  ids: { flexGrow: 0, borderTopWidth: 1, borderTopColor: color.borderDefault },
  idsIn: { gap: 8, paddingVertical: 10, paddingHorizontal: 12 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, maxWidth: 180, paddingLeft: 6, paddingRight: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: color.bgSubtle, backgroundColor: color.bgSubtle },
  // Valgt: dæmpet flade med grøn kant (ikke en skarp hvid knap i mørk tilstand)
  chipOn: { backgroundColor: color.selectedBg, borderWidth: 1, borderColor: darkMode ? color.accent : color.selectedBg },
  /* Ligger over Hjem og topbaren, men under bundmenuen (z-index 20) */
  layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 15 },
  // Gradient i stedet for baggrundsfarve på web: ellers farver Safari sin top og bund sort
  scrim: Platform.OS === 'web' ? ({ backgroundImage: `linear-gradient(${color.scrim}, ${color.scrim})` } as object) : { backgroundColor: color.scrim },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, justifyContent: 'flex-end' },
  spacer: { flexShrink: 1 },
  scroll: {
    flexGrow: 0,
    // Mørk tilstand: løftet flade (lysere end den sorte side) med tynd kant
    backgroundColor: darkMode ? color.sheetBg : color.bgApp,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    ...(darkMode ? { borderTopWidth: 1, borderLeftWidth: 1, borderRightWidth: 1, borderColor: color.borderDefault } : null),
  },
  content: { paddingHorizontal: 20, gap: 12 },
  handle: { height: 24, marginBottom: -10, paddingTop: 10, alignItems: 'center', justifyContent: 'flex-start' },
  bar: { width: 40, height: 4, borderRadius: 2, backgroundColor: color.borderStrong },
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    height: 64,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: color.borderDefault,
    borderRadius: radius.lg,
    backgroundColor: color.bgSurface,
  },
  profileText: { flex: 1, minWidth: 0, gap: 2 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: {
    width: '48%',
    flexGrow: 1,
    flexBasis: '40%',
    height: 88,
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: color.borderDefault,
    borderRadius: radius.lg,
    backgroundColor: color.sheetCard,
  },
  tileIcon: { width: 36, height: 36, borderRadius: radius.sm, backgroundColor: color.avatarBlueBg, alignItems: 'center', justifyContent: 'center' },
  pressed: { transform: [{ scale: 0.98 }] },
});

/** Et lille valg i profilkortet: dig selv eller en af dine sider */
function IdChip({ on, name, path, page, onPress }: { on: boolean; name: string; path: string | null; page?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={page ? `Siden ${name}` : name}
      onPress={onPress}
      style={({ pressed }) => [s.chip, on && s.chipOn, pressed && s.pressed]}
    >
      <Avatar name={name} path={path} size={24} />
      <T v="captionStrong" numberOfLines={1} style={{ flexShrink: 1 }} c={on ? color.selectedFg : color.textPrimary}>
        {name}
      </T>
      {on && <Icon name="check" size={13} color={color.accent} stroke={3} />}
    </Pressable>
  );
}
