import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useAvatarPicker } from '@/components/AvatarCropper';
import { Button } from '@/components/Button';
import { MintTile } from '@/components/CreateFlow';
import { MoreScreen, PhotoPicker } from '@/components/MoreParts';
import { Sheet } from '@/components/Sheet';
import { T } from '@/components/T';
import { TextField } from '@/components/TextField';
import { loadMyPages, switchTo } from '@/lib/actingAs';
import { uploadImage } from '@/lib/media';
import { Avatar } from '@/components/Avatar';
import { useMe } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { color } from '@/theme/tokens';
import { SegmentedControl } from '@/components/SegmentedControl';
import { countries, orgLine, orgNumberProblem, orgNumberValid, verifyPage, type OrgCountry, type OrgType } from '@/lib/orgNumber';

/** Rediger side: billede, navn, kategori og beskrivelse. Adressen (@navn) kan ikke ændres. Siden kan slettes. */
export default function EditPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const me = useMe();
  const [loaded, setLoaded] = useState(false);
  const [handle, setHandle] = useState('');
  const [avatarPath, setAvatarPath] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [bio, setBio] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const { choose, cropper } = useAvatarPicker(setPhoto);

  // Bekræftelse med CVR-/organisationsnummer
  const [org, setOrg] = useState<{ verification: string; verified_at: string | null; org_country: string | null; org_number: string | null; org_name: string | null } | null>(null);
  const [vCountry, setVCountry] = useState<OrgCountry>('dk');
  const [vType, setVType] = useState<OrgType>('virksomhed');
  const [vNr, setVNr] = useState('');
  const [vBusy, setVBusy] = useState(false);
  const [vMsg, setVMsg] = useState('');
  const loadOrg = () =>
    supabase
      .from('pages')
      .select('verification, verified_at, org_country, org_number, org_name, org_type')
      .eq('id', id)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return;
        setOrg(data);
        if (data.org_country) setVCountry(data.org_country as OrgCountry);
        if (data.org_type) setVType(data.org_type as OrgType);
        if (data.org_number && !data.verified_at) setVNr(data.org_number);
      });
  const verify = async () => {
    setVBusy(true);
    setVMsg('');
    const r = await verifyPage(id, vCountry, vNr, vType);
    setVBusy(false);
    if (!r.ok) setVMsg(r.message ?? 'Nummeret kunne ikke bekræftes.');
    else if (r.status === 'manuel') setVMsg(r.message ?? 'Nummeret godkendes manuelt.');
    await loadOrg();
    await loadMyPages(me.id);
  };

  useEffect(() => {
    loadOrg();
    supabase
      .from('pages')
      .select('handle, name, category, bio, avatar_path')
      .eq('id', id)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          setHandle(data.handle);
          setName(data.name);
          setCategory(data.category);
          setBio(data.bio);
          setAvatarPath(data.avatar_path);
        }
        setLoaded(true);
      });
  }, [id]);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/profil'));

  const save = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError('');
    try {
      const avatar_path = photo ? await uploadImage(me.id, photo, 'image/jpeg', 'avatar') : avatarPath;
      const { error } = await supabase.from('pages').update({ name: n, category: category.trim(), bio: bio.trim(), avatar_path }).eq('id', id);
      if (error) throw error;
      await loadMyPages(me.id);
      back();
    } catch {
      setError('Ændringerne kunne ikke gemmes. Prøv igen.');
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    const { error } = await supabase.from('pages').delete().eq('id', id);
    if (error) {
      setError('Siden kunne ikke slettes. Prøv igen.');
      setBusy(false);
      setConfirm(false);
      return;
    }
    await switchTo(me.id, null);
    await loadMyPages(me.id);
    router.replace('/profil');
  };

  return (
    <MoreScreen title="Rediger side" fallback="/profil">
      {loaded && (
        <>
          {!photo && avatarPath ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Skift billede" onPress={choose} style={s.current}>
              <Avatar name={name} path={avatarPath} size="XL" />
              <T v="label" style={{ textDecorationLine: 'underline' }}>
                Skift billede
              </T>
            </Pressable>
          ) : (
            <PhotoPicker value={photo} onPick={choose} onRemove={() => setPhoto(null)} />
          )}
          <TextField label="Sidens navn" value={name} onChangeText={setName} maxLength={80} />
          <View style={s.locked} accessible accessibilityLabel={`Sidens adresse: @${handle}. Kan ikke ændres.`}>
            <T v="caption" c={color.textSecondary}>
              Sidens adresse
            </T>
            <T v="body" c={color.textSecondary}>
              @{handle}
            </T>
          </View>
          <TextField label="Kategori" value={category} onChangeText={setCategory} maxLength={40} />
          <TextField label="Beskrivelse" value={bio} onChangeText={setBio} maxLength={300} multiline />
          {/* Bekræftelse: CVR-nummer (DK) eller organisationsnummer (NO/SE) */}
          {org && (
            <View style={s.verify}>
              <T v="headingS">Bekræftelse</T>
              {org.verified_at ? (
                <View style={s.vRow}>
                  <MintTile icon="check" />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <T v="label">Bekræftet</T>
                    <T v="caption" c={color.textSecondary}>
                      {orgLine(org)}
                    </T>
                  </View>
                </View>
              ) : (
                <>
                  <T v="caption" c={color.textSecondary}>
                    {org.verification === 'manuel'
                      ? `Afventer manuel godkendelse${org.org_number ? ` af ${org.org_number}` : ''}. Andre kan ikke se siden imens.`
                      : org.verification === 'tidligere'
                        ? 'Sider skal nu have et CVR- eller organisationsnummer. Tilføj det her, så siden bliver bekræftet.'
                        : 'Siden er ikke bekræftet endnu. Andre kan ikke se den, før nummeret er bekræftet.'}
                  </T>
                  <SegmentedControl label="Type" value={vType} onChange={setVType} options={[{ value: 'virksomhed', label: 'Virksomhed' }, { value: 'forening', label: 'Forening' }]} />
                  <SegmentedControl label="Land" value={vCountry} onChange={setVCountry} options={countries.map((x) => ({ value: x.value, label: x.label }))} />
                  <TextField label={countries.find((x) => x.value === vCountry)!.numberLabel} value={vNr} onChangeText={setVNr} inputMode="numeric" maxLength={14} />
                  {!!(orgNumberProblem(vCountry, vNr) || vMsg) && (
                    <T v="caption" c={vMsg && !orgNumberProblem(vCountry, vNr) ? color.textSecondary : color.danger}>
                      {orgNumberProblem(vCountry, vNr) || vMsg}
                    </T>
                  )}
                  <Button variant="secondary" block disabled={!orgNumberValid(vCountry, vNr)} loading={vBusy} onPress={verify}>
                    Bekræft nummeret
                  </Button>
                </>
              )}
            </View>
          )}
          {!!error && (
            <T v="bodyS" c={color.danger}>
              {error}
            </T>
          )}
          <Button block disabled={!name.trim()} loading={busy && !confirm} onPress={save}>
            Gem
          </Button>
          <Button variant="danger" block onPress={() => setConfirm(true)}>
            Slet side
          </Button>
        </>
      )}
      {cropper}
      <Sheet open={confirm} onClose={() => setConfirm(false)} initialSize="auto" dim>
        <View style={s.confirm}>
          <MintTile icon="building" size={48} tone="danger" />
          <T v="titleL" style={s.center}>
            Slet {name || 'siden'}?
          </T>
          <T v="bodyS" c={color.textSecondary} style={s.center}>
            Siden, dens opslag og følgere slettes for altid. Det kan ikke fortrydes.
          </T>
          <Button variant="danger" block loading={busy} onPress={remove}>
            Slet side
          </Button>
          <Button variant="secondary" block onPress={() => setConfirm(false)}>
            Annullér
          </Button>
        </View>
      </Sheet>
    </MoreScreen>
  );
}

const s = StyleSheet.create({
  verify: { alignSelf: 'stretch', gap: 10, padding: 14, borderRadius: 20, borderWidth: 1, borderColor: color.borderDefault, backgroundColor: color.bgSurface },
  vRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  current: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  locked: { alignSelf: 'stretch', gap: 2, paddingVertical: 10, paddingHorizontal: 18, borderRadius: 16, backgroundColor: color.bgSubtle },
  confirm: { alignItems: 'center', gap: 10, paddingTop: 8, paddingHorizontal: 20, paddingBottom: 24 },
  center: { textAlign: 'center' },
});
