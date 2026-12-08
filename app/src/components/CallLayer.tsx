import { createElement, useEffect, useRef, useState } from 'react';
import { NativeVideo } from '@/lib/rtc';
import { LightEdges } from './LightEdges';
import { Animated, Easing, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { router, usePathname } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import {
  acceptCall,
  addToCall,
  chatWithPeer,
  declineCall,
  dismissCall,
  endText,
  fmtDuration,
  hangUp,
  listenForCalls,
  MAX_IN_CALL,
  registerRemoteEl,
  setMinimized,
  toggleCamera,
  toggleSpeaker,
  useCall,
  type CallState,
  type Participant,
  type Peer,
} from '@/lib/calls';
import { supabase } from '@/lib/supabase';
import { CheckBox } from './CheckBox';
import { Choice, parts } from './CreateParts';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import { Button } from './Button';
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
          <T v="caption" c="rgba(255,255,255,0.7)" numberOfLines={2}>
            {call.with.length
              ? `Tilføjer dig til et opkald med ${names(call.with)}`
              : `${call.video ? 'Videoopkald' : 'Opkald'} på ciircle`}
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

const first = (p: Peer) => p.name.split(' ')[0] || p.name;
const names = (list: Peer[]) => (list.length <= 2 ? list.map(first).join(' og ') : `${list.slice(0, -1).map(first).join(', ')} og ${first(list[list.length - 1])}`);

function statusText(call: CallState, elapsed: string) {
  if (call.status === 'ended') return endText(call.endReason);
  if (call.status === 'calling') return 'Ringer…';
  if (call.status === 'connecting') return 'Forbinder…';
  const inCall = call.participants.filter((p) => p.state === 'connected').length + 1;
  return inCall > 2 ? `${inCall} i opkaldet · ${elapsed}` : elapsed;
}

/** De andres lyd (ét usynligt element pr. deltager). Spiller videre, når opkaldet er lille. */
function Audio({ list }: { list: Participant[] }) {
  return (
    <>
      {list.map((p) => (
        <MediaEl key={p.peer.id} stream={p.stream} remote style={s.hidden} />
      ))}
    </>
  );
}

function CallScreen({ call }: { call: CallState }) {
  const insets = useSafeAreaInsets();
  const elapsed = useElapsed(call);
  const [adding, setAdding] = useState(false);
  const path = usePathname();
  const ended = call.status === 'ended';
  const active = call.status === 'active';
  const others = call.participants;
  const group = others.length > 1;
  const solo = !group ? others[0] : undefined;
  const soloVideo = !!solo && solo.state === 'connected' && solo.video && !solo.cameraOff;
  const status = statusText(call, elapsed);
  const hasVideo = call.video && !!call.local?.getVideoTracks().length;
  const notes = [call.poor && 'Dårlig forbindelse', call.hint].filter(Boolean) as string[];
  // Den, man taler med (kan være en anden end den, man ringede til, hvis nogen er gået)
  const main = solo?.peer ?? call.peer;
  const title = group ? names(others.map((p) => p.peer)) : main.name;

  // Gør lille og gå til chatten med personen (opkaldet fortsætter)
  const minimize = async () => {
    setMinimized(true);
    const id = await chatWithPeer();
    // Står du allerede i chatten, bliver du der
    if (id && path !== `/samtale/${id}`) router.navigate(`/samtale/${id}`);
  };

  return (
    <View style={s.screen} accessibilityViewIsModal accessibilityLabel={`Opkald med ${title}`}>
      <Backdrop />
      <Audio list={others} />
      {soloVideo && <MediaEl stream={solo!.stream} muted style={s.remoteVideo} />}
      {soloVideo && <Shade />}

      <LightEdges />
      {soloVideo && (
        <View style={[s.top, { paddingTop: insets.top + 12 }]} pointerEvents="none">
          <View style={{ flex: 1, minWidth: 0 }}>
            <T v="headingS" c={color.white} style={s.shadow} numberOfLines={1}>
              {title}
            </T>
            <T v="caption" c="rgba(255,255,255,0.85)" style={[s.shadow, { fontVariant: ['tabular-nums'] }]}>
              {status}
            </T>
          </View>
        </View>
      )}

      {/* Én anden: stort billede i midten. Flere: et gitter med hver deltager. */}
      {!soloVideo && !group && (
        <View style={[s.center, { paddingTop: insets.top + 56 }]} pointerEvents="none">
          <Pulse size={128} on={call.status === 'calling' || call.status === 'connecting'}>
            <Avatar name={main.name} path={main.avatar_path} size={128} />
          </Pulse>
          <T style={s.name} numberOfLines={1}>
            {title}
          </T>
          <T v="body" c="rgba(255,255,255,0.75)" style={{ textAlign: 'center', fontVariant: ['tabular-nums'] }} accessibilityLiveRegion="polite">
            {status}
          </T>
          <Notes list={notes} />
        </View>
      )}
      {group && (
        <View style={[s.groupWrap, { paddingTop: insets.top + 20 }]}>
          <T v="body" c="rgba(255,255,255,0.85)" style={{ textAlign: 'center', fontVariant: ['tabular-nums'] }} accessibilityLiveRegion="polite">
            {status}
          </T>
          <View style={s.tiles}>
            {others.map((p) => (
              <Tile key={p.peer.id} p={p} />
            ))}
          </View>
          <Notes list={notes} />
        </View>
      )}
      {soloVideo && notes.length > 0 && (
        <View style={[s.videoNotes, { top: insets.top + 64 }]} pointerEvents="none">
          <Notes list={notes} />
        </View>
      )}

      {/* Dig selv i et lille vindue */}
      {hasVideo && call.local && !ended && (
        <View style={[s.self, { top: insets.top + 60 }]}>
          <MediaEl stream={call.local} muted mirror style={StyleSheet.absoluteFill} />
          {call.cameraOff && (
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
            {/* Kun det nødvendige: tilføj, gør lille, video (når opkaldet er i gang), højttaler og læg på */}
            <View style={s.row}>
              <CallButton glyph="add" caption="Tilføj" label="Tilføj personer til opkaldet" disabled={others.length >= MAX_IN_CALL - 1} onPress={() => setAdding(true)} />
              <CallButton glyph="minimize" caption="Minimér" label="Gør opkaldet lille og gå til chatten" onPress={minimize} />
              <CallButton
                glyph={hasVideo && !call.cameraOff ? 'video' : 'video-off'}
                caption="Video"
                label={!active ? 'Video kan slås til, når opkaldet er i gang' : hasVideo ? (call.cameraOff ? 'Tænd kamera' : 'Sluk kamera') : 'Slå video til'}
                on={hasVideo && !call.cameraOff}
                disabled={!active}
                onPress={toggleCamera}
              />
              <CallButton glyph="speaker" caption="Højttaler" label={call.speaker ? 'Slå højttaler fra' : 'Slå højttaler til'} on={call.speaker} onPress={toggleSpeaker} />
            </View>
            <CallButton glyph="hangup" caption="Læg på" label="Læg på" tone="danger" size={72} onPress={hangUp} />
          </>
        )}
      </View>
      <InvitePicker open={adding} call={call} onClose={() => setAdding(false)} />
    </View>
  );
}

/** En deltager i et gruppeopkald: video eller profilbillede, navn og tilstand */
function Tile({ p }: { p: Participant }) {
  const showVideo = p.state === 'connected' && p.video && !p.cameraOff;
  return (
    <View style={s.tile} accessibilityLabel={`${p.peer.name}${p.state === 'ringing' ? ', ringer' : p.state === 'connecting' ? ', forbinder' : ''}`}>
      {showVideo ? (
        <MediaEl stream={p.stream} muted style={StyleSheet.absoluteFill} />
      ) : (
        <View style={s.tileCenter}>
          <View style={p.state !== 'connected' ? { opacity: 0.55 } : undefined}>
            <Avatar name={p.peer.name} path={p.peer.avatar_path} size={72} />
          </View>
        </View>
      )}
      <View style={s.tileName}>
        <T v="captionStrong" c={color.white} numberOfLines={1} style={{ flexShrink: 1 }}>
          {first(p.peer)}
        </T>
        {p.state !== 'connected' && (
          <T v="caption" c="rgba(255,255,255,0.7)">
            {p.state === 'ringing' ? 'Ringer…' : 'Forbinder…'}
          </T>
        )}
      </View>
    </View>
  );
}

/** Tilføj personer: dem du følger og skriver med. Vælg en eller flere. */
function InvitePicker({ open, call, onClose }: { open: boolean; call: CallState; onClose: () => void }) {
  const me = useMe();
  const insets = useSafeAreaInsets();
  const [people, setPeople] = useState<Peer[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const room = MAX_IN_CALL - 1 - call.participants.length;

  useEffect(() => {
    if (!open) return;
    setPicked([]);
    setQ('');
    (async () => {
      const [{ data: f }, { data: convs }] = await Promise.all([
        supabase.from('follows').select('p:profiles!follows_followee_id_fkey(id, name, username, avatar_path)').eq('follower_id', me.id).eq('status', 'accepted').limit(100),
        supabase.from('conversation_members').select('conversation_id').eq('user_id', me.id),
      ]);
      const ids = (convs ?? []).map((c) => c.conversation_id as string);
      const { data: mates } = ids.length
        ? await supabase.from('conversation_members').select('p:profiles(id, name, username, avatar_path)').in('conversation_id', ids).neq('user_id', me.id).limit(200)
        : { data: [] };
      const all = [...((f ?? []) as any[]), ...((mates ?? []) as any[])].map((r) => r.p).filter(Boolean) as Peer[];
      const seen = new Set<string>();
      setPeople(all.filter((p) => !seen.has(p.id) && seen.add(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'da')));
    })();
  }, [open, me.id]);

  const inCall = new Set(call.participants.map((p) => p.peer.id));
  const term = q.trim().toLowerCase().replace(/^@/, '');
  const list = people.filter((p) => !inCall.has(p.id) && (!term || p.name.toLowerCase().includes(term) || p.username.toLowerCase().includes(term)));
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : l.length < room ? [...l, id] : l));
  const add = () => {
    addToCall(people.filter((p) => picked.includes(p.id)));
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title="Tilføj til opkaldet" dim initialSize="full">
      <View style={[s.pick, { paddingBottom: 16 + insets.bottom }]}>
        <TextField label="Søg efter navn" showLabel={false} autoCapitalize="none" autoCorrect={false} value={q} onChangeText={setQ} />
        <T v="caption" c={color.textSecondary}>
          {room > 0 ? `Du kan tilføje ${room} ${room === 1 ? 'person' : 'personer'} mere (højst ${MAX_IN_CALL} i et opkald).` : 'Opkaldet er fuldt.'}
        </T>
        <View style={parts.choiceList}>
          {list.map((p) => {
            const on = picked.includes(p.id);
            return (
              <Choice key={p.id} on={on} label={p.name} onPress={() => toggle(p.id)}>
                <Avatar name={p.name} path={p.avatar_path} />
                <View style={parts.choiceText}>
                  <T v="label" numberOfLines={1}>
                    {p.name}
                  </T>
                  <T v="caption" c={color.textSecondary} numberOfLines={1}>
                    @{p.username}
                  </T>
                </View>
                <CheckBox on={on} />
              </Choice>
            );
          })}
          {list.length === 0 && (
            <T v="bodyS" c={color.textSecondary}>
              {term ? `Ingen hedder “${q.trim()}”.` : 'Her vises dem, du følger og skriver med.'}
            </T>
          )}
        </View>
        <Button block disabled={!picked.length} onPress={add}>
          {picked.length > 1 ? `Tilføj ${picked.length} til opkaldet` : 'Tilføj til opkaldet'}
        </Button>
      </View>
    </Sheet>
  );
}

/** Små beskeder om opkaldet (forbindelsen, hjælpetekster) */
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
  const group = call.participants.length > 1;
  const main = call.participants[0]?.peer ?? call.peer;
  const label = group ? `${call.participants.length + 1} i opkaldet` : first(main);
  return (
    <View style={[s.miniWrap, { bottom: insets.bottom + 100 }]} pointerEvents="box-none">
      <Audio list={call.participants} />
      <Pressable accessibilityRole="button" accessibilityLabel={`Opkald med ${call.peer.name}, ${statusText(call, elapsed)}. Åbn opkaldet`} onPress={() => setMinimized(false)} style={({ pressed }) => [s.mini, pressed && { transform: [{ scale: 0.97 }] }]}>
        <View style={s.miniDot} />
        <Avatar name={main.name} path={main.avatar_path} size={26} />
        <T v="label" c={color.white} numberOfLines={1} style={{ flexShrink: 1 }}>
          {label}
        </T>
        <T v="label" c={color.accent} style={{ fontVariant: ['tabular-nums'] }}>
          {call.status === 'active' ? elapsed : statusText(call, elapsed)}
        </T>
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

/** <video> i browseren (afspiller også lyden). Telefonen: RTCView fra react-native-webrtc. */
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
    const el = ref.current;
    registerRemoteEl(el, true);
    return () => registerRemoteEl(el, false);
  }, [remote]);
  if (Platform.OS !== 'web') {
    // Telefonen: lyden afspilles af WebRTC selv; video vises med RTCView
    if (remote || !NativeVideo) return null;
    return <NativeVideo stream={stream} mirror={mirror} style={style} />;
  }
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

type GlyphName = 'speaker' | 'video' | 'video-off' | 'hangup' | 'close' | 'add' | 'minimize';

const G = 'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"';
const glyphs: Partial<Record<GlyphName, string>> = {
  speaker: `<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" ${G}/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" ${G}/>`,
  'video-off': `<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H13a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 13 18H4.5A1.5 1.5 0 0 1 3 16.5z" ${G}/><path d="M14.5 10.5L21 7v10l-6.5-3.5M3 3l18 18" ${G}/>`,
};
const iconFor: Partial<Record<GlyphName, IconName>> = { video: 'video', close: 'close', hangup: 'phone', add: 'user-plus', minimize: 'chevron-down' };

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
  row: { width: '100%', maxWidth: 360, flexDirection: 'row', justifyContent: 'space-between' },
  cbWrap: { width: '25%', alignItems: 'center', gap: 8 },
  groupWrap: { flex: 1, alignItems: 'center', gap: 14, paddingHorizontal: 14 },
  tiles: { width: '100%', maxWidth: 480, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  tile: { width: '47%', aspectRatio: 3 / 4, maxHeight: 240, borderRadius: 20, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.08)' },
  tileCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tileName: { position: 'absolute', left: 8, right: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)', alignSelf: 'flex-start' },
  pick: { gap: 12, paddingTop: 8, paddingHorizontal: 16 },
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
