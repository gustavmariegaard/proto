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
import type { CommentRow } from './CommentsSheet';
import { CommentSort, sortThreads, type CommentOrder } from './CommentSort';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { T } from './T';

type Props = { postId: string | null; onClose: () => void; onCount?: (n: number) => void };

const hit = { top: 14, bottom: 14, left: 8, right: 8 };

/**
 * Kommentarer over en flick (prototypens FlickCommentsSheet): lyst ark med mørk hinde,
 * sortering, svar der foldes ud ("Se 2 svar"), hjerter og et felt nederst.
 */
export function FlickCommentsSheet({ postId, onClose, onCount }: Props) {
  const me = useMe();
  const [list, setList] = useState<CommentRow[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [order, setOrder] = useState<CommentOrder>('relevante');
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<CommentRow | null>(null);
  const [image, setImage] = useState<PickedImage | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // Skjult, mens en profil ligger ovenpå; samme flick og tråd igen ved "tilbage"
  const focused = useIsFocused();
  // Hold fingeren på en kommentar: Kopiér og (hvis man må) Slet
  const [held, setHeld] = useState<CommentRow | null>(null);
  // Hold fingeren nede: ingen tekstmarkering (og ingen blå skærm), kun menuen
  const holdComment = (c: Parameters<typeof setHeld>[0]) => {
    if (Platform.OS === 'web') window.getSelection?.()?.removeAllRanges();
    setHeld(c);
  };
  const { pages } = useActingAs(me.id);
  // Flickens ejer (person eller side): må slette alle kommentarer på den
  const [owner, setOwner] = useState<{ author_id: string; page_id: string | null } | null>(null);
  const mayDelete = (c: CommentRow) =>
    c.author_id === me.id || owner?.author_id === me.id || (!!owner?.page_id && pages.some((p) => p.id === owner.page_id)) || (!!c.page_id && pages.some((p) => p.id === c.page_id));
  // Stabil reference, så tråden ikke nulstilles, når skærmen bag tegnes igen (fx efter "tilbage")
  const countRef = useRef(onCount);
  countRef.current = onCount;

  const load = useCallback(async () => {
    if (!postId) return [];
    const { data } = await supabase.from('comment_cards').select('*').eq('post_id', postId);
    const rows = ((data ?? []) as CommentRow[]).map((c) => ({ ...c, likes: Number(c.likes), replies: Number(c.replies) }));
    setList(rows);
    countRef.current?.(rows.length);
    return rows;
  }, [postId]);

  useEffect(() => {
    setList([]);
    setExpanded([]);
    setReplyTo(null);
    setText('');
    setImage(null);
    setError('');
    setOwner(null);
    load();
    if (postId)
      supabase
        .from('posts')
        .select('author_id, page_id')
        .eq('id', postId)
        .maybeSingle()
        .then(({ data }) => setOwner(data as { author_id: string; page_id: string | null } | null));
  }, [load, postId]);

  const send = async () => {
    const t = text.trim();
    if ((!t && !image) || !postId || sending || hasLink(t)) return;
    setSending(true);
    setError('');
    // Kun én tråd-dybde: svar på et svar hænger under den øverste kommentar
    const parent = replyTo ? (replyTo.parent_id ?? replyTo.id) : null;
    try {
      const image_path = image ? await uploadImage(me.id, image.uri, image.mime) : null;
      const { error: e } = await supabase.from('comments').insert({ post_id: postId, author_id: me.id, parent_id: parent, text: t, ...(image_path ? { image_path } : {}) });
      if (e) throw e;
    } catch (e) {
      setSending(false);
      setError(/link/i.test(String((e as { message?: string })?.message)) ? LINK_MESSAGE : 'Kommentaren kunne ikke sendes. Prøv igen.');
      return;
    }
    setSending(false);
    setImage(null);
    setText('');
    setReplyTo(null);
    if (parent) setExpanded((e) => (e.includes(parent) ? e : [...e, parent]));
    load();
  };

  const remove = async (c: CommentRow) => {
    await supabase.from('comments').delete().eq('id', c.id);
    load();
  };

  const like = async (c: CommentRow) => {
    setList((l) => l.map((x) => (x.id === c.id ? { ...x, liked: !c.liked, likes: x.likes + (c.liked ? -1 : 1) } : x)));
    if (c.liked) await supabase.from('comment_likes').delete().eq('comment_id', c.id).eq('user_id', me.id);
    else await supabase.from('comment_likes').insert({ comment_id: c.id, user_id: me.id });
  };

  const reply = (c: CommentRow) => {
    setReplyTo(c);
    setText(`@${c.author_name.split(' ')[0]} `);
    input.current?.focus();
  };

  const renderComment = (c: CommentRow) => {
    const replies = list.filter((r) => r.parent_id === c.id).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const open = expanded.includes(c.id);
    return (
      <View key={c.id}>
        <Pressable
          onLongPress={() => (mayDelete(c) || (Platform.OS === 'web' && !!c.text) ? holdComment(c) : undefined)}
          delayLongPress={400}
          unstable_pressDelay={150}
          accessibilityHint={mayDelete(c) ? 'Hold fingeren nede for at slette' : undefined}
          style={({ pressed }) => [noSelect, s.row, pressed && s.pressed]}
        >
          <Avatar name={c.author_name} path={c.author_avatar_path} />
          <View style={s.text}>
            <T
              v="headingS"
              numberOfLines={1}
              accessibilityRole="link"
              // Arket lukkes ikke: det skjules, mens profilen er åben, og står klar igen ved "tilbage"
              onPress={() => router.push(`/bruger/${c.author_username}`)}
            >
              {c.author_name}
            </T>
            <T v="caption" c={color.textSecondary}>
              @{c.author_username} · {ago(c.created_at)}
            </T>
            {!!c.text && <MentionText v="bodyS">{c.text}</MentionText>}
            {!!c.image_path && <CommentImage path={c.image_path} label={c.author_name} />}
            <View style={s.actions}>
              <Pressable accessibilityRole="button" onPress={() => reply(c)} hitSlop={hit}>
                <T v="captionStrong" c={color.textSecondary}>
                  Svar
                </T>
              </Pressable>
              {replies.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  onPress={() => setExpanded((e) => (open ? e.filter((x) => x !== c.id) : [...e, c.id]))}
                  hitSlop={hit}
                >
                  <T v="captionStrong" c={color.textSecondary}>
                    {open ? 'Skjul svar' : `Se ${replies.length} svar`}
                  </T>
                </Pressable>
              )}
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: c.liked }}
            accessibilityLabel={`Synes godt om${c.likes ? `, ${c.likes}` : ''}`}
            onPress={() => like(c)}
            style={s.like}
          >
            <Icon name={c.liked ? 'heart-filled' : 'heart'} size={20} />
            {c.likes > 0 && (
              <T v="caption" c={color.textSecondary}>
                {c.likes}
              </T>
            )}
          </Pressable>
        </Pressable>
        {open && replies.length > 0 && <View style={s.replies}>{replies.map(renderComment)}</View>}
      </View>
    );
  };

  return (
    <Sheet
      open={!!postId}
      hidden={!focused}
      onClose={onClose}
      title="Kommentarer"
      dim
      dimOpacity={0.5}
      halfHeight={560}
      halfMax={0.72}
      initialSize="half"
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
          placeholder="Tilføj en kommentar"
          avatarName={me.name}
          avatarPath={me.avatar_path}
        />
      }
    >
      <View style={s.sort}>
        <CommentSort value={order} onChange={setOrder} />
      </View>
      <View style={s.comments}>
        {list.length === 0 ? (
          <T v="bodyS" c={color.textSecondary}>
            Ingen kommentarer endnu.
          </T>
        ) : (
          sortThreads(
            list.filter((c) => !c.parent_id),
            order,
          ).map(renderComment)
        )}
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
  replies: { gap: 18, paddingTop: 18, paddingLeft: 56 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginHorizontal: -8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 14 },
  pressed: { backgroundColor: color.bgSubtle },
  text: { flex: 1, minWidth: 0, gap: 4 },
  actions: { flexDirection: 'row', gap: 16 },
  like: { alignItems: 'center', gap: 2, minWidth: TAP, minHeight: TAP, marginTop: -2, marginRight: -12 },
});

/** Ingen tekstmarkering eller iOS-menu, når man holder fingeren på en kommentar */
const noSelect = (Platform.OS === 'web' ? { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } : {}) as object;
