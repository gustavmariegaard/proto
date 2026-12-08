import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AccScreen, SetRow } from '@/components/AccountParts';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { canPost, roleLabel, useActingAs } from '@/lib/actingAs';
import { darkMode, schemePref } from '@/theme/tokens';
import { T } from '@/components/T';
import { useMe, useSession } from '@/lib/session';
import { languageByCode } from '@/lib/settings';
import { supabase } from '@/lib/supabase';
import { color } from '@/theme/tokens';

type Status = 'ingen' | 'behandles' | 'godkendt' | 'afvist';

const publicFigureHint: Record<Status, string> = {
  ingen: 'Ansøg om globus ved dit navn',
  behandles: 'Ansøgning under behandling',
  godkendt: 'Godkendt · globus ved dit navn',
  afvist: 'Ansøgning afvist · du kan søge igen',
};

/** Indstillinger: én oversigt (prototypens Settings) */
export default function Settings() {
  const me = useMe();
  const { signOut } = useSession();
  const { acting, switchTo } = useActingAs(me.id);
  const schemeHint = schemePref === 'system' ? 'Følger telefonen' : schemePref === 'moerk' ? 'Mørk' : 'Lys';
  const [language, setLanguage] = useState('da');
  const [status, setStatus] = useState<Status>('ingen');
  const [children, setChildren] = useState<string[]>([]);
  // Moderatorer (udpeget i Supabase) får en ekstra række til anmeldelser
  const [moderator, setModerator] = useState(false);

  const load = useCallback(async () => {
    const [lang, pf, kids] = await Promise.all([
      supabase.from('user_settings').select('language').eq('user_id', me.id).maybeSingle(),
      supabase.from('public_figure_applications').select('status').eq('user_id', me.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.rpc('my_children'),
    ]);
    setLanguage((lang.data as { language: string } | null)?.language ?? 'da');
    setStatus(((pf.data as { status: Status } | null)?.status ?? 'ingen') as Status);
    setChildren(((kids.data ?? []) as { name: string }[]).map((c) => c.name.split(' ')[0]!));
    const { data: mod } = await supabase.rpc('am_i_moderator');
    setModerator(mod === true);
  }, [me.id]);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // Som side: kun det, der er relevant for siden (ingen forældrekontrol, offentlig person eller privatliv)
  if (acting.kind === 'side') {
    const writer = canPost(acting.role);
    return (
      <AccScreen title="Indstillinger" fallback="/profil">
        <View style={s.as}>
          <Avatar name={acting.name} path={acting.avatar_path} size="M" />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <T v="headingS" numberOfLines={1}>
              {acting.name}
            </T>
            <T v="caption" c={color.textSecondary} numberOfLines={1}>
              Side · du er {roleLabel(acting.role).toLowerCase()}
            </T>
          </View>
        </View>

        <Group title="Siden">
          {writer && (
            <SetRow icon="edit" title="Rediger side" hint="Billede, navn, kategori og beskrivelse" onPress={() => router.push({ pathname: '/sider/rediger', params: { id: acting.id } })} />
          )}
          <SetRow
            icon="user"
            title="Roller og adgang"
            hint={acting.role === 'admin' ? 'Tilføj personer som admin, redaktør eller moderator' : 'Se hvem der står bag siden'}
            onPress={() => router.push({ pathname: '/sider/roller', params: { id: acting.id } })}
          />
        </Group>

        <Group title="Notifikationer">
          <SetRow icon="bell" title="Notifikationer" hint="Push på telefonen, og hvad du vil have besked om" onPress={() => router.push('/indstillinger/notifikationer')} />
        </Group>

        <Group title="Udseende">
          <SetRow icon={darkMode ? 'moon' : 'sun'} title="Udseende" hint={schemeHint} onPress={() => router.push('/indstillinger/udseende')} />
        </Group>

        <Group title="Sprog">
          <SetRow icon="chat" title="Sprog og oversættelse" hint={`${languageByCode(language).native} · oversæt opslag og beskeder`} onPress={() => router.push('/indstillinger/sprog')} />
        </Group>

        <Group title="Om og jura">
          <SetRow icon="info" title="Databehandleraftale" hint="For sider, grupper og virksomheder" onPress={() => router.push('/indstillinger/jura/databehandleraftale')} />
          <SetRow icon="info" title="Privatlivspolitik" hint="Hvilke data vi behandler, og dine rettigheder" onPress={() => router.push('/indstillinger/jura/privatlivspolitik')} />
        </Group>

        <Button variant="secondary" block style={{ marginTop: 10 }} onPress={() => switchTo(null)}>
          {`Skift til din personlige profil`}
        </Button>
      </AccScreen>
    );
  }

  return (
    <AccScreen title="Indstillinger" fallback="/profil">
      <Group title="Konto">
        <SetRow
          icon="lock"
          title="Privatliv og data"
          hint={`${me.is_private ? 'Privat' : 'Offentlig'} profil · aktivitet, blokerede`}
          onPress={() => router.push('/indstillinger/privatliv')}
        />
        <SetRow icon="globe" title="Offentlig person" hint={publicFigureHint[status]} onPress={() => router.push('/indstillinger/offentlig-person')} />
      </Group>

      {moderator && (
        <Group title="Moderation">
          <SetRow icon="flag" title="Moderation" hint="Anmeldte opslag og profiler" onPress={() => router.push('/indstillinger/moderation')} />
        </Group>
      )}

      <Group title="Notifikationer">
        <SetRow icon="bell" title="Notifikationer" hint="Push på telefonen, og hvad du vil have besked om" onPress={() => router.push('/indstillinger/notifikationer')} />
      </Group>

      <Group title="Udseende">
        <SetRow icon={darkMode ? 'moon' : 'sun'} title="Udseende" hint={schemeHint} onPress={() => router.push('/indstillinger/udseende')} />
      </Group>

      <Group title="Indsigt">
        <SetRow icon="chart" title="Indsigt" hint="Hvem du når, visninger, interaktioner og følgere" onPress={() => router.push('/indsigt')} />
      </Group>

      <Group title="Sprog">
        <SetRow
          icon="chat"
          title="Sprog og oversættelse"
          hint={`${languageByCode(language).native} · oversæt opslag og beskeder`}
          onPress={() => router.push('/indstillinger/sprog')}
        />
      </Group>

      <Group title="Familie">
        <SetRow
          icon="user"
          title="Forældrekontrol"
          hint={children.length ? `${children.join(' og ')} er tilknyttet` : 'Tilknyt dine børn, og bestem hvad de kan se'}
          onPress={() => router.push('/foraeldrekontrol')}
        />
      </Group>

      <Group title="Om og jura">
        <SetRow icon="info" title="Privatlivspolitik" hint="Hvilke data vi behandler, og dine rettigheder" onPress={() => router.push('/indstillinger/jura/privatlivspolitik')} />
        <SetRow icon="info" title="Databehandleraftale" hint="For sider, grupper og virksomheder" onPress={() => router.push('/indstillinger/jura/databehandleraftale')} />
      </Group>

      <Button variant="secondary" style={s.logout} onPress={signOut}>
        Log ud
      </Button>
    </AccScreen>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <T v="headingS" c={color.textSecondary} accessibilityRole="header" style={s.group}>
        {title}
      </T>
      <View style={s.list}>{children}</View>
    </>
  );
}

const s = StyleSheet.create({
  as: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 20, borderWidth: 1, borderColor: color.borderDefault, backgroundColor: color.bgSurface },
  group: { marginTop: 6 },
  list: { gap: 8 },
  logout: { alignSelf: 'flex-start', marginTop: 10 },
});
