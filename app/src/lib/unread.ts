import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { useSession } from './session';
import { isUnread, myConversations } from './conversations';

/** Bed alle tællere om at hente igen (fx når en samtale er læst) */
const listeners = new Set<() => void>();
export const refreshUnread = () => listeners.forEach((l) => l());

type Unread = { messages: number; notifications: number };

/** Ulæste beskeder og notifikationer (opdateres live) */
export function useUnread(): Unread {
  const { session } = useSession();
  const uid = session?.user.id;
  const [u, setU] = useState<Unread>({ messages: 0, notifications: 0 });

  useEffect(() => {
    if (!uid) return;
    let alive = true;
    const load = async () => {
      const [{ count: n }, convs] = await Promise.all([
        supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null),
        // Samme regel som i Beskeder: ulæst = sidste besked er fra en anden og nyere end dit sidste besøg
        myConversations().catch(() => []),
      ]);
      const m = convs.filter((c) => isUnread(c, uid)).length;
      if (alive) setU((o) => (o.messages === m && o.notifications === (n ?? 0) ? o : { messages: m, notifications: n ?? 0 }));
    };
    load();
    listeners.add(load);
    const onVisible = () => document.visibilityState === 'visible' && load();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    const ch = supabase
      // Unikt navn pr. brug: hooken bruges flere steder på samme tid (bundmenu og Hjem)
      .channel(`unread-${uid}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, load)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${uid}` }, load)
      .subscribe();
    const t = setInterval(load, 30000);
    return () => {
      alive = false;
      listeners.delete(load);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      clearInterval(t);
      supabase.removeChannel(ch);
    };
  }, [uid]);

  return u;
}
