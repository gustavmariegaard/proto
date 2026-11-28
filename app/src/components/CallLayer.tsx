import { createElement, useEffect, useRef, useState } from 'react';
import { LightEdges } from './LightEdges';
import { Animated, Easing, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { router } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import {
  acceptCall,
  declineCall,
  dismissCall,
  endText,
  flipCamera,
  fmtDuration,
  hangUp,
  listenForCalls,
  registerRemoteEl,
  setMinimized,
  toggleCamera,
  toggleHold,
  toggleMute,
  toggleSpeaker,
  useCall,
  type CallState,
} from '@/lib/calls';
import { useMe } from '@/lib/session';
import { color, font } from '@/theme/tokens';
import { Avatar } from './Avatar';
import { Icon, type IconName } from './Icon';
import { T } from './T';

/**
 * Opkald oven på hele appen: "X ringer" (tag den / afvis) og selve opkaldet i fuld skærm.
 * Monteres én gang i (app)/_layout, så man kan blive ringet op, uanset hvor man er.
 */
export function CallLayer() {
  const me = useMe();
  const call = useCall();
  useEffect(() => listenForCalls({ id: me.id, name: me.name, username: me.username, avatar_path: me.avatar_path ?? null }), [me.id, me.name, me.username, me.avatar_path]);
  if (!call) return null;
  if (call.status === 'ringing-in') return <Incoming call={call} />;
  if (call.minimized) return <MiniCall call={call} />;
  return <CallScreen call={call} />;
}

/* ---------- Nogen ringer ---------- */

function Incoming({ call }: { call: CallState }) {
  const insets = useSafeAreaInsets();
  const slide = useRef(new Animated.Value(-160)).current;
  useEffect(() => {
    Animated.spring(slide, { toValue: 0, useNativeDriver: Platform.OS !== 'web', friction: 8 }).start();
  }, [slide]);
  return (
    <Animated.View style={[s.incomingWrap, { top: insets.top + 8, transform: [{ translateY: slide }] }]} accessibilityRole="alert" accessibilityLabel={`${call.peer.name} ringer`}>
      <View style={s.incoming}>
        <Pulse size={52}>
          <Avatar name={call.peer.name} path={call.peer.avatar_path} size={52} />
        </Pulse>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T v="headingS" c={color.white} numberOfLines={1}>
            {call.peer.name}
          </T>
          <T v="caption" c="rgba(255,255,255,0.7)" numberOfLines={1}>
            {call.video ? 'Videoopkald' : 'Opkald'} på ciircle
          </T>
        </View>
        <RoundButton icon="close" label="Afvis" tone="danger" size={48} onPress={declineCall} />
        <RoundButton icon={call.video ? 'video' : 'phone'} label="Tag den" tone="accept" size={48} onPress={acceptCall} />
      </View>
    </Animated.View>
  );
}

/** Bølger, der pulserer ud fra profilbilledet, mens det ringer */
function Pulse({ size, children, on = true }: { size: number; children: React.ReactNode; on?: boolean }) {
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!on) return;
    const loop = Animated.loop(Animated.timing(a, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== 'web' }));
    loop.start();
    return () => loop.stop();
  }, [a, on]);
  const ring = (delay: number) => {
    const v = Animated.modulo(Animated.add(a, delay), 1);
    return (
      <Animated.View
        pointerEvents="none"
        style={[
          s.pulse,
          { width: size, height: size, borderRadius: size / 2, opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.9] }) }] },
        ]}
      />
    );
  };
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {on && ring(0)}
      {on && ring(0.5)}
      {children}
    </View>
  );
}

/* ---------- Selve opkaldet ---------- */

/** Tiden siden opkaldet blev besvaret (opdateres hvert sekund) */
function useElapsed(call: CallState) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (call.status !== 'active') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [call.status]);
  return fmtDuration(Math.max(0, Math.round((now - (call.startedAt ?? now)) / 1000)));
}

function statusText(call: CallState, elapsed: string) {
  if (call.status === 'ended') return endText(call.endReason);
  if (call.status === 'calling') return 'Ringer…';
  if (call.status === 'connecting') return 'Forbinder…';
  if (call.held) return `På hold · ${elapsed}`;
  return elapsed;
}

