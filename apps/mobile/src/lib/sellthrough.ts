// ============================================================
// Rotación en el local del cliente (sell-through)
//
// En cada visita el chofer cuenta cuánto le QUEDA al cliente de cada producto
// (antes de entregar). Con eso, entre una visita A y la siguiente B con
// conteo:
//   vendido = (quedaba_A + entregado_A)
//           + Σ (entregado − devuelto) de visitas intermedias sin conteo
//           − devuelto_B − quedaba_B
// Ej: entregamos 480 (no tenía nada) → en la próxima quedan 250 → vendió 230.
//
// Todas las cantidades van en UNIDAD BASE: paquetes para envasados.
// ============================================================

export interface VisitData {
  at: string;                                                    // ISO
  delivered: { egg_type_id: string; qty: number; expiry_date: string | null }[];
  returned: { egg_type_id: string; qty: number }[];
  shelf: { egg_type_id: string; remaining: number }[];
}

export interface SellInterval { from: string; to: string; sold: number; days: number }

export interface ProductInsight {
  egg_type_id: string;
  lastCountAt: string | null;       // última visita con conteo
  lastRemaining: number | null;     // lo que quedaba en ese conteo
  lastDeliveredAt: string | null;
  lastDelivered: number;            // paquetes entregados en la última entrega
  lastExpiry: string | null;        // vencimiento de la última entrega
  totalDelivered: number;           // en el historial analizado
  totalReturned: number;
  soldTotal: number;                // vendido en los intervalos medidos
  daysMeasured: number;
  ratePerDay: number | null;        // paquetes vendidos por día
  stockAfterLastVisit: number | null; // lo que quedó después de la última visita conocida
  estimatedStockNow: number | null; // estimación de hoy
  daysToSellStock: number | null;   // con la rotación actual, cuántos días dura el stock
  expiryRisk: boolean;              // el stock no se vende antes del vencimiento
  intervals: SellInterval[];
}

const DAY = 24 * 60 * 60 * 1000;

function daysBetween(a: string, b: string): number {
  return Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / DAY);
}

/** Días promedio entre visitas a un cliente (últimos 5 intervalos). */
export function avgVisitGap(visits: { at: string }[]): number | null {
  const sorted = [...visits].sort((x, y) => x.at.localeCompare(y.at));
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const g = daysBetween(sorted[i - 1].at, sorted[i].at);
    if (g >= 0.5) gaps.push(g);
  }
  const last = gaps.slice(-5);
  if (last.length === 0) return null;
  return last.reduce((s, g) => s + g, 0) / last.length;
}

/**
 * Calcula la rotación por producto a partir de las visitas de UN cliente.
 * `now` permite estimar el stock de hoy.
 */
