# Finance Tracker — Master

Private personal + sole-proprietor finance workspace for Enis Gjini B.I.

## Run the web slice

```bash
npm install
npm run dev:web
```

The current slice is populated from a verified snapshot of `Finance Tracker — Master.xlsx`. It is not yet live-synced to Google Sheets; complete the Apps Script read-only adapter before enabling mutations.

## Build the mobile shell

```bash
npm --workspace apps/mobile install
npm --workspace apps/mobile run start
```

An Android build requires the normal Expo/Android toolchain; no Play Store dependency is used.
