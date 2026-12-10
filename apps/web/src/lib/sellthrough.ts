// ============================================================
// Rotación en el local del cliente (sell-through)
//
// En cada visita el chofer cuenta cuánto le QUEDA al cliente de cada producto
// (antes de entregar), opcionalmente separado por fecha de vencimiento
// (lotes). Con eso, entre una visita A y la siguiente B con conteo:
//   vendido = (quedaba_A + entregado_A)
//           + Σ (entregado − devuelto) de visitas intermedias sin conteo
//           − devuelto_B − quedaba_B
// Ej: entregamos 480 (no tenía nada) → en la próxima quedan 250 → vendió 230.
//
// Mercadería previa no registrada: si la primera entrega se hizo sin conteo,
// se asume que el local no tenía nada; si el conteo siguiente da MÁS de lo
// posible (vendido negativo), había mercadería que el sistema no conocía y
// ese intervalo se descarta (no se mide). El conteo pasa a ser la base.
//
// Los cambios "pelo a pelo" no cambian cantidades (salen N, entran N).
//
// Todas las cantidades van en UNIDAD BASE: paquetes para envasados.
// ============================================================

export interface VisitData {
  at: string;                                                    // ISO
  delivered: { egg_type_id: string; qty: number; expiry_date: string | null }[];
  returned: { egg_type_id: string; qty: number }[];
  /** Conteo de existencia: una fila por lote (producto + fecha). */
  shelf: { egg_type_id: string; remaining: number; expiry_date?: string | null }[];
}

export interface SellInterval { from: string; to: string; sold: number; days: number }

export interface ShelfLot { expiry_date: string | null; qty: number }

export interface ProductInsight {
  egg_type_id: string;
  lastCountAt: string | null;       // última visita con conteo
  lastRemaining: number | null;     // lo que quedaba en ese conteo (total)
  lots: ShelfLot[];                 // lotes de ese conteo (por fecha, más próxima primero)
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
  atRiskQty: number;                // paquetes contados que se vencerían antes de venderse
  expiryRisk: boolean;              // hay stock que no se vende antes del vencimiento
  unregisteredStock: boolean;       // se detectó mercadería previa que el sistema no conocía
  intervals: SellInterval[];
}

const DAY = 24 * 60 * 60 * 1000;

function daysBetween(a: string, b: string): number {
  return Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / DAY);
}

function expiryEnd(iso: string): number {
  return new Date(`${iso.slice(0, 10)}T23:59:59`).getTime();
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
 * Paquetes de los lotes contados que NO se llegarían a vender antes de su
 * vencimiento, suponiendo que se vende primero lo que vence antes (FIFO) al
 * ritmo `ratePerDay` desde el momento del conteo.
 * Sin rotación conocida: se considera en riesgo lo que vence en menos de 7 días.
 */
export function lotsAtRisk(lots: ShelfLot[], countAt: string, ratePerDay: number | null, now: number = Date.now()): number {
  const sorted = [...lots].filter((l) => l.qty > 0)
    .sort((a, b) => (a.expiry_date ?? '9999').localeCompare(b.expiry_date ?? '9999'));
  let ahead = 0;   // paquetes que se venden antes que este lote
  let risk = 0;
  const t0 = new Date(countAt).getTime();
  for (const l of sorted) {
    if (l.expiry_date) {
      const exp = expiryEnd(l.expiry_date);
      if (ratePerDay == null || ratePerDay <= 0) {
        if (exp - now < 7 * DAY) risk += l.qty;
      } else {
        const sellableUntilExpiry = Math.max(0, ratePerDay * ((exp - t0) / DAY) - ahead);
        risk += Math.max(0, l.qty - Math.floor(sellableUntilExpiry));
      }
    }
    ahead += l.qty;
  }
  return risk;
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
    const lotsOf = (v: VisitData): ShelfLot[] | null => {
      const rows = v.shelf.filter((x) => x.egg_type_id === t);
      if (rows.length === 0) return null;
      // Agrupar por fecha (por si se cargó la misma fecha dos veces)
      const m = new Map<string, number>();
      for (const r of rows) m.set(r.expiry_date ?? '', (m.get(r.expiry_date ?? '') ?? 0) + r.remaining);
      return [...m.entries()]
        .map(([e, q]) => ({ expiry_date: e || null, qty: q }))
        .sort((a, b) => (a.expiry_date ?? '9999').localeCompare(b.expiry_date ?? '9999'));
    };

    const intervals: SellInterval[] = [];
    let totalDelivered = 0;
    let totalReturned = 0;
    let lastCountAt: string | null = null;
    let lastRemaining: number | null = null;
    let lots: ShelfLot[] = [];
    let lastDeliveredAt: string | null = null;
    let lastDelivered = 0;
    let lastExpiry: string | null = null;
    let unregisteredStock = false;

    // "Ancla": visita desde la que sabemos el stock que quedó.
    let anchorAt: string | null = null;
    let anchorAfter: number | null = null;   // stock tras la visita ancla
    let anchorAssumed = false;               // ancla sin conteo (se asumió 0 previo)
    let flowSinceAnchor = 0;                 // (entregado − devuelto) de visitas sin conteo
    let seenProduct = false;

    for (const v of visits) {
      const d = del(v);
      const r = ret(v);
      const vl = lotsOf(v);
      const q = vl ? vl.reduce((s, l) => s + l.qty, 0) : null;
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
          if (sold < 0) {
            // Hay más de lo que el sistema sabía: mercadería previa / no
            // registrada (o error de conteo). No se mide este intervalo.
            unregisteredStock = true;
          } else if (days > 0) {
            intervals.push({ from: anchorAt, to: v.at, sold, days });
          }
        } else if (anchorAt == null && q > 0) {
          // Primer conteo sin entregas previas registradas: ya tenía producto
          // que el sistema no conocía. Este conteo pasa a ser la base.
          unregisteredStock = true;
        }
        lastCountAt = v.at;
        lastRemaining = q;
        lots = vl ?? [];
        anchorAt = v.at;
        anchorAfter = q + d;          // lo que quedó al irnos
        anchorAssumed = false;
        flowSinceAnchor = 0;
        seenProduct = true;
      } else if (!seenProduct && d > 0) {
        // Primera entrega del producto sin conteo: asumimos que no tenía nada.
        anchorAt = v.at;
        anchorAfter = d;
        anchorAssumed = true;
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

    // Riesgo por lote (conteo con fechas) …
    const atRiskQty = lastCountAt && lots.some((l) => l.expiry_date)
      ? lotsAtRisk(lots, lastCountAt, ratePerDay, now)
      : 0;
    // … y/o por la fecha de la última entrega.
    let expiryRisk = atRiskQty > 0;
    if (!expiryRisk && lastExpiry && estimatedStockNow && estimatedStockNow > 0) {
      const daysToExpiry = (expiryEnd(lastExpiry) - now) / DAY;
      if (daysToSellStock == null) expiryRisk = daysToExpiry < 7;
      else expiryRisk = daysToSellStock > daysToExpiry;
    }

    out.set(t, {
      egg_type_id: t,
      lastCountAt, lastRemaining, lots, lastDeliveredAt, lastDelivered, lastExpiry,
      totalDelivered, totalReturned, soldTotal, daysMeasured, ratePerDay,
      stockAfterLastVisit, estimatedStockNow, daysToSellStock, atRiskQty, expiryRisk,
      unregisteredStock, intervals,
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