function CallScreen({ call }: { call: CallState }) {
  const insets = useSafeAreaInsets();
  const elapsed = useElapsed(call);
  const ended = call.status === 'ended';
  const active = call.status === 'active';
  const first = call.peer.name.split(' ')[0] || call.peer.name;
  const showRemoteVideo = active && call.remoteVideo && !call.remoteCameraOff && !call.remoteHeld;
  const status = statusText(call, elapsed);
  const hasVideo = call.video && !!call.local?.getVideoTracks().length;

  // Små beskeder om tilstanden (den andens lyd/hold, din hold, forbindelsen)
  const notes = [
    call.remoteHeld && `${first} har sat opkaldet på hold`,
    !call.remoteHeld && call.remoteMuted && `${first} har slået lyden fra`,
    call.held && 'Du har sat opkaldet på hold',
    call.poor && 'Dårlig forbindelse',
  ].filter(Boolean) as string[];
  const allNotes = [...notes, ...(call.hint ? [call.hint] : [])];

  const openChat = () => {
    setMinimized(true);
    router.push(`/samtale/${call.conversationId}`);
  };

  return (
    <View style={s.screen} accessibilityViewIsModal accessibilityLabel={`Opkald med ${call.peer.name}`}>
      <Backdrop />
      {/* Lyd fra den anden (og video i fuld skærm) */}
      <MediaEl stream={call.remote} remote style={showRemoteVideo ? s.remoteVideo : s.hidden} />
      {showRemoteVideo && <Shade />}

      {/* Øverst: gør lille, og (ved video) navn og tid */}
      <LightEdges />
      <View style={[s.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        {!ended && (
          <Pressable accessibilityRole="button" accessibilityLabel="Gør opkaldet lille" onPress={() => setMinimized(true)} hitSlop={8} style={({ pressed }) => [s.topBtn, pressed && { opacity: 0.7 }]}>
            <Icon name="chevron-down" size={22} color={color.white} stroke={2.5} />
          </Pressable>
        )}
        {showRemoteVideo && (
          <View style={{ flex: 1, minWidth: 0 }} pointerEvents="none">
            <T v="headingS" c={color.white} style={s.shadow} numberOfLines={1}>
              {call.peer.name}
            </T>
            <T v="caption" c="rgba(255,255,255,0.85)" style={[s.shadow, { fontVariant: ['tabular-nums'] }]}>
              {status}
            </T>
          </View>
        )}
      </View>

      {!showRemoteVideo && (
        <View style={[s.center, { paddingTop: insets.top + 56 }]} pointerEvents="none">
          <Pulse size={128} on={call.status === 'calling' || call.status === 'connecting'}>
            <View style={call.remoteHeld || call.held ? { opacity: 0.55 } : undefined}>
              <Avatar name={call.peer.name} path={call.peer.avatar_path} size={128} />
            </View>
          </Pulse>
          <T style={s.name} numberOfLines={1}>
            {call.peer.name}
          </T>
          <T v="body" c="rgba(255,255,255,0.75)" style={{ textAlign: 'center', fontVariant: ['tabular-nums'] }} accessibilityLiveRegion="polite">
            {status}
          </T>
          <Notes list={allNotes} />
        </View>
      )}

      {/* Ved video: beskederne øverst under navnet */}
      {showRemoteVideo && allNotes.length > 0 && (
        <View style={[s.videoNotes, { top: insets.top + 60 }]} pointerEvents="none">
          <Notes list={allNotes} />
        </View>
      )}

      {/* Dig selv i et lille vindue */}
      {hasVideo && call.local && !ended && (
        <View style={[s.self, { top: insets.top + 60 }]}>
          <MediaEl stream={call.local} muted mirror={call.facing === 'user'} style={StyleSheet.absoluteFill} />
          {(call.cameraOff || call.held) && (
            <View style={[StyleSheet.absoluteFill, s.selfOff]}>
              <Glyph name="video-off" size={22} color="rgba(255,255,255,0.7)" />
            </View>
          )}
        </View>
      )}

      <View style={[s.bottom, { paddingBottom: insets.bottom + 24 }]}>
        {ended ? (
          <CallButton glyph="close" caption="Luk" label="Luk" onPress={dismissCall} />
        ) : (
          <>
            {/* Som på en telefon: seks knapper i to rækker og "Læg på" nederst */}
            <View style={s.grid}>
              <CallButton glyph={call.muted ? 'mic-off' : 'mic'} caption="Lydløs" label={call.muted ? 'Slå lyden til' : 'Slå lyden fra'} on={call.muted} onPress={toggleMute} />
              <CallButton glyph="speaker" caption="Højttaler" label={call.speaker ? 'Slå højttaler fra' : 'Slå højttaler til'} on={call.speaker} onPress={toggleSpeaker} />
              <CallButton
                glyph={hasVideo && !call.cameraOff ? 'video' : 'video-off'}
                caption={hasVideo ? 'Kamera' : 'Video'}
                label={hasVideo ? (call.cameraOff ? 'Tænd kamera' : 'Sluk kamera') : 'Slå video til'}
                on={hasVideo && !call.cameraOff}
                onPress={toggleCamera}
              />
              <CallButton glyph="flip" caption="Vend" label="Vend kamera" disabled={!hasVideo || call.cameraOff} onPress={flipCamera} />
              <CallButton glyph="pause" caption={call.held ? 'Genoptag' : 'Hold'} label={call.held ? 'Genoptag opkaldet' : 'Sæt opkaldet på hold'} on={call.held} disabled={!active} onPress={toggleHold} />
              <CallButton glyph="chat" caption="Besked" label="Skriv i samtalen" onPress={openChat} />
            </View>
            <CallButton glyph="hangup" caption="Læg på" label="Læg på" tone="danger" size={72} onPress={hangUp} />
          </>
        )}
      </View>
    </View>
  );
}

/** Små beskeder om opkaldet (den andens lyd og hold, din hold, forbindelsen) */
function Notes({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <View style={s.notes} accessibilityLiveRegion="polite">
      {list.map((n) => (
        <View key={n} style={s.note}>
          <T v="captionStrong" c={color.white}>
            {n}
          </T>
        </View>
      ))}
    </View>
  );
}

/** Lille pille nederst, mens opkaldet kører i baggrunden. Tryk for at åbne det igen. */
function MiniCall({ call }: { call: CallState }) {
  const insets = useSafeAreaInsets();
  const elapsed = useElapsed(call);
  return (
    <View style={[s.miniWrap, { bottom: insets.bottom + 100 }]} pointerEvents="box-none">
      {/* Lyden spiller videre, selv om opkaldet er lille */}
      <MediaEl stream={call.remote} remote style={s.hidden} />
      <Pressable accessibilityRole="button" accessibilityLabel={`Opkald med ${call.peer.name}, ${statusText(call, elapsed)}. Åbn opkaldet`} onPress={() => setMinimized(false)} style={({ pressed }) => [s.mini, pressed && { transform: [{ scale: 0.97 }] }]}>
        <View style={s.miniDot} />
        <Avatar name={call.peer.name} path={call.peer.avatar_path} size={26} />
        <T v="label" c={color.white} numberOfLines={1} style={{ flexShrink: 1 }}>
          {call.peer.name.split(' ')[0]}
        </T>
        <T v="label" c={color.accent} style={{ fontVariant: ['tabular-nums'] }}>
          {statusText(call, elapsed)}
        </T>
        {call.muted && <Glyph name="mic-off" size={16} color="rgba(255,255,255,0.8)" />}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Læg på" onPress={hangUp} hitSlop={6} style={({ pressed }) => [s.miniEnd, pressed && { opacity: 0.8 }]}>
        <Glyph name="hangup" size={18} color={color.white} />
      </Pressable>
    </View>
  );
}

/** Mørk toning bag knapperne, når den andens video fylder skærmen */
function Shade() {
  return (
    <View style={s.shadeBottom} pointerEvents="none">
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="call-shade" cx="50%" cy="100%" r="100%">
            <Stop offset="0" stopColor="#000" stopOpacity={0.7} />
            <Stop offset="1" stopColor="#000" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#call-shade)" />
      </Svg>
    </View>
  );
}

function Backdrop() {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="call-bg" cx="50%" cy="30%" r="80%">
            <Stop offset="0" stopColor={color.green900} />
            <Stop offset="1" stopColor={color.ink900} />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#call-bg)" />
      </Svg>
    </View>
  );
}

/** <video> i browseren (afspiller også lyden) */
function MediaEl({ stream, muted, mirror, remote, style }: { stream: MediaStream | null; muted?: boolean; mirror?: boolean; remote?: boolean; style?: object }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) el.play?.().catch(() => {});
  }, [stream]);
  // Den andens lyd: højttaler og hold styres på dette element
  useEffect(() => {
    if (!remote) return;
    registerRemoteEl(ref.current);
    return () => registerRemoteEl(null);
  }, [remote]);
  if (Platform.OS !== 'web') return null;
  const flat = StyleSheet.flatten(style) as Record<string, unknown>;
  return createElement('video', {
    ref,
    autoPlay: true,
    playsInline: true,
    muted: !!muted,
    style: { ...flat, objectFit: 'cover', transform: mirror ? 'scaleX(-1)' : undefined, backgroundColor: 'transparent' },
  });
}

