/*
 * Edge Function "cvr": slår CVR-numre (Danmark) og organisationsnumre (Norge, Sverige) op og bekræfter sider.
 *
 *   GET  ?land=dk|no|se&nr=12345678   → { ok, status, name, address, city, type, active, source }
 *   POST { page_id, nr, land, type }  (med brugerens login som Authorization: Bearer …)
 *        → slår op og gemmer resultatet på siden. Kun sidens administratorer.
 *
 * Registre:
 *  - Danmark: cvrapi.dk (gratis, begrænset antal opslag, kræver en beskrivende User-Agent).
 *    Senere kan Erhvervsstyrelsens officielle, gratis "System-til-system adgang til CVR-data" bruges:
 *    sæt CVR_ES_USER og CVR_ES_PASS som secrets i Supabase, så bruges den i stedet.
 *  - Norge: Brønnøysundregistrene (data.brreg.no, gratis, uden nøgle).
 *  - Sverige: intet gratis register → formatkontrol, og siden godkendes manuelt.
 * Svar gemmes i tabellen org_lookups i 7 dage, så de gratis tjenester ikke belastes.
 *
 * Opsætning (én gang): Supabase → Edge Functions → Deploy a new function → Via Editor. Navn: cvr.
 * Indsæt hele filen, slå "Verify JWT" fra, og tryk Deploy. (Funktionen tjekker selv brugerens login ved POST.)
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

function serviceKey() {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    return (keys.default ?? Object.values(keys)[0]) as string;
  } catch {
    return '';
  }
}

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), { auth: { persistSession: false } });

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

type Country = 'dk' | 'no' | 'se';
type Lookup = { ok: boolean; status: 'register' | 'manuel' | 'fejl'; name?: string; address?: string; city?: string; type?: string; active?: boolean; source?: string; message?: string };

/* ---------- Formatkontrol (samme som i appen og databasen) ---------- */

const clean = (nr: string) => String(nr ?? '').replace(/[^0-9]/g, '');

export function valid(country: Country, nr: string): boolean {
  let n = clean(nr);
  if (country === 'dk') {
    if (n.length !== 8) return false;
    return [2, 7, 6, 5, 4, 3, 2, 1].reduce((s, x, i) => s + x * Number(n[i]), 0) % 11 === 0;
  }
  if (country === 'no') {
    if (n.length !== 9) return false;
    let c = 11 - ([3, 2, 7, 6, 5, 4, 3, 2].reduce((s, x, i) => s + x * Number(n[i]), 0) % 11);
    if (c === 11) c = 0;
    return c !== 10 && c === Number(n[8]);
  }
  if (n.length === 12) n = n.slice(2);
  if (n.length !== 10) return false;
  let s = 0;
  for (let i = 0; i < 10; i++) {
    const x = Number(n[i]) * (i % 2 === 0 ? 2 : 1);
    s += Math.floor(x / 10) + (x % 10);
  }
  return s % 10 === 0;
}

/* ---------- Opslag ---------- */

const UA = 'ciircle prototype - kontakt via app';

async function lookupDk(nr: string): Promise<Lookup> {
  const user = Deno.env.get('CVR_ES_USER');
  const pass = Deno.env.get('CVR_ES_PASS');
  if (user && pass) {
    // Erhvervsstyrelsens officielle CVR-data (kræver adgang, men er gratis)
    const res = await fetch('http://distribution.virk.dk/cvr-permanent/virksomhed/_search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${btoa(`${user}:${pass}`)}` },
      body: JSON.stringify({ query: { term: { 'Vrvirksomhed.cvrNummer': Number(nr) } }, _source: ['Vrvirksomhed.virksomhedMetadata'] }),
    });
    if (!res.ok) throw new Error(`virk ${res.status}`);
    const hit = (await res.json())?.hits?.hits?.[0]?._source?.Vrvirksomhed?.virksomhedMetadata;
    if (!hit) return { ok: false, status: 'fejl', message: 'Nummeret findes ikke i CVR.' };
    const a = hit.nyesteBeliggenhedsadresse ?? {};
    const active = !['OPHØRT', 'OPLØST'].includes(String(hit.sammensatStatus ?? '').toUpperCase());
    return {
      ok: active,
      status: active ? 'register' : 'fejl',
      name: hit.nyesteNavn?.navn,
      address: [a.vejnavn, a.husnummerFra].filter(Boolean).join(' '),
      city: [a.postnummer, a.postdistrikt].filter(Boolean).join(' '),
      type: hit.nyesteVirksomhedsform?.langBeskrivelse,
      active,
      source: 'CVR (Erhvervsstyrelsen)',
      message: active ? undefined : 'Virksomheden er ophørt.',
    };
  }
  const res = await fetch(`https://cvrapi.dk/api?search=${nr}&country=dk`, { headers: { 'User-Agent': UA } });
  if (res.status === 404) return { ok: false, status: 'fejl', message: 'Nummeret findes ikke i CVR.' };
  if (!res.ok) throw new Error(`cvrapi ${res.status}`);
  const d = await res.json();
  if (d.error) return d.error === 'NOT_FOUND' ? { ok: false, status: 'fejl', message: 'Nummeret findes ikke i CVR.' } : Promise.reject(new Error(d.error));
  const active = !d.enddate;
  return {
    ok: active,
    status: active ? 'register' : 'fejl',
    name: d.name,
    address: d.address,
    city: [d.zipcode, d.city].filter(Boolean).join(' '),
    type: d.companydesc,
    active,
    source: 'CVR (via cvrapi.dk)',
    message: active ? undefined : 'Virksomheden er ophørt.',
  };
}

