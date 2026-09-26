const googlePlugin = (() => {
  const iosUrlScheme = process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;
  return iosUrlScheme
    ? ['@react-native-google-signin/google-signin', { iosUrlScheme }]
    : '@react-native-google-signin/google-signin';
})();

/** @type {import('expo/config').ExpoConfig} */
module.exports = {
  name: 'Finance Tracker',
  slug: 'finance-tracker',
  scheme: 'finance-tracker',
  plugins: ['expo-router', 'expo-sqlite', 'expo-secure-store', 'expo-local-authentication', googlePlugin],
  android: {
    package: 'com.enisgjini.financetracker',
  },
  ios: {
    bundleIdentifier: 'com.enisgjini.financetracker',
  },
};