function RoundButton({
  icon,
  label,
  onPress,
  tone,
  size = 56,
  caption,
  strike,
  hangup,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  tone: 'glass' | 'on' | 'danger' | 'accept';
  size?: number;
  caption?: string;
  strike?: boolean;
  hangup?: boolean;
}) {
  const bg = tone === 'danger' ? color.danger : tone === 'accept' ? color.accent : tone === 'on' ? color.white : 'rgba(255,255,255,0.16)';
  const fg = tone === 'accept' || tone === 'on' ? color.ink900 : color.white;
  return (
    <View style={s.btnWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed }) => [{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }, pressed && { transform: [{ scale: 0.94 }] }]}
      >
        <View style={hangup ? { transform: [{ rotate: '135deg' }] } : undefined}>
          <Icon name={icon} size={size > 56 ? 28 : 24} color={fg} />
        </View>
        {strike && <View style={[s.strike, { backgroundColor: fg }]} />}
      </Pressable>
      {!!caption && (
        <T v="caption" c="rgba(255,255,255,0.8)">
          {caption}
        </T>
      )}
    </View>
  );
}

/* ---------- Knapper og ikoner til opkaldet ---------- */

type GlyphName = 'mic' | 'mic-off' | 'speaker' | 'video' | 'video-off' | 'flip' | 'pause' | 'chat' | 'hangup' | 'close';

