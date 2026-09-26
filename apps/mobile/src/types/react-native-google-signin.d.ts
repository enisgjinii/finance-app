declare module '@react-native-google-signin/google-signin' {
  export const statusCodes: {
    PLAY_SERVICES_NOT_AVAILABLE: string;
  };

  export const GoogleOneTapSignIn: {
    configure(params: { webClientId: string }): void;
    authenticate(): Promise<{
      user?: { idToken?: string | null } | null;
      error?: { code?: string; message?: string } | null;
      isCancelled?: boolean;
    }>;
    signOut(): Promise<null>;
  };
}
