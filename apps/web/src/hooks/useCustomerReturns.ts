import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

/** Devolución de envasado que hizo un cliente (vencido / merma), registrada en una visita. */
export interface CustomerReturnRow {
  id: string;
  delivery_id: string;
  egg_type_id: string;
  egg_type_name: string;
  qty: number;                          // paquetes
  expiry_date: string | null;           // YYYY-MM-DD
  reason: 'vencimiento' | 'merma';
  delivered_at: string;
  customer_id: string;
  driver_id: string;
  driver_name: string;
}

interface Raw {
  id: string;
  delivery_id: string;
  egg_type_id: string;
  qty: number;
  expiry_date: string | null;
  reason: 'vencimiento' | 'merma';
  egg_types: { name: string } | null;
  deliveries: {
    delivered_at: string;
    customer_id: string;
    driver_id: string;
    profiles: { full_name: string } | null;
  } | null;
}

export function useCustomerReturns(from: string, to: string) {
  return useQuery({
    queryKey: ['customer-returns', from, to],
    queryFn: async (): Promise<CustomerReturnRow[]> => {
      const fromTs = new Date(`${from}T00:00:00`).toISOString();
      const toTs = new Date(`${to}T23:59:59.999`).toISOString();
      const { data, error } = await supabase
        .from('delivery_returns')
        .select(`
          id, delivery_id, egg_type_id, qty, expiry_date, reason,
          egg_types(name),
          deliveries!inner(delivered_at, customer_id, driver_id, profiles!driver_id(full_name))
        `)
        .gte('deliveries.delivered_at', fromTs)
        .lte('deliveries.delivered_at', toTs)
        .limit(5000);
      if (error) throw error;
      return ((data ?? []) as unknown as Raw[])
        .filter((r) => r.deliveries)
        .map((r) => ({
          id: r.id,
          delivery_id: r.delivery_id,
          egg_type_id: r.egg_type_id,
          egg_type_name: r.egg_types?.name ?? '¿?',
          qty: r.qty,
          expiry_date: r.expiry_date,
          reason: r.reason,
          delivered_at: r.deliveries!.delivered_at,
          customer_id: r.deliveries!.customer_id,
          driver_id: r.deliveries!.driver_id,
          driver_name: r.deliveries!.profiles?.full_name ?? 'Chofer',
        }))
        .sort((a, b) => b.delivered_at.localeCompare(a.delivered_at));
    },
  });
}
