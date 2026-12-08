import { SUPABASE_URL, supabase } from './supabase';

/*
 * CVR-nummer (Danmark) og organisationsnummer (Norge, Sverige) til sider.
 * Samme formatkontrol som i databasen (org_number_valid) og i Edge Function "cvr".
 */

export type OrgCountry = 'dk' | 'no' | 'se';
export type OrgType = 'virksomhed' | 'forening';

export const countries: { value: OrgCountry; label: string; numberLabel: string; digits: number; example: string }[] = [
  { value: 'dk', label: 'Danmark', numberLabel: 'CVR-nummer', digits: 8, example: '12345678' },
  { value: 'no', label: 'Norge', numberLabel: 'Organisasjonsnummer', digits: 9, example: '123456789' },
  { value: 'se', label: 'Sverige', numberLabel: 'Organisationsnummer', digits: 10, example: '556036-0793' },
];

export const cleanNumber = (nr: string) => nr.replace(/[^0-9]/g, '');

/**
 * Landet gættes ud fra telefonens tidszone og sprog/region (ingen opslag på IP-adresse,
 * som ville kræve en ekstern tjeneste). Standard: Danmark.
 */
export function detectCountry(): OrgCountry {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    if (tz === 'Europe/Oslo') return 'no';
    if (tz === 'Europe/Stockholm') return 'se';
    if (tz === 'Europe/Copenhagen') return 'dk';
    const langs: string[] = typeof navigator !== 'undefined' && Array.isArray((navigator as any).languages) ? (navigator as any).languages : [Intl.DateTimeFormat().resolvedOptions().locale];
    for (const l of langs) {
      const [lang, region] = l.toLowerCase().split('-');
      if (region === 'no' || lang === 'nb' || lang === 'nn' || lang === 'no') return 'no';
      if (region === 'se' || lang === 'sv') return 'se';
      if (region === 'dk' || lang === 'da') return 'dk';
    }
  } catch {
    /* Ukendt: Danmark */
  }
  return 'dk';
}

/** Passer nummeret bedre til et andet land? (fx 9 cifre, mens landet er Danmark) */
export function suggestCountry(current: OrgCountry, nr: string): OrgCountry | null {
  if (orgNumberValid(current, nr)) return null;
  const other = (['dk', 'no', 'se'] as OrgCountry[]).find((c) => c !== current && orgNumberValid(c, nr));
  return other ?? null;
}

export function orgNumberValid(country: OrgCountry, nr: string): boolean {
  let n = cleanNumber(nr);
  if (country === 'dk') {
    if (n.length !== 8) return false;
    const w = [2, 7, 6, 5, 4, 3, 2, 1];
    return w.reduce((s, x, i) => s + x * Number(n[i]), 0) % 11 === 0;
  }
  if (country === 'no') {
    if (n.length !== 9) return false;
    const w = [3, 2, 7, 6, 5, 4, 3, 2];
    let c = 11 - (w.reduce((s, x, i) => s + x * Number(n[i]), 0) % 11);
    if (c === 11) c = 0;
    return c !== 10 && c === Number(n[8]);
  }
  if (n.length === 12) n = n.slice(2);
  if (n.length !== 10) return false;
  // Luhn
  let s = 0;
  for (let i = 0; i < 10; i++) {
    const x = Number(n[i]) * (i % 2 === 0 ? 2 : 1);
    s += Math.floor(x / 10) + (x % 10);
  }
  return s % 10 === 0;
}

/** Hvad er der galt med nummeret (eller '' hvis det ser rigtigt ud) */
export function orgNumberProblem(country: OrgCountry, nr: string): string {
  const c = countries.find((x) => x.value === country)!;
  const n = cleanNumber(nr);
  if (!n) return '';
  if (n.length < c.digits) return '';
  if (country === 'se' ? n.length !== 10 && n.length !== 12 : n.length !== c.digits) return `Et ${c.numberLabel.toLowerCase()} har ${c.digits} cifre.`;
  return orgNumberValid(country, n) ? '' : `Det ligner ikke et gyldigt ${c.numberLabel.toLowerCase()}. Tjek cifrene.`;
}

export type OrgLookup = {
  ok: boolean;
  /** register = fundet i registret; manuel = kan ikke slås op automatisk (godkendes manuelt); fejl = ikke fundet/ugyldigt */
  status: 'register' | 'manuel' | 'fejl';
  name?: string;
  address?: string;
  city?: string;
  type?: string;
  active?: boolean;
  source?: string;
  message?: string;
};

const fn = `${SUPABASE_URL}/functions/v1/cvr`;

/** Slå et nummer op i registret (via Edge Function "cvr") */
export async function lookupOrg(country: OrgCountry, nr: string): Promise<OrgLookup> {
  try {
    const res = await fetch(`${fn}?land=${country}&nr=${cleanNumber(nr)}`);
    if (!res.ok && res.status !== 404 && res.status !== 400 && res.status !== 409) throw new Error(String(res.status));
    return (await res.json()) as OrgLookup;
  } catch {
    return { ok: false, status: 'manuel', message: 'Registret kunne ikke nås lige nu. Siden kan oprettes og bekræftes bagefter.' };
  }
}

/** Bekræft en side: Edge Function slår nummeret op og gemmer resultatet på siden (kun administratorer) */
export async function verifyPage(pageId: string, country: OrgCountry, nr: string, type: OrgType): Promise<OrgLookup> {
  try {
    const { data } = await supabase.auth.getSession();
    const res = await fetch(fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
      body: JSON.stringify({ page_id: pageId, nr: cleanNumber(nr), land: country, type }),
    });
    return (await res.json()) as OrgLookup;
  } catch {
    return { ok: false, status: 'manuel', message: 'Siden er oprettet, men kunne ikke bekræftes lige nu. Prøv igen under Rediger side.' };
  }
}

/** Kort beskrivelse til profilen, fx "CVR 12345678 · Firma ApS" */
export function orgLine(p: { org_country?: string | null; org_number?: string | null; org_name?: string | null }) {
  if (!p.org_number) return '';
  const label = p.org_country === 'dk' ? 'CVR' : 'Org.nr.';
  return [`${label} ${p.org_number}`, p.org_name].filter(Boolean).join(' · ');
}
