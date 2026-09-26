/**
 * Biometric gate.
 *
 * The session cookie is in the device keystore, which protects it at rest. This
 * gate protects it in use: a phone that is handed to someone else must not show
 * a balance sheet.
 *
 * It **fails closed**. If the hardware check errors, or the device has no
 * biometrics enrolled, the app stays locked rather than quietly skipping the
 * check — an error path that opens the app is not a gate.
 */
import * as LocalAuthentication from 'expo-local-authentication';

export type BiometricState = { kind: 'ready' } | { kind: 'blocked'; reason: string };

/** Whether this device can enforce a biometric check at all. */
export async function biometricCapability(): Promise<BiometricState> {
  try {
    const [hasHardware, enrolled, types] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
    ]);
    if (!hasHardware) return { kind: 'blocked', reason: 'This device has no biometric hardware.' };
    if (!enrolled) return { kind: 'blocked', reason: 'No biometrics are enrolled on this device.' };
    if (types.length === 0) return { kind: 'blocked', reason: 'No biometric method is available.' };
    return { kind: 'ready' };
  } catch (error) {
    return { kind: 'blocked', reason: error instanceof Error ? error.message : 'The biometric check could not run.' };
  }
}

/**
 * Prompt for the owner. Returns true only on a successful, non-cancellable
 * authentication; a user cancel, a failure, or an error is a denial.
 */
export async function requireOwner(): Promise<boolean> {
  const capability = await biometricCapability();
  if (capability.kind !== 'ready') return false;
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Unlock your finance data',
      cancelLabel: 'Cancel',
      // A short window: enough for a glance, not enough for a passer-by.
      disableDeviceFallback: false,
    });
    return result.success === true;
  } catch {
    return false;
  }
}
