import { supabase } from './supabase';

/*
 * En side følger selv profiler og andre sider (som på Facebook).
 * Bruges, når man bruger appen som en side: "Følg" følger som siden, ikke som dig.
 */
type Target = { userId: string } | { pageId: string };
const col = (t: Target) => ('userId' in t ? { name: 'followee_user_id', id: t.userId } : { name: 'followee_page_id', id: t.pageId });

export async function pageFollows(pageId: string, t: Target): Promise<boolean> {
  const c = col(t);
  const { count } = await supabase.from('page_following').select('id', { count: 'exact', head: true }).eq('page_id', pageId).eq(c.name, c.id);
  return (count ?? 0) > 0;
}

export async function setPageFollow(pageId: string, t: Target, on: boolean) {
  const c = col(t);
  if (on) return supabase.from('page_following').insert({ page_id: pageId, [c.name]: c.id });
  return supabase.from('page_following').delete().eq('page_id', pageId).eq(c.name, c.id);
}

/** Hvor mange profiler og sider siden følger */
export async function pageFollowingCount(pageId: string): Promise<number> {
  const { count } = await supabase.from('page_following').select('id', { count: 'exact', head: true }).eq('page_id', pageId);
  return count ?? 0;
}
