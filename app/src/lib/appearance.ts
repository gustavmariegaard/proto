import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import { DevSettings, Platform } from 'react-native';
import { darkMode, hasStoredSession, SCHEME_KEY, schemePref, systemIsDark, type SchemePref } from '@/theme/tokens';

/*
 * Udseende: lys, mørk eller følg telefonen.
 * Farverne vælges én gang, når appen starter (se src/theme/tokens.ts), så et skift genindlæser appen.
 */

export const currentScheme = schemePref;

/** Gem valget og genindlæs appen, så alle farver skifter på én gang */
export async function setScheme(pref: SchemePref) {
  if (Platform.OS === 'web') {
    try {
      localStorage.setItem(SCHEME_KEY, pref);
    } catch {
      /* Uden lager kan valget ikke huskes */
    }
    window.location.reload();
    return;
  }
  await AsyncStorage.setItem(SCHEME_KEY, pref).catch(() => {});
  // Telefon-app: genindlæs, hvis det er muligt; ellers træder valget i kraft ved næste start
  try {
    DevSettings.reload();
  } catch {
    /* Ikke muligt i en færdig app uden expo-updates */
  }
}

/**
 * "Følg telefonen": skifter telefonen mellem lys og mørk, mens appen er åben,
 * genindlæses appen, så den følger med. Kaldes én gang fra roden af appen.
 */
export function useFollowSystemScheme() {
  useEffect(() => {
    // Følger telefonen: ved "Følg telefonen" og altid, når man er logget ud
    if (schemePref !== 'system' && hasStoredSession()) return;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => {
        if (mq.matches !== darkMode) window.location.reload();
      };
      mq.addEventListener?.('change', onChange);
      return () => mq.removeEventListener?.('change', onChange);
    }
    return undefined;
  }, []);
}

export const isSystemDark = systemIsDark;
