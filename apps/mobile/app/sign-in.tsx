import { useState } from 'react';
import { StyleSheet, Text, View, Pressable, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_CONFIG, GOOGLE_CONFIG } from '../src/api/config';
import { nativeGoogleIdToken } from '../src/auth/google';
import { useApp } from '../src/ui/AppProviders';
import { layout, palette, type } from '../src/ui/primitives';

/**
 * Sign in.
 *
 * The gateway exchanges a Google ID token for a native bearer session. The
 * resulting session is stored only in the device keystore.
 */
export default function SignIn() {
  const insets = useSafeAreaInsets();
  const { signIn } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const idToken = await nativeGoogleIdToken();
      await signIn(idToken);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The gateway did not accept that Google credential.');
    } finally {
      setBusy(false);
    }
  };

  if (!API_CONFIG.configured || !GOOGLE_CONFIG.configured) {
    return (
      <View style={[styles.page, { paddingTop: insets.top + 32 }]}>
        <Text style={type.h1}>Setup needed</Text>
        <Text style={[type.body, styles.paragraph]}>{API_CONFIG.problem ?? GOOGLE_CONFIG.problem}</Text>
        <View style={styles.card}>
          <Text style={type.label}>What to add</Text>
          <Text style={type.body}>apps/mobile/.env</Text>
          <Text style={type.muted}>EXPO_PUBLIC_FINANCE_API_URL=https://your-gateway.example.com</Text>
          <Text style={type.muted}>EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=your-web-client-id.apps.googleusercontent.com</Text>
          <Text style={type.muted}>EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME=com.googleusercontent.apps.your-ios-client-id</Text>
          <Text style={type.muted}>Then restart with: npm run start --workspace apps/mobile</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.page, { paddingTop: insets.top + 32 }]}>
      <Text style={type.label}>Owner session</Text>
      <Text style={type.h1}>Sign in</Text>
      <Text style={[type.body, styles.paragraph]}>
        Sign in with the native Google account picker. The app exchanges Google&apos;s ID token for a native bearer
        session, stored in the device keystore and sent only to {API_CONFIG.baseUrl}.
      </Text>

      <View style={styles.card}>
        <Text style={type.label}>Google</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable
          onPress={() => void submit()}
          disabled={busy || !configuredSafe()}
          style={({ pressed }) => [styles.button, (pressed || busy) && styles.buttonBusy, !configuredSafe() && styles.buttonDisabled]}
          accessibilityRole="button"
          accessibilityLabel="Sign in with Google"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Continue with Google</Text>}
        </Pressable>
      </View>

      <Text style={type.muted}>No token is ever compiled into this app: a value baked into a binary can be read by anyone who installs it.</Text>
    </View>
  );
}

const configuredSafe = (): boolean => API_CONFIG.configured && GOOGLE_CONFIG.configured;

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.page, padding: 20, gap: 10 },
  paragraph: { lineHeight: 20, color: '#4d6159' },
  card: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 12, padding: 16, gap: 10 },
  button: { backgroundColor: palette.green, borderRadius: 8, paddingVertical: 13, alignItems: 'center', justifyContent: 'center', minHeight: 46 },
  buttonBusy: { opacity: 0.7 },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  error: { color: palette.danger, fontSize: 11 },
});
void layout;
