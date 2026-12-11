import { supabase } from './supabase';
import type { MyDeliveryRow, DeliveryItemRow } from '../hooks/useMyDeliveries';

export interface TruckLoadRow {
  id: string;
  egg_type_id: string;
  cajas_plasticas: number;
  created_at: string;
  expiry_date?: string | null;   // vencimiento de lo cargado (envasados, opcional)
}
export interface TruckCountRow {
  id: string;
  egg_type_id: string;
  cajas_plasticas: number;
  packages?: number | null;   // recuento en paquetes (envasado)
  counted_at: string;
}

export const REGISTER_LOADS_KEY = ['register-truck-loads'] as const;
export const REGISTER_COUNTS_KEY = ['register-truck-counts'] as const;

export interface StockLineInput { id: string; egg_type_id: string; cajas_plasticas: number }

export interface RegisterLoadsInput {
  driver_id: string;
  note?: string | null;
  created_at: string;
  items: StockLineInput[]; // cajas > 0
}
export interface RegisterCountsInput {
  driver_id: string;
  counted_at: string;
  items: StockLineInput[]; // cajas >= 0 (absoluto)
}

// Idempotentes (id de cliente) → seguras de reintentar offline.
export async function registerLoads(input: RegisterLoadsInput): Promise<void> {
  const rows = input.items
    .filter((it) => it.egg_type_id && it.cajas_plasticas > 0)
    .map((it) => ({
      id: it.id,
      driver_id: input.driver_id,
      egg_type_id: it.egg_type_id,
      cajas_plasticas: it.cajas_plasticas,
      note: input.note ?? null,
      created_at: input.created_at,
    }));
  if (rows.length === 0) return;
  const { error } = await supabase.from('truck_loads').upsert(rows, { onConflict: 'id' });
  if (error) throw error;
}

export async function registerCounts(input: RegisterCountsInput): Promise<void> {
  const rows = input.items
    .filter((it) => it.egg_type_id)
    .map((it) => ({
      id: it.id,
      driver_id: input.driver_id,
      egg_type_id: it.egg_type_id,
      cajas_plasticas: Math.max(0, it.cajas_plasticas),
      counted_at: input.counted_at,
    }));
  if (rows.length === 0) return;
  const { error } = await supabase.from('truck_counts').upsert(rows, { onConflict: 'id' });
  if (error) throw error;
}

// Info por tipo para convertir a la unidad base del stock:
//  envasado → paquetes (1 caja = ppb paquetes);  suelto → cajas plásticas.
export type TypeStockInfo = Map<string, { isPackaged: boolean; ppb: number }>;

// Unidad base de la cantidad de una CARGA (guardada en cajas) de un tipo.
function baseFromCp(typeId: string, cp: number, info?: TypeStockInfo): number {
  const t = info?.get(typeId);
  return t?.isPackaged ? cp * (t.ppb || 1) : cp;
}
// Unidad base de un RECUENTO: envasado usa packages si está, si no cajas×ppb.
function baseFromCount(c: TruckCountRow, info?: TypeStockInfo): number {
  const t = info?.get(c.egg_type_id);
  if (t?.isPackaged) return c.packages != null ? c.packages : c.cajas_plasticas * (t.ppb || 1);
  return c.cajas_plasticas;
}
// Unidad base de una LÍNEA de entrega (envasado: paquetes; suelto: cajas).
function baseFromItem(it: DeliveryItemRow, info?: TypeStockInfo): number {
  const t = info?.get(it.egg_type_id);
  if (t?.isPackaged) return it.packages != null ? it.packages : it.cajas_plasticas * (t.ppb || 1);
  return it.cajas_plasticas;
}

/**
 * Stock actual por tipo en su UNIDAD BASE (paquetes para envasado, cp para
 * suelto) = último recuento + cargas posteriores − entregas posteriores.
 * Mismo criterio que la vista SQL truck_stock_current. Sin `info` se comporta
 * como antes (todo en cp).
 */
