import { StyleSheet, Text, View, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';

/**
 * The mobile design language mirrors the web: one green, one neutral surface,
 * one muted text tone. Every value here is a literal on purpose — a shared token
 * module would be a second place for the two apps to drift.
 */
export const palette = {
  ink: '#14201d',
  green: '#1c5142',
  greenSoft: '#e6f2ed',
  surface: '#ffffff',
  page: '#f7f9f8',
  border: '#e4ebe7',
  muted: '#85968f',
  warn: '#fdf6ec',
  warnBorder: '#efe0c8',
  warnInk: '#8a6a3c',
  danger: '#a63c2f',
} as const;

export const type = StyleSheet.create({
  h1: { fontSize: 24, fontWeight: '700', color: palette.ink },
  h2: { fontSize: 17, fontWeight: '700', color: palette.ink },
  label: { fontSize: 10, fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase', color: palette.muted },
  body: { fontSize: 13, color: palette.ink },
  muted: { fontSize: 11, color: palette.muted },
  amount: { fontSize: 16, fontWeight: '700', color: palette.ink },
});

export const layout = StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.page },
  scroll: { padding: 16, gap: 12, paddingBottom: 40 },
  card: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 12, padding: 16, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  stack: { gap: 8 },
});

/** A titled surface. `action` sits on the right of the header row. */
export function Panel({ title, subtitle, action, children, style }: { title?: string; subtitle?: string; action?: ReactNode; children?: ReactNode; style?: ViewStyle }) {
  return (
    <View style={[layout.card, style]}>
      {(title || action) && (
        <View style={layout.rowBetween}>
          <View style={layout.stack}>
            {title ? <Text style={type.h2}>{title}</Text> : null}
            {subtitle ? <Text style={type.muted}>{subtitle}</Text> : null}
          </View>
          {action}
        </View>
      )}
      {children}
    </View>
  );
}

/**
 * The honesty banner.
 *
 * When the data on screen came from the cache, the user is told so and told when
 * it was last confirmed. A finance app that silently shows week-old numbers is
 * worse than one that says it is offline.
 */
export function OfflineBanner({ syncedAt, pendingWrites, queuedError }: { syncedAt: string | null; pendingWrites: number; queuedError: string | null }) {
  if (!syncedAt && pendingWrites === 0 && !queuedError) return null;
  const when = syncedAt ? new Date(syncedAt).toLocaleString() : null;
  const message = queuedError
    ? queuedError
    : pendingWrites > 0
      ? `${pendingWrites} change${pendingWrites === 1 ? '' : 's'} waiting to sync${when ? ` · last confirmed ${when}` : ''}.`
      : `Showing your last synced data${when ? ` from ${when}` : ''}.`;
  return (
    <View style={styles.banner} accessibilityRole="alert">
      <Text style={styles.bannerText}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { backgroundColor: palette.warn, borderColor: palette.warnBorder, borderWidth: 1, borderRadius: 10, padding: 12 },
  bannerText: { color: palette.warnInk, fontSize: 12, lineHeight: 17 },
});
