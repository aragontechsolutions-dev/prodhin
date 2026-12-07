// Conversión de cajones y cálculo de precios (igual que en la web).
//  * Suelto:    1 cajón = 2 cajas plásticas.  Precio por CAJÓN.
//  * Envasado:  1 cajón = 3 cajas plásticas.  Precio por ENVASE.

export function cpPerCajon(isPackaged: boolean): number {
  return isPackaged ? 3 : 2;
}

export function cajonesFor(cajasPlasticas: number, isPackaged: boolean): number {
  return cajasPlasticas / cpPerCajon(isPackaged);
}

export function formatCajonesFor(cajasPlasticas: number, isPackaged: boolean): string {
  const c = cajonesFor(cajasPlasticas, isPackaged);
  return Number.isInteger(c) ? String(c) : c.toFixed(1);
}

/** Total de una línea: suelto = cajones × precio_cajón; envasado = envases × precio_envase. */
export function lineTotal(
  cajasPlasticas: number,
  unitPrice: number,
  isPackaged: boolean,
  packagesPerBox: number | null,
): number {
  if (!unitPrice || unitPrice <= 0) return 0;
  if (isPackaged) {
    const envases = cajasPlasticas * (packagesPerBox ?? 0);
    return Math.round(envases * unitPrice * 100) / 100;
  }
  return Math.round(cajonesFor(cajasPlasticas, false) * unitPrice * 100) / 100;
}

export function priceUnitLabel(isPackaged: boolean): string {
  return isPackaged ? 'envase' : 'cajón';
}

/** Paquetes totales de una línea envasada: cajas × paquetes_por_caja + sueltos. */
export function packagesTotal(cajas: number, sueltos: number, packagesPerBox: number | null): number {
  return cajas * (packagesPerBox ?? 0) + (sueltos || 0);
}

/**
 * Total de línea unificado:
 *  - envasado: paquetes × precio_por_envase (paquetes = los dados o caja completa).
 *  - suelto:   cajones × precio_por_cajón.
 */
export function lineTotalUnified(
  isPackaged: boolean,
  cajas: number,
  packages: number | null,
  packagesPerBox: number | null,
  unitPrice: number,
): number {
  if (!unitPrice || unitPrice <= 0) return 0;
  if (isPackaged) {
    const pkgs = packages != null ? packages : cajas * (packagesPerBox ?? 0);
    return Math.round(pkgs * unitPrice * 100) / 100;
  }
  return Math.round(cajonesFor(cajas, false) * unitPrice * 100) / 100;
}

export function formatMoney(n: number): string {
  // Separador de miles manual (no depende de Intl/locale, que en Hermes/RN
  // puede no estar disponible). Ej: 1234567 -> "$1.234.567".
  const rounded = Math.round(n || 0);
  const sign = rounded < 0 ? '-' : '';
  const digits = Math.abs(rounded).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}$${digits}`;
}