const G = 'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"';
const glyphs: Partial<Record<GlyphName, string>> = {
  'mic-off': `<path d="M9 9V6a3 3 0 0 1 5.6-1.5M15 10.5V12a3 3 0 0 1-4.7 2.5M19 11a7 7 0 0 1-1 3.6M5 11a7 7 0 0 0 11.2 5.6M12 18v3M4 4l16 16" ${G}/>`,
  speaker: `<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" ${G}/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" ${G}/>`,
  'video-off': `<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H13a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 13 18H4.5A1.5 1.5 0 0 1 3 16.5z" ${G}/><path d="M14.5 10.5L21 7v10l-6.5-3.5M3 3l18 18" ${G}/>`,
  flip: `<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" ${G}/><path d="M9 13a3 3 0 0 1 5.2-2M15 13a3 3 0 0 1-5.2 2M14.5 9.5v1.8h-1.8M9.5 16.5v-1.8h1.8" ${G}/>`,
  pause: `<rect x="7" y="5.5" width="3.2" height="13" rx="1.2" fill="currentColor"/><rect x="13.8" y="5.5" width="3.2" height="13" rx="1.2" fill="currentColor"/>`,
};
const iconFor: Partial<Record<GlyphName, IconName>> = { mic: 'mic', video: 'video', chat: 'chat', close: 'close', hangup: 'phone' };

