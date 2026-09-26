import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'react-native';
import { AppProviders } from '../src/ui/AppProviders';

/**
 * The only layout: providers, then the router. There is no auth gate here — the
 * gate is a route, so an unauthenticated launch lands on the sign-in screen
 * instead of flashing the ledger.
 */
export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppProviders>
        <StatusBar />
        <Stack screenOptions={{ headerShown: false }} />
      </AppProviders>
    </SafeAreaProvider>
  );
}
