/*
 * Opkald på telefonen: react-native-webrtc (WebRTC), react-native-incall-manager (højttaler, ringetone,
 * lydsession) og expo-keep-awake (skærmen slukker ikke under et opkald).
 * registerGlobals() gør RTCPeerConnection, MediaStream og navigator.mediaDevices tilgængelige,
 * så calls.ts kan bruge samme kode som i browseren.
 */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { createElement, type ComponentType } from 'react';
import { Vibration } from 'react-native';
import InCallManager from 'react-native-incall-manager';
import { registerGlobals, RTCView } from 'react-native-webrtc';

let ready = false;
export function initRtc() {
  if (ready) return;
  ready = true;
  try {
    registerGlobals();
  } catch {
    /* Modulet mangler (fx Expo Go): opkald vises som "ikke muligt" */
  }
}
initRtc();

const KEEP = 'ciircle-opkald';

export function callAudioStart(video: boolean) {
  try {
    InCallManager.start({ media: video ? 'video' : 'audio' });
  } catch {}
  activateKeepAwakeAsync(KEEP).catch(() => {});
}

export function callAudioStop() {
  try {
    InCallManager.stopRingtone();
    InCallManager.stop();
  } catch {}
  Vibration.cancel();
  deactivateKeepAwake(KEEP).catch(() => {});
}

export function setNativeSpeaker(on: boolean): boolean | null {
  try {
    InCallManager.setForceSpeakerphoneOn(on);
    return true;
  } catch {
    return false;
  }
}

export function nativeTone(kind: 'ring' | 'ringback'): { stop: () => void } | null {
  try {
    if (kind === 'ring') {
      // Telefonens egen ringetone og vibration
      InCallManager.startRingtone('_DEFAULT_', [0, 400, 300, 400], 'playback', 30);
      return { stop: () => InCallManager.stopRingtone() };
    }
    // Ventetone, mens det ringer hos den anden
    InCallManager.start({ media: 'audio', ringback: '_DTMF_' });
    return { stop: () => InCallManager.stopRingback() };
  } catch {
    if (kind === 'ring') {
      Vibration.vibrate([0, 400, 300, 400], true);
      return { stop: () => Vibration.cancel() };
    }
    return null;
  }
}

type VideoProps = { stream: MediaStream | null; mirror?: boolean; style?: object };
/** Video på telefonen */
export const NativeVideo: ComponentType<VideoProps> | null = ({ stream, mirror, style }: VideoProps) =>
  stream ? createElement(RTCView, { streamURL: (stream as unknown as { toURL: () => string }).toURL(), objectFit: 'cover', mirror: !!mirror, style, zOrder: mirror ? 1 : 0 }) : null;
