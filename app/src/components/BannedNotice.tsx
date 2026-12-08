import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '@/lib/session';
import { color } from '@/theme/tokens';
import { Button } from './Button';
import { MintTile } from './CreateFlow';
import { T } from './T';

/** Vises i stedet for appen, når en moderator har udelukket kontoen */
export function BannedNotice() {
  const insets = useSafeAreaInsets();
  const { signOut } = useSession();
  return (
    <View style={[s.root, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
      <View style={s.body}>
        <MintTile icon="ban" size={48} tone="danger" />
        <T v="titleXl" style={s.center} accessibilityRole="header">
          Din konto er udelukket
        </T>
        <T v="bodyS" c={color.textSecondary} style={s.center}>
          En moderator har udelukket din konto, fordi den har overtrådt reglerne for ciircle. Du kan ikke skrive opslag, kommentarer eller beskeder.
        </T>
        <T v="bodyS" c={color.textSecondary} style={s.center}>
          Mener du, det er en fejl, kan du kontakte os via ciircle.
        </T>
      </View>
      <Button variant="secondary" block onPress={signOut}>
        Log ud
      </Button>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, justifyContent: 'space-between', paddingHorizontal: 24, backgroundColor: color.bgApp },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  center: { textAlign: 'center' },
});
