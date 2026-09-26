import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCents } from '@finance/engine';
import { finance, readOffline, type OfflineRead } from '../../src/sync/offline';
import { useApp } from '../../src/ui/AppProviders';
import { layout, OfflineBanner, Panel, palette, type } from '../../src/ui/primitives';
import type { PendingPayment } from '../../src/api/contract';

/** Money still owed to the owner, split by currency and never converted. */
export default function PendingScreen() {
  const insets = useSafeAreaInsets();
  const { cacheSyncedAt, pendingWrites, queueError, refreshQueue } = useApp();
  const [result, setResult] = useState<OfflineRead<PendingPayment[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (forceRefresh: boolean) => {
      setError(null);
      try {
        setResult(await readOffline('pending', () => finance.pending.list(), { forceRefresh }));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'Pending payments could not be loaded.');
      } finally {
        await refreshQueue();
      }
    },
    [refreshQueue],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const open = (result?.data ?? []).filter((item) => ['open', 'pending', 'active'].includes(String(item.status).toLowerCase()));
  // EUR and USD accumulate separately: there is no rate to convert between them,
  // so a single blended number would be a fiction.
  const totals = open.reduce<Record<string, number>>((sum, item) => {
    const key = item.currency === 'USD' ? 'USD' : 'EUR';
    sum[key] = (sum[key] ?? 0) + item.amountCents;
    return sum;
  }, {});

  return (
    <View style={layout.page}>
      <ScrollView
        contentContainerStyle={[layout.scroll, { paddingTop: insets.top + 12 }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              try {
                await load(true);
              } finally {
                setRefreshing(false);
              }
            }}
          />
        }
      >
        <Text style={type.label}>Receivables</Text>
        <Text style={type.h1}>Pending payments</Text>

        <OfflineBanner syncedAt={cacheSyncedAt} pendingWrites={pendingWrites} queuedError={queueError} />
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Panel title="Outstanding">
          <View style={layout.rowBetween}>
            <Text style={type.body}>EUR</Text>
            <Text style={type.amount}>{formatCents(totals.EUR ?? 0, 'EUR')}</Text>
          </View>
          <View style={layout.rowBetween}>
            <Text style={type.body}>USD</Text>
            <Text style={type.amount}>{formatCents(totals.USD ?? 0, 'USD')}</Text>
          </View>
        </Panel>

        {open.length ? (
          open
            .slice()
            .sort((a, b) => (b.daysWaiting ?? 0) - (a.daysWaiting ?? 0))
            .map((item) => (
              <Panel key={item.id} title={item.client} subtitle={item.dueDate ? `Due ${item.dueDate}` : 'No due date'}>
                <View style={layout.rowBetween}>
                  <Text style={type.amount}>{formatCents(item.amountCents, item.currency)}</Text>
                  <Text style={type.muted}>{item.daysWaiting ?? 0}d waiting</Text>
                </View>
                {item.note ? <Text style={type.muted}>{item.note}</Text> : null}
                {item.legacy ? <Text style={type.muted}>Legacy row — read-only.</Text> : null}
              </Panel>
            ))
        ) : (
          <Panel title="Nothing outstanding">
            <Text style={type.muted}>Every pending payment has been settled or cancelled.</Text>
          </Panel>
        )}

        <Text style={type.muted}>Marking a payment as received is a write and happens on the web app, where the idempotency key and audit trail are visible.</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  error: { color: palette.danger, fontSize: 12 },
});
