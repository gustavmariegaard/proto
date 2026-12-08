import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, Pressable, StyleSheet, type TextInput, View } from 'react-native';
import { useMe } from '@/lib/session';
import { useActingAs } from '@/lib/actingAs';
import { supabase } from '@/lib/supabase';
import { ago } from '@/lib/time';
import { color, TAP } from '@/theme/tokens';
import { Avatar } from './Avatar';
import { CommentActions } from './CommentActions';
import { CommentComposer, CommentImage, type PickedImage } from './CommentComposer';
import { MentionText } from './MentionText';
import { hasLink, LINK_MESSAGE } from '@/lib/links';
import { uploadImage } from '@/lib/media';
import { CommentSort, sortThreads, type CommentOrder } from './CommentSort';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { T } from './T';

export type CommentRow = {
  id: string;
  post_id: string;
  author_id: string;
  parent_id: string | null;
  text: string;
  created_at: string;
  author_username: string;
  author_name: string;
  author_avatar_path: string | null;
  likes: number;
  liked: boolean;
  replies: number;
  /** Skrevet som en side (vises med sidens navn og billede) */
  page_id?: string | null;
  page_name?: string | null;
  page_handle?: string | null;
  page_avatar_path?: string | null;
  /** Billede i kommentaren */
  image_path?: string | null;
};

type Props = {
  postId: string;
  /** Opslagets forfatter (får mærket "Forfatter") */
  postAuthorId?: string;
  /** Opslaget er lagt op som en side: kun kommentarer skrevet som siden får "Forfatter" */
  postPageId?: string | null;
  open: boolean;
  onClose: () => void;
  /** Nyt antal kommentarer efter man har skrevet eller slettet */
  onCount?: (n: number) => void;
};

