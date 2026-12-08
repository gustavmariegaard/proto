import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { callAudioStart, callAudioStop, initRtc, nativeTone, setNativeSpeaker } from './rtc';

// Telefonen: gør WebRTC klar (react-native-webrtc). Web: gør intet.
initRtc();
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

/*
 * Opkald (lyd og video) direkte mellem browserne (WebRTC). Op til 4 personer:
 * hver deltager har én forbindelse til hver af de andre ("mesh").
 *
 * Signalering går over Supabase Realtime (gratis, ingen ekstra tjeneste):
 *  - kanalen "ring:<brugerId>": her ringer andre til dig (og tilføjer dig til et opkald)
 *  - kanalen "call:<opkaldsId>": join, afvis, optaget, forlad, SDP og ICE (adresseret med from/to)
 * Forbindelsen findes via Googles gratis STUN-server. Et TURN-relæ kan slås til med
 * EXPO_PUBLIC_TURN_URL/_USER/_PASS.
 *
 * Kun den, der startede opkaldet, logger det i 1:1-samtalen bagefter.
 */

export type Peer = { id: string; name: string; username: string; avatar_path: string | null };
export type CallStatus = 'ringing-in' | 'calling' | 'connecting' | 'active' | 'ended';
export type EndReason = 'hangup' | 'declined' | 'busy' | 'no-answer' | 'remote-hangup' | 'failed' | 'denied' | 'cancelled' | 'unsupported';

/** En af de andre i opkaldet */
export type Participant = {
  peer: Peer;
  /** ringing = ringet op/tilføjet, venter på svar. connecting = har sagt ja. connected = lyd kører */
  state: 'ringing' | 'connecting' | 'connected';
  stream: MediaStream | null;
  video: boolean;
  cameraOff: boolean;
};

export type CallState = {
  id: string;
  role: 'caller' | 'callee';
  /** Den, du ringede til / som ringede (eller tilføjede dig) */
  peer: Peer;
  /** 1:1-samtalen med `peer`, hvis du er med i den (bruges til log og "tilbage til chatten") */
  conversationId: string | null;
  /** Andre, der allerede er i opkaldet, når du bliver tilføjet ("X tilføjer dig til et opkald med Y") */
  with: Peer[];
  /** Din egen video */
  video: boolean;
  status: CallStatus;
  startedAt: number | null;
  cameraOff: boolean;
  local: MediaStream | null;
  endReason: EndReason | null;
  /** Højttaler (høj lyd) eller "ved øret" (lav lyd) */
  speaker: boolean;
  participants: Participant[];
  /** Mange tabte pakker lige nu */
  poor: boolean;
  /** Opkaldet er gjort lille (en pille), så man kan bruge appen imens */
  minimized: boolean;
  /** Kort besked på skærmen, fx "Styr lyden med telefonens knapper" */
  hint: string | null;
};

export const MAX_IN_CALL = 4;

