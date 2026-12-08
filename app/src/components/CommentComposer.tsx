import { Image } from 'expo-image';
import { useState, type ComponentRef, type Ref } from 'react';
import { Modal, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { hasLink, LINK_MESSAGE } from '@/lib/links';
import { imageSource, pickMedia } from '@/lib/media';
import { color, font, radius } from '@/theme/tokens';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import { MediaViewer } from './MediaViewer';
import { T } from './T';
import { noOutline } from './TextField';

/** Et valgt billede, der endnu ikke er lagt op */
export type PickedImage = { uri: string; mime: string };

type Props = {
  value: string;
  onChange: (t: string) => void;
  image: PickedImage | null;
  onImage: (img: PickedImage | null) => void;
  onSend: () => void;
  sending?: boolean;
  placeholder: string;
  avatarName: string;
  avatarPath: string | null;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  /** Fejl fra serveren (fx billedet kunne ikke lægges op) */
  error?: string;
};

/**
 * Feltet nederst i kommentarerne (opslag og flicks): billede-knap, tekst og send.
 * Man kan sende tekst, et billede eller begge. Links er ikke tilladt.
 */
export function CommentComposer({ value, onChange, image, onImage, onSend, sending, placeholder, avatarName, avatarPath, inputRef, error }: Props) {
  const link = hasLink(value);
  const canSend = (!!value.trim() || !!image) && !link && !sending;

  const pick = async () => {
    const a = await pickMedia(false);
    if (a) onImage({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg' });
  };

  return (
    <View style={s.wrap}>
      {image && (
        <View style={s.preview}>
          <Image source={{ uri: image.uri }} style={s.thumb} contentFit="cover" accessibilityLabel="Valgt billede" />
          <Pressable accessibilityRole="button" accessibilityLabel="Fjern billedet" onPress={() => onImage(null)} hitSlop={8} style={s.remove}>
            <Icon name="close" size={14} color={color.white} stroke={2.5} />
          </Pressable>
        </View>
      )}
      {(link || !!error) && (
        <View style={s.warn} accessibilityLiveRegion="polite">
          <Icon name="info" size={14} color={color.danger} />
          <T v="caption" c={color.danger}>
            {link ? LINK_MESSAGE : error}
          </T>
        </View>
      )}
      <View style={s.row}>
        <Avatar name={avatarName} path={avatarPath} />
        <View style={s.field}>
          <TextInput
            ref={inputRef}
            style={[s.input, noOutline]}
            placeholder={placeholder}
            placeholderTextColor={color.textSecondary}
            accessibilityLabel={placeholder}
            value={value}
            onChangeText={onChange}
            onSubmitEditing={() => canSend && onSend()}
            returnKeyType="send"
            enterKeyHint="send"
            maxLength={1000}
          />
          <Pressable accessibilityRole="button" accessibilityLabel={image ? 'Skift billede' : 'Tilføj billede'} onPress={pick} hitSlop={6} style={({ pressed }) => [s.pick, pressed && { opacity: 0.6 }]}>
            <Icon name="image" size={20} color={color.textSecondary} />
          </Pressable>
        </View>
        {/* Send-knap (samme som i beskeder): aktiv, når der er tekst eller et billede */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send kommentar"
          accessibilityState={{ disabled: !canSend, busy: !!sending }}
          disabled={!canSend}
          onPress={onSend}
          style={({ pressed }) => [s.send, !canSend && s.sendOff, pressed && { transform: [{ scale: 0.94 }] }]}
        >
          <Icon name="arrow-up" size={20} stroke={2.5} color={canSend ? color.ink900 : color.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

/** Billedet i en kommentar. Et tryk viser det i fuld skærm. */
export function CommentImage({ path, label }: { path: string; label: string }) {
  const [full, setFull] = useState(false);
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Billede fra ${label}. Vis i fuld skærm`} onPress={() => setFull(true)} style={({ pressed }) => [s.imgWrap, pressed && { opacity: 0.9 }]}>
        <Image source={imageSource(path)} style={s.img} contentFit="cover" transition={150} />
      </Pressable>
      <Modal visible={full} transparent animationType="none" statusBarTranslucent onRequestClose={() => setFull(false)}>
        {full && <MediaViewer paths={[path]} label={`Billede fra ${label}`} onClose={() => setFull(false)} />}
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  field: {
    flex: 1,
    minWidth: 0,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 6,
    borderWidth: 1,
    borderColor: color.borderStrong,
    borderRadius: 22,
    backgroundColor: color.bgSurface,
  },
  input: { flex: 1, minWidth: 0, height: '100%', color: color.textPrimary, fontFamily: font.body, fontSize: 16 },
  pick: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.accent },
  sendOff: { backgroundColor: color.bgSubtle },
  preview: { alignSelf: 'flex-start', marginLeft: 52 },
  thumb: { width: 72, height: 72, borderRadius: radius.md, backgroundColor: color.bgSubtle },
  remove: { position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: color.ink900, borderWidth: 2, borderColor: color.bgSurface },
  warn: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 52 },
  imgWrap: { alignSelf: 'flex-start', marginTop: 2, borderRadius: radius.md, overflow: 'hidden' },
  img: { width: 200, height: 200, maxWidth: '100%', backgroundColor: color.bgSubtle },
});
