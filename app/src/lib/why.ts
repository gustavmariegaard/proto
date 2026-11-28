import type { PostCard } from './types';
import { supabase } from './supabase';

/**
 * "Hvorfor ser jeg dette opslag?": en forklaring ud fra, hvor du står i forhold til opslaget:
 * følger du personen eller siden, handler det om dine interesser, og har nogen, du følger, deltaget.
 */
export async function explainPost(post: PostCard, me: string): Promise<string> {
  if (post.author_id === me && !post.page_id) return 'Det er dit eget opslag.';
  if (post.group_name) return `Du er medlem af gruppen ${post.group_name}.`;

  const first = post.author_name.split(' ')[0] || post.author_name;
  const [{ data: follow }, { data: interests }, pageRes, { data: friends }] = await Promise.all([
    supabase.from('follows').select('status').eq('follower_id', me).eq('followee_id', post.author_id).maybeSingle(),
    supabase.from('interests').select('topic').eq('user_id', me).eq('active', true),
    post.page_id ? supabase.from('page_cards').select('i_follow, i_admin').eq('id', post.page_id).maybeSingle() : Promise.resolve({ data: null }),
    // Personer, du følger, som har kommenteret opslaget
    supabase
      .from('comment_cards')
      .select('author_id, author_name')
      .eq('post_id', post.id)
      .neq('author_id', me)
      .limit(50),
  ]);

  const reasons: string[] = [];

  if (post.page_id) {
    const pg = pageRes.data as { i_follow: boolean; i_admin: boolean } | null;
    if (pg?.i_admin) reasons.push(`Opslaget er fra ${post.page_name ?? 'en side'}, som du står bag.`);
    else if (pg?.i_follow) reasons.push(`Du følger siden ${post.page_name ?? ''}.`.replace(' .', '.'));
    else reasons.push(`Opslaget er fra siden ${post.page_name ?? ''}.`.replace(' .', '.'));
    return reasons.join(' ');
  }

  const follows = follow?.status === 'accepted';
  const mine = new Set(((interests ?? []) as { topic: string }[]).map((i) => i.topic.toLowerCase()));
  const shared = post.tags.filter((t) => mine.has(t.toLowerCase()));
  const topics = shared.length > 1 ? `${shared.slice(0, -1).join(', ')} og ${shared[shared.length - 1]}` : shared[0];

  // Kommentarer fra dem, du følger
  let engaged: string[] = [];
  const commenters = ((friends ?? []) as { author_id: string; author_name: string }[]).filter((c) => c.author_id !== post.author_id);
  if (commenters.length) {
    const ids = [...new Set(commenters.map((c) => c.author_id))];
    const { data: fs } = await supabase.from('follows').select('followee_id').eq('follower_id', me).eq('status', 'accepted').in('followee_id', ids);
    const followed = new Set(((fs ?? []) as { followee_id: string }[]).map((f) => f.followee_id));
    engaged = [...new Set(commenters.filter((c) => followed.has(c.author_id)).map((c) => c.author_name.split(' ')[0]))];
  }

  if (post.kind === 'debat') {
    if (follows) reasons.push(`Du følger ${post.author_name}.`);
    if (topics) reasons.push(`Indlægget handler om ${topics}, som er ${shared.length > 1 ? 'blandt dine interesser' : 'en af dine interesser'}.`);
    if (engaged.length) reasons.push(`${engaged.length > 2 ? `${engaged.slice(0, 2).join(', ')} og ${engaged.length - 2} andre` : engaged.join(' og ')}, som du følger, har kommenteret det.`);
    else if (!follows) {
      // Har nogen, du følger, taget stilling? (kun ja/nej, aldrig hvordan)
      const { data: voted } = await supabase.rpc('followed_engaged', { p: post.id });
      if (voted) reasons.push('Nogen, du følger, har taget stilling til det.');
    }
    if (!reasons.length) reasons.push(mine.size ? 'Det er et indlæg i Offentlig debat om et emne tæt på dine interesser.' : 'Du har ikke valgt interesser endnu, så du ser hele Offentlig debat.');
    if (!follows && reasons.length && post.author_id !== me) reasons.push(`Du følger ikke ${first}.`);
    return reasons.join(' ');
  }

  if (follows) reasons.push(`Du følger ${post.author_name}.`);
  if (topics) reasons.push(`Opslaget handler om ${topics}, som du interesserer dig for.`);
  if (engaged.length) reasons.push(`${engaged.join(' og ')}, som du følger, har kommenteret det.`);
  if (!reasons.length) reasons.push(`Opslaget er fra ${post.author_name}.`);
  return reasons.join(' ');
}
