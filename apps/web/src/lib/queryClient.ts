import { QueryClient } from '@tanstack/react-query';

export const CACHE = {
  dashboard: 30_000,
  lists: 60_000,
  transactions: 30_000,
} as const;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: CACHE.lists,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
