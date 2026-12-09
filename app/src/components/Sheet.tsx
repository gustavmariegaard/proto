import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, darkMode, shadow } from '@/theme/tokens';
import { T } from './T';

/** Animationer af flytning og gennemsigtighed kører på telefonens egen tråd (web understøtter det ikke) */
const NATIVE = Platform.OS !== 'web';

type Size = 'half' | 'full' | 'auto';

/**
 * Web: den synlige del af skærmen (uden tastaturet). På iPhone dækker tastaturet bunden og
 * siden skubbes op, så arket lægges præcis i det synlige område og bliver over tastaturet.
 */
function useVisualViewport(active: boolean) {
  const [vv, setVv] = useState<{ top: number; height: number; keyboard: number } | null>(null);
  useEffect(() => {
    if (!active || Platform.OS !== 'web' || typeof window === 'undefined' || !window.visualViewport) return;
    const v = window.visualViewport;
    const update = () => {
      const keyboard = Math.max(0, window.innerHeight - v.height - v.offsetTop);
      setVv({ top: v.offsetTop, height: v.height, keyboard });
    };
    update();
    v.addEventListener('resize', update);
    v.addEventListener('scroll', update);
    return () => {
      v.removeEventListener('resize', update);
      v.removeEventListener('scroll', update);
      setVv(null);
    };
  }, [active]);
  return vv;
}

/**
 * Den mørke hinde. På web som en gradient (ikke baggrundsfarve): Safari farver ellers
 * browserens top og bund efter faste elementer i kanten, og så bliver de sorte.
 */
// Mørk tilstand: tættere hinde, så det løftede ark står tydeligt frem mod den sorte side
const dimStyle = (opacity: number) => {
  const c = darkMode ? `rgba(0,0,0,${Math.max(opacity, 0.72)})` : `rgba(10,10,10,${opacity})`;
  return Platform.OS === 'web' ? ({ backgroundImage: `linear-gradient(${c}, ${c})` } as object) : { backgroundColor: c };
};

/**
 * Web: laget bag arket får en næsten usynlig tone i appens baggrundsfarve. Safari bruger farven på
 * faste lag i kanten til sin top og bund; med et helt gennemsigtigt lag bliver de sorte.
 */
