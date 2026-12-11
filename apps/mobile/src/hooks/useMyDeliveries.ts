import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { selectWithOptional } from '../lib/safeSelect';
import type { DeliveryStatus } from '../types';

export type PaymentMethod = 'efectivo' | 'credito';

export interface DeliveryItemRow {
  id: string;
  cajas_plasticas: number;
  egg_type_id: string;
  egg_type_name: string | null;
  egg_type_color: 'rojo' | 'blanco' | null;
  is_packaged: boolean;
  packages_per_box: number | null;
  unit_price: number | null;
  line_total: number | null;
  packages: number | null;   // paquetes entregados (envasado); null = caja completa / suelto
  expiry_date: string | null; // vencimiento de lo entregado (la más próxima)
  lots: { qty: number; expiry_date: string | null }[]; // desglose si hubo varias fechas
}

export interface ReturnRow { egg_type_name: string | null; qty: number; expiry_date: string | null; reason: string }
export interface ShelfRow { egg_type_name: string | null; remaining: number; expiry_date: string | null }
export interface ExchangeRow { egg_type_id?: string; egg_type_name: string | null; qty: number; old_expiry_date: string | null; new_expiry_date: string | null }

export interface MyDeliveryRow {
  id: string;
  customer_id: string;
  customer_name: string;
  customer_tax_id: string | null;
  status: DeliveryStatus;
  payment_method: PaymentMethod | null;
  total_amount: number;
  mode: 'cp' | 'cartones';
  cajas_recogidas: number;
  cajas_devueltas: number;
  maples_recogidas: number;
  notes: string | null;
  delivered_at: string;
  items: DeliveryItemRow[];
  returns: ReturnRow[];
  shelf: ShelfRow[];
  exchanges: ExchangeRow[];
  total_cajas_plasticas: number;
}

interface RawDelivery {
  id: string;
  customer_id: string;
  status: DeliveryStatus;
  payment_method: PaymentMethod | null;
  total_amount: number | null;
  mode: 'cp' | 'cartones' | null;
  cajas_recogidas: number | null;
  cajas_devueltas: number | null;
  maples_recogidas: number | null;
  notes: string | null;
  delivered_at: string;
  delivery_returns?: { qty: number; expiry_date: string | null; reason: string; egg_types: { name: string } | null }[];
  delivery_shelf_counts?: { remaining: number; expiry_date: string | null; egg_types: { name: string } | null }[];
  delivery_item_lots?: { egg_type_id: string; qty: number; expiry_date: string | null }[];
  delivery_exchanges?: { egg_type_id?: string; qty: number; old_expiry_date: string | null; new_expiry_date: string | null; egg_types: { name: string } | null }[];
  customers: {
    customer_type: 'persona_fisica' | 'empresa';
    first_name: string | null;
    last_name: string | null;
    business_name: string | null;
    tax_id: string | null;
  } | null;
  delivery_items: {
    id: string;
    cajas_plasticas: number;
    egg_type_id: string;
    unit_price: number | null;
    line_total: number | null;
    packages: number | null;
    expiry_date: string | null;
    egg_types: { name: string; color: 'rojo' | 'blanco' | null; is_packaged: boolean; packages_per_box: number | null } | null;
  }[];
}

const SELECT_BASE = `
  id, customer_id, status, payment_method, total_amount, mode, cajas_recogidas, cajas_devueltas, maples_recogidas, notes, delivered_at,
  customers!customer_id(customer_type, first_name, last_name, business_name, tax_id),
  delivery_items(id, cajas_plasticas, egg_type_id, unit_price, line_total, packages, expiry_date, egg_types(name, color, is_packaged, packages_per_box))
`;
// Partes que dependen de migraciones nuevas: si faltan, se omiten (la lista
// de entregas y el stock del camión siguen funcionando).
const SELECT_OPTIONAL: Record<string, string> = {
  delivery_item_lots: 'delivery_item_lots(egg_type_id, qty, expiry_date)',
  delivery_returns: 'delivery_returns(qty, expiry_date, reason, egg_types(name))',
  delivery_shelf_counts: 'delivery_shelf_counts(remaining, expiry_date, egg_types(name))',
  delivery_exchanges: 'delivery_exchanges(egg_type_id, qty, old_expiry_date, new_expiry_date, egg_types(name))',
};

