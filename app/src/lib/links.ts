/*
 * Links i kommentarer er ikke tilladt (opslag og flicks). Samme regel som i databasen (has_link):
 * http(s)://, www. og domæner som eksempel.dk. "kl. 12.30", "f.eks." og e-mailadresser er ikke links.
 */
const TLD = 'dk|com|net|org|io|se|no|de|eu|info|co|uk|nu|app|dev|me|tv|ly|be|nl|fr|it|es|fi|is|at|ch|pl|biz|xyz|online|shop|site|store|link|page|ai';
const PROTOCOL = /(https?:\/\/|www\.)/i;
const DOMAIN = new RegExp(`(^|[^\\p{L}\\p{N}_.@-])([\\p{L}\\p{N}-]+\\.)+(${TLD})(?![\\p{L}\\p{N}_])`, 'iu');

export const hasLink = (text: string) => PROTOCOL.test(text) || DOMAIN.test(text);
export const LINK_MESSAGE = 'Links er ikke tilladt i kommentarer';