export const callsSupported = () =>
  Platform.OS === 'web'
    ? typeof window !== 'undefined' && !!window.RTCPeerConnection && !!navigator.mediaDevices?.getUserMedia
    : // Telefonen: findes, når react-native-webrtc er med i appen (ikke i Expo Go)
      typeof (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection === 'function' && !!(globalThis as { navigator?: Navigator }).navigator?.mediaDevices?.getUserMedia;

const RING_TIMEOUT = 30000;

function iceServers(): RTCIceServer[] {
  const list: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const url = process.env.EXPO_PUBLIC_TURN_URL;
  if (url) list.push({ urls: url.split(','), username: process.env.EXPO_PUBLIC_TURN_USER, credential: process.env.EXPO_PUBLIC_TURN_PASS });
  return list;
}

/* ---------- Tilstand (ét opkald ad gangen) ---------- */

let state: CallState | null = null;
const now = (): CallState | null => state;
const listeners = new Set<(s: CallState | null) => void>();
function set(next: CallState | null) {
  state = next;
  listeners.forEach((l) => l(state));
}
function patch(p: Partial<CallState>) {
  if (state) set({ ...state, ...p });
}
function patchPart(id: string, p: Partial<Participant>) {
  if (!state) return;
  patch({ participants: state.participants.map((x) => (x.peer.id === id ? { ...x, ...p } : x)) });
}

/** Opkaldet lige nu (null = intet opkald) */
export function useCall() {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    setS(state);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}

let me: Peer | null = null;
/** Én forbindelse pr. anden deltager */
const pcs = new Map<string, RTCPeerConnection>();
const pendingIce = new Map<string, RTCIceCandidateInit[]>();
let callCh: RealtimeChannel | null = null;
let ringCh: RealtimeChannel | null = null;
/** Ringning til dem, der endnu ikke har svaret (gentages, indtil de svarer, eller tiden løber ud) */
const ringing = new Map<string, { repeat: ReturnType<typeof setInterval>; timeout: ReturnType<typeof setTimeout>; ch: RealtimeChannel }>();
let incomingTimer: ReturnType<typeof setTimeout> | null = null;
let tone: { stop: () => void } | null = null;
let logged = false;

const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

function send(event: string, payload: Record<string, unknown> = {}) {
  callCh?.send({ type: 'broadcast', event, payload: { ...payload, from: me?.id, fromPeer: me } });
}
const forMe = (payload: { to?: string }) => !payload.to || payload.to === me?.id;

/* ---------- Lyde (genereret, ingen filer) ---------- */

function playTone(kind: 'ring' | 'ringback') {
  // Telefonen: telefonens egen ringetone og ventetone
  if (Platform.OS !== 'web') return nativeTone(kind);
  try {
    const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    let stopped = false;
    const beep = () => {
      if (stopped) return;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = kind === 'ring' ? 660 : 440;
      o.connect(g);
      g.connect(ctx.destination);
      const t = ctx.currentTime;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(kind === 'ring' ? 0.12 : 0.06, t + 0.05);
      g.gain.setValueAtTime(kind === 'ring' ? 0.12 : 0.06, t + (kind === 'ring' ? 0.35 : 1));
      g.gain.linearRampToValueAtTime(0, t + (kind === 'ring' ? 0.45 : 1.1));
      o.start(t);
      o.stop(t + 1.2);
      if (kind === 'ring') {
        const o2 = ctx.createOscillator();
        o2.frequency.value = 880;
        o2.connect(g);
        o2.start(t + 0.5);
        o2.stop(t + 0.9);
        g.gain.linearRampToValueAtTime(0.12, t + 0.55);
        g.gain.linearRampToValueAtTime(0, t + 0.9);
        try {
          navigator.vibrate?.([300, 200, 300]);
        } catch {}
      }
    };
    beep();
    const t = setInterval(beep, kind === 'ring' ? 2000 : 3000);
    return {
      stop: () => {
        stopped = true;
        clearInterval(t);
        ctx.close?.();
      },
    };
  } catch {
    return null;
  }
}
function stopTone() {
  tone?.stop();
  tone = null;
}

/* ---------- Medier og forbindelser ---------- */

async function getMedia(video: boolean) {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: video ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false,
  });
}

const othersConnected = () => !!state?.participants.some((p) => p.state === 'connected');

function makePeer(other: Peer) {
  const old = pcs.get(other.id);
  if (old) return old;
  const conn = new RTCPeerConnection({ iceServers: iceServers() });
  state?.local?.getTracks().forEach((t) => conn.addTrack(t, state!.local!));
  conn.onicecandidate = (e) => {
    if (e.candidate) send('ice', { to: other.id, candidate: e.candidate.toJSON() });
  };
  conn.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track]);
    patchPart(other.id, { stream, video: stream.getVideoTracks().length > 0 });
    stream.onaddtrack = () => patchPart(other.id, { video: stream.getVideoTracks().length > 0 });
  };
  conn.onconnectionstatechange = () => {
    if (!state) return;
    if (conn.connectionState === 'connected') {
      patchPart(other.id, { state: 'connected' });
      if (state.status !== 'active') {
        stopTone();
        patch({ status: 'active', startedAt: state.startedAt ?? Date.now() });
      }
      sendState();
      watchQuality();
    }
    if (conn.connectionState === 'failed' || conn.connectionState === 'closed') removeParticipant(other.id, 'failed');
  };
  pcs.set(other.id, conn);
  return conn;
}

