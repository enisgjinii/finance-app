import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { formatCents } from '@finance/engine';
import { finance, readOffline, type OfflineRead } from '../../src/sync/offline';
import { useApp } from '../../src/ui/AppProviders';
import { layout, OfflineBanner, Panel, palette, type } from '../../src/ui/primitives';
import type { Overview, Analytics, Forecast } from '../../src/api/contract';

/**
 * Overview.
 *
 * Every figure is read through the offline layer, so this screen renders the last
 * known state with an honest "last synced" stamp instead of an error when the
 * device is offline.
 */
export default function OverviewScreen() {
  const insets = useSafeAreaInsets();
  const { cacheSyncedAt, pendingWrites, queueError, refreshQueue } = useApp();
  const [overview, setOverview] = useState<OfflineRead<Overview> | null>(null);
  const [analytics, setAnalytics] = useState<OfflineRead<Analytics> | null>(null);
  const [forecast, setForecast] = useState<OfflineRead<Forecast> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (forceRefresh: boolean) => {
    setError(null);
    try {
      const [o, a, f] = await Promise.all([
        readOffline('overview', () => finance.overview.get(), { forceRefresh }),
        readOffline('analytics', () => finance.analytics.get({ currency: 'EUR' }), { forceRefresh }),
        readOffline('forecast', () => finance.forecast.get({ currency: 'EUR' }), { forceRefresh }),
      ]);
      setOverview(o);
      setAnalytics(a);
      setForecast(f);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The ledger could not be loaded.');
    } finally {
      await refreshQueue();
    }
  }, [refreshQueue]);

  useEffect(() => {
    void load(false);
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load(true);
    } finally {
      setRefreshing(false);
    }
  };

  const balances = overview?.data.balances ?? {};
  const anyFromCache = overview?.fromCache || analytics?.fromCache || forecast?.fromCache;

  return (
    <View style={layout.page}>
      <ScrollView
        contentContainerStyle={[layout.scroll, { paddingTop: insets.top + 12 }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        <Text style={type.label}>{overview?.data.month ?? '—'}</Text>
        <Text style={type.h1}>Overview</Text>

        <OfflineBanner syncedAt={cacheSyncedAt} pendingWrites={pendingWrites} queuedError={queueError} />
        {anyFromCache ? <Text style={type.muted}>Some figures below are from the on-device cache.</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Panel title="Total money">
          {/* EUR and USD are never summed: there is no invented exchange rate. */}
          <View style={layout.stack}>
            <View style={layout.rowBetween}>
              <Text style={type.body}>EUR</Text>
              <Text style={type.amount}>{formatCents(balances.EUR ?? 0, 'EUR')}</Text>
            </View>
            <View style={layout.rowBetween}>
              <Text style={type.body}>USD</Text>
              <Text style={type.amount}>{formatCents(balances.USD ?? 0, 'USD')}</Text>
            </View>
          </View>
        </Panel>

        <Panel title="This month">
          <View style={layout.stack}>
            <View style={layout.rowBetween}>
              <Text style={type.body}>Income</Text>
              <Text style={type.amount}>{formatCents(overview?.data.monthlyIncomeCents ?? 0, 'EUR')}</Text>
            </View>
            <View style={layout.rowBetween}>
              <Text style={type.body}>Spending</Text>
              <Text style={type.amount}>{formatCents(overview?.data.monthlySpendingCents ?? 0, 'EUR')}</Text>
            </View>
            <View style={layout.rowBetween}>
              <Text style={type.body}>Net</Text>
              <Text style={type.amount}>{formatCents(overview?.data.monthlyNetCents ?? 0, 'EUR')}</Text>
            </View>
          </View>
        </Panel>

        {analytics ? (
          <Panel title="Year to date" subtitle="From the verified ledger">
            <Text style={type.amount}>{formatCents(analytics.data.ytd.netCents, analytics.data.currency)}</Text>
            <Text style={type.muted}>
              Income {formatCents(analytics.data.ytd.incomeCents, analytics.data.currency)} · spending{' '}
              {formatCents(analytics.data.ytd.expenseCents, analytics.data.currency)}
            </Text>
            <Text style={type.muted}>Savings rate {Math.round(analytics.data.ytd.savingsRatePercent)}%</Text>
          </Panel>
        ) : null}

        {forecast?.data.horizons.map((horizon) => (
          <Panel key={horizon.days} title={`${horizon.days}-day outlook`} subtitle={`${horizon.startDate} → ${horizon.endDate}`}>
            <Text style={type.amount}>{formatCents(horizon.projectedBalanceCents, forecast.data.currency)}</Text>
            <Text style={type.muted}>
              In {formatCents(horizon.knownInflowCents, forecast.data.currency)} known ·{' '}
              {formatCents(horizon.estimatedInflowCents, forecast.data.currency)} estimated
            </Text>
            <Text style={type.muted}>
              Out {formatCents(horizon.knownOutflowCents, forecast.data.currency)} known ·{' '}
              {formatCents(horizon.estimatedOutflowCents, forecast.data.currency)} estimated · {horizon.confidence}% confidence
            </Text>
          </Panel>
        ))}

        <View style={styles.navRow}>
          <NavLink href="/transactions" label="Transactions" />
          <NavLink href="/pending" label="Pending" />
          <NavLink href="/invoices" label="Invoices" />
        </View>
      </ScrollView>
    </View>
  );
}

function NavLink({ href, label }: { href: '/transactions' | '/pending' | '/invoices'; label: string }) {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push(href)}
      style={({ pressed }) => [styles.nav, pressed && styles.navPressed]}
      accessibilityRole="link"
    >
      <Text style={styles.navText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  error: { color: palette.danger, fontSize: 12 },
  navRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  nav: { flex: 1, borderColor: palette.border, borderWidth: 1, borderRadius: 10, paddingVertical: 14, alignItems: 'center', backgroundColor: palette.surface },
  navPressed: { opacity: 0.7 },
  navText: { color: palette.green, fontWeight: '600', fontSize: 12 },
});
