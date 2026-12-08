/*
 * Platformsdelen af opkald. Web (denne fil): browseren har selv WebRTC, lyd og video,
 * så her er alt tomt. Telefonen bruger rtc.native.ts (react-native-webrtc m.fl.).
 */
import type { ComponentType } from 'react';

/** Telefonen: gør WebRTC tilgængeligt (RTCPeerConnection, mediaDevices …). Web: findes allerede. */
export function initRtc() {}

/** Opkaldet starter/slutter: lydsession, skærmen holdes tændt (kun telefonen) */
export function callAudioStart(_video: boolean) {}
export function callAudioStop() {}

/** Højttaler til/fra på telefonen. Web: null = brug browserens egen løsning. */
export function setNativeSpeaker(_on: boolean): boolean | null {
  return null;
}

/** Ringetone/ventetone på telefonen. Web: null = brug den genererede tone i calls.ts. */
export function nativeTone(_kind: 'ring' | 'ringback'): { stop: () => void } | null {
  return null;
}

/** Video på telefonen (RTCView). Web: bruges ikke (CallLayer viser <video>). */
export const NativeVideo: ComponentType<{ stream: MediaStream | null; mirror?: boolean; style?: object }> | null = null;