export function computeStock(
  counts: TruckCountRow[],
  loads: TruckLoadRow[],
  deliveries: MyDeliveryRow[],
  info?: TypeStockInfo,
): Map<string, number> {
  const lastCount = new Map<string, { base: number; at: number }>();
  for (const c of counts) {
    const at = new Date(c.counted_at).getTime();
    const cur = lastCount.get(c.egg_type_id);
    if (!cur || at > cur.at) lastCount.set(c.egg_type_id, { base: baseFromCount(c, info), at });
  }

  const stock = new Map<string, number>();
  for (const [type, { base }] of lastCount) stock.set(type, base);

  for (const l of loads) {
    const lc = lastCount.get(l.egg_type_id);
    const at = new Date(l.created_at).getTime();
    if (!lc || at > lc.at) stock.set(l.egg_type_id, (stock.get(l.egg_type_id) ?? 0) + baseFromCp(l.egg_type_id, l.cajas_plasticas, info));
  }

  for (const d of deliveries) {
    if (d.status !== 'entregado') continue;
    const at = new Date(d.delivered_at).getTime();
    for (const it of d.items) {
      const lc = lastCount.get(it.egg_type_id);
      if (!lc || at > lc.at) stock.set(it.egg_type_id, (stock.get(it.egg_type_id) ?? 0) - baseFromItem(it, info));
    }
  }

  for (const [k, v] of stock) stock.set(k, Math.max(0, v));
  return stock;
}

export interface Movement {
  kind: 'base' | 'carga' | 'entrega';
  qty: number;        // con signo (+carga, -entrega, base = valor)
  at: string;         // ISO
  label: string;      // cliente / nota
  running: number;    // saldo acumulado tras este movimiento
}

/**
 * Extracto de un tipo desde su último recuento: base + cargas (+) y entregas
 * (−) posteriores, para que el chofer vea dónde se pudo descuadrar.
 */
export function extractoFor(
  typeId: string,
  counts: TruckCountRow[],
  loads: TruckLoadRow[],
  deliveries: MyDeliveryRow[],
  info?: TypeStockInfo,
): { movements: Movement[]; system: number } {
  // último recuento del tipo
  let baseVal = 0;
  let baseAt = 0;
  let baseIso = '';
  let hasBase = false;
  for (const c of counts) {
    if (c.egg_type_id !== typeId) continue;
    const at = new Date(c.counted_at).getTime();
    if (!hasBase || at > baseAt) { baseVal = baseFromCount(c, info); baseAt = at; baseIso = c.counted_at; hasBase = true; }
  }

  const movements: Movement[] = [];
  if (hasBase) movements.push({ kind: 'base', qty: baseVal, at: baseIso, label: 'Recuento base', running: 0 });

  const evts: { at: number; mv: Movement }[] = [];
  for (const l of loads) {
    if (l.egg_type_id !== typeId) continue;
    const at = new Date(l.created_at).getTime();
    if (hasBase && at <= baseAt) continue;
    evts.push({ at, mv: { kind: 'carga', qty: baseFromCp(typeId, l.cajas_plasticas, info), at: l.created_at, label: 'Carga', running: 0 } });
  }
  for (const d of deliveries) {
    if (d.status !== 'entregado') continue;
    const at = new Date(d.delivered_at).getTime();
    if (hasBase && at <= baseAt) continue;
    for (const it of d.items) {
      if (it.egg_type_id !== typeId) continue;
      evts.push({ at, mv: { kind: 'entrega', qty: -baseFromItem(it, info), at: d.delivered_at, label: d.customer_name, running: 0 } });
    }
  }
  evts.sort((a, b) => a.at - b.at);

  let running = hasBase ? baseVal : 0;
  if (hasBase) movements[0].running = running;
  for (const e of evts) {
    running += e.mv.qty;
    movements.push({ ...e.mv, running });
  }
  return { movements, system: Math.max(0, running) };
}

