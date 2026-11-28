import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color } from '@/theme/tokens';

/**
 * Lyse kanter øverst og nederst på mørke fuldskærmsvisninger (moments, billeder, opkald).
 * Kun Flicks må have sort top og bund; alle andre steder er telefonens top og bund appens baggrundsfarve.
 */
export function LightEdges() {
  const insets = useSafeAreaInsets();
  return (
    <>
      {insets.top > 0 && <View pointerEvents="none" style={[s.band, { top: 0, height: insets.top }]} />}
      {insets.bottom > 0 && <View pointerEvents="none" style={[s.band, { bottom: 0, height: insets.bottom }]} />}
    </>
  );
}

const s = StyleSheet.create({
  band: { position: 'absolute', left: 0, right: 0, zIndex: 50, backgroundColor: color.bgApp },
});
