import { router } from 'expo-router';
import { useState } from 'react';
import { useAvatarPicker } from '@/components/AvatarCropper';
import { Button } from '@/components/Button';
import { MoreScreen, PhotoPicker } from '@/components/MoreParts';
import { T } from '@/components/T';
import { TextField } from '@/components/TextField';
import { uploadImage } from '@/lib/media';
import { useMe } from '@/lib/session';
import { loadMyPages, switchTo, useUnderGuardian } from '@/lib/actingAs';
import { MintTile } from '@/components/CreateFlow';
import { StyleSheet, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { color } from '@/theme/tokens';

/** Sidens adresse (@navn) laves ud fra navnet: "Det lokale bageri" → "detlokalebageri" */
function handleFrom(name: string) {
  const h = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9æøå]/g, '')
    .slice(0, 24);
  return h.length >= 2 ? h : `side${h}`;
}

/** Opret side (prototypens NewPage) */
export default function NewPage() {
  const me = useMe();
  const [photo, setPhoto] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { choose, cropper } = useAvatarPicker(setPhoto);
  const child = useUnderGuardian(me.id);

  const create = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError('');
    try {
      const avatar_path = photo ? await uploadImage(me.id, photo, 'image/jpeg', 'avatar') : null;
      const base = handleFrom(n);
      // Er adressen taget, prøves med et tal bagefter
      for (let i = 0; i < 6; i++) {
        const handle = i === 0 ? base : `${base}${Math.floor(Math.random() * 9000) + 100}`;
        const { data, error } = await supabase
          .from('pages')
          .insert({ handle, name: n, category: category.trim(), bio: description.trim(), avatar_path, created_by: me.id })
          .select('id')
          .single();
        if (!error && data) {
          // Du skifter med det samme til den nye side (kan altid skiftes tilbage ved navnet på profilen)
          const pages = await loadMyPages(me.id);
          const page = pages.find((p) => p.id === data.id);
          if (page) await switchTo(me.id, page);
          return router.replace('/profil');
        }
        if (error.code !== '23505') throw error;
      }
      throw new Error('taget');
    } catch (e) {
      setError(/forældrekontrol/.test(String((e as { message?: string })?.message)) ? 'Du kan ikke oprette en side, mens du er under forældrekontrol.' : 'Siden kunne ikke oprettes. Prøv igen.');
      setBusy(false);
    }
  };

  // Under forældrekontrol: ingen sider (databasen afviser det også)
  if (child) {
    return (
      <MoreScreen title="Opret side" fallback="/sider">
        <View style={s.blocked}>
          <MintTile icon="lock" size={48} />
          <T v="titleL" style={s.center}>
            Sider kræver, at du ikke er under forældrekontrol
          </T>
          <T v="bodyS" c={color.textSecondary} style={s.center}>
            Du er tilknyttet en forælder, og derfor kan du ikke oprette sider eller få en rolle på en side. Spørg din forælder, hvis du har spørgsmål.
          </T>
          <Button variant="secondary" block onPress={() => (router.canGoBack() ? router.back() : router.replace('/sider'))}>
            Tilbage
          </Button>
        </View>
      </MoreScreen>
    );
  }

  return (
    <MoreScreen title="Opret side" fallback="/sider">
      <PhotoPicker value={photo} onPick={choose} onRemove={() => setPhoto(null)} />
      <TextField label="Sidens navn" showLabel={false} value={name} onChangeText={setName} maxLength={80} />
      <TextField label="Kategori" showLabel={false} value={category} onChangeText={setCategory} maxLength={40} />
      <TextField label="Beskrivelse" showLabel={false} value={description} onChangeText={setDescription} maxLength={300} />
      {!!error && (
        <T v="bodyS" c={color.danger}>
          {error}
        </T>
      )}
      <Button block disabled={!name.trim()} loading={busy} onPress={create}>
        Opret side
      </Button>
      {cropper}
    </MoreScreen>
  );
}

const s = StyleSheet.create({
  blocked: { alignItems: 'center', gap: 10, alignSelf: 'stretch', padding: 20, borderRadius: 24, borderWidth: 1, borderColor: color.borderDefault, backgroundColor: color.bgSurface },
  center: { textAlign: 'center' },
});