// ── Stock del camión POR FECHA DE VENCIMIENTO (envasados) ────────────────
export interface TruckLot { expiry_date: string | null; qty: number }

function takeFrom(lots: TruckLot[], qty: number, expiry: string | null | undefined) {
  let left = qty;
  if (expiry) {
    const same = lots.find((l) => l.expiry_date === expiry);
    if (same) { const t = Math.min(same.qty, left); same.qty -= t; left -= t; }
  }
  // Sin fecha o sin lote con esa fecha: sale lo más viejo (primero lo sin
  // fecha del recuento, después lo que vence antes).
  lots.sort((a, b) => (a.expiry_date ?? '0000').localeCompare(b.expiry_date ?? '0000'));
  for (const l of lots) {
    if (left <= 0) break;
    const t = Math.min(l.qty, left);
    l.qty -= t; left -= t;
  }
}

function addTo(lots: TruckLot[], qty: number, expiry: string | null | undefined) {
  if (qty <= 0) return;
  const e = expiry ?? null;
  const same = lots.find((l) => l.expiry_date === e);
  if (same) same.qty += qty; else lots.push({ expiry_date: e, qty });
}

/**
 * Lotes por fecha de un envasado en el camión: parte del último recuento
 * (sin fecha), suma las cargas (con la fecha que puso el admin), resta las
 * entregas (por su fecha) y aplica los cambios pelo a pelo (sale la fecha
 * nueva, entra la vieja). Es una estimación: depende de que se carguen las fechas.
 */
export function computeTruckLots(
  typeId: string,
  counts: TruckCountRow[],
  loads: TruckLoadRow[],
  deliveries: MyDeliveryRow[],
  info?: TypeStockInfo,
): TruckLot[] {
  let baseAt = -Infinity;
  let base = 0;
  for (const c of counts) {
    if (c.egg_type_id !== typeId) continue;
    const at = new Date(c.counted_at).getTime();
    if (at > baseAt) { baseAt = at; base = baseFromCount(c, info); }
  }
  type Ev = { at: number; apply: (lots: TruckLot[]) => void };
  const evs: Ev[] = [];
  for (const l of loads) {
    if (l.egg_type_id !== typeId) continue;
    const at = new Date(l.created_at).getTime();
    if (at <= baseAt) continue;
    const qty = baseFromCp(typeId, l.cajas_plasticas, info);
    evs.push({ at, apply: (lots) => addTo(lots, qty, l.expiry_date ?? null) });
  }
  for (const d of deliveries) {
    const at = new Date(d.delivered_at).getTime();
    if (at <= baseAt) continue;
    if (d.status === 'entregado') {
      for (const it of d.items) {
        if (it.egg_type_id !== typeId) continue;
        const itLots = it.lots ?? [];
        if (itLots.length > 0) {
          evs.push({ at, apply: (lots) => itLots.forEach((x) => takeFrom(lots, x.qty, x.expiry_date)) });
        } else {
          const qty = baseFromItem(it, info);
          evs.push({ at, apply: (lots) => takeFrom(lots, qty, it.expiry_date) });
        }
      }
    }
    for (const x of d.exchanges ?? []) {
      if (x.egg_type_id !== typeId) continue;
      evs.push({ at, apply: (lots) => { takeFrom(lots, x.qty, x.new_expiry_date); addTo(lots, x.qty, x.old_expiry_date); } });
    }
  }
  evs.sort((a, b) => a.at - b.at);
  const lots: TruckLot[] = base > 0 ? [{ expiry_date: null, qty: base }] : [];
  for (const e of evs) e.apply(lots);
  return lots
    .filter((l) => l.qty > 0)
    .sort((a, b) => (a.expiry_date ?? '9999').localeCompare(b.expiry_date ?? '9999'));
}