async function addIce(from: string, c: RTCIceCandidateInit) {
  const conn = pcs.get(from);
  if (!conn || !conn.remoteDescription) {
    pendingIce.set(from, [...(pendingIce.get(from) ?? []), c]);
    return;
  }
  try {
    await conn.addIceCandidate(c);
  } catch {}
}
async function flushIce(from: string) {
  const list = pendingIce.get(from) ?? [];
  pendingIce.delete(from);
  for (const c of list) await addIce(from, c);
}

function addParticipant(peer: Peer, st: Participant['state']) {
  if (!state || peer.id === me?.id) return;
  if (state.participants.some((p) => p.peer.id === peer.id)) {
    const cur = state.participants.find((p) => p.peer.id === peer.id)!;
    if (cur.state === 'ringing' && st !== 'ringing') patchPart(peer.id, { state: st });
    return;
  }
  patch({ participants: [...state.participants, { peer, state: st, stream: null, video: false, cameraOff: false }] });
}

/** En anden er gået (lagt på, afvist, optaget, intet svar eller mistet forbindelsen) */
function removeParticipant(id: string, why: EndReason) {
  stopRinging(id);
  const conn = pcs.get(id);
  pcs.delete(id);
  pendingIce.delete(id);
  try {
    conn?.close();
  } catch {}
  if (!state || state.status === 'ended') return;
  const was = state.participants.find((p) => p.peer.id === id);
  const left = state.participants.filter((p) => p.peer.id !== id);
  patch({ participants: left });
  // Alene tilbage: opkaldet er slut for dig
  if (left.length === 0) {
    const reason: EndReason = state.status === 'calling' ? (why === 'remote-hangup' ? 'cancelled' : why) : 'remote-hangup';
    finish(reason);
  } else if (was && was.state !== 'ringing' && left.every((p) => p.state === 'ringing') && state.status === 'active') {
    // De forbundne er gået, kun ubesvarede tilbage: vent som "Ringer…"
    patch({ status: 'calling' });
  }
}

async function offerTo(peer: Peer) {
  const conn = makePeer(peer);
  const offer = await conn.createOffer();
  await conn.setLocalDescription(offer);
  send('offer', { to: peer.id, sdp: offer });
}

