import { BricolageGrotesque_700Bold } from '@expo-google-fonts/bricolage-grotesque';
import { useFollowSystemScheme } from '@/lib/appearance';
import { darkMode } from '@/theme/tokens';
import { SchibstedGrotesk_700Bold } from '@expo-google-fonts/schibsted-grotesk';
import { Figtree_400Regular, Figtree_500Medium, Figtree_600SemiBold, Figtree_700Bold, useFonts } from '@expo-google-fonts/figtree';
import { router, Stack } from 'expo-router';
import { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, Platform, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MobileOnly } from '@/components/MobileOnly';
import { SessionProvider, useSession } from '@/lib/session';
import { setupWebHead } from '@/lib/webHead';
import { setupAutoUpdate } from '@/lib/webUpdate';

setupWebHead();
setupAutoUpdate();
import { color } from '@/theme/tokens';

/** Hele appen: fonte, login og hvilke skærme man må se */
export default function RootLayout() {
  // "Følg telefonen": skifter telefonen mellem lys og mørk, følger appen med
  useFollowSystemScheme();
  const [fontsLoaded] = useFonts({ BricolageGrotesque_700Bold, SchibstedGrotesk_700Bold, Figtree_400Regular, Figtree_500Medium, Figtree_600SemiBold, Figtree_700Bold });
  return (
    <SafeAreaProvider>
      {fontsLoaded ? (
        <MobileOnly>
          <SessionProvider>
            <StatusBar style={darkMode ? 'light' : 'dark'} />
            <Gate />
          </SessionProvider>
        </MobileOnly>
      ) : (
        <Loading />
      )}
    </SafeAreaProvider>
  );
}

function Loading() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bgApp }}>
      <ActivityIndicator color={color.textPrimary} />
    </View>
  );
}

/** Ikke logget ind → velkomst. Logget ind uden profil → opret profil. Ellers appen. */
function Gate() {
  const { session, profile, recovering } = useSession();
  // Web på GitHub Pages: en genindlæst underside sendes hertil som #!/sti (se 404.html)
  useEffect(() => {
    if (Platform.OS !== 'web' || !session || !profile) return;
    const h = window.location.hash;
    // Efter linket i en mail: fjern login-oplysningerne fra adresselinjen
    if (h.includes('access_token=')) window.history.replaceState(null, '', window.location.pathname);
    if (h.startsWith('#!/')) {
      window.history.replaceState(null, '', window.location.pathname);
      router.replace(h.slice(2) as never);
    }
  }, [session, profile]);
  const ready = !(session === undefined || (session && profile === undefined));
  // Web: startskærmen (fra index.html) fader først ud, når appen er klar – så den ikke blinker
  useEffect(() => {
    if (ready && Platform.OS === 'web') (window as unknown as { __ciircleReady?: () => void }).__ciircleReady?.();
  }, [ready]);
  if (!ready) return <Loading />;
  const loggedIn = !!session;
  const hasProfile = !!profile;
  // Første gang efter tilmelding: velkomst med profilbillede (vises én gang)
  const onboarded = !!session?.user.user_metadata?.onboarded || !!profile?.avatar_path;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bgApp } }}>
      <Stack.Protected guard={!loggedIn}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={loggedIn && recovering}>
        <Stack.Screen name="ny-adgangskode" />
      </Stack.Protected>
      <Stack.Protected guard={loggedIn && !recovering && !hasProfile}>
        <Stack.Screen name="opret-profil" />
      </Stack.Protected>
      <Stack.Protected guard={loggedIn && !recovering && hasProfile && !onboarded}>
        <Stack.Screen name="velkommen" />
      </Stack.Protected>
      <Stack.Protected guard={loggedIn && !recovering && hasProfile && onboarded}>
        <Stack.Screen name="(app)" />
      </Stack.Protected>
    </Stack>
  );
}
