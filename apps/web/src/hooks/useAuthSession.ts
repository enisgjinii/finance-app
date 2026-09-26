import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchSession } from '../services/auth';
import { IS_MOCK } from '../services/financeApi';

/** Owner session state. Mock mode never talks to the gateway. */
export const useAuthSession = () =>
  useQuery({
    queryKey: ['auth-session'],
    queryFn: fetchSession,
    enabled: !IS_MOCK,
    staleTime: 60_000,
    retry: false,
  });

export const useInvalidateSession = () => {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['auth-session'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['transactions'] });
  };
};
