import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

/**
 * Saldo de maples plásticos retornables por cliente (customer_id -> maples_en_local).
 * Igual que useBoxBalances pero para la categoría que se vende en maples plásticos.
 */
export function useMapleBalances() {
  return useQuery({
    queryKey: ['maple-balances-all'],
    staleTime: 1000 * 60 * 2,
    gcTime: 1000 * 60 * 60 * 24 * 3,
    networkMode: 'offlineFirst',
    refetchOnReconnect: 'always',
    queryFn: async (): Promise<Record<string, number>> => {
      const { data, error } = await supabase
        .from('customer_maple_balance')
        .select('customer_id, maples_en_local');
      if (error) throw error;
      const map: Record<string, number> = {};
      for (const r of data ?? []) map[r.customer_id as string] = (r.maples_en_local as number) ?? 0;
      return map;
    },
  });
}
