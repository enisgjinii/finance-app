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
    google.GoogleOneTapSignIn.configure({
      webClientId: GOOGLE_CONFIG.webClientId,
    });
    configured = true;
  }
  return google;
};

export async function nativeGoogleIdToken(): Promise<string> {
  const google = await configureGoogle();
  const result = await google.GoogleOneTapSignIn.authenticate();

  if (result.user?.idToken) return result.user.idToken;
  if (result.isCancelled) throw new Error('Google sign-in was cancelled.');
  if (result.error) {
    if (result.error.code === google.statusCodes.PLAY_SERVICES_NOT_AVAILABLE && Platform.OS === 'android') {
      throw new Error('Google Play Services is unavailable or outdated on this device.');
    }
    throw new Error(result.error.message || 'Google sign-in failed.');
  }
  throw new Error('Google did not return an ID token.');
}

export async function signOutGoogle(): Promise<void> {
  if (!configured) return;
  try {
    const google = await loadGoogle();
    await google.GoogleOneTapSignIn.signOut();
  } catch {
    // Local app logout must not be blocked by Google's cached-account cleanup.
  }
}
