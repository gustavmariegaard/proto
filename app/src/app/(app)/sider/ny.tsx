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
import { CreateButton, CreateLabel, CreateShell, MintTile, OptionRow } from '@/components/CreateFlow';
import { SegmentedControl } from '@/components/SegmentedControl';
import { cleanNumber, countries, detectCountry, lookupOrg, orgNumberProblem, orgNumberValid, suggestCountry, verifyPage, type OrgCountry, type OrgLookup, type OrgType } from '@/lib/orgNumber';
import { Pressable, StyleSheet, View } from 'react-native';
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

/**
 * Opret side: sider er virksomheder og foreninger, der bekræftes med CVR-nummer (DK)
 * eller organisationsnummer (NO/SE).
 * Trin 1: Hvad er siden for og nummer (landet findes automatisk) → slå op i registret ("Er det jer?")
 * Trin 2: Navn (fra registret), kategori, beskrivelse og billede → Opret
 */
export default function NewPage() {
  const me = useMe();
  const [step, setStep] = useState<1 | 2>(1);
  const [type, setType] = useState<OrgType>('virksomhed');
  // Landet findes automatisk (tidszone og sprog); kan skiftes, hvis det er forkert
  const [country, setCountry] = useState<OrgCountry>(detectCountry);
  const [pickCountry, setPickCountry] = useState(false);
  const [nr, setNr] = useState('');
  const [found, setFound] = useState<OrgLookup | null>(null);
  const [looking, setLooking] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { choose, cropper } = useAvatarPicker(setPhoto);
  const child = useUnderGuardian(me.id);
  const c = countries.find((x) => x.value === country)!;
  const problem = orgNumberProblem(country, nr);
  const hint = suggestCountry(country, nr);
  const hintLabel = hint === 'no' ? 'norsk organisasjonsnummer' : hint === 'se' ? 'svensk organisationsnummer' : 'dansk CVR-nummer';
  const ready = orgNumberValid(country, nr);

  const look = async () => {
    setLooking(true);
    setError('');
    setFound(null);
    const r = await lookupOrg(country, nr);
    setLooking(false);
    if (r.status === 'fejl') return setError(r.message ?? 'Nummeret kunne ikke findes.');
    setFound(r);
    if (r.name && !name) setName(r.name);
  };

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
          .insert({ handle, name: n, category: category.trim(), bio: description.trim(), avatar_path, created_by: me.id, org_type: type, org_country: country, org_number: cleanNumber(nr) })
          .select('id')
          .single();
        if (!error && data) {
          // Bekræft siden i registret (gemmes af serveren, ikke af appen)
          await verifyPage(data.id, country, nr, type);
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

  const close = () => (router.canGoBack() ? router.back() : router.replace('/sider'));

  /* Trin 2: sidens oplysninger */
  if (step === 2) {
    return (
      <CreateShell
        kind="opslag"
        progress={[2, 2]}
        kicker="Trin 2 af 2"
        title="Om siden"
        lead={found?.status === 'register' ? 'Navnet er hentet fra registret. Du kan ændre det, som det skal stå på ciircle.' : 'Siden bliver synlig for andre, når nummeret er godkendt.'}
        onClose={() => setStep(1)}
        closeIcon="chevron-left"
        closeLabel="Tilbage"
        footer={
          <>
            {!!error && (
              <T v="bodyS" c={color.danger} accessibilityLiveRegion="polite">
                {error}
              </T>
            )}
            <CreateButton disabled={!name.trim()} loading={busy} onPress={create}>
              Opret side
            </CreateButton>
          </>
        }
      >
        <PhotoPicker value={photo} onPick={choose} onRemove={() => setPhoto(null)} />
        <TextField label="Sidens navn" value={name} onChangeText={setName} maxLength={80} />
        <TextField label="Kategori (fx Café, Sportsklub)" value={category} onChangeText={setCategory} maxLength={40} />
        <TextField label="Beskrivelse" value={description} onChangeText={setDescription} maxLength={300} multiline />
        {cropper}
      </CreateShell>
    );
  }

  /* Trin 1: hvem er I? */
  return (
    <CreateShell
      kind="opslag"
      progress={[1, 2]}
      kicker="Trin 1 af 2"
      title="Opret side"
      lead="Sider er for virksomheder og foreninger. Vi bekræfter jer med jeres CVR- eller organisationsnummer."
      onClose={close}
      footer={
        <>
          {!!error && (
            <T v="bodyS" c={color.danger} accessibilityLiveRegion="polite">
              {error}
            </T>
          )}
          {found ? (
            <CreateButton onPress={() => setStep(2)}>{found.status === 'register' ? 'Ja, det er os' : 'Fortsæt'}</CreateButton>
          ) : (
            <CreateButton disabled={!ready} loading={looking} onPress={look}>
              Slå op
            </CreateButton>
          )}
        </>
      }
    >
      <CreateLabel>Hvad er siden for?</CreateLabel>
      <View style={s.list} accessibilityRole="radiogroup">
        <OptionRow role="radio" icon="building" title="Virksomhed" text="Firma, butik, café, bureau …" on={type === 'virksomhed'} onPress={() => setType('virksomhed')} />
        <OptionRow role="radio" icon="circles" title="Forening" text="Sportsklub, grundejerforening, frivillig forening …" on={type === 'forening'} onPress={() => setType('forening')} />
      </View>

      {pickCountry && (
        <>
          <CreateLabel>Land</CreateLabel>
          <View style={{ alignSelf: 'stretch' }}>
            <SegmentedControl
              label="Land"
              value={country}
              onChange={(v) => {
                setCountry(v);
                setFound(null);
                setError('');
              }}
              options={countries.map((x) => ({ value: x.value, label: x.label }))}
            />
          </View>
        </>
      )}

      <View style={{ alignSelf: 'stretch', gap: 6 }}>
        <TextField
          label={c.numberLabel}
          value={nr}
          onChangeText={(v) => {
            setNr(v);
            setFound(null);
            setError('');
          }}
          inputMode="numeric"
          autoComplete="off"
          maxLength={14}
          placeholder={c.example}
        />
        {!!problem && !hint && (
          <T v="caption" c={color.danger}>
            {problem}
          </T>
        )}
        {/* Ligner nummeret et andet lands? Tilbyd at skifte */}
        {!!hint && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setCountry(hint);
              setFound(null);
              setError('');
            }}
            hitSlop={6}
          >
            <T v="caption" c={color.textSecondary}>
              Ligner et {hintLabel}.{' '}
              <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
                Brug {countries.find((x) => x.value === hint)!.label}
              </T>
            </T>
          </Pressable>
        )}
        {!pickCountry && (
          <Pressable accessibilityRole="button" onPress={() => setPickCountry(true)} hitSlop={6}>
            <T v="caption" c={color.textSecondary}>
              {c.label} · {c.numberLabel}.{' '}
              <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
                Ikke i {c.label}?
              </T>
            </T>
          </Pressable>
        )}
        {type === 'forening' && country === 'dk' && (
          <T v="caption" c={color.textSecondary}>
            Foreninger med CVR bruger CVR-nummeret. Har foreningen ikke et, kan det oprettes gratis på virk.dk.
          </T>
        )}
      </View>

      {/* Det, registret svarer: "Er det jer?" */}
      {found && (
        <View style={s.found} accessibilityLiveRegion="polite">
          <MintTile icon={found.status === 'register' ? 'check' : 'info'} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            {found.status === 'register' ? (
              <>
                <T v="caption" c={color.textSecondary}>
                  Er det jer?
                </T>
                <T v="headingS">{found.name}</T>
                <T v="caption" c={color.textSecondary}>
                  {[found.address, found.city].filter(Boolean).join(', ')}
                </T>
                {!!found.type && (
                  <T v="caption" c={color.textSecondary}>
                    {found.type} · {found.source}
                  </T>
                )}
              </>
            ) : (
              <>
                <T v="headingS">Godkendes manuelt</T>
                <T v="caption" c={color.textSecondary}>
                  {found.message ?? 'Nummeret kan ikke slås op automatisk.'} Siden oprettes nu og bliver synlig for andre, når den er godkendt.
                </T>
              </>
            )}
          </View>
        </View>
      )}
    </CreateShell>
  );
}

const s = StyleSheet.create({
  list: { alignSelf: 'stretch', gap: 10 },
  found: { alignSelf: 'stretch', flexDirection: 'row', gap: 12, padding: 14, borderRadius: 20, borderWidth: 1, borderColor: color.accentBg, backgroundColor: color.bgSurface },
  blocked: { alignItems: 'center', gap: 10, alignSelf: 'stretch', padding: 20, borderRadius: 24, borderWidth: 1, borderColor: color.borderDefault, backgroundColor: color.bgSurface },
  center: { textAlign: 'center' },
});
