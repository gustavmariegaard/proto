import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { Platform } from 'react-native';
import { color } from '@/theme/tokens';

/** Baggrund på login-skærmene: samme baggrund som resten af appen (lys eller mørk) */
export const INK = color.bgApp;

/** Mobilbrowserens top og bund følger login-skærmenes baggrund (kun web) */
export function useDarkChrome(chrome: string = INK) {
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'web') return;
      const meta =
        document.querySelector('meta[name="theme-color"]') ??
        Object.assign(document.head.appendChild(document.createElement('meta')), { name: 'theme-color' });
      const prev = { meta: meta.getAttribute('content'), html: document.documentElement.style.backgroundColor, body: document.body.style.backgroundColor };
      meta.setAttribute('content', chrome);
      document.documentElement.style.backgroundColor = chrome;
      document.body.style.backgroundColor = chrome;
      return () => {
        meta.setAttribute('content', prev.meta ?? color.bgApp);
        document.documentElement.style.backgroundColor = prev.html;
        document.body.style.backgroundColor = prev.body;
      };
    }, [chrome]),
  );
}

/** KUN Flicks: browserens top og bund bliver sorte. Alle andre skærme har altid appens baggrundsfarve. */
export const useBlackChrome = () => useDarkChrome('#000000');
