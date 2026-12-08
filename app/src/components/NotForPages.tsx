import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useActingAs } from '@/lib/actingAs';
import { useMe } from '@/lib/session';
import { color } from '@/theme/tokens';
import { PageHeader } from './PageHeader';
import { PageOnlyNotice } from './PageOnlyNotice';

/**
 * Torvet, Grupper og Udvid cirkel er kun for personer. Bruger man appen som en side,
 * vises en kort forklaring med "Skift til <fornavn>" i stedet for skærmen.
 */
export function NotForPages({ what, title, children }: { what: 'torvet' | 'grupper' | 'cirkel'; title: string; children: ReactNode }) {
  const me = useMe();
  const { acting } = useActingAs(me.id);
  if (acting.kind !== 'side') return <>{children}</>;
  const text = {
    torvet: 'Torvet er til køb og salg mellem personer. Skift til din egen profil for at bruge Torvet.',
    grupper: 'Grupper er fællesskaber mellem personer. Skift til din egen profil for at se og deltage i grupper.',
    cirkel: 'Udvid cirkel hjælper personer med at finde hinanden. Skift til din egen profil for at bruge den.',
  }[what];
  return (
    <View style={s.root}>
      <PageHeader title={title} fallback="/" />
      <View style={s.body}>
        <PageOnlyNotice icon={what === 'torvet' ? 'shop' : what === 'grupper' ? 'circles' : 'user-plus'} title={`${title} er for personer`} text={text} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bgApp },
  body: { paddingTop: 8, paddingHorizontal: 20 },
});
