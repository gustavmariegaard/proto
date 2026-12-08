import { supabase } from './supabase';

/*
 * Interesser for den, man bruger appen som: dig selv (interests) eller en side (page_interests).
 * En side er sin egen aktør med sine egne interesser, som på Facebook.
 */
export type Actor = { kind: 'person'; userId: string } | { kind: 'side'; pageId: string };

const table = (a: Actor) => (a.kind === 'side' ? { name: 'page_interests', col: 'page_id', id: a.pageId } : { name: 'interests', col: 'user_id', id: a.userId });

export async function listInterests(a: Actor): Promise<{ topic: string; active: boolean }[]> {
  const t = table(a);
  const { data } = await supabase.from(t.name).select('topic, active').eq(t.col, t.id).order('topic');
  return (data ?? []) as { topic: string; active: boolean }[];
}

export async function addInterest(a: Actor, topic: string) {
  const t = table(a);
  await supabase.from(t.name).upsert({ [t.col]: t.id, topic, active: true });
}

export async function removeInterest(a: Actor, topic: string) {
  const t = table(a);
  await supabase.from(t.name).delete().eq(t.col, t.id).eq('topic', topic);
}

export async function activateAllInterests(a: Actor) {
  const t = table(a);
  await supabase.from(t.name).update({ active: true }).eq(t.col, t.id);
}