export function computeSellThrough(visitsIn: VisitData[], now: number = Date.now()): Map<string, ProductInsight> {
  const visits = [...visitsIn].sort((a, b) => a.at.localeCompare(b.at));

  const types = new Set<string>();
  for (const v of visits) {
    v.delivered.forEach((d) => types.add(d.egg_type_id));
    v.returned.forEach((r) => types.add(r.egg_type_id));
    v.shelf.forEach((s) => types.add(s.egg_type_id));
  }

  const out = new Map<string, ProductInsight>();

  for (const t of types) {
    const del = (v: VisitData) => v.delivered.filter((d) => d.egg_type_id === t).reduce((s, d) => s + d.qty, 0);
    const ret = (v: VisitData) => v.returned.filter((r) => r.egg_type_id === t).reduce((s, r) => s + r.qty, 0);
    const rem = (v: VisitData): number | null => {
      const s = v.shelf.find((x) => x.egg_type_id === t);
      return s ? s.remaining : null;
    };

    const intervals: SellInterval[] = [];
    let totalDelivered = 0;
    let totalReturned = 0;
    let lastCountAt: string | null = null;
    let lastRemaining: number | null = null;
    let lastDeliveredAt: string | null = null;
    let lastDelivered = 0;
    let lastExpiry: string | null = null;

    // "Ancla": visita desde la que sabemos el stock que quedó.
    let anchorAt: string | null = null;
    let anchorAfter: number | null = null;   // stock tras la visita ancla
    let flowSinceAnchor = 0;                 // (entregado − devuelto) de visitas sin conteo
    let seenProduct = false;

    for (const v of visits) {
      const d = del(v);
      const r = ret(v);
      const q = rem(v);
      totalDelivered += d;
      totalReturned += r;
      if (d > 0) {
        lastDeliveredAt = v.at;
        lastDelivered = d;
        const exp = v.delivered.find((x) => x.egg_type_id === t && x.expiry_date)?.expiry_date ?? null;
        if (exp) lastExpiry = exp;
      }

      if (q != null) {
        // Cerrar intervalo desde el ancla
        if (anchorAt != null && anchorAfter != null) {
          const sold = anchorAfter + flowSinceAnchor - r - q;
          const days = daysBetween(anchorAt, v.at);
          if (days > 0) intervals.push({ from: anchorAt, to: v.at, sold: Math.max(0, sold), days });
        }
        lastCountAt = v.at;
        lastRemaining = q;
        anchorAt = v.at;
        anchorAfter = q + d;          // lo que quedó al irnos
        flowSinceAnchor = 0;
        seenProduct = true;
      } else if (!seenProduct && d > 0) {
        // Primera entrega del producto sin conteo: asumimos que no tenía nada.
        anchorAt = v.at;
        anchorAfter = d;
        flowSinceAnchor = 0;
        seenProduct = true;
      } else if (anchorAt != null) {
        flowSinceAnchor += d - r;
      }
    }

    // Rotación: últimos 4 intervalos medidos
    const recent = intervals.slice(-4);
    const soldTotal = recent.reduce((s, i) => s + i.sold, 0);
    const daysMeasured = recent.reduce((s, i) => s + i.days, 0);
    const ratePerDay = daysMeasured > 0 ? soldTotal / daysMeasured : null;

    const stockAfterLastVisit = anchorAfter != null ? anchorAfter + flowSinceAnchor : null;
    let estimatedStockNow: number | null = null;
    if (stockAfterLastVisit != null && anchorAt != null) {
      const lastVisitAt = visits.length ? visits[visits.length - 1].at : anchorAt;
      const sinceDays = Math.max(0, (now - new Date(lastVisitAt).getTime()) / DAY);
      estimatedStockNow = ratePerDay != null
        ? Math.max(0, Math.round(stockAfterLastVisit - ratePerDay * sinceDays))
        : stockAfterLastVisit;
    }

    const daysToSellStock = ratePerDay && ratePerDay > 0 && estimatedStockNow != null
      ? estimatedStockNow / ratePerDay
      : null;

    let expiryRisk = false;
    if (lastExpiry && estimatedStockNow && estimatedStockNow > 0) {
      const daysToExpiry = (new Date(`${lastExpiry}T23:59:59`).getTime() - now) / DAY;
      if (daysToSellStock == null) expiryRisk = daysToExpiry < 7;
      else expiryRisk = daysToSellStock > daysToExpiry;
    }

    out.set(t, {
      egg_type_id: t,
      lastCountAt, lastRemaining, lastDeliveredAt, lastDelivered, lastExpiry,
      totalDelivered, totalReturned, soldTotal, daysMeasured, ratePerDay,
      stockAfterLastVisit, estimatedStockNow, daysToSellStock, expiryRisk, intervals,
    });
  }

  return out;
}

/**
 * Sugerido para entregar hoy: lo que va a vender hasta la próxima visita
 * menos lo que todavía tiene. `remainingNow` es el conteo de hoy (si se hizo).
 */
export function suggestedQty(
  ratePerDay: number | null,
  coverageDays: number | null,
  remainingNow: number | null,
): number | null {
  if (ratePerDay == null || ratePerDay <= 0) return null;
  const cover = coverageDays && coverageDays > 0 ? coverageDays : 7;
  const need = ratePerDay * cover - (remainingNow ?? 0);
  return Math.max(0, Math.ceil(need));
}
