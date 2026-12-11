import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { selectWithOptional } from '../lib/safeSelect';
import { avgVisitGap, computeSellThrough, type ProductInsight, type VisitData } from '../lib/sellthrough';

export interface CustomerRotation {
  customer_id: string;
  visits: number;
  lastVisitAt: string;
  avgGapDays: number | null;
  products: ProductInsight[];       // sólo envasados (unidad: paquetes)
}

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

/**
 * Rotación de producto en el local de cada cliente: a partir de lo entregado,
 * lo devuelto y lo que le quedaba en cada visita (existencia contada por el
 * chofer). Analiza las visitas de los últimos `days` días.
 */
/** Tablas que no se pudieron leer en la última consulta (migración pendiente). */
export const rotationMissingTables: string[] = [];

export function useCustomerRotation(days: number) {
  return useQuery({
    queryKey: ['customer-rotation', days],
    queryFn: async (): Promise<CustomerRotation[]> => {
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const { data, skipped } = await selectWithOptional(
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
          .gte('delivered_at', since)
          .neq('status', 'cliente_ausente')
          .order('delivered_at', { ascending: true })
          .limit(10000),
      );
      rotationMissingTables.splice(0, rotationMissingTables.length, ...skipped);

      const byCustomer = new Map<string, VisitData[]>();
      for (const d of (data ?? []) as unknown as Raw[]) {
        const delivered = d.status === 'entregado'
          ? (d.delivery_items ?? [])
            .filter((it) => it.egg_types?.is_packaged)
            .flatMap((it) => {
              // Si se entregó con varias fechas, se usa el desglose por fecha
              const lots = (d.delivery_item_lots ?? []).filter((l) => l.egg_type_id === it.egg_type_id);
              if (lots.length > 0) return lots.map((l) => ({ egg_type_id: l.egg_type_id, qty: l.qty, expiry_date: l.expiry_date }));
              return [{
                egg_type_id: it.egg_type_id,
                qty: it.packages ?? it.cajas_plasticas * (it.egg_types?.packages_per_box ?? 0),
                expiry_date: it.expiry_date,
              }];
            })
          : [];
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

      const out: CustomerRotation[] = [];
      for (const [customer_id, visits] of byCustomer) {
        const insight = computeSellThrough(visits);
        if (insight.size === 0) continue;
        out.push({
          customer_id,
          visits: visits.length,
          lastVisitAt: visits[visits.length - 1].at,
          avgGapDays: avgVisitGap(visits),
          products: [...insight.values()],
        });
      }
      return out;
    },
  });
}
