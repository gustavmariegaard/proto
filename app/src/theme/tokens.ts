/*
 * Designtokens – de samme værdier som prototypen (src/styles/tokens.css).
 * Skift en værdi her, så slår den igennem i hele appen.
 *
 * Udseende (Indstillinger → Udseende): lys, mørk eller "følg telefonen".
 * Valget læses én gang, når appen starter (før alle styles laves), og gemmes på enheden.
 * Skifter man, genindlæses appen (se src/lib/appearance.ts).
 */
import { Appearance, Platform } from 'react-native';

export type SchemePref = 'lys' | 'moerk' | 'system';
export const SCHEME_KEY = 'ciircle.udseende';

function readSchemePref(): SchemePref {
  try {
    if (typeof localStorage !== 'undefined') {
      const v = localStorage.getItem(SCHEME_KEY);
      if (v === 'lys' || v === 'moerk' || v === 'system') return v;
    }
  } catch {
    /* Privat browser uden lager: følg telefonen */
  }
  // Intet valg endnu: følg telefonen
  return 'system';
}

/** Er telefonen/browseren sat til mørk? */
export function systemIsDark() {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.matchMedia) return window.matchMedia('(prefers-color-scheme: dark)').matches;
    return Appearance.getColorScheme() === 'dark';
  } catch {
    return false;
  }
}

/**
 * Er man logget ind? (web: Supabase gemmer sessionen som "sb-…-auth-token" i localStorage eller sessionStorage).
 * Logget ud (forside, log ind, opret konto) følger appen altid telefonens indstilling;
 * logget ind gælder ens eget valg under Indstillinger → Udseende.
 */
export function hasStoredSession() {
  if (Platform.OS !== 'web') return true;
  try {
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && /^sb-.+-auth-token$/.test(k) && store.getItem(k)) return true;
      }
    }
  } catch {
    /* Uden lager: lys */
  }
  return false;
}

/** Valget, som det var, da appen startede */
export const schemePref: SchemePref = readSchemePref();
/** Ville ens eget valg give mørk (gælder, når man er logget ind)? */
export const prefersDark = schemePref === 'moerk' || (schemePref === 'system' && systemIsDark());
/** Kører appen i mørk tilstand lige nu? Logget ind: ens valg. Logget ud: telefonens indstilling. */
export const darkMode = hasStoredSession() ? prefersDark : systemIsDark();

/** Primitiver (--white, --gray-*, --ink-*, --green-*) */
export const palette = {
  white: '#ffffff',
  gray50: '#f7f7f7',
  gray100: '#f2f2f2',
  gray150: '#ededed',
  gray200: '#e6e6e6',
  gray300: '#c8c8c8',
  ink400: '#b3b3b3',
  ink600: '#666666',
  ink700: '#333333',
  ink900: '#171717',
  green100: '#e8fef6',
  green200: '#cffcea',
  green300: '#a8f9db',
  green500: '#21f1a8',
  green700: '#0b7a57',
  green900: '#05392a',
} as const;

