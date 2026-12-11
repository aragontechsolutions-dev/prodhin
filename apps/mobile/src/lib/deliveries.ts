import { supabase } from './supabase';
import type { DeliveryStatus } from '../types';

export type PaymentMethod = 'efectivo' | 'credito';

export interface DeliveryLineInput {
  egg_type_id: string;
  cajas_plasticas: number;
  packages?: number | null;    // paquetes entregados (envasado); null = caja completa / suelto
  unit_price?: number | null;  // por cajón (suelto) o por envase (envasado)
  line_total?: number | null;
  expiry_date?: string | null; // vencimiento de lo entregado (envasado), YYYY-MM-DD
}

export interface ShelfCountInput {
  egg_type_id: string;
  remaining: number;           // lo que le quedaba al cliente al llegar (paquetes si envasado)
  expiry_date?: string | null; // lote: vencimiento de esos paquetes (YYYY-MM-DD). Varias filas por producto.
}

/** Desglose por fecha de lo entregado de un producto (cuando hay más de una fecha). */
export interface DeliveryItemLotInput {
  egg_type_id: string;
  qty: number;                 // paquetes con esa fecha
  expiry_date?: string | null; // YYYY-MM-DD
}

/** Cambio "pelo a pelo": N paquetes por vencer ↔ N del mismo tipo con fecha más lejana. */
export interface DeliveryExchangeInput {
  egg_type_id: string;
  qty: number;                     // paquetes cambiados
  old_expiry_date?: string | null; // vencimiento de lo que se retira
  new_expiry_date?: string | null; // vencimiento de lo que se deja
}

export type DeliveryMode = 'cp' | 'cartones';
export type ReturnReason = 'vencimiento' | 'merma';

export interface DeliveryReturnInput {
  egg_type_id: string;
  qty: number;                 // paquetes devueltos
  expiry_date?: string | null; // YYYY-MM-DD
  reason: ReturnReason;
}

export interface CreateDeliveryInput {
  // id generado en el cliente => reintentos offline idempotentes
  id: string;
  customer_id: string;
  driver_id: string;
  status: DeliveryStatus;
  mode: DeliveryMode;          // 'cp' deja cajas plásticas, 'cartones' no
  cajas_recogidas: number;     // cajas plásticas vacías recogidas (de visitas anteriores)
  cajas_devueltas?: number;    // cajas que se vacían y devuelven en el acto (de esta entrega)
  maples_recogidas?: number;   // maples plásticos recogidos en la visita
  payment_method?: PaymentMethod | null;
  total_amount?: number;
  notes?: string | null;
  delivered_at: string; // ISO
  items: DeliveryLineInput[];
  returns?: DeliveryReturnInput[]; // devoluciones de envasado (vencidos/merma)
  shelf?: ShelfCountInput[];       // existencia en el local al llegar (por lote)
  exchanges?: DeliveryExchangeInput[]; // cambios pelo a pelo
  itemLots?: DeliveryItemLotInput[];   // desglose por fecha de lo entregado
}

export const CREATE_DELIVERY_KEY = ['create-delivery'] as const;

/**
 * Deja pasar solo fechas YYYY-MM-DD reales; cualquier otra cosa → null.
 * Protege a las entregas en cola: una fecha imposible (ej. 2026-02-31) haría
 * que la base rechace la entrega y quede trabada reintentando para siempre.
 */
function safeDate(v: string | null | undefined): string | null {
  if (!v) return null;
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? v : null;
}

/**
 * Inserta la cabecera + líneas de una entrega.
 *
 * Es idempotente: la cabecera usa un id fijo generado en el cliente, así que
 * un reintento (típico tras recuperar señal) hace upsert sobre la misma fila
 * en vez de duplicar. Las líneas se re-crean tras limpiar las previas de esa
 * entrega, de modo que reintentar deja el mismo estado final.
 */
