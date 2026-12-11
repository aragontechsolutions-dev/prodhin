import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { selectWithOptional } from '../lib/safeSelect';
import { computeSellThrough, avgVisitGap, type VisitData, type ProductInsight } from '../lib/sellthrough';

interface Raw {
  customer_id: string;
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

export interface CustomerShelfPlan {
  avgGapDays: number | null;
  byType: Record<string, ProductInsight>;   // solo envasados
}

/**
 * Rotación y existencia estimada por fecha de TODOS los clientes de la ruta de
 * hoy, con una sola consulta. Sirve para planificar la carga (sugerido por
 * rotación + paquetes para cambios pelo a pelo) y avisar qué retirar.
 */
export function useRouteShelfPlan(customerIds: string[]) {
  const ids = [...customerIds].sort();
  return useQuery({
    queryKey: ['route-shelf-plan', ids.join(',')],
    enabled: ids.length > 0,
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 60 * 24 * 3,
    networkMode: 'offlineFirst',
    queryFn: async (): Promise<Record<string, CustomerShelfPlan>> => {
      const since = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
      const { data } = await selectWithOptional(
        `customer_id, delivered_at, status,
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
          .in('customer_id', ids)
          .gte('delivered_at', since)
          .neq('status', 'cliente_ausente')
          .order('delivered_at', { ascending: true })
          .limit(5000),
      );

      const byCustomer = new Map<string, VisitData[]>();
      for (const d of (data ?? []) as unknown as Raw[]) {
        const delivered = d.status !== 'entregado' ? [] : (d.delivery_items ?? [])
          .filter((it) => it.egg_types?.is_packaged)
          .flatMap((it) => {
            const lots = (d.delivery_item_lots ?? []).filter((l) => l.egg_type_id === it.egg_type_id);
            if (lots.length > 0) return lots.map((l) => ({ egg_type_id: l.egg_type_id, qty: l.qty, expiry_date: l.expiry_date }));
            return [{
              egg_type_id: it.egg_type_id,
              qty: it.packages ?? it.cajas_plasticas * (it.egg_types?.packages_per_box ?? 0),
              expiry_date: it.expiry_date,
            }];
          });
        const v: VisitData = {
          at: d.delivered_at,
          delivered,
          returned: (d.delivery_returns ?? []).map((r) => ({ egg_type_id: r.egg_type_id, qty: r.qty, expiry_date: r.expiry_date })),
          exchanged: (d.delivery_exchanges ?? []).map((x) => ({ egg_type_id: x.egg_type_id, qty: x.qty, old_expiry_date: x.old_expiry_date, new_expiry_date: x.new_expiry_date })),
          shelf: (d.delivery_shelf_counts ?? []).map((s) => ({ egg_type_id: s.egg_type_id, remaining: s.remaining, expiry_date: s.expiry_date })),
        };
        const arr = byCustomer.get(d.customer_id) ?? [];
        arr.push(v);
        byCustomer.set(d.customer_id, arr);
      }

      const out: Record<string, CustomerShelfPlan> = {};
      for (const [cid, visits] of byCustomer) {
        const map = computeSellThrough(visits);
        const byType: Record<string, ProductInsight> = {};
        for (const [k, v] of map) byType[k] = v;
        out[cid] = { avgGapDays: avgVisitGap(visits), byType };
      }
      return out;
    },
  });
}
