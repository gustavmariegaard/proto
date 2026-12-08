import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import { color, radius, shadow } from '@/theme/tokens';
import { Glass } from './Glass';
import { T } from './T';

type Props<V extends string> = {
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
  /** Beskriver gruppen for skærmlæsere, fx "Vis opslag fra" */
  label: string;
  style?: ViewStyle;
  /** Forældet: alle skift har nu samme udtryk som Hjem (Feed/Sider). Ignoreres. */
  glass?: boolean;
  /** Over video (Flicks): altid mørkt glas med lys tekst, uanset lys/mørk tilstand */
  onDark?: boolean;
};

/**
 * Skift mellem 2–3 visninger. Samme udtryk overalt (som Feed / Sider på Hjem):
 * rund pille af frostet glas med en blød skygge, og den valgte som en rund pille ovenpå.
 */
export function SegmentedControl<V extends string>({ options, value, onChange, label, style, onDark = false }: Props<V>) {
  const glass = true;
  const Wrap = Glass;
  return (
    <Wrap tint={onDark ? 'dark' : undefined} style={(glass ? [s.glass, style] : [s.wrap, style]) as ViewStyle[]}>
    <View style={[s.inner, glass && s.innerGlass]} accessibilityRole="tablist" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={[s.item, glass && s.itemGlass, on && (onDark ? s.onDark : s.on), on && glass && s.onGlass]}
          >
            <T v="captionStrong" c={onDark ? (on ? '#fff' : 'rgba(255,255,255,0.65)') : on ? color.textPrimary : color.textSecondary} numberOfLines={1}>
              {o.label}
            </T>
          </Pressable>
        );
      })}
    </View>
    </Wrap>
  );
}

const s = StyleSheet.create({
  wrap: { height: 52, borderRadius: radius.md, backgroundColor: color.bgSubtle },
  /* Frostet glas som bundmenuen (ingen grå baggrund) */
  /* Jævn skygge hele vejen rundt (ingen forskydning nedad) */
  glass: { height: 40, borderRadius: radius.pill, ...shadow.tabbar, shadowOffset: { width: 0, height: 0 }, shadowRadius: 12 },
  inner: { flex: 1, flexDirection: 'row', gap: 4, padding: 4 },
  innerGlass: { padding: 3 },
  /* Fylder højden præcist (glassets kant + 3 px luft hele vejen rundt), så den valgte står centreret */
  itemGlass: { height: '100%', borderRadius: radius.pill },
  item: { flex: 1, minWidth: 0, height: 44, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  // Mørk tilstand: den valgte er lysere end sporet (ellers ser den ud som et hul)
  on: { backgroundColor: color.segmentOn },
  onDark: { backgroundColor: 'rgba(255,255,255,0.18)' },
  /* På glas: lille skygge, så den valgte ligger oven på (tydelig, også før man ruller) */
  onGlass: { shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
});