export async function createDelivery(input: CreateDeliveryInput): Promise<void> {
  const { items, returns, shelf, exchanges, itemLots, ...header } = input;

  const { error: dErr } = await supabase
    .from('deliveries')
    .upsert(
      {
        id: header.id,
        customer_id: header.customer_id,
        driver_id: header.driver_id,
        status: header.status,
        mode: header.mode,
        cajas_recogidas: header.cajas_recogidas,
        cajas_devueltas: header.cajas_devueltas ?? 0,
        maples_recogidas: header.maples_recogidas ?? 0,
        payment_method: header.payment_method ?? null,
        total_amount: header.total_amount ?? 0,
        notes: header.notes ?? null,
        delivered_at: header.delivered_at,
      },
      { onConflict: 'id' },
    );
  if (dErr) throw dErr;

  // Reemplaza las líneas para que el reintento sea idempotente
  const { error: delErr } = await supabase
    .from('delivery_items')
    .delete()
    .eq('delivery_id', header.id);
  if (delErr) throw delErr;

  const rows = items
    .filter((it) => it.egg_type_id)
    .map((it) => ({
      delivery_id: header.id,
      egg_type_id: it.egg_type_id,
      cajas_plasticas: it.cajas_plasticas,
      packages: it.packages ?? null,
      unit_price: it.unit_price ?? null,
      line_total: it.line_total ?? null,
      expiry_date: safeDate(it.expiry_date),
    }));

  if (rows.length > 0) {
    const { error: iErr } = await supabase.from('delivery_items').insert(rows);
    if (iErr) throw iErr;
  }

  // Devoluciones de envasado (idempotente: borrar y re-insertar)
  const { error: drDel } = await supabase.from('delivery_returns').delete().eq('delivery_id', header.id);
  if (drDel) throw drDel;
  const retRows = (returns ?? [])
    .filter((r) => r.egg_type_id && r.qty > 0)
    .map((r) => ({
      delivery_id: header.id,
      egg_type_id: r.egg_type_id,
      qty: r.qty,
      expiry_date: safeDate(r.expiry_date),
      reason: r.reason,
    }));
  if (retRows.length > 0) {
    const { error: rErr } = await supabase.from('delivery_returns').insert(retRows);
    if (rErr) throw rErr;
  }

  // Existencia en el local (idempotente: borrar y re-insertar)
  const { error: scDel } = await supabase.from('delivery_shelf_counts').delete().eq('delivery_id', header.id);
  if (scDel) throw scDel;
  const shelfRows = (shelf ?? [])
    .filter((s) => s.egg_type_id && s.remaining >= 0)
    .map((s) => ({ delivery_id: header.id, egg_type_id: s.egg_type_id, remaining: s.remaining, expiry_date: safeDate(s.expiry_date) }));
  if (shelfRows.length > 0) {
    const { error: sErr } = await supabase.from('delivery_shelf_counts').insert(shelfRows);
    if (sErr) throw sErr;
  }

  // Desglose por fecha de lo entregado (idempotente). Solo si hay: así las
  // entregas con una sola fecha no dependen de la tabla nueva.
  const lotRows = (itemLots ?? [])
    .filter((l) => l.egg_type_id && l.qty > 0)
    .map((l) => ({ delivery_id: header.id, egg_type_id: l.egg_type_id, qty: l.qty, expiry_date: safeDate(l.expiry_date) }));
  if (lotRows.length > 0) {
    const { error: ilDel } = await supabase.from('delivery_item_lots').delete().eq('delivery_id', header.id);
    if (ilDel) throw ilDel;
    const { error: ilErr } = await supabase.from('delivery_item_lots').insert(lotRows);
    if (ilErr) throw ilErr;
  }

  // Cambios pelo a pelo (idempotente: borrar y re-insertar). Solo si hay:
  // así las entregas sin cambios no dependen de la tabla nueva.
  const exRows = (exchanges ?? [])
    .filter((x) => x.egg_type_id && x.qty > 0)
    .map((x) => ({
      delivery_id: header.id,
      egg_type_id: x.egg_type_id,
      qty: x.qty,
      old_expiry_date: safeDate(x.old_expiry_date),
      new_expiry_date: safeDate(x.new_expiry_date),
    }));
  if (exRows.length > 0) {
    const { error: exDel } = await supabase.from('delivery_exchanges').delete().eq('delivery_id', header.id);
    if (exDel) throw exDel;
    const { error: exErr } = await supabase.from('delivery_exchanges').insert(exRows);
    if (exErr) throw exErr;
  }
}
