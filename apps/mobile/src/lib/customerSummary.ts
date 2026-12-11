import type { ProductInsight } from './sellthrough';

/**
 * Resumen de mercadería para enviarle al CLIENTE (WhatsApp / imprimir):
 * lo que tiene estimado por fecha, cuánto vende, lo sugerido por visita y lo
 * que conviene cambiar o retirar. Texto plano con formato de WhatsApp (*negrita*).
 */

function ddmm(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}`;
}

function fmtRate(r: number): string {
  return (r >= 10 ? Math.round(r).toString() : r.toFixed(1)).replace('.', ',');
}

export function buildCustomerSummary(params: {
  customerName: string;
  products: ProductInsight[];
  typeName: (id: string) => string;
  avgGapDays: number | null;
  suggested: (p: ProductInsight) => number | null;
  now?: Date;
}): string {
  const { customerName, products, typeName, avgGapDays, suggested } = params;
  const now = params.now ?? new Date();
  const today = now.toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: 'numeric' });

  const lines: string[] = [];
  lines.push(`*Resumen de mercadería — ${customerName}*`);
  lines.push(`Al ${today}`);

  const relevant = products
    .filter((p) => (p.projectedLots ?? []).length > 0 || p.ratePerDay != null)
    .sort((a, b) => typeName(a.egg_type_id).localeCompare(typeName(b.egg_type_id)));

  if (relevant.length === 0) {
    lines.push('');
    lines.push('Todavía no tenemos datos suficientes de su local. En las próximas visitas vamos a contar la existencia para armar este resumen.');
    return lines.join('\n');
  }

  for (const p of relevant) {
    lines.push('');
    lines.push(`*${typeName(p.egg_type_id)}*`);
    const lots = (p.projectedLots ?? []).filter((l) => l.qty > 0);
    const total = lots.reduce((a, l) => a + l.qty, 0);
    if (lots.length > 0) {
      const dated = lots.filter((l) => l.expiry_date);
      const detail = dated.length > 0
        ? ` (${dated.map((l) => `${l.qty} vencen ${ddmm(l.expiry_date!)}`).join(' · ')}${lots.length > dated.length ? ' · resto sin fecha' : ''})`
        : '';
      lines.push(`• Tiene aprox.: ${total} paq${detail}`);
    }
    if (p.ratePerDay != null && p.ratePerDay > 0) {
      lines.push(`• Vende aprox.: ${fmtRate(p.ratePerDay)} paq por día (~${Math.round(p.ratePerDay * 7)} por semana)`);
    }
    const sug = suggested(p);
    if (sug != null && p.ratePerDay != null) {
      lines.push(`• Para la próxima visita sugerimos: ${sug} paq${avgGapDays ? ` (cubre ~${Math.round(avgGapDays)} días)` : ''}`);
    }
    const atRisk = lots.filter((l) => !l.expired).reduce((a, l) => a + l.atRisk, 0);
    const expired = lots.filter((l) => l.expired).reduce((a, l) => a + l.qty, 0);
    if (atRisk > 0) lines.push(`• ${atRisk} paq no llegarían a venderse antes de vencer: le proponemos cambiarlos por fecha más larga.`);
    if (expired > 0) lines.push(`• ${expired} paq ya estarían vencidos: los retiramos en la próxima visita.`);
  }

  lines.push('');
  lines.push('Son estimaciones según nuestras entregas y los conteos en su local. Cualquier consulta, a las órdenes.');
  return lines.join('\n');
}

/** Teléfono en formato internacional para WhatsApp (Uruguay por defecto). */
export function waDigits(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.startsWith('598')) return d;
  if (d.startsWith('0')) return `598${d.slice(1)}`;
  return `598${d}`;
}
