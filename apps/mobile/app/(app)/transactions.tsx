import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCents } from '@finance/engine';
import { finance, readOffline, type OfflineRead } from '../../src/sync/offline';
import { useApp } from '../../src/ui/AppProviders';
import { layout, OfflineBanner, Panel, palette, type } from '../../src/ui/primitives';
import type { TransactionPage } from '../../src/api/contract';

const PAGE_SIZE = 25;

/**
 * Transaction list.
 *
 * Search and paging are server-side, because the ledger is not something the
 * device holds in full. The page currently shown is cached, so returning to this
 * screen offline shows the same rows it showed online.
 */
export default function TransactionsScreen() {
  const insets = useSafeAreaInsets();
  const { cacheSyncedAt, pendingWrites, queueError, refreshQueue } = useApp();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<OfflineRead<TransactionPage> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (nextPage: number, forceRefresh: boolean) => {
      setError(null);
      try {
        const read = await readOffline(
          'transactions',
          () => finance.transactions.list({ page: nextPage, pageSize: PAGE_SIZE, ...(search.trim() ? { search: search.trim() } : {}) }),
          { forceRefresh },
        );
        setResult(read);
        setPage(nextPage);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'Transactions could not be loaded.');
      } finally {
        await refreshQueue();
      }
    },
    [search, refreshQueue],
  );

  useEffect(() => {
    void load(1, false);
  }, [load]);

  const total = result?.data.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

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
                await load(page, true);
              } finally {
                setRefreshing(false);
              }
            }}
          />
        }
      >
        <Text style={type.label}>Ledger</Text>
        <Text style={type.h1}>Transactions</Text>

        <OfflineBanner syncedAt={cacheSyncedAt} pendingWrites={pendingWrites} queuedError={queueError} />

        <TextInput
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPage(1);
          }}
          onSubmitEditing={() => void load(1, true)}
          placeholder="Search description, client, category"
          placeholderTextColor={palette.muted}
          autoCapitalize="none"
          style={styles.search}
          accessibilityLabel="Search transactions"
          returnKeyType="search"
        />

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {result?.fromCache ? <Text style={type.muted}>Showing cached results.</Text> : null}

        <Panel title={`${total} transaction${total === 1 ? '' : 's'}`} subtitle={result ? `Page ${page} of ${lastPage}` : undefined}>
          {result?.data.items.length ? (
            result.data.items.map((transaction) => (
              <View key={transaction.id} style={styles.row}>
                <View style={styles.rowMain}>
                  <Text style={type.body} numberOfLines={1}>
                    {transaction.description}
                  </Text>
                  <Text style={type.muted} numberOfLines={1}>
                    {transaction.date} · {transaction.account} · {transaction.category}
                    {transaction.legacy ? ' · legacy (read-only)' : ''}
                  </Text>
                </View>
                <Text style={[type.amount, styles.amount, transaction.type === 'income' ? styles.income : transaction.type === 'expense' ? styles.expense : null]}>
                  {transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '−' : ''}
                  {formatCents(Math.round(transaction.amount * 100), transaction.currency)}
                </Text>
              </View>
            ))
          ) : (
            <Text style={type.muted}>Nothing matches.</Text>
          )}
        </Panel>

        {lastPage > 1 ? (
          <View style={styles.pager}>
            <Text style={styles.pageButton} onPress={() => page > 1 && void load(page - 1, true)} accessibilityRole="button">
              Previous
            </Text>
            <Text style={type.muted}>
              {page} / {lastPage}
            </Text>
            <Text style={styles.pageButton} onPress={() => page < lastPage && void load(page + 1, true)} accessibilityRole="button">
              Next
            </Text>
          </View>
        ) : null}

        <Text style={type.muted}>
          Rows marked legacy come from the original sheet and are read-only. Creating and editing happen on the web app, where the
          full write contract lives.
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  search: { borderColor: palette.border, borderWidth: 1, borderRadius: 8, padding: 11, fontSize: 13, backgroundColor: palette.surface, color: palette.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: palette.border },
  rowMain: { flex: 1, gap: 2 },
  amount: { fontVariant: ['tabular-nums'] },
  income: { color: '#2f7a60' },
  expense: { color: palette.ink },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pageButton: { color: palette.green, fontWeight: '600', fontSize: 12, paddingVertical: 8 },
  error: { color: palette.danger, fontSize: 12 },
});