const light = {
  ...palette,
  // Baggrund
  bgApp: '#fafaf9',
  bgSurface: palette.white,
  bgSubtle: palette.gray100,
  bgSunken: palette.gray50,
  // Streger
  borderDefault: palette.gray200,
  borderStrong: palette.gray300,
  // Tekst
  textPrimary: palette.ink900,
  textSecondary: palette.ink600,
  textOnAction: palette.white,
  textOnHighlight: palette.ink900,
  // Handling
  actionPrimary: palette.ink900,
  actionOff: palette.ink400,
  // Accent
  accentHighlight: palette.green500,
  accentVerifiedBg: palette.green300,
  accentVerifiedText: palette.ink900,
  accentNoteBg: palette.green100,
  accentNoteText: palette.green900,
  // Avatarer
  avatarSandBg: palette.green200,
  avatarSandFg: palette.green700,
  avatarBlueBg: palette.gray150,
  avatarBlueFg: palette.ink900,
  avatarSageBg: palette.gray100,
  avatarSageFg: palette.ink700,
  avatarRoseBg: palette.gray200,
  avatarRoseFg: palette.ink700,
  // Ældre navne (bruges rundt i appen)
  accent: palette.green500,
  /** Grønne hovedknapper (Del opslag, Opret konto …) og deres tekst */
  buttonGreen: palette.green500,
  onButtonGreen: palette.ink900,
  accentBg: palette.green300,
  noteBg: palette.green100,
  noteText: palette.green900,
  /** Rapportér / slet (prototypen: #c62828) */
  danger: '#c62828',
  black: '#000000',
  /** Udfyldt hjerte (synes godt om) */
  liked: palette.ink700,
  /** Valgt chip/afkrydsning (fx profilvalget i Mere-menuen) */
  selectedBg: palette.ink900,
  selectedFg: palette.white,
  /** Den valgte i et skift (Feed/Sider, profilens faner) */
  segmentOn: palette.white,
  /** Afkrydsningsfelt, når det er valgt */
  checkOnBg: palette.ink900,
  checkOnFg: palette.white,
  /** Ark og Mere-menuen (løftet over siden) og kortene i dem */
  sheetBg: palette.white,
  sheetCard: palette.white,
  /** Valgt række (Choice) */
  choiceOnBg: palette.green300,
  choiceOnBorder: palette.ink900,
  /** Røde felter (Slet, Anmeld) */
  dangerTint: '#fdeeee',
  dangerEdge: '#f7cfcf',
  /** Hinden bag ark og menuen */
  scrim: 'rgba(10,10,10,0.5)',
};

/**
 * Mørk tilstand ("lights out" som på X): helt sort baggrund, kort adskilt af tynde streger
 * i stedet for lysere flader, dæmpet grå tekst og det grønne bevaret som accent.
 * Primitiverne (white, ink900 …) er de samme, fordi de bruges på mørke skærme (Flicks, moments, opkald),
 * undtagen dem, der bruges som accenttekst og spor i den lyse app (green700, gray150, gray200).
 */
const MINT_TINT = 'rgba(33,241,168,0.12)';
const MINT_EDGE = 'rgba(33,241,168,0.28)';
const dark: Partial<Record<keyof typeof light, string>> = {
  // Grønne knapper: lidt dybere grøn med sort tekst, så de ikke blænder på sort
  buttonGreen: '#17c48a',
  onButtonGreen: '#000000',
  gray100: '#16181c',
  gray150: '#202327',
  gray200: '#2f3336',
  green700: palette.green500,
  bgApp: '#000000',
  bgSurface: '#000000',
  bgSubtle: '#16181c',
  bgSunken: '#0b0d0f',
  borderDefault: '#2f3336',
  borderStrong: '#3e4144',
  textPrimary: '#e7e9ea',
  textSecondary: '#71767b',
  textOnAction: '#0f1419',
  textOnHighlight: palette.ink900,
  actionPrimary: '#e7e9ea',
  actionOff: '#3e4144',
  accentVerifiedBg: MINT_TINT,
  accentVerifiedText: palette.green500,
  accentNoteBg: MINT_TINT,
  accentNoteText: palette.green300,
  avatarSandBg: MINT_TINT,
  avatarSandFg: palette.green500,
  avatarBlueBg: '#202327',
  avatarBlueFg: '#e7e9ea',
  avatarSageBg: '#16181c',
  avatarSageFg: '#d6d9db',
  avatarRoseBg: '#2f3336',
  avatarRoseFg: '#d6d9db',
  accentBg: MINT_EDGE,
  noteBg: MINT_TINT,
  noteText: palette.green300,
  danger: '#f4212e',
  liked: palette.green500,
  selectedBg: '#202327',
  selectedFg: '#e7e9ea',
  segmentOn: '#202327',
  checkOnBg: palette.green500,
  checkOnFg: '#000000',
  sheetBg: '#16181c',
  sheetCard: '#1e2124',
  choiceOnBg: '#1e2124',
  choiceOnBorder: palette.green500,
  dangerTint: 'rgba(244,33,46,0.14)',
  dangerEdge: 'rgba(244,33,46,0.32)',
  scrim: 'rgba(0,0,0,0.72)',
};