function customerName(c: RawDelivery['customers']): string {
  if (!c) return 'Cliente eliminado';
  if (c.customer_type === 'empresa') return c.business_name ?? 'Sin nombre';
  return `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || 'Sin nombre';
}

function mapRow(d: RawDelivery): MyDeliveryRow {
  const items: DeliveryItemRow[] = (d.delivery_items ?? []).map((it) => ({
    id: it.id,
    cajas_plasticas: it.cajas_plasticas,
    egg_type_id: it.egg_type_id,
    egg_type_name: it.egg_types?.name ?? null,
    egg_type_color: it.egg_types?.color ?? null,
    is_packaged: it.egg_types?.is_packaged ?? false,
    packages_per_box: it.egg_types?.packages_per_box ?? null,
    unit_price: it.unit_price ?? null,
    line_total: it.line_total ?? null,
    packages: it.packages ?? null,
    expiry_date: it.expiry_date ?? null,
    lots: (d.delivery_item_lots ?? []).filter((l) => l.egg_type_id === it.egg_type_id).map((l) => ({ qty: l.qty, expiry_date: l.expiry_date })),
  }));
  return {
    id: d.id,
    customer_id: d.customer_id,
    customer_name: customerName(d.customers),
    customer_tax_id: d.customers?.tax_id ?? null,
    status: d.status,
    payment_method: d.payment_method ?? null,
    total_amount: d.total_amount ?? 0,
    mode: d.mode ?? 'cp',
    cajas_recogidas: d.cajas_recogidas ?? 0,
    cajas_devueltas: d.cajas_devueltas ?? 0,
    maples_recogidas: d.maples_recogidas ?? 0,
    notes: d.notes,
    delivered_at: d.delivered_at,
    items,
    returns: (d.delivery_returns ?? []).map((r) => ({ egg_type_name: r.egg_types?.name ?? null, qty: r.qty, expiry_date: r.expiry_date, reason: r.reason })),
    shelf: (d.delivery_shelf_counts ?? []).map((s) => ({ egg_type_name: s.egg_types?.name ?? null, remaining: s.remaining, expiry_date: s.expiry_date ?? null })),
    exchanges: (d.delivery_exchanges ?? []).map((x) => ({
      egg_type_id: x.egg_type_id, egg_type_name: x.egg_types?.name ?? null, qty: x.qty, old_expiry_date: x.old_expiry_date, new_expiry_date: x.new_expiry_date,
    })),
    total_cajas_plasticas: items.reduce((s, it) => s + it.cajas_plasticas, 0),
  };
}

export const HISTORY_DAYS = 90;

/** Entregas propias del chofer de los últimos HISTORY_DAYS días (para stock). */
export function useMyDeliveries(driverId: string | undefined) {
  return useQuery({
    queryKey: ['my-deliveries', driverId],
    enabled: !!driverId,
    staleTime: 1000 * 60 * 2,
    gcTime: 1000 * 60 * 60 * 24 * 3, // 3 días en caché para consultas offline
    networkMode: 'offlineFirst',
    refetchOnReconnect: 'always',
    queryFn: async (): Promise<MyDeliveryRow[]> => {
      const since = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const { data } = await selectWithOptional(SELECT_BASE, SELECT_OPTIONAL, (sel) => supabase
        .from('deliveries')
        .select(sel)
        .eq('driver_id', driverId!)
        .gte('delivered_at', since)
        .order('delivered_at', { ascending: false }));
      return ((data ?? []) as unknown as RawDelivery[]).map(mapRow);
    },
  });
}

/**
 * Entregas propias del chofer en un rango (para "Mis entregas"). Sin tope de
 * 90 días: trae todo el historial del rango pedido (hasta 3000 registros).
 * `since`/`until` son timestamps (ms) o null para no acotar ese extremo.
 */
export function useMyDeliveriesRange(driverId: string | undefined, since: number | null, until: number | null) {
  return useQuery({
    queryKey: ['my-deliveries-range', driverId, since, until],
    enabled: !!driverId,
    staleTime: 1000 * 60,
    gcTime: 1000 * 60 * 60 * 24 * 3,
    networkMode: 'offlineFirst',
    refetchOnReconnect: 'always',
    queryFn: async (): Promise<MyDeliveryRow[]> => {
      const { data } = await selectWithOptional(SELECT_BASE, SELECT_OPTIONAL, (sel) => {
        let q = supabase
          .from('deliveries')
          .select(sel)
          .eq('driver_id', driverId!)
          .order('delivered_at', { ascending: false })
          .limit(3000);
        if (since != null) q = q.gte('delivered_at', new Date(since).toISOString());
        if (until != null) q = q.lte('delivered_at', new Date(until).toISOString());
        return q;
      });
      return ((data ?? []) as unknown as RawDelivery[]).map(mapRow);
    },
  });
}
