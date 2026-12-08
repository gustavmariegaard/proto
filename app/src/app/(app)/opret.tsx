import { Button } from '@/components/Button';
import { PageOnlyNotice } from '@/components/PageOnlyNotice';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView as ExpoVideoView } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { closeTo } from '@/components/CreateParts';
import { AddTile, CreateButton, CreateLabel, CreateShell, createField, MediaFrame, MintTile, OptionRow } from '@/components/CreateFlow';
import { CreateTagInput } from '@/components/CreateTagInput';
import type { IconName } from '@/components/Icon';
import { MentionSuggest } from '@/components/MentionSuggest';
import { SharedPost } from '@/components/SharedPost';
import { T } from '@/components/T';
import { noOutline, TextField } from '@/components/TextField';
import { listEvents, listGroups } from '@/lib/community';
import { imageSource, pickMedia, uploadImage, uploadVideo } from '@/lib/media';
import { useMe } from '@/lib/session';
import { canPost, useActingAs } from '@/lib/actingAs';
import { supabase } from '@/lib/supabase';
import { color, radius } from '@/theme/tokens';

type Audience = 'offentlig' | 'debat';
type Media = { uri: string; mime: string; type: 'image' | 'video' };
type PlaceKind = 'gruppe' | 'begivenhed' | 'side';
type Place = { id: string; name: string; path: string | null; meta: string };

const audiences: { value: Audience; label: string; icon: IconName }[] = [
  { value: 'offentlig', label: 'Din profil', icon: 'user' },
  { value: 'debat', label: 'Offentlig debat', icon: 'compass' },
];

const colOf = { gruppe: 'group_id', begivenhed: 'event_id', side: 'page_id' } as const;

/**
 * Opret (prototypens Create): skriv et opslag, vælg hvor det deles, og tilføj evt. et billede eller en video.
 * Med et billede/en video skifter skærmen til "Nyt billede"/"Ny video".
 * ?gruppe= | ?begivenhed= | ?side= låser stedet. ?deler=<opslag-id> deler et andet opslag som nyt opslag.
 * ?sted=debat vælger Offentlig debat.
 */
export default function Create() {
  const me = useMe();
  const { acting } = useActingAs(me.id);
  const params = useLocalSearchParams<{ gruppe?: string; begivenhed?: string; side?: string }>();
  // Moderator på siden, man bruger appen som: kan ikke skrive opslag som siden
  if (acting.kind === 'side' && !canPost(acting.role) && !params.gruppe && !params.begivenhed) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', gap: 12, padding: 20, backgroundColor: color.bgApp }}>
        <PageOnlyNotice icon="lock" title="Du er moderator på siden" text="Moderatorer kan bruge appen som siden og se følgere, men ikke skrive opslag. Spørg en administrator, hvis du skal kunne skrive." />
        <Button variant="secondary" block onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
          Tilbage
        </Button>
      </View>
    );
  }
  return <CreatePost />;
}