export const color: { [K in keyof typeof light]: string } = darkMode ? { ...light, ...dark } : light;

export const space = { 4: 4, 8: 8, 12: 12, 16: 16, 20: 20, 24: 24, 32: 32 } as const;

export const radius = { sm: 10, md: 14, lg: 18, xl: 22, sheet: 28, pill: 999 } as const;

/** Fontnavne, som de indlæses i src/app/_layout.tsx */
export const font = {
  title: 'SchibstedGrotesk_700Bold',
  /** Kun logoet "ciircle" (brandet er uændret) */
  logo: 'BricolageGrotesque_700Bold',
  body: 'Figtree_400Regular',
  bodyMedium: 'Figtree_500Medium',
  bodySemi: 'Figtree_600SemiBold',
  bodyBold: 'Figtree_700Bold',
} as const;

/** Tekststile (som .t-*-klasserne i prototypen) */
export const type = {
  titleXl: { fontFamily: font.title, fontSize: 26, lineHeight: 32, letterSpacing: -0.3 },
  titleL: { fontFamily: font.title, fontSize: 22, lineHeight: 28, letterSpacing: -0.3 },
  headingM: { fontFamily: font.bodyBold, fontSize: 17, lineHeight: 22 },
  headingS: { fontFamily: font.bodyBold, fontSize: 15, lineHeight: 20 },
  body: { fontFamily: font.body, fontSize: 15, lineHeight: 22 },
  bodyS: { fontFamily: font.body, fontSize: 14, lineHeight: 20 },
  label: { fontFamily: font.bodySemi, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: font.body, fontSize: 12, lineHeight: 16 },
  captionStrong: { fontFamily: font.bodySemi, fontSize: 12, lineHeight: 16 },
  micro: { fontFamily: font.bodySemi, fontSize: 11, lineHeight: 14 },
} as const;

export type TypeName = keyof typeof type;

/** --shadow-tabbar: 0 6px 18px rgba(0,0,0,0.14) */
export const shadow = {
  tabbar: { shadowColor: '#000', shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  /** Ark: 0 -4px 18px rgba(0,0,0,0.16) */
  sheet: { shadowColor: '#000', shadowOpacity: 0.16, shadowRadius: 18, shadowOffset: { width: 0, height: -4 }, elevation: 16 },
  /** SaveBar: 0 -6px 18px rgb(0 0 0 / 0.08) */
  savebar: { shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 18, shadowOffset: { width: 0, height: -6 }, elevation: 6 },
} as const;

/** Layout (--top-gap, --appbar-height, --tabbar-*) */
export const layout = {
  /** Luft mellem telefonens top (safe area) og første element */
  topGap: 4,
  appbarHeight: 58,
  tabbarHeight: 88,
  /** Bundmenuens højde (pillen) */
  tabbarPill: 52,
  /** Mindste afstand fra bunden: max(10, safeBottom - 14) */
  tabbarBottomMin: 10,
} as const;

/** --tabbar-bottom: max(10px, safe-bottom - 14px) */
export const tabbarBottom = (safeBottom: number) => Math.max(layout.tabbarBottomMin, safeBottom - 14);
/** --tabbar-bar: toppen af bundmenuen målt fra skærmens bund */
export const tabbarBar = (safeBottom: number) => tabbarBottom(safeBottom) + layout.tabbarPill;

/** Mindste trykflade (Apple/Google anbefaler 44 pt) */
export const TAP = 44;

/** Plads i bunden af faneskærme (--tabbar-bar + 24 px), så indhold ikke gemmes bag bundmenuen */
export const TAB_SPACE = 10 + 52 + 24;

/** Moment-ringen: samme tykkelse og luft overalt (Hjem, din profil, andres profiler) */
export const momentRing = { width: 3, gap: 2 };