function Glyph({ name, size, color: c }: { name: GlyphName; size: number; color: string }) {
  const xml = glyphs[name];
  if (xml) return <SvgXml xml={`<svg viewBox="0 0 24 24">${xml}</svg>`} width={size} height={size} color={c} />;
  const icon = iconFor[name] ?? 'phone';
  return (
    <View style={name === 'hangup' ? { transform: [{ rotate: '135deg' }] } : undefined}>
      <Icon name={icon} size={size} color={c} />
    </View>
  );
}

/** Rund knap med tekst under (som på en telefon). `on` = slået til (hvid). */
function CallButton({
  glyph,
  caption,
  label,
  onPress,
  on,
  disabled,
  tone,
  size = 64,
}: {
  glyph: GlyphName;
  caption: string;
  label: string;
  onPress: () => void;
  on?: boolean;
  disabled?: boolean;
  tone?: 'danger';
  size?: number;
}) {
  const bg = tone === 'danger' ? color.danger : on ? color.white : 'rgba(255,255,255,0.14)';
  const fg = on && tone !== 'danger' ? color.ink900 : color.white;
  return (
    <View style={[s.cbWrap, disabled && { opacity: 0.35 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: !!on, disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }, pressed && { transform: [{ scale: 0.93 }] }]}
      >
        <Glyph name={glyph} size={size >= 72 ? 30 : 26} color={fg} />
      </Pressable>
      <T v="caption" c="rgba(255,255,255,0.85)" numberOfLines={1}>
        {caption}
      </T>
    </View>
  );
}

const s = StyleSheet.create({
  incomingWrap: { position: 'absolute', left: 10, right: 10, zIndex: 1000, alignItems: 'center' },
  incoming: {
    width: '100%',
    maxWidth: 480,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingLeft: 14,
    paddingRight: 12,
    borderRadius: 26,
    backgroundColor: color.ink900,
    boxShadow: '0 12px 36px rgba(0,0,0,0.35)',
  } as object,
  pulse: { position: 'absolute', backgroundColor: color.accent },
  screen: { ...StyleSheet.absoluteFill, zIndex: 1000, backgroundColor: color.ink900, overflow: 'hidden' } as object,
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  remoteVideo: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  center: { flex: 1, alignItems: 'center', gap: 10, paddingHorizontal: 24 },
  name: { marginTop: 22, fontFamily: font.title, fontSize: 28, lineHeight: 34, color: color.white, textAlign: 'center' },
  top: { position: 'absolute', left: 0, right: 0, top: 0, zIndex: 2, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14 },
  topBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.14)' },
  shadeBottom: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '55%' },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', gap: 22, paddingTop: 16, paddingHorizontal: 24 },
  grid: { width: '100%', maxWidth: 340, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 18 },
  cbWrap: { width: '33.33%', alignItems: 'center', gap: 8 },
  notes: { alignItems: 'center', gap: 6, marginTop: 6 },
  videoNotes: { position: 'absolute', left: 16, right: 130, zIndex: 2, alignItems: 'flex-start' },
  note: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)' },
  miniWrap: { position: 'absolute', left: 12, right: 12, zIndex: 1000, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  mini: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    paddingLeft: 12,
    paddingRight: 16,
    borderRadius: 999,
    backgroundColor: color.ink900,
    boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
  } as object,
  miniDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent },
  miniEnd: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.danger, boxShadow: '0 8px 24px rgba(0,0,0,0.3)' } as object,
  shadow: { textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } },
  self: { position: 'absolute', right: 14, zIndex: 3, width: 104, height: 148, borderRadius: 18, overflow: 'hidden', backgroundColor: color.ink700, borderWidth: 2, borderColor: 'rgba(255,255,255,0.25)' },
  selfOff: { alignItems: 'center', justifyContent: 'center', backgroundColor: color.ink700 },
  btnWrap: { alignItems: 'center', gap: 8 },
  strike: { position: 'absolute', width: 30, height: 2.5, borderRadius: 2, transform: [{ rotate: '-45deg' }] },
});
