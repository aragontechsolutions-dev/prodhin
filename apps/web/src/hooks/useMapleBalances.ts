import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

/** Saldo de maples plásticos retornables por cliente (customer_id -> maples_en_local). */
export function useMapleBalances() {
  return useQuery({
    queryKey: ['maple-balances'],
    queryFn: async (): Promise<Map<string, number>> => {
      const { data, error } = await supabase
        .from('customer_maple_balance')
        .select('customer_id, maples_en_local');
      if (error) throw error;
      const m = new Map<string, number>();
      for (const r of data ?? []) m.set(r.customer_id as string, (r.maples_en_local as number) ?? 0);
      return m;
    },
  });
}
