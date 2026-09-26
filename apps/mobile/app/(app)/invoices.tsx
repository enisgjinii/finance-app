import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCents } from '@finance/engine';
import { finance, readOffline, type OfflineRead } from '../../src/sync/offline';
import { useApp } from '../../src/ui/AppProviders';
import { layout, OfflineBanner, Panel, palette, type } from '../../src/ui/primitives';
import type { InvoicePage } from '../../src/api/contract';

const STATUS_TONE: Record<string, string> = {
  draft: palette.muted,
  sent: palette.green,
  viewed: palette.green,
  partially_paid: '#9b7547',
  paid: '#2f7a60',
  overdue: palette.danger,
  cancelled: palette.muted,
};

/** Invoice list with status and remaining balance. Writes happen on the web app. */
export default function InvoicesScreen() {
  const insets = useSafeAreaInsets();
  const { cacheSyncedAt, pendingWrites, queueError, refreshQueue } = useApp();
  const [result, setResult] = useState<OfflineRead<InvoicePage> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (forceRefresh: boolean) => {
      setError(null);
      try {
        setResult(await readOffline('invoices', () => finance.invoices.list({ pageSize: 50 }), { forceRefresh }));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'Invoices could not be loaded.');
      } finally {
        await refreshQueue();
      }
    },
    [refreshQueue],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const totals = result?.data.totals;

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
        <Text style={type.label}>Business documents</Text>
        <Text style={type.h1}>Invoices</Text>

        <OfflineBanner syncedAt={cacheSyncedAt} pendingWrites={pendingWrites} queuedError={queueError} />
        {error ? <Text style={styles.error}>{error}</Text> : null}

        {totals ? (
          <Panel title="Totals">
            <View style={layout.rowBetween}>
              <Text style={type.body}>Billed</Text>
              <Text style={type.amount}>{formatCents(totals.billedCents, 'EUR')}</Text>
            </View>
            <View style={layout.rowBetween}>
              <Text style={type.body}>Outstanding</Text>
              <Text style={type.amount}>{formatCents(totals.outstandingCents, 'EUR')}</Text>
            </View>
          </Panel>
        ) : null}

        {result?.data.items.length ? (
          result.data.items.map((invoice) => (
            <Panel key={invoice.id} title={`${invoice.invoiceNumber} · ${invoice.clientName}`} subtitle={`Issued ${invoice.issueDate} · due ${invoice.dueDate}`}>
              <View style={layout.rowBetween}>
                <Text style={[type.muted, { color: STATUS_TONE[invoice.status] ?? palette.muted, fontWeight: '600' }]}>{invoice.status.replace('_', ' ')}</Text>
                <Text style={type.amount}>{formatCents(invoice.remainingCents, invoice.currency)}</Text>
              </View>
              <View style={layout.rowBetween}>
                <Text style={type.muted}>of {formatCents(invoice.totalCents, invoice.currency)}</Text>
                <Text style={type.muted}>{invoice.lineItems.length} line{invoice.lineItems.length === 1 ? '' : 's'}</Text>
              </View>
            </Panel>
          ))
        ) : (
          <Panel title="No invoices yet">
            <Text style={type.muted}>Invoices created on the web app appear here, including the moment they are paid.</Text>
          </Panel>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  error: { color: palette.danger, fontSize: 12 },
});
