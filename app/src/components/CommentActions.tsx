import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, font, radius } from '@/theme/tokens';
import { Button } from './Button';
import { MintTile } from './CreateFlow';
import { Icon, type IconName } from './Icon';
import { Sheet } from './Sheet';
import { T } from './T';

/**
 * Menuen, når man holder fingeren på en kommentar (som på Instagram):
 * "Kopiér tekst" og, hvis man må, "Slet kommentar" med en bekræftelse først.
 */
export function CommentActions({
  open,
  text,
  canDelete,
  onDelete,
  onClose,
}: {
  open: boolean;
  text: string;
  canDelete: boolean;
  onDelete: () => Promise<void> | void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<'menu' | 'delete'>('menu');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setStep('menu');
      setBusy(false);
    }
  }, [open]);

  const copy = async () => {
    try {
      if (Platform.OS === 'web') await navigator.clipboard.writeText(text);
    } catch {
      /* Ingen adgang til udklipsholderen */
    }
    onClose();
  };
  const remove = async () => {
    setBusy(true);
    await onDelete();
    setBusy(false);
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} dim initialSize="auto">
      <View style={[s.wrap, { paddingBottom: 16 + insets.bottom }]}>
        {step === 'menu' && (
          <>
            {!!text && Platform.OS === 'web' && (
              <View style={s.card}>
                <Row icon="link" label="Kopiér tekst" onPress={copy} />
              </View>
            )}
            {canDelete && (
              <View style={s.card}>
                <Row icon="close" label="Slet kommentar" hint="Du bliver spurgt først" danger onPress={() => setStep('delete')} />
              </View>
            )}
            <Button variant="secondary" block onPress={onClose}>
              Annullér
            </Button>
          </>
        )}
        {step === 'delete' && (
          <View style={s.panel}>
            <MintTile icon="close" size={48} tone="danger" />
            <T v="headingM" accessibilityRole="header">
              Slet kommentaren?
            </T>
            <T v="bodyS" c={color.textSecondary}>
              Kommentaren og svarene på den forsvinder for alle. Det kan ikke fortrydes.
            </T>
            <View style={s.buttons}>
              <Button variant="secondary" onPress={() => setStep('menu')} style={{ flex: 1 }}>
                Annullér
              </Button>
              <Pressable accessibilityRole="button" disabled={busy} onPress={remove} style={({ pressed }) => [s.delete, (pressed || busy) && { opacity: 0.85 }]}>
                <T style={s.deleteText} c={color.white}>
                  Slet
                </T>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </Sheet>
  );
}

function Row({ icon, label, hint, danger, onPress }: { icon: IconName; label: string; hint?: string; danger?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: color.bgSubtle }]}
    >
      <MintTile icon={icon} tone={danger ? 'danger' : 'mint'} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <T style={s.label} c={danger ? color.danger : color.textPrimary}>
          {label}
        </T>
        {!!hint && (
          <T v="caption" c={color.textSecondary}>
            {hint}
          </T>
        )}
      </View>
      <Icon name="chevron-right" size={18} color={color.textSecondary} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 12, paddingTop: 6, paddingHorizontal: 16 },
  card: { overflow: 'hidden', borderRadius: 20, borderWidth: 1, borderColor: color.borderDefault, backgroundColor: color.bgSurface },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 10, paddingHorizontal: 14 },
  label: { fontFamily: font.bodySemi, fontSize: 15, lineHeight: 20 },
  panel: { gap: 10, paddingTop: 8, paddingHorizontal: 4 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 10 },
  delete: { flex: 1, minHeight: 48, borderRadius: radius.pill, backgroundColor: color.danger, alignItems: 'center', justifyContent: 'center' },
  deleteText: { fontFamily: font.bodySemi, fontSize: 15, lineHeight: 20 },
});