function joinCall(id: string) {
  callCh = supabase.channel(`call:${id}`, { config: { broadcast: { self: false } } });
  callCh
    // En ny har sagt ja: alle, der allerede er med, forbinder til den nye
    .on('broadcast', { event: 'join' }, async ({ payload }) => {
      const p = payload.fromPeer as Peer | undefined;
      if (!state || !p || p.id === me?.id || state.status === 'ringing-in' || state.status === 'ended') return;
      stopRinging(p.id);
      addParticipant(p, 'connecting');
      if (state.status === 'calling') patch({ status: 'connecting' });
      await offerTo(p);
    })
    .on('broadcast', { event: 'offer' }, async ({ payload }) => {
      if (!state || !forMe(payload) || state.status === 'ringing-in') return;
      const p = payload.fromPeer as Peer;
      addParticipant(p, 'connecting');
      const conn = makePeer(p);
      await conn.setRemoteDescription(payload.sdp);
      await flushIce(p.id);
      const answer = await conn.createAnswer();
      await conn.setLocalDescription(answer);
      send('answer', { to: p.id, sdp: answer });
    })
    .on('broadcast', { event: 'answer' }, async ({ payload }) => {
      if (!forMe(payload)) return;
      const conn = pcs.get(payload.from);
      if (!conn) return;
      await conn.setRemoteDescription(payload.sdp);
      await flushIce(payload.from);
    })
    .on('broadcast', { event: 'ice' }, ({ payload }) => forMe(payload) && addIce(payload.from, payload.candidate))
    .on('broadcast', { event: 'state' }, ({ payload }) => {
      if (!state) return;
      patchPart(payload.from, { cameraOff: !!payload.cameraOff });
    })
    // Tilføjet af en anden deltager: vis dem som "Ringer…", indtil de svarer
    .on('broadcast', { event: 'invited' }, ({ payload }) => {
      if (!state || state.status === 'ringing-in') return;
      for (const p of (payload.peers ?? []) as Peer[]) addParticipant(p, 'ringing');
    })
    .on('broadcast', { event: 'gone' }, ({ payload }) => onGone(payload.who, 'no-answer'))
    .on('broadcast', { event: 'decline' }, ({ payload }) => onGone(payload.from, 'declined'))
    .on('broadcast', { event: 'busy' }, ({ payload }) => onGone(payload.from, 'busy'))
    .on('broadcast', { event: 'leave' }, ({ payload }) => {
      // Ringer det hos dig, og den, der ringede, opgiver: ubesvaret
      if (state?.status === 'ringing-in') {
        // (i et gruppeopkald fortsætter de andre, så der ringes videre)
        if (payload.from === state.peer.id && state.with.length === 0) finish('cancelled', true);
        return;
      }
      onGone(payload.from, 'remote-hangup');
    });
  return new Promise<void>((resolve) => {
    let done = false;
    callCh!.subscribe((st) => {
      if (!done && (st === 'SUBSCRIBED' || st === 'CHANNEL_ERROR' || st === 'TIMED_OUT')) {
        done = true;
        resolve();
      }
    });
    setTimeout(() => {
      if (!done) {
        done = true;
        resolve();
      }
    }, 4000);
  });
}

function onGone(id: string, why: EndReason) {
  if (!state || !state.participants.some((p) => p.peer.id === id)) return;
  removeParticipant(id, why);
}

/* ---------- Ring op og tilføj ---------- */

/** Ring hos en person (gentages hvert 3. sek., indtil de svarer, eller 30 sek. er gået) */
function ringPeer(peer: Peer) {
  if (!state || ringing.has(peer.id)) return;
  const s = state;
  const target = supabase.channel(`ring:${peer.id}`, { config: { broadcast: { self: false } } });
  const others = s.participants.filter((p) => p.peer.id !== peer.id && p.state !== 'ringing').map((p) => p.peer);
  const ring = () => target.send({ type: 'broadcast', event: 'ring', payload: { id: s.id, conversationId: s.role === 'caller' && s.peer.id === peer.id ? s.conversationId : null, video: s.video, from: me, with: others } });
  target.subscribe((st) => {
    if (st === 'SUBSCRIBED') ring();
  });
  const repeat = setInterval(ring, 3000);
  const timeout = setTimeout(() => {
    // Intet svar: fortæl de andre, og fjern personen
    send('gone', { who: peer.id });
    onGone(peer.id, 'no-answer');
  }, RING_TIMEOUT);
  ringing.set(peer.id, { repeat, timeout, ch: target });
  // Push til telefonen, så de kan tage den, selv om appen er lukket (ignoreres, hvis push ikke er sat op)
  supabase.rpc('ring_push', { callee: peer.id, conversation: s.conversationId, video: s.video }).then(() => {}, () => {});
}
function stopRinging(id: string) {
  const r = ringing.get(id);
  if (!r) return;
  clearInterval(r.repeat);
  clearTimeout(r.timeout);
  supabase.removeChannel(r.ch);
  ringing.delete(id);
}
function stopAllRinging() {
  [...ringing.keys()].forEach(stopRinging);
}

const fresh = { speaker: true, poor: false, minimized: false, hint: null, cameraOff: false, startedAt: null, endReason: null, with: [] as Peer[] } as const;

