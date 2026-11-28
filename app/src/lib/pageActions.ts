import { supabase } from './supabase';

/*
 * Likes som en side (når man bruger appen som siden). Kortene spørger samlet,
 * så et feed med mange opslag kun giver én forespørgsel pr. side.
 */

const waiters = new Map<string, ((v: boolean) => void)[]>(); // nøgle: side|opslag
const cache = new Map<string, boolean>();
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush() {
  timer = null;
  const keys = [...waiters.keys()];
  const byPage = new Map<string, string[]>();
  for (const k of keys) {
    const [page, post] = k.split('|');
    byPage.set(page, [...(byPage.get(page) ?? []), post]);
  }
  await Promise.all(
    [...byPage.entries()].map(async ([page, ids]) => {
      const { data } = await supabase.rpc('page_liked', { ids, page });
      const liked = new Set(((data ?? []) as string[]).map(String));
      for (const id of ids) {
        const k = `${page}|${id}`;
        const v = liked.has(id);
        cache.set(k, v);
        waiters.get(k)?.forEach((f) => f(v));
        waiters.delete(k);
      }
    }),
  );
}

/** Har siden liket opslaget? */
export function pageLiked(postId: string, pageId: string): Promise<boolean> {
  return new Promise((resolve) => {
    const k = `${pageId}|${postId}`;
    waiters.set(k, [...(waiters.get(k) ?? []), resolve]);
    if (!timer) timer = setTimeout(flush, 60);
  });
}
export const cachedPageLiked = (postId: string, pageId: string) => cache.get(`${pageId}|${postId}`);

export async function setPageLike(postId: string, pageId: string, userId: string, on: boolean) {
  cache.set(`${pageId}|${postId}`, on);
  if (on) await supabase.from('page_post_likes').insert({ post_id: postId, page_id: pageId, user_id: userId });
  else await supabase.from('page_post_likes').delete().eq('post_id', postId).eq('page_id', pageId);
}
