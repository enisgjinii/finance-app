import { useState } from 'react';
import { StyleSheet, Text, TextInput, View, Pressable, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_CONFIG } from '../src/api/config';
import { requireApiUrl } from '../src/api/client';
import { useApp } from '../src/ui/AppProviders';
import { layout, palette, type } from '../src/ui/primitives';

/**
 * Sign in.
 *
 * The session cookie is issued by the gateway after a Google credential
 * exchange. This screen does not hold a password, a token or an Apps Script
 * secret: the owner pastes the session cookie obtained from the web app on the
 * same account, and the gateway is the only thing that decides whether it is
 * valid. The cookie goes straight into the device keystore.
 */
export default function SignIn() {
  const insets = useSafeAreaInsets();
  const { signIn } = useApp();
  const [cookie, setCookie] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    const value = cookie.trim();
    if (!value) {
      setError('Paste the session cookie from the web app.');
      return;
    }
    setBusy(true);
    try {
      // Accept a full `name=value; Path=/; HttpOnly` string as well as the pair.
      const pair = value.includes('=') ? value.split(';')[0]!.trim() : value;
      await signIn(pair);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The gateway did not accept that session.');
    } finally {
      setBusy(false);
    }
  };

  if (!API_CONFIG.configured) {
    return (
      <View style={[styles.page, { paddingTop: insets.top + 32 }]}>
        <Text style={type.h1}>Setup needed</Text>
        <Text style={[type.body, styles.paragraph]}>{API_CONFIG.problem}</Text>
        <View style={styles.card}>
          <Text style={type.label}>What to add</Text>
          <Text style={type.body}>apps/mobile/.env</Text>
          <Text style={type.muted}>EXPO_PUBLIC_FINANCE_API_URL=https://your-gateway.example.com</Text>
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
        This app holds no password of its own. Sign in on the web app with your Google account, then copy the session cookie it
        uses. The cookie is stored in the device keystore and sent only to {API_CONFIG.baseUrl}.
      </Text>

      <View style={styles.card}>
        <Text style={type.label}>Session cookie</Text>
        <TextInput
          value={cookie}
          onChangeText={setCookie}
          placeholder="finance_session=…"
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          multiline
          style={styles.input}
          accessibilityLabel="Session cookie"
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable
          onPress={() => void submit()}
          disabled={busy || !requireApiUrlSafe()}
          style={({ pressed }) => [styles.button, (pressed || busy) && styles.buttonBusy, !requireApiUrlSafe() && styles.buttonDisabled]}
          accessibilityRole="button"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Continue</Text>}
        </Pressable>
      </View>

      <Text style={type.muted}>No token is ever compiled into this app: a value baked into a binary can be read by anyone who installs it.</Text>
    </View>
  );
}

const requireApiUrlSafe = (): boolean => API_CONFIG.configured;

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.page, padding: 20, gap: 10 },
  paragraph: { lineHeight: 20, color: '#4d6159' },
  card: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 12, padding: 16, gap: 10 },
  input: { borderColor: palette.border, borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 12, minHeight: 64, textAlignVertical: 'top' },
  button: { backgroundColor: palette.green, borderRadius: 8, paddingVertical: 13, alignItems: 'center', justifyContent: 'center', minHeight: 46 },
  buttonBusy: { opacity: 0.7 },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  error: { color: palette.danger, fontSize: 11 },
});
void layout;