const edgeTint = Platform.OS === 'web' ? { backgroundColor: hexA(color.bgApp, 0.02) } : null;
/** #rrggbb → rgba(r,g,b,a) */
function hexA(hex: string, a: number) {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

type Props = {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** half = 480 px (som i Figma), full = næsten hele skærmen, auto = så højt som indholdet (små menuer) */
  initialSize?: Size;
  /** Fast nederst, fx et tekstfelt */
  footer?: ReactNode;
  /** Mørk hinde bag arket */
  dim?: boolean;
  /** Styrken af den mørke hinde (standard 0,35 som prototypen) */
  dimOpacity?: number;
  /** Halv højde i px og højst denne andel af skærmen (standard 480 px / 62 %) */
  halfHeight?: number;
  halfMax?: number;
  /** false = børnene ruller selv (fx en FlatList) */
  scroll?: boolean;
  /**
   * Skjul arket midlertidigt (fx mens en profil ligger ovenpå), uden at lukke det:
   * når det vises igen, står det med det samme i samme højde og rulleposition, uden at glide op igen.
   */
  hidden?: boolean;
  children: ReactNode;
};

/**
 * Ark, der glider op nedefra (prototypens Sheet). Træk i håndtaget for at
 * gøre det højere eller lukke det. Tryk udenfor lukker.
 * Afvigelse fra prototypen: standard er "auto" og mørk hinde, fordi appens ark næsten alle er menuer.
 */
export function Sheet({
  open,
  onClose,
  title,
  initialSize = 'auto',
  footer,
  dim = true,
  dimOpacity = 0.35,
  halfHeight = 480,
  halfMax = 0.62,
  scroll = true,
  hidden = false,
  children,
}: Props) {
  const insets = useSafeAreaInsets();
  const { height: H } = useWindowDimensions();
  const [size, setSize] = useState<Size>(initialSize);
  const drag = useRef(new Animated.Value(0)).current;
  const slide = useRef(new Animated.Value(1)).current;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setSize(initialSize);
    drag.setValue(0);
    slide.setValue(1);
    Animated.timing(slide, { toValue: 0, duration: 250, easing: Easing.out(Easing.ease), useNativeDriver: NATIVE }).start();
  }, [open, initialSize, drag, slide]);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (_, g) => drag.setValue(Math.max(g.dy, -40)),
      onPanResponderRelease: (_, g) => {
        const d = g.dy;
        const cur = sizeRef.current;
        Animated.timing(drag, { toValue: 0, duration: 150, useNativeDriver: NATIVE }).start();
        if (cur === 'auto') {
          if (d > 80) closeRef.current();
          return;
        }
        // Et tryk på håndtaget skifter mellem halv og hel højde
        if (Math.abs(d) < 6) setSize((s) => (s === 'half' ? 'full' : 'half'));
        else if (d < -60) setSize('full');
        else if (d > 80) {
          if (cur === 'full') setSize('half');
          else closeRef.current();
        }
      },
      onPanResponderTerminate: () => drag.setValue(0),
    }),
  ).current;

  // Rulleposition huskes, så arket står samme sted, når det vises igen efter at have været skjult
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const scrollY = useRef(0);
  const restore = useRef(false);
  useEffect(() => {
    if (open && hidden) restore.current = true;
  }, [open, hidden]);
  const restoreScroll = () => {
    if (!restore.current || !scrollY.current) return;
    restore.current = false;
    scrollRef.current?.scrollTo({ y: scrollY.current, animated: false });
  };

  const vv = useVisualViewport(open && !hidden);
  // Tastaturet er åbent (web): arket fylder det synlige område over tastaturet, så man kan se, hvad man skriver
  const typing = !!vv && vv.keyboard > 80;
  const visibleH = vv ? vv.height : H;
  const full = visibleH - (typing ? 12 : insets.top + 26);
  const shown: Size = typing && size === 'half' ? 'full' : size;
  const height = shown === 'half' ? Math.min(halfHeight + insets.bottom, H * halfMax) : shown === 'full' ? full : undefined;
  const translateY = Animated.add(drag, slide.interpolate({ inputRange: [0, 1], outputRange: [0, H] }));

  return (
    <Modal visible={open && !hidden} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <View style={[s.layer, vv && { position: 'absolute', left: 0, right: 0, top: vv.top, height: vv.height }]}>
        <Pressable style={[StyleSheet.absoluteFill, edgeTint, dim && dimStyle(dimOpacity)]} onPress={onClose} accessibilityLabel="Luk" />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} enabled={Platform.OS === 'ios'} style={s.avoid} pointerEvents="box-none">
        <Animated.View
          accessibilityViewIsModal
          style={[s.sheet, { height, maxHeight: full, transform: [{ translateY }] }]}
        >
          <View
            {...pan.panHandlers}
            style={s.handle}
            accessibilityRole="button"
            accessibilityLabel={size === 'auto' ? 'Træk ned for at lukke' : size === 'half' ? 'Vis hele arket' : 'Gør arket mindre'}
          >
            <View style={s.bar} />
          </View>
          {title !== undefined && (
            <T v="headingM" style={s.title} accessibilityRole="header">
              {title}
            </T>
          )}
          {scroll ? (
            <ScrollView
              ref={scrollRef}
              onScroll={(e) => {
                scrollY.current = e.nativeEvent.contentOffset.y;
              }}
              scrollEventThrottle={32}
              onContentSizeChange={restoreScroll}
              style={shown === 'auto' ? s.bodyAuto : s.body}
              contentContainerStyle={!footer && shown === 'auto' ? { paddingBottom: typing ? 12 : insets.bottom } : undefined}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
          ) : (
            <View style={shown === 'auto' ? s.bodyAuto : s.body}>{children}</View>
          )}
          {footer && <View style={[s.footer, { paddingBottom: typing ? 10 : Math.max(30, insets.bottom + 8) }]}>{footer}</View>}
        </Animated.View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  layer: { flex: 1, justifyContent: 'flex-end', overflow: 'hidden' },
  avoid: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.sheetBg,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    ...shadow.sheet,
    // Mørk tilstand: tynd kant øverst, så arkets kant ses mod siden
    ...(darkMode ? { borderTopWidth: 1, borderLeftWidth: 1, borderRightWidth: 1, borderColor: color.borderDefault } : null),
  },
  handle: { height: 27, paddingTop: 12, alignItems: 'center', flexShrink: 0 },
  bar: { width: 44, height: 5, borderRadius: 3, backgroundColor: color.borderStrong },
  title: {
    flexShrink: 0,
    paddingHorizontal: 20,
    paddingBottom: 12,
    textAlign: 'center',
    borderBottomWidth: 1,
    borderBottomColor: color.borderDefault,
  },
  body: { flex: 1, minHeight: 0 },
  bodyAuto: { flexGrow: 0, flexShrink: 1 },
  footer: {
    flexShrink: 0,
    borderTopWidth: 1,
    borderTopColor: color.borderDefault,
    backgroundColor: color.sheetBg,
    paddingTop: 10,
    paddingHorizontal: 20,
  },
});
