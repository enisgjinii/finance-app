import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Redirect, Stack } from 'expo-router';
import { useApp } from '../../src/ui/AppProviders';
import { layout, palette, type } from '../../src/ui/primitives';

/**
 * Session gate. An unauthenticated launch is redirected here, so no screen that
 * reads the ledger can mount without an owner session — and no screen can mount
 * at all until the biometric check has passed.
 */
export default function AppLayout() {
  const { ready, signedIn, unlocked, biometrics, unlock } = useApp();

  if (!ready) {
    return (
      <View style={styles.center} accessibilityLabel="Loading">
        <ActivityIndicator color={palette.green} />
        <Text style={type.muted}>Opening your ledger…</Text>
      </View>
    );
  }

  if (!signedIn) return <Redirect href="/sign-in" />;

  if (!unlocked) {
    return (
      <View style={styles.center}>
        <Text style={type.h1}>Locked</Text>
        {biometrics.kind === 'ready' ? (
          <>
            <Text style={[type.muted, styles.paragraph]}>Your ledger stays hidden until you unlock it on this device.</Text>
            <Pressable onPress={() => void unlock()} style={({ pressed }) => [styles.button, pressed && styles.pressed]} accessibilityRole="button">
              <Text style={styles.buttonText}>Unlock</Text>
            </Pressable>
          </>
        ) : (
          <Text style={[type.muted, styles.paragraph]}>
            {biometrics.reason} Sign out and back in on a device with biometrics enrolled.
          </Text>
        )}
      </View>
    );
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: palette.page, padding: 24 },
  paragraph: { textAlign: 'center', lineHeight: 18 },
  button: { backgroundColor: palette.green, borderRadius: 8, paddingVertical: 13, paddingHorizontal: 24, marginTop: 6 },
  pressed: { opacity: 0.75 },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 13 },
});
void layout;
