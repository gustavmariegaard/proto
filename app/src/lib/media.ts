import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { SUPABASE_URL, supabase } from './supabase';

/*
 * Billeder ligger i en privat "media"-mappe i Supabase. Kun loggede ind kan hente dem.
 *
 * Telefon: login-token sendes med som header, og expo-image gemmer billedet på telefonen.
 * Web: et billede hentet med header kan browseren ikke gemme, så det hentes forfra hver gang
 * (langsomt og blinkende). Derfor får hvert billede en tidsbegrænset adresse (signeret URL, 24 t),
 * som huskes i browseren. Samme adresse næste gang = browseren viser billedet med det samme.
 * Adresserne laves samlet i små portioner og kun til loggede ind brugere.
 */
let token: string | null = null;
supabase.auth.getSession().then(({ data }) => (token = data.session?.access_token ?? null));
supabase.auth.onAuthStateChange((_e, session) => {
  token = session?.access_token ?? null;
  if (!session) clearSigned();
});

const isWeb = Platform.OS === 'web';
const SIGN_SECONDS = 24 * 3600;
const STORE_KEY = 'ciircle.signed-media';
type Signed = Record<string, { url: string; exp: number }>;

let signed: Signed = {};
if (isWeb) {
  try {
    signed = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
  } catch {
    signed = {};
  }
}
const saveSigned = () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(signed));
  } catch {
    /* fuld lagring: ikke vigtigt */
  }
};
function clearSigned() {
  signed = {};
  if (isWeb) {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      /* */
    }
  }
}

// Saml forespørgsler og signér dem i én omgang lidt efter
const queue = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
function requestSign(path: string) {
  queue.add(path);
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null;
    const paths = [...queue];
    queue.clear();
    if (!token || !paths.length) return;
    const { data } = await supabase.storage.from('media').createSignedUrls(paths, SIGN_SECONDS);
    const exp = Date.now() + (SIGN_SECONDS - 3600) * 1000; // forny en time før udløb
    for (const d of data ?? []) if (d.signedUrl && d.path) signed[d.path] = { url: d.signedUrl, exp };
    saveSigned();
    listeners.forEach((l) => l());
  }, 30);
}

/** Kaldes af skærme, der vil tegne igen, når nye billedadresser er klar (web) */
export function onSignedMedia(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function imageSource(path: string | null | undefined) {
  if (!path) return undefined;
  if (isWeb) {
    const hit = signed[path];
    if (hit && hit.exp > Date.now()) return { uri: hit.url, cacheKey: path };
    requestSign(path);
  }
  return {
    uri: `${SUPABASE_URL}/storage/v1/object/authenticated/media/${path}`,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cacheKey: path,
  };
}

/** Vælg et billede fra telefonen. aspect = kvadratisk beskæring (fx profilbillede). */
export async function pickImage(square = false) {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: square,
    aspect: square ? [1, 1] : undefined,
    quality: 0.8,
  });
  if (res.canceled || !res.assets?.[0]) return null;
  return res.assets[0];
}

/**
 * Gør billedet mindre før upload: længste side højst maxSide px, JPEG i kvalitet 0,75.
 * Fjerner EXIF (fx GPS) og vender billedet rigtigt. iPhone-billeder (HEIC) bliver til JPEG.
 * Et telefonbillede går fra ca. 1–3 MB til ca. 150–350 KB, så den gratis plan rækker længere.
 */
export async function shrinkImage(uri: string, maxSide = 1080) {
  const original = await ImageManipulator.manipulate(uri).renderAsync();
  const { width, height } = original;
  const ctx = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > maxSide) {
    ctx.resize(width >= height ? { width: maxSide } : { height: maxSide });
  }
  const out = await (await ctx.renderAsync()).saveAsync({ compress: 0.75, format: SaveFormat.JPEG });
  return out.uri;
}