function CreatePost() {
  const me = useMe();
  const params = useLocalSearchParams<{ gruppe?: string; begivenhed?: string; side?: string; deler?: string; sted?: string }>();
  const sharing = params.deler ?? null;
  // Bruger du appen som en side, skrives opslaget som siden (vises under Interesser)
  const { acting } = useActingAs(me.id);
  // Moderatorer kan ikke skrive som siden: så skrives opslaget som dig selv
  const sideId = params.side ?? (acting.kind === 'side' && canPost(acting.role) && !params.gruppe && !params.begivenhed ? acting.id : undefined);
  // Som side: siden er afsender (page_id), og man vælger stadig mellem opslag og Offentlig debat
  const asPageId = !params.gruppe && !params.begivenhed ? sideId : undefined;
  const [asPageName, setAsPageName] = useState(acting.kind === 'side' && acting.id === asPageId ? acting.name : '');
  useEffect(() => {
    if (!asPageId || asPageName) return;
    supabase.from('pages').select('name').eq('id', asPageId).maybeSingle().then(({ data }) => data && setAsPageName(data.name));
  }, [asPageId, asPageName]);
  const placeKind: PlaceKind | null = params.gruppe ? 'gruppe' : params.begivenhed ? 'begivenhed' : null;
  const [placeId, setPlaceId] = useState<string | null>(params.gruppe ?? params.begivenhed ?? null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [text, setText] = useState('');
  const [audience, setAudience] = useState<Audience>(params.sted === 'debat' ? 'debat' : 'offentlig');
  const [tags, setTags] = useState<string[]>([]);
  const [tagError, setTagError] = useState(false);
  const [focus, setFocus] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [media, setMedia] = useState<Media | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const textRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  // Stederne, man kan skifte til: grupper, man er med i, og begivenheder, man er med i
  useEffect(() => {
    if (placeKind === 'gruppe') {
      listGroups().then((gs) =>
        setPlaces(gs.filter((g) => g.my_role || g.id === placeId).map((g) => ({ id: g.id, name: g.name, path: g.avatar_path, meta: `${g.members} ${g.members === 1 ? 'medlem' : 'medlemmer'}` }))),
      );
    } else if (placeKind === 'begivenhed') {
      listEvents().then((es) =>
        setPlaces(es.filter((e) => e.my_status || e.invited_me || e.created_by === me.id || e.id === placeId).map((e) => ({ id: e.id, name: e.title, path: e.cover_path, meta: e.location }))),
      );
    } else if (placeKind === 'side' && placeId) {
      supabase
        .from('pages')
        .select('id, name, avatar_path')
        .eq('id', placeId)
        .maybeSingle()
        .then(({ data }) => data && setPlaces([{ id: data.id, name: data.name, path: data.avatar_path, meta: '' }]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKind, placeId]);
  const place = places.find((p) => p.id === placeId) ?? null;

  const close = closeTo('/');

  const pick = async (type: Media['type']) => {
    const a = await pickMedia(type === 'video');
    if (!a) return;
    const video = a.type === 'video' || (a.mimeType ?? '').startsWith('video');
    if (type === 'video' && !video) return;
    setMedia({ uri: a.uri, mime: a.mimeType ?? (video ? 'video/mp4' : 'image/jpeg'), type: video ? 'video' : 'image' });
  };

  const publish = async () => {
    if (busy) return;
    if (!media && !text.trim() && !sharing) {
      textRef.current?.focus();
      return;
    }
    const debat = !placeKind && audience === 'debat';
    if (debat && tags.length === 0) {
      setTagError(true);
      return;
    }
    if (placeKind && !placeId) return;
    setBusy(true);
    setError('');
    try {
      const path = media ? (media.type === 'video' ? await uploadVideo(me.id, media.uri, media.mime) : await uploadImage(me.id, media.uri, media.mime)) : null;
      const { error } = await supabase.from('posts').insert({
        author_id: me.id,
        kind: debat ? 'debat' : 'feed',
        text: text.trim(),
        image_paths: path ? [path] : [],
        media_type: media?.type ?? 'image',
        tags: debat ? tags : [],
        allow_share: true,
        ...(placeKind && placeId ? { [colOf[placeKind]]: placeId } : {}),
        ...(asPageId ? { page_id: asPageId } : {}),
        ...(sharing ? { shared_post_id: sharing } : {}),
      });
      if (error) throw error;
      if (placeKind && placeId) {
        router.replace(placeKind === 'gruppe' ? `/grupper/${placeId}` : `/begivenheder/${placeId}`);
      } else if (asPageId && !debat) close();
      else router.replace(debat ? '/debat' : '/');
    } catch (e) {
      setError(/bekræftelse/.test(String((e as { message?: string })?.message)) ? 'Siden afventer bekræftelse af CVR-nummeret. Du kan dele som siden, når den er bekræftet.' : 'Opslaget kunne ikke deles. Prøv igen.');
      setBusy(false);
    }
  };

  const hint = audience === 'offentlig' && me.is_private ? 'Din profil er privat, så kun dine følgere kan se opslaget. Det kan du ændre på din profil.' : '';

  return (
    <CreateShell
      kind="opslag"
      switchable={!placeKind && !sharing}
      title={sharing ? 'Del opslaget' : 'Nyt opslag'}
      onClose={close}
      footer={
        <>
          {!!error && (
            <T v="bodyS" c={color.danger} accessibilityLiveRegion="polite">
              {error}
            </T>
          )}
          <CreateButton onPress={publish} loading={busy} disabled={!media && !text.trim() && !sharing}>
            Del opslag
          </CreateButton>
        </>
      }
    >
      <TextInput
        ref={textRef}
        style={[createField.box, focus && createField.focus, noOutline]}
        accessibilityLabel={media ? 'Skriv en tekst (valgfri)' : 'Hvad har du på hjerte?'}
        placeholder={media ? 'Skriv en tekst (valgfri)' : 'Hvad har du på hjerte?'}
        placeholderTextColor={color.textSecondary}
        multiline
        maxLength={2200}
        value={text}
        onChangeText={setText}
        onSelectionChange={(e) => setCursor(e.nativeEvent.selection.end)}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
      />
      <MentionSuggest
        text={text}
        cursor={cursor}
        onPick={(t) => {
          setText(t);
          setCursor(t.length);
        }}
      />

      {sharing && (
        <View style={{ alignSelf: 'stretch' }}>
          <SharedPost id={sharing} />
        </View>
      )}

      {media ? (
        <MediaFrame onRemove={() => setMedia(null)} removeLabel={media.type === 'image' ? 'Fjern billede' : 'Fjern video'}>
          {media.type === 'image' ? (
            <Image source={{ uri: media.uri }} style={StyleSheet.absoluteFill} contentFit="cover" accessibilityLabel="Det valgte billede" />
          ) : (
            <LocalVideo uri={media.uri} />
          )}
        </MediaFrame>
      ) : (
        !sharing && (
          <View style={s.add}>
            <AddTile icon="image" label="Billede" onPress={() => pick('image')} />
            <AddTile icon="clip" label="Video" onPress={() => pick('video')} />
          </View>
        )
      )}

      {placeKind ? (
        <PlacePicker kind={placeKind} places={places} place={place} onPlace={setPlaceId} />
      ) : (
        <>
          {/* Som side: siden står som afsender */}
          {!!asPageId && (
            <View style={s.asPage}>
              <MintTile icon="building" />
              <T v="label" style={{ flex: 1 }} numberOfLines={1}>
                Deles som {asPageName || 'siden'}
              </T>
            </View>
          )}
          <CreateLabel>Hvor skal det deles?</CreateLabel>
          <View style={s.list} accessibilityRole="radiogroup">
            {audiences.map((a) => (
              <OptionRow key={a.value} role="radio" icon={a.icon} title={a.label} on={audience === a.value} onPress={() => setAudience(a.value)} />
            ))}
          </View>
          {!!hint && (
            <T v="caption" c={color.textSecondary}>
              {hint}
            </T>
          )}
          {audience === 'debat' && (
            <CreateTagInput
              flow
              tags={tags}
              onTags={(t) => {
                setTags(t);
                setTagError(false);
              }}
              error={tagError}
              required
            />
          )}
        </>
      )}

    </CreateShell>
  );
}

/**
 * Opslag i en gruppe, begivenhed eller som side: stedet er valgt på forhånd.
 * "Skift" åbner en søgning (grupper og begivenheder).
 */
function PlacePicker({ kind, places, place, onPlace }: { kind: PlaceKind; places: Place[]; place: Place | null; onPlace: (id: string) => void }) {
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const noun = kind === 'gruppe' ? 'gruppe' : 'begivenhed';
  const query = q.trim().toLowerCase();
  const hits = query ? places.filter((p) => p.name.toLowerCase().includes(query)).slice(0, 6) : [];
  const title = kind === 'gruppe' ? 'Deles i gruppen' : kind === 'begivenhed' ? 'Deles i begivenheden' : 'Deles som siden';
  const hint = kind === 'gruppe' ? 'Kun gruppens medlemmer kan se det.' : kind === 'begivenhed' ? 'Kun dem, der er med i begivenheden, kan se det.' : 'Vises på siden og under Interesser hos dem, der følger den.';

  return (
    <View style={s.audience}>
      <CreateLabel>{title}</CreateLabel>
      {place && (
        <View style={s.place}>
          <PlacePic place={place} />
          <View style={s.destText}>
            <T v="label">{place.name}</T>
            <T v="caption" c={color.textSecondary}>
              {hint}
            </T>
          </View>
          {kind !== 'side' && (
            <Pressable accessibilityRole="button" onPress={() => setSearching((v) => !v)} style={s.placeChange}>
              <T v="captionStrong" style={{ textDecorationLine: 'underline' }}>
                {searching ? 'Luk' : 'Skift'}
              </T>
            </Pressable>
          )}
        </View>
      )}
      {(searching || (!place && kind !== 'side' && places.length > 0)) && (
        <>
          <TextField label={`Søg efter ${noun}`} showLabel={false} value={q} onChangeText={setQ} autoFocus={!place} />
          {!!query && hits.length === 0 && (
            <T v="caption" c={color.textSecondary}>
              Ingen {noun === 'gruppe' ? 'grupper' : 'begivenheder'} matcher “{q.trim()}”.
            </T>
          )}
          {hits.length > 0 && (
            <View style={s.groups} accessibilityLabel="Resultater">
              {hits.map((p) => (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  onPress={() => {
                    onPlace(p.id);
                    setSearching(false);
                    setQ('');
                  }}
                  style={s.group}
                >
                  <PlacePic place={p} />
                  <View style={s.destText}>
                    <T v="label" numberOfLines={1}>
                      {p.name}
                    </T>
                    {!!p.meta && (
                      <T v="caption" c={color.textSecondary} numberOfLines={1}>
                        {p.meta}
                      </T>
                    )}
                  </View>
                </Pressable>
              ))}
            </View>
          )}
        </>
      )}
    </View>
  );
}

function PlacePic({ place }: { place: Place }) {
  const initials = place.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  return (
    <View style={s.groupPic}>
      {place.path ? (
        <Image source={imageSource(place.path)} style={StyleSheet.absoluteFill} contentFit="cover" />
      ) : (
        <T v="label" c={color.avatarSandFg}>
          {initials}
        </T>
      )}
    </View>
  );
}

/** Den valgte video (fra telefonen) */
function LocalVideo({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  return <ExpoVideoView player={player} style={StyleSheet.absoluteFill} contentFit="cover" nativeControls={false} accessibilityLabel="Den valgte video" />;
}

const s = StyleSheet.create({
  asPage: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 20, borderWidth: 1, borderColor: color.accentBg, backgroundColor: color.bgSurface },
  add: { flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
  list: { gap: 10, alignSelf: 'stretch' },
  audience: { gap: 10, alignSelf: 'stretch' },
  destText: { flex: 1, minWidth: 0 },
  place: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 64,
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: 12,
    borderWidth: 1.5,
    borderColor: color.accent,
    borderRadius: 20,
    backgroundColor: color.bgSurface,
  },
  placeChange: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' },
  groups: { gap: 6 },
  group: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingVertical: 6,
    paddingLeft: 6,
    paddingRight: 12,
    borderWidth: 1,
    borderColor: color.borderDefault,
    borderRadius: radius.md,
  },
  groupPic: { width: 44, height: 44, borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: color.avatarSandBg },
});
