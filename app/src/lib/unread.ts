import { useEffect, useSyncExternalStore } from 'react';
import { isUnread, myConversations } from './conversations';
import { useSession } from './session';
import { supabase } from './supabase';

/*
 * Ulæste beskeder og notifikationer (opdateres live).
 * Én fælles forbindelse og ét fælles tal for hele appen, uanset hvor mange steder prikkerne vises.
 */
type Unread = { messages: number; notifications: number };

let state: Unread = { messages: 0, notifications: 0 };
let uidNow: string | null = null;
let users = 0;
let stop: (() => void) | null = null;
let rpcSupported = true;
let pending: ReturnType<typeof setTimeout> | null = null;
const subs = new Set<() => void>();

async function load() {
  const uid = uidNow;
  if (!uid) return;
  let next: Unread | null = null;
  if (rpcSupported) {
    const { data, error } = await supabase.rpc('unread_counts');
    if (!error) {
      const row = (data as { messages: number; notifications: number }[] | null)?.[0];
      next = { messages: Number(row?.messages ?? 0), notifications: Number(row?.notifications ?? 0) };
    } else rpcSupported = false;
  }
  if (!next) {
    // Databasen er ikke opdateret endnu: tæl som før
    const [{ count: n }, convs] = await Promise.all([
      supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null),
      myConversations().catch(() => []),
    ]);
    next = { messages: convs.filter((c) => isUnread(c, uid)).length, notifications: n ?? 0 };
  }
  if (uid !== uidNow) return;
  if (next.messages !== state.messages || next.notifications !== state.notifications) {
    state = next;
    subs.forEach((f) => f());
  }
}

/** Saml mange hændelser tæt på hinanden til én opdatering */
function soon() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    load();
  }, 250);
}

/** Bed tællerne om at hente igen (fx når en samtale er læst) */
export const refreshUnread = () => soon();

function start(uid: string) {
  uidNow = uid;
  state = { messages: 0, notifications: 0 };
  load();
  const ch = supabase
    .channel(`unread-${uid}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, soon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${uid}` }, soon)
    .subscribe();
  const onVisible = () => document.visibilityState === 'visible' && soon();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  // Sikkerhedsnet, hvis en live-hændelse går tabt
  const t = setInterval(soon, 60000);
  stop = () => {
    clearInterval(t);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    supabase.removeChannel(ch);
    uidNow = null;
    stop = null;
  };
}

export function useUnread(): Unread {
  const { session } = useSession();
  const uid = session?.user.id ?? null;
  useEffect(() => {
    if (!uid) return;
    users++;
    if (uidNow !== uid) {
      stop?.();
      start(uid);
    }
    return () => {
      users--;
      if (users === 0) stop?.();
    };
  }, [uid]);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
    () => state,
  );
}
