import { Platform } from 'react-native';
import { GOOGLE_CONFIG } from '../api/config.ts';

type GoogleAuthModule = typeof import('@react-native-google-signin/google-signin');

let configured = false;

const loadGoogle = async (): Promise<GoogleAuthModule> => import('@react-native-google-signin/google-signin');

const configureGoogle = async (): Promise<GoogleAuthModule> => {
  if (!GOOGLE_CONFIG.configured) {
    throw new Error(GOOGLE_CONFIG.problem ?? 'Google sign-in is not configured.');
  }
  const google = await loadGoogle();
  if (!configured) {
    google.GoogleSignin.configure({
      webClientId: GOOGLE_CONFIG.webClientId,
    });
    configured = true;
  }
  return google;
};

/**
 * The ID token the gateway verifies, from a native Google sign-in.
 *
 * The real module is typed: `signIn` resolves with a discriminated union
 * (`success` carries the user, `cancelled` carries nothing) and REJECTS with a
 * native error when the platform cannot complete the flow — a missing Play
 * Services, for example. A missing Play Services message is worth keeping,
 * because on Android it is by far the most common reason this fails.
 */
export async function nativeGoogleIdToken(): Promise<string> {
  const google = await configureGoogle();
  let result: Awaited<ReturnType<typeof google.GoogleSignin.signIn>>;
  try {
    result = await google.GoogleSignin.signIn();
  } catch (cause) {
    const failure = cause as { code?: string; message?: string };
    if (failure.code === google.statusCodes.PLAY_SERVICES_NOT_AVAILABLE && Platform.OS === 'android') {
      throw new Error('Google Play Services is unavailable or outdated on this device.');
    }
    throw new Error(failure.message || 'Google sign-in failed.');
  }

  if (result.type === 'cancelled') throw new Error('Google sign-in was cancelled.');
  const idToken = result.data?.idToken;
  if (idToken) return idToken;
  throw new Error('Google did not return an ID token.');
}

export async function signOutGoogle(): Promise<void> {
  if (!configured) return;
  try {
    const google = await loadGoogle();
    await google.GoogleSignin.signOut();
  } catch {
    // Local app logout must not be blocked by Google's cached-account cleanup.
  }
}