/** Upload til brugerens egen mappe: media/<bruger-id>/<navn>.jpg. avatar = mindre billede. Returnerer stien. */
export async function uploadImage(userId: string, uri: string, _mime = 'image/jpeg', kind: 'opslag' | 'avatar' = 'opslag') {
  // Opslag, moments og annoncer: skarpt nok til fuld skærm på en telefon. Profilbilleder: små.
  const small = await shrinkImage(uri, kind === 'avatar' ? 512 : 1600);
  const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  const body = await (await fetch(small)).arrayBuffer();
  const { error } = await supabase.storage.from('media').upload(path, body, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  return path;
}

/**
 * Gør en video mindre i browseren før upload: højst 1280 px på den lange led, ca. 2,5 Mbit/s,
 * H.264/AAC i MP4, højst 60 sek. Bruger browserens egen video-koder (WebCodecs) via mediabunny,
 * som først hentes, når der faktisk skal komprimeres. Kan browseren det ikke, eller er videoen
 * allerede lille, bruges originalen, så man aldrig bliver forhindret i at dele.
 */
export async function compressVideoWeb(blob: Blob, onProgress?: (p: number) => void): Promise<{ blob: Blob; mime: string } | null> {
  if (!isWeb || typeof VideoEncoder === 'undefined') return null;
  try {
    const mb = await import('mediabunny');
    const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const w = track.displayWidth;
    const h = track.displayHeight;
    const duration = await input.computeDuration();
    // Allerede lille og kort: ingen grund til at bruge tid på at komprimere
    if (Math.max(w, h) <= 1280 && blob.size < 4 * 1024 * 1024 && duration <= 60) return null;
    if (!(await mb.canEncodeVideo('avc'))) return null;
    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
    const resize = Math.max(w, h) > 1280 ? (w >= h ? { width: 1280 } : { height: 1280 }) : {};
    const conversion = await mb.Conversion.init({
      input,
      output,
      video: { ...resize, codec: 'avc', bitrate: 2_500_000 },
      // Kan browseren kode AAC, gøres lyden mindre; ellers kopieres lyden uændret
      audio: (await mb.canEncodeAudio('aac')) ? { codec: 'aac', bitrate: 128_000 } : undefined,
      trim: duration > 60 ? { start: 0, end: 60 } : undefined,
    });
    // Ville et spor (fx lyden) blive smidt væk, bruges originalen i stedet
    if (!conversion.isValid || conversion.discardedTracks.length > 0) return null;
    if (onProgress) conversion.onProgress = onProgress;
    await conversion.execute();
    const buf = (output.target as InstanceType<typeof mb.BufferTarget>).buffer;
    if (!buf || buf.byteLength >= blob.size) return null; // blev ikke mindre: brug originalen
    return { blob: new Blob([buf], { type: 'video/mp4' }), mime: 'video/mp4' };
  } catch {
    return null;
  }
}

/**
 * Upload af video (flicks og moments). Returnerer stien.
 * Telefon: videoen er allerede komprimeret af telefonen ved valg (mellem kvalitet).
 * Web: komprimeres her først (onProgress 0–1, så skærmen kan vise "Komprimerer video …").
 */
export async function uploadVideo(userId: string, uri: string, mime = 'video/mp4', onProgress?: (p: number) => void) {
  let blob: Blob | null = isWeb ? await (await fetch(uri)).blob() : null;
  if (blob) {
    const small = await compressVideoWeb(blob, onProgress);
    if (small) {
      blob = small.blob;
      mime = small.mime;
    }
  }
  const ext = mime.includes('quicktime') ? 'mov' : mime.includes('webm') ? 'webm' : 'mp4';
  const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const body = blob ? await blob.arrayBuffer() : await (await fetch(uri)).arrayBuffer();
  const { error } = await supabase.storage.from('media').upload(path, body, { contentType: mime, upsert: false });
  if (error) throw error;
  return path;
}

/** Vælg billede eller video (moments og flicks) */
export async function pickMedia(allowVideo = true) {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: allowVideo ? ['images', 'videos'] : ['images'],
    quality: 0.8,
    videoMaxDuration: 60,
    // Telefonen komprimerer selv videoen (iPhone: mellem kvalitet / 1080p-eksport)
    videoQuality: ImagePicker.UIImagePickerControllerQualityType.Medium,
    videoExportPreset: ImagePicker.VideoExportPreset.H264_1920x1080,
  });
  if (res.canceled || !res.assets?.[0]) return null;
  return res.assets[0];
}