/** Ring op til en person i en 1:1-samtale */
export async function startCall(peer: Peer, conversationId: string, video: boolean) {
  if (state) return;
  logged = false;
  const id = uuid();
  const base: CallState = { id, role: 'caller', peer, conversationId, video, status: 'calling', local: null, participants: [], ...fresh };
  if (!callsSupported()) return set({ ...base, status: 'ended', endReason: 'unsupported' });
  set(base);
  let local: MediaStream;
  try {
    local = await getMedia(video);
  } catch {
    return set({ ...base, status: 'ended', endReason: 'denied' });
  }
  if (now()?.id !== id) return local.getTracks().forEach((t) => t.stop());
  patch({ local });
  startAudio();
  await joinCall(id);
  if (now()?.id !== id) return;
  tone = playTone('ringback');
  addParticipant(peer, 'ringing');
  ringPeer(peer);
}

/** Tilføj én eller flere personer til opkaldet (op til 4 i alt) */
export function addToCall(peers: Peer[]) {
  if (!state || state.status === 'ended' || state.status === 'ringing-in') return;
  const room = MAX_IN_CALL - 1 - state.participants.length;
  const list = peers.filter((p) => p.id !== me?.id && !state!.participants.some((x) => x.peer.id === p.id)).slice(0, Math.max(0, room));
  if (!list.length) return;
  list.forEach((p) => addParticipant(p, 'ringing'));
  send('invited', { peers: list });
  list.forEach(ringPeer);
  showHint(list.length === 1 ? `Ringer til ${list[0].name.split(' ')[0]}…` : `Ringer til ${list.length} personer…`);
}

/* ---------- Bliv ringet op ---------- */

/** Må denne person ringe til dig? Ikke blokeret, og I følger hinanden eller deler en samtale */
async function mayRing(self: string, from: string) {
  const [{ data: blocked }, { data: f }, { data: mine }] = await Promise.all([
    supabase.from('blocks').select('blocked_id').eq('blocker_id', self).eq('blocked_id', from),
    supabase.from('follows').select('follower_id').eq('status', 'accepted').or(`and(follower_id.eq.${self},followee_id.eq.${from}),and(follower_id.eq.${from},followee_id.eq.${self})`),
    supabase.from('conversation_members').select('conversation_id').eq('user_id', self),
  ]);
  if ((blocked ?? []).length) return false;
  if ((f ?? []).length) return true;
  const ids = (mine ?? []).map((m) => m.conversation_id as string);
  if (!ids.length) return false;
  const { data: shared } = await supabase.from('conversation_members').select('conversation_id').in('conversation_id', ids).eq('user_id', from).limit(1);
  return (shared ?? []).length > 0;
}

/** Lyt efter opkald til dig (monteres én gang, når man er logget ind) */
export function listenForCalls(self: Peer) {
  me = self;
  if (ringCh) supabase.removeChannel(ringCh);
  ringCh = supabase.channel(`ring:${self.id}`, { config: { broadcast: { self: false } } });
  ringCh.on('broadcast', { event: 'ring' }, async ({ payload }) => {
    const { id, conversationId, video, from } = payload as { id: string; conversationId: string | null; video: boolean; from: Peer };
    const withPeers = ((payload.with ?? []) as Peer[]).filter((p) => p.id !== self.id);
    if (!from?.id || from.id === self.id || state?.id === id) return;
    // Optaget i et andet opkald
    if (state && state.status !== 'ended') {
      const ch = supabase.channel(`call:${id}`);
      ch.subscribe((st) => {
        if (st === 'SUBSCRIBED') {
          ch.send({ type: 'broadcast', event: 'busy', payload: { from: self.id, fromPeer: self } });
          setTimeout(() => supabase.removeChannel(ch), 1000);
        }
      });
      return;
    }
    if (!(await mayRing(self.id, from.id))) return;
    if ((state && state.status !== 'ended') || (state as CallState | null)?.id === id) return;
    // Samtalen bruges kun, hvis du selv er med i den
    let conv: string | null = null;
    if (conversationId) {
      const { data } = await supabase.from('conversation_members').select('conversation_id').eq('conversation_id', conversationId).eq('user_id', self.id).maybeSingle();
      conv = data ? conversationId : null;
    }
    logged = true; // kun den, der startede opkaldet, logger
    set({ id, role: 'callee', peer: from, conversationId: conv, video: !!video, status: 'ringing-in', local: null, participants: [], ...fresh, with: withPeers });
    await joinCall(id);
    tone = playTone('ring');
    incomingTimer = setTimeout(() => {
      if (state?.id === id && state.status === 'ringing-in') finish('cancelled', true);
    }, RING_TIMEOUT + 5000);
  });
  ringCh.subscribe();
  return () => {
    if (ringCh) supabase.removeChannel(ringCh);
    ringCh = null;
  };
}

