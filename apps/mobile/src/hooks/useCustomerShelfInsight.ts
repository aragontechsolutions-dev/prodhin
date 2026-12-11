import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { selectWithOptional } from '../lib/safeSelect';
import { computeSellThrough, avgVisitGap, type VisitData, type ProductInsight } from '../lib/sellthrough';

interface RawVisit {
  delivered_at: string;
  status: string;
  delivery_items: {
    egg_type_id: string;
    cajas_plasticas: number;
    packages: number | null;
    expiry_date: string | null;
    egg_types: { is_packaged: boolean; packages_per_box: number | null } | null;
  }[];
  delivery_returns?: { egg_type_id: string; qty: number; expiry_date: string | null }[];
  delivery_item_lots?: { egg_type_id: string; qty: number; expiry_date: string | null }[];
  delivery_exchanges?: { egg_type_id: string; qty: number; old_expiry_date: string | null; new_expiry_date: string | null }[];
  delivery_shelf_counts?: { egg_type_id: string; remaining: number; expiry_date: string | null }[];
}

export interface CustomerShelfInsight {
  byType: Record<string, ProductInsight>;
  avgGapDays: number | null;    // días promedio entre visitas
}

/**
 * Historial reciente de un cliente para calcular cuánto vende de cada
 * producto entre visitas (rotación), sugerido y riesgo de vencimiento.
 */
export function useCustomerShelfInsight(customerId?: string) {
  return useQuery({
    queryKey: ['customer-shelf-insight', customerId],
    enabled: !!customerId,
    staleTime: 1000 * 60 * 2,
    gcTime: 1000 * 60 * 60 * 24 * 3,
    networkMode: 'offlineFirst',
    queryFn: async (): Promise<CustomerShelfInsight> => {
      const { data } = await selectWithOptional(
        `delivered_at, status,
        delivery_items(egg_type_id, cajas_plasticas, packages, expiry_date, egg_types(is_packaged, packages_per_box))`,
        {
          delivery_returns: 'delivery_returns(egg_type_id, qty, expiry_date)',
          delivery_item_lots: 'delivery_item_lots(egg_type_id, qty, expiry_date)',
          delivery_exchanges: 'delivery_exchanges(egg_type_id, qty, old_expiry_date, new_expiry_date)',
          delivery_shelf_counts: 'delivery_shelf_counts(egg_type_id, remaining, expiry_date)',
        },
        (sel) => supabase
          .from('deliveries')
          .select(sel)
          .eq('customer_id', customerId!)
          .neq('status', 'cliente_ausente')
          .order('delivered_at', { ascending: false })
          .limit(40),
      );

      const visits: VisitData[] = ((data ?? []) as unknown as RawVisit[]).map((v) => ({
        at: v.delivered_at,
        delivered: v.status !== 'entregado' ? [] : (v.delivery_items ?? []).flatMap((it) => {
          // Si se entregó con varias fechas, se usa el desglose por fecha
          const lots = (v.delivery_item_lots ?? []).filter((l) => l.egg_type_id === it.egg_type_id);
          if (lots.length > 0) return lots.map((l) => ({ egg_type_id: l.egg_type_id, qty: l.qty, expiry_date: l.expiry_date }));
          const isPkg = it.egg_types?.is_packaged ?? false;
          const qty = isPkg
            ? (it.packages != null ? it.packages : it.cajas_plasticas * (it.egg_types?.packages_per_box ?? 0))
            : it.cajas_plasticas;
          return [{ egg_type_id: it.egg_type_id, qty, expiry_date: it.expiry_date }];
        }),
        returned: (v.delivery_returns ?? []).map((r) => ({ egg_type_id: r.egg_type_id, qty: r.qty, expiry_date: r.expiry_date })),
        exchanged: (v.delivery_exchanges ?? []).map((x) => ({ egg_type_id: x.egg_type_id, qty: x.qty, old_expiry_date: x.old_expiry_date, new_expiry_date: x.new_expiry_date })),
        shelf: (v.delivery_shelf_counts ?? []).map((s) => ({ egg_type_id: s.egg_type_id, remaining: s.remaining, expiry_date: s.expiry_date })),
      }));

      const map = computeSellThrough(visits);
      const byType: Record<string, ProductInsight> = {};
      for (const [k, v] of map) byType[k] = v;
      return { byType, avgGapDays: avgVisitGap(visits) };
    },
  });
}