/** Kommentarer som ark (prototypens CommentsSheet): halv højde fra start, kan trækkes op. */
export function CommentsSheet({ postId, postAuthorId, postPageId, open, onClose, onCount }: Props) {
  const me = useMe();
  // Som side: kommentarer skrives som siden
  const { acting, pages } = useActingAs(me.id);
  const asPage = acting.kind === 'side' ? acting : null;
  const [list, setList] = useState<CommentRow[]>([]);
  const [order, setOrder] = useState<CommentOrder>('relevante');
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<CommentRow | null>(null);
  const [sending, setSending] = useState(false);
  const [image, setImage] = useState<PickedImage | null>(null);
  const [error, setError] = useState('');
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // Arket skjules, mens en anden skærm (fx en profil) ligger ovenpå, og kommer igen med samme tråd ved "tilbage"
  const focused = useIsFocused();
  // Hold fingeren på en kommentar: Kopiér og (hvis man må) Slet
  const [held, setHeld] = useState<CommentRow | null>(null);
  // Hold fingeren nede: ingen tekstmarkering (og ingen blå skærm), kun menuen
  const holdComment = (c: Parameters<typeof setHeld>[0]) => {
    if (Platform.OS === 'web') window.getSelection?.()?.removeAllRanges();
    setHeld(c);
  };
  // Man må slette sine egne kommentarer og alle kommentarer på sine egne opslag (også sidens opslag)
  const mayDelete = (c: CommentRow) =>
    c.author_id === me.id || postAuthorId === me.id || (!!postPageId && pages.some((p) => p.id === postPageId)) || (!!c.page_id && pages.some((p) => p.id === c.page_id));

  const load = useCallback(async () => {
    const { data } = await supabase.from('comment_cards').select('*').eq('post_id', postId);
    const rows = ((data ?? []) as CommentRow[]).map((c) => ({ ...c, likes: Number(c.likes), replies: Number(c.replies) }));
    setList(rows);
    return rows;
  }, [postId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const send = async () => {
    const t = text.trim();
    if ((!t && !image) || sending || hasLink(t)) return;
    setSending(true);
    setError('');
    // Kun én tråd-dybde: svar på et svar hænger under den øverste kommentar
    const parent = replyTo ? (replyTo.parent_id ?? replyTo.id) : null;
    try {
      const image_path = image ? await uploadImage(me.id, image.uri, image.mime) : null;
      const { error: e } = await supabase
        .from('comments')
        .insert({ post_id: postId, author_id: me.id, parent_id: parent, text: t, ...(image_path ? { image_path } : {}), ...(asPage ? { page_id: asPage.id } : {}) });
      if (e) throw e;
    } catch (e) {
      setSending(false);
      setError(/link/i.test(String((e as { message?: string })?.message)) ? LINK_MESSAGE : 'Kommentaren kunne ikke sendes. Prøv igen.');
      return;
    }
    setSending(false);
    setText('');
    setImage(null);
    setReplyTo(null);
    const rows = await load();
    onCount?.(rows.length);
  };

  const remove = async (c: CommentRow) => {
    await supabase.from('comments').delete().eq('id', c.id);
    const rows = await load();
    onCount?.(rows.length);
  };

  const toggleLike = async (c: CommentRow) => {
    setList((l) => l.map((x) => (x.id === c.id ? { ...x, liked: !c.liked, likes: x.likes + (c.liked ? -1 : 1) } : x)));
    if (c.liked) await supabase.from('comment_likes').delete().eq('comment_id', c.id).eq('user_id', me.id);
    else await supabase.from('comment_likes').insert({ comment_id: c.id, user_id: me.id });
  };

  const reply = (c: CommentRow) => {
    setReplyTo(c);
    setText(`@${c.page_id ? (c.page_handle ?? c.page_name) : c.author_name.split(' ')[0]} `);
    input.current?.focus();
  };

  // Tråde: en kommentar og svarene lige under den
  const sorted = sortThreads(
    list.filter((c) => !c.parent_id),
    order,
  ).flatMap((c) => [c, ...list.filter((r) => r.parent_id === c.id).sort((a, b) => a.created_at.localeCompare(b.created_at))]);

  return (
    <Sheet
      open={open}
      hidden={!focused}
      onClose={onClose}
      title="Kommentarer"
      initialSize="half"
      dim={false}
      footer={
        <CommentComposer
          inputRef={input}
          value={text}
          onChange={(t) => {
            setText(t);
            setError('');
            if (!t) setReplyTo(null);
          }}
          image={image}
          onImage={setImage}
          onSend={send}
          sending={sending}
          error={error}
          placeholder={asPage ? `Kommentér som ${asPage.name}` : 'Tilføj en kommentar'}
          avatarName={asPage ? asPage.name : me.name}
          avatarPath={asPage ? asPage.avatar_path : me.avatar_path}
        />
      }
    >
      <View style={s.sort}>
        <CommentSort value={order} onChange={setOrder} />
      </View>
      <View style={s.comments}>
        {sorted.length === 0 && (
          <T v="bodyS" c={color.textSecondary}>
            Ingen kommentarer endnu.
          </T>
        )}
        {sorted.map((c) => {
          // Skrevet som en side: sidens navn og billede, og et tryk åbner siden
          const asSide = !!c.page_id;
          const who = asSide ? (c.page_name ?? c.author_name) : c.author_name;
          const handle = asSide ? (c.page_handle ?? c.author_username) : c.author_username;
          const open = () => router.push(asSide ? `/sider/${c.page_handle}` : `/bruger/${c.author_username}`);
          return (
            <Pressable
              key={c.id}
              onLongPress={() => (mayDelete(c) || (Platform.OS === 'web' && !!c.text) ? holdComment(c) : undefined)}
              delayLongPress={400}
              unstable_pressDelay={150}
              accessibilityHint={mayDelete(c) ? 'Hold fingeren nede for at slette' : undefined}
              style={({ pressed }) => [noSelect, s.comment, c.parent_id && s.reply, pressed && s.pressed]}
            >
              <Avatar name={who} path={asSide ? c.page_avatar_path : c.author_avatar_path} />
              <View style={s.text}>
                <View style={s.name}>
                  <T v="headingS" numberOfLines={1} onPress={open} style={{ flexShrink: 1 }}>
                    {who}
                  </T>
                  {asSide && <Icon name="building" size={13} color={color.textSecondary} />}
                  {/* "Forfatter" = den, der lagde opslaget op: siden selv (ved sideopslag) eller personen */}
                  {(postPageId ? c.page_id === postPageId : !asSide && c.author_id === postAuthorId) && (
                    <T v="captionStrong" c={color.textSecondary}>
                      Forfatter
                    </T>
                  )}
                </View>
                <T v="caption" c={color.textSecondary}>
                  @{handle} · {ago(c.created_at)}
                </T>
                {!!c.text && <MentionText v="bodyS">{c.text}</MentionText>}
                {!!c.image_path && <CommentImage path={c.image_path} label={who} />}
                <View style={s.actions}>
                  <Pressable accessibilityRole="button" onPress={() => reply(c)} hitSlop={{ top: 14, bottom: 14, left: 10, right: 10 }}>
                    <T v="captionStrong" c={color.textSecondary}>
                      Svar
                    </T>
                  </Pressable>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: c.liked }}
                accessibilityLabel={`Synes godt om${c.likes ? `, ${c.likes}` : ''}`}
                onPress={() => toggleLike(c)}
                style={s.like}
              >
                <Icon name={c.liked ? 'heart-filled' : 'heart'} size={20} color={c.liked ? color.ink700 : color.textPrimary} />
                {c.likes > 0 && (
                  <T v="caption" c={color.textSecondary}>
                    {c.likes}
                  </T>
                )}
              </Pressable>
            </Pressable>
          );
        })}
      </View>
      <CommentActions
        open={!!held}
        text={held?.text ?? ''}
        canDelete={!!held && mayDelete(held)}
        onDelete={() => (held ? remove(held) : undefined)}
        onClose={() => setHeld(null)}
      />
    </Sheet>
  );
}

const s = StyleSheet.create({
  sort: { paddingHorizontal: 12 },
  comments: { gap: 18, paddingVertical: 16, paddingHorizontal: 20 },
  comment: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginHorizontal: -8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 14 },
  pressed: { backgroundColor: color.bgSubtle },
  reply: { paddingLeft: 44 },
  text: { flex: 1, minWidth: 0, gap: 4 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actions: { flexDirection: 'row', gap: 16 },
  like: { alignItems: 'center', gap: 2, minWidth: TAP, minHeight: TAP, marginTop: -2, marginRight: -12 },
});

/** Ingen tekstmarkering eller iOS-menu, når man holder fingeren på en kommentar */
const noSelect = (Platform.OS === 'web' ? { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } : {}) as object;