/** Tag den: sig "join", så alle i opkaldet forbinder til dig */
export async function acceptCall() {
  if (!state || state.role !== 'callee' || state.status !== 'ringing-in') return;
  if (incomingTimer) clearTimeout(incomingTimer);
  stopTone();
  const id = state.id;
  if (!callsSupported()) return finish('unsupported', true);
  patch({ status: 'connecting' });
  let local: MediaStream;
  try {
    local = await getMedia(state.video);
  } catch {
    send('decline');
    return finish('denied', true);
  }
  if (now()?.id !== id) return local.getTracks().forEach((t) => t.stop());
  patch({ local });
  startAudio();
  // De andre, der allerede er med, vises med det samme (de forbinder om lidt)
  addParticipant(state.peer, 'connecting');
  state.with.forEach((p) => addParticipant(p, 'connecting'));
  send('join');
}

/** Afvis */
export function declineCall() {
  if (!state) return;
  send('decline');
  finish('declined', true);
}

/** Læg på (eller opgiv at ringe) */
export function hangUp() {
  if (!state) return;
  send('leave');
  finish(state.status === 'calling' && !othersConnected() ? 'cancelled' : 'hangup');
}

/** Fortæl de andre, om dit kamera er slukket */
function sendState() {
  if (!state) return;
  send('state', { cameraOff: state.cameraOff || !state.video });
}

/** Video til/fra (først når opkaldet er i gang). Er det et lydopkald, slås video til og forbindelserne forhandles på ny. */
export async function toggleCamera() {
  if (!state?.local || state.status !== 'active') return;
  if (state.video && state.local.getVideoTracks().length) {
    const off = !state.cameraOff;
    state.local.getVideoTracks().forEach((t) => (t.enabled = !off));
    patch({ cameraOff: off });
    sendState();
    return;
  }
  try {
    const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } });
    const track = cam.getVideoTracks()[0];
    if (!track || !state?.local) return track?.stop();
    state.local.addTrack(track);
    pcs.forEach((conn) => conn.addTrack(track, state!.local!));
    patch({ video: true, cameraOff: false, local: new MediaStream(state.local.getTracks()) });
    // Forhandl på ny med hver af de andre
    for (const p of state.participants) {
      const conn = pcs.get(p.peer.id);
      if (!conn || conn.signalingState !== 'stable') continue;
      const offer = await conn.createOffer();
      await conn.setLocalDescription(offer);
      send('offer', { to: p.peer.id, sdp: offer });
    }
    sendState();
  } catch {
    showHint('Giv adgang til kameraet for at slå video til');
  }
}

/* ---------- Lyd ud: højttaler eller "ved øret" ---------- */

let remoteEl: HTMLMediaElement | null = null;
/** Elementerne, der afspiller de andres lyd (ét pr. deltager) */
const remoteEls = new Set<HTMLMediaElement>();
export function registerRemoteEl(el: HTMLMediaElement | null, add = true) {
  if (!el) return;
  if (add) remoteEls.add(el);
  else remoteEls.delete(el);
  remoteEl = el;
  applyOutput();
}

