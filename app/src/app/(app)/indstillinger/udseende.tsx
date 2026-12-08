import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AccScreen } from '@/components/AccountParts';
import { Choice, parts, RadioDot } from '@/components/CreateParts';
import { MintTile } from '@/components/CreateFlow';
import type { IconName } from '@/components/Icon';
import { T } from '@/components/T';
import { setScheme } from '@/lib/appearance';
import { color, schemePref, type SchemePref } from '@/theme/tokens';

const options: { value: SchemePref; icon: IconName; title: string; hint: string }[] = [
  { value: 'lys', icon: 'sun', title: 'Lys', hint: 'Lys baggrund og mørk tekst' },
  { value: 'moerk', icon: 'moon', title: 'Mørk', hint: 'Sort baggrund og lys tekst' },
  { value: 'system', icon: 'phone2', title: 'Følg telefonen', hint: 'Skifter, når telefonen skifter mellem lys og mørk' },
];

/** Indstillinger → Udseende: lys, mørk eller følg telefonen (gemmes på denne enhed) */
export default function AppearanceSettings() {
  const [chosen, setChosen] = useState<SchemePref>(schemePref);
  const pick = (v: SchemePref) => {
    if (v === chosen) return;
    setChosen(v);
    setScheme(v);
  };
  return (
    <AccScreen title="Udseende">
      <View style={parts.choiceList} accessibilityRole="radiogroup" accessibilityLabel="Udseende">
        {options.map((o) => (
          <Choice key={o.value} role="radio" on={chosen === o.value} label={o.title} onPress={() => pick(o.value)}>
            <MintTile icon={o.icon} />
            <View style={parts.choiceText}>
              <T v="label">{o.title}</T>
              <T v="caption" c={color.textSecondary}>
                {o.hint}
              </T>
            </View>
            <RadioDot on={chosen === o.value} />
          </Choice>
        ))}
      </View>
      <T v="caption" c={color.textSecondary} style={s.note}>
        Valget gælder denne enhed. Appen genindlæses for at skifte udseende.
      </T>
    </AccScreen>
  );
}

const s = StyleSheet.create({
  note: { marginTop: 4 },
});
