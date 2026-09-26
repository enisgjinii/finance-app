import { Redirect } from 'expo-router';
import { useApp } from '../src/ui/AppProviders';

/**
 * Entry route. It renders nothing: the real content is decided by the session
 * gate in `app/(app)/_layout.tsx`, which keeps a signed-out launch from
 * flashing the ledger before the keystore read resolves.
 */
export default function Index() {
  const { ready, signedIn } = useApp();
  if (!ready) return null;
  return <Redirect href={signedIn ? '/(app)' : '/sign-in'} />;
}