function applyOutput() {
  if (!state) return;
  remoteEls.forEach((el) => {
    try {
      el.volume = state!.speaker ? 1 : 0.35;
    } catch {}
  });
}

/**
 * Højttaler til/fra. Kan browseren vælge lydudgang (setSinkId), skiftes der mellem udgange;
 * ellers styres lydstyrken. Kan ingen af delene (fx iPhone), vises en kort besked i stedet.
 */
export async function toggleSpeaker() {
  if (!state) return;
  const speaker = !state.speaker;
  // Telefonen: skift mellem højttaler og øret direkte
  const native = setNativeSpeaker(speaker);
  if (native !== null) {
    if (native) patch({ speaker });
    else showHint('Højttaleren kunne ikke skiftes');
    return;
  }
  const el = remoteEl as (HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }) | null;
  let ok = false;
  try {
    if (el?.setSinkId && navigator.mediaDevices?.enumerateDevices) {
      const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      if (outs.length > 1) {
        const loud = outs.find((d) => /speaker|højttaler|built-in speaker/i.test(d.label)) ?? outs.find((d) => d.deviceId !== 'default') ?? outs[0];
        const quiet = outs.find((d) => /earpiece|receiver|øre/i.test(d.label)) ?? outs.find((d) => d.deviceId === 'default') ?? outs[0];
        const sink = (speaker ? loud : quiet).deviceId;
        await Promise.all([...remoteEls].map((x) => (x as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(sink)));
        ok = true;
      }
    }
  } catch {}
  if (!ok && el) {
    // Lydstyrke som "ved øret" / højttaler. iPhone tillader ikke at ændre den fra en side.
    const want = speaker ? 1 : 0.35;
    remoteEls.forEach((x) => {
      try {
        x.volume = want;
      } catch {}
    });
    ok = Math.abs(el.volume - want) < 0.01;
  }
  if (!ok) return showHint('Styr lyden med telefonens knapper');
  patch({ speaker });
  applyOutput();
}

let hintTimer: ReturnType<typeof setTimeout> | null = null;
function showHint(text: string) {
  patch({ hint: text });
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => patch({ hint: null }), 2600);
}

/* ---------- Forbindelsens kvalitet ---------- */

let qualityTimer: ReturnType<typeof setInterval> | null = null;
function watchQuality() {
  if (qualityTimer) return;
  let last = { lost: 0, got: 0 };
  qualityTimer = setInterval(async () => {
    if (!state || state.status === 'ended' || !pcs.size) {
      if (qualityTimer) clearInterval(qualityTimer);
      qualityTimer = null;
      return;
    }
    try {
      let lost = 0;
      let got = 0;
      let rtt = 0;
      for (const conn of pcs.values()) {
        const stats = await conn.getStats();
        stats.forEach((r: any) => {
          if (r.type === 'inbound-rtp' && r.kind === 'audio') {
            lost += r.packetsLost ?? 0;
            got += r.packetsReceived ?? 0;
          }
          if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime) rtt = Math.max(rtt, r.currentRoundTripTime);
        });
      }
      const dl = lost - last.lost;
      const dg = got - last.got;
      last = { lost, got };
      const loss = dg + dl > 0 ? dl / (dg + dl) : 0;
      const poor = loss > 0.08 || rtt > 0.6;
      if (state && poor !== state.poor) patch({ poor });
    } catch {}
  }, 3000);
}

/* ---------- Lille / stor ---------- */

/** Gør opkaldet lille (pille), så man kan bruge appen imens, eller stort igen */
export function setMinimized(minimized: boolean) {
  if (state && state.status !== 'ended') patch({ minimized });
}

/** 1:1-samtalen med den, du ringer med (oprettes, hvis du ikke allerede har en) */
export async function chatWithPeer(): Promise<string | null> {
  if (!state) return null;
  if (state.conversationId) return state.conversationId;
  const { data } = await supabase.rpc('start_conversation', { member_ids: [state.peer.id] });
  return (data as string) ?? null;
}