async function lookupNo(nr: string): Promise<Lookup> {
  const res = await fetch(`https://data.brreg.no/enhetsregisteret/api/enheter/${nr}`, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  if (res.status === 404 || res.status === 410) return { ok: false, status: 'fejl', message: 'Nummeret findes ikke i Brønnøysundregistrene.' };
  if (!res.ok) throw new Error(`brreg ${res.status}`);
  const d = await res.json();
  const a = d.forretningsadresse ?? d.postadresse ?? {};
  const active = !d.konkurs && !d.underAvvikling && !d.slettedato;
  return {
    ok: active,
    status: active ? 'register' : 'fejl',
    name: d.navn,
    address: (a.adresse ?? []).join(', '),
    city: [a.postnummer, a.poststed].filter(Boolean).join(' '),
    type: d.organisasjonsform?.beskrivelse,
    active,
    source: 'Brønnøysundregistrene',
    message: active ? undefined : 'Enheden er slettet eller under afvikling.',
  };
}

export async function lookup(country: Country, nr: string): Promise<Lookup> {
  const n = clean(nr);
  if (!valid(country, n)) return { ok: false, status: 'fejl', message: 'Nummeret har ikke et gyldigt format.' };
  if (country === 'se') return { ok: true, status: 'manuel', source: 'Formatkontrol', message: 'Svenske numre godkendes manuelt.' };

  const { data: cached } = await supabase.from('org_lookups').select('result, fetched_at').eq('country', country).eq('number', n).maybeSingle();
  if (cached && Date.now() - new Date(cached.fetched_at).getTime() < 7 * 24 * 3600 * 1000) return cached.result as Lookup;

  let result: Lookup;
  try {
    result = country === 'dk' ? await lookupDk(n) : await lookupNo(n);
  } catch {
    // Registret svarer ikke: siden kan stadig oprettes og godkendes manuelt
    return { ok: true, status: 'manuel', message: 'Registret kunne ikke nås lige nu. Siden godkendes manuelt.' };
  }
  await supabase.from('org_lookups').upsert({ country, number: n, result, fetched_at: new Date().toISOString() });
  return result;
}

/* ---------- Bekræft en side ---------- */

async function verify(req: Request): Promise<Response> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: u } = await supabase.auth.getUser(token);
  if (!u?.user) return json({ ok: false, status: 'fejl', message: 'Du skal være logget ind.' }, 401);
  const body = await req.json().catch(() => ({}));
  const country = body.land as Country;
  const nr = clean(body.nr);
  const type = body.type === 'forening' ? 'forening' : 'virksomhed';
  if (!['dk', 'no', 'se'].includes(country) || !body.page_id) return json({ ok: false, status: 'fejl', message: 'Mangler oplysninger.' }, 400);

  const { data: role } = await supabase.from('page_admins').select('role').eq('page_id', body.page_id).eq('user_id', u.user.id).maybeSingle();
  if (role?.role !== 'admin') return json({ ok: false, status: 'fejl', message: 'Kun sidens administratorer kan bekræfte den.' }, 403);

  const found = await lookup(country, nr);
  if (!found.ok) return json(found, 400);

  // Er nummeret allerede brugt af en anden bekræftet side?
  const { data: taken } = await supabase.from('pages').select('id').eq('org_country', country).eq('org_number', nr).not('verified_at', 'is', null).neq('id', body.page_id).maybeSingle();
  if (taken) return json({ ok: false, status: 'fejl', message: 'Nummeret er allerede brugt af en anden side på ciircle.' }, 409);

  const patch =
    found.status === 'register'
      ? { org_type: type, org_country: country, org_number: nr, org_name: found.name ?? null, verification: 'register', verified_at: new Date().toISOString() }
      : { org_type: type, org_country: country, org_number: nr, org_name: found.name ?? null, verification: 'manuel', verified_at: null };
  const { error } = await supabase.from('pages').update(patch).eq('id', body.page_id);
  if (error) return json({ ok: false, status: 'fejl', message: 'Siden kunne ikke opdateres.' }, 500);
  return json(found);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method === 'POST') return await verify(req);
    const url = new URL(req.url);
    const country = (url.searchParams.get('land') ?? 'dk') as Country;
    if (!['dk', 'no', 'se'].includes(country)) return json({ ok: false, status: 'fejl', message: 'Ukendt land.' }, 400);
    const nr = clean(url.searchParams.get('nr') ?? '');
    const r = await lookup(country, nr);
    // Bruges nummeret allerede af en bekræftet side? (offentlig oplysning: bekræftede sider viser deres nummer)
    if (r.ok) {
      const { data: taken } = await supabase.from('pages').select('id').eq('org_country', country).eq('org_number', nr).not('verified_at', 'is', null).limit(1);
      if (taken?.length) return json({ ok: false, status: 'fejl', name: r.name, message: 'Nummeret bruges allerede af en side på ciircle. Kontakt sidens administrator, hvis I skal have adgang.' }, 409);
    }
    return json(r, r.status === 'fejl' ? 404 : 200);
  } catch (e) {
    return json({ ok: false, status: 'manuel', message: 'Noget gik galt. Prøv igen.', error: String(e) }, 500);
  }
});