/** Luk opkaldsskærmen efter "Opkaldet er slut" */
export function dismissCall() {
  if (state?.status === 'ended') set(null);
}

/* ---------- Afslut og log ---------- */

/** Telefonen: lydsession, skærmen holdes tændt og højttaler som valgt */
function startAudio() {
  if (Platform.OS === 'web' || !state) return;
  callAudioStart(state.video);
  setNativeSpeaker(state.speaker);
}

function finish(reason: EndReason, quiet = false) {
  if (!state || state.status === 'ended') return;
  if (Platform.OS !== 'web') callAudioStop();
  if (incomingTimer) clearTimeout(incomingTimer);
  incomingTimer = null;
  stopAllRinging();
  stopTone();
  if (qualityTimer) clearInterval(qualityTimer);
  qualityTimer = null;
  const s = state;
  const seconds = s.startedAt ? Math.round((Date.now() - s.startedAt) / 1000) : 0;
  pcs.forEach((conn) => {
    conn.getSenders().forEach((x) => x.track?.stop());
    try {
      conn.close();
    } catch {}
  });
  pcs.clear();
  pendingIce.clear();
  s.local?.getTracks().forEach((t) => t.stop());
  const ch = callCh;
  callCh = null;
  if (ch) setTimeout(() => supabase.removeChannel(ch), 800);

  // Kun den, der startede opkaldet, skriver det i 1:1-samtalen
  if (s.role === 'caller' && !logged && s.conversationId && reason !== 'denied' && reason !== 'unsupported') {
    logged = true;
    const status = s.startedAt ? 'ended' : reason === 'declined' ? 'declined' : reason === 'busy' ? 'busy' : 'missed';
    supabase
      .from('messages')
      .insert({ conversation_id: s.conversationId, sender_id: me?.id, body: s.video ? 'Videoopkald' : 'Opkald', kind: 'call', call: { video: s.video, status, seconds } } as never)
      .then(() => {});
  }

  if (quiet && (reason === 'declined' || reason === 'cancelled' || reason === 'unsupported')) {
    // Modtageren: afvist eller ubesvaret lukker bare (uden "Opkaldet er slut")
    if (reason !== 'unsupported') return set(null);
  }
  set({ ...s, status: 'ended', endReason: reason, local: null, participants: [], minimized: false, hint: null });
  const id = s.id;
  setTimeout(() => {
    if (state?.id === id && state.status === 'ended') set(null);
  }, reason === 'denied' || reason === 'unsupported' ? 6000 : 1800);
}

/* ---------- Tekster ---------- */

export const fmtDuration = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

export function endText(r: EndReason | null) {
  switch (r) {
    case 'declined':
      return 'Opkaldet blev afvist';
    case 'busy':
      return 'Optaget';
    case 'no-answer':
      return 'Intet svar';
    case 'failed':
      return 'Forbindelsen blev afbrudt';
    case 'denied':
      return 'Giv adgang til mikrofon (og kamera) for at ringe';
    case 'unsupported':
      return 'Opkald kræver den nyeste udgave af appen';
    case 'cancelled':
      return 'Ubesvaret opkald';
    default:
      return 'Opkaldet er slut';
  }
}

/** Tekst til et opkald i samtalen og samtalelisten */
export function callLabel(call: { video?: boolean; status?: string; seconds?: number } | null | undefined, mine: boolean) {
  const kind = call?.video ? 'Videoopkald' : 'Opkald';
  if (!call) return kind;
  if (call.status === 'ended') return `${kind} · ${fmtDuration(call.seconds ?? 0)}`;
  if (call.status === 'declined') return mine ? `${kind} · afvist` : `Afvist ${kind.toLowerCase()}`;
  if (call.status === 'busy') return `${kind} · optaget`;
  return mine ? `${kind} · intet svar` : `Ubesvaret ${kind.toLowerCase()}`;
}
