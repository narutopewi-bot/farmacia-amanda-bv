import type { Caja } from '../components/CashRegisterView';

export function resolveDeclaredBsToUsd(
  declaredBs: number,
  expectedBs: number,
  expectedBsUsd: number,
  rate: number
): number {
  const safeRate = rate > 0 ? rate : 1;
  if (expectedBs > 0) {
    if (Math.abs(declaredBs - expectedBs) < 0.01) return expectedBsUsd;
    return Math.max(0, expectedBsUsd + (declaredBs - expectedBs) / safeRate);
  }
  return Math.max(0, declaredBs / safeRate);
}

export function computeCajaClosingSummary(caja: Caja | null | undefined, fallbackRate: number) {
  const rate = fallbackRate > 0 ? fallbackRate : (caja?.tasa_bcv_apertura || 1);
  if (!caja) {
    return {
      rate,
      esperadoEfTotalUsd: 0,
      esperadoEfBs: 0,
      esperadoEfBsUsd: 0,
      esperadoEfDivisas: 0,
      esperadoPmBs: 0,
      esperadoPmUsd: 0,
      esperadoPuntoBs: 0,
      esperadoPuntoUsd: 0,
      esperadoZelleUsd: 0
    };
  }

  const esperadoEfTotalUsd = caja.total_esperado_efectivo || 0;
  const esperadoEfBs = caja.esperado_efectivo_bs ?? ((caja.ventas_efectivo_bs || 0) + (caja.abonos_efectivo_bs || 0));
  const esperadoEfBsUsd = caja.esperado_efectivo_bs_usd ?? Number((esperadoEfBs / rate).toFixed(2));
  const esperadoEfDivisas = caja.esperado_efectivo_divisas ?? Number(Math.max(0, esperadoEfTotalUsd - esperadoEfBsUsd).toFixed(2));

  const esperadoPmBs = Number(((caja.ventas_pagomovil_bs || 0) + (caja.abonos_pagomovil_bs || 0)).toFixed(2));
  const esperadoPmUsd = Number(((caja.ventas_pagomovil || 0) + (caja.abonos_pagomovil || 0)).toFixed(2));

  const esperadoPuntoBs = Number(((caja.ventas_punto_bs || 0) + (caja.abonos_punto_bs || 0)).toFixed(2));
  const esperadoPuntoUsd = Number(((caja.ventas_punto || 0) + (caja.abonos_punto || 0)).toFixed(2));

  const esperadoZelleUsd = Number(((caja.ventas_zelle || 0) + (caja.abonos_zelle || 0)).toFixed(2));

  return {
    rate,
    esperadoEfTotalUsd,
    esperadoEfBs,
    esperadoEfBsUsd,
    esperadoEfDivisas,
    esperadoPmBs,
    esperadoPmUsd,
    esperadoPuntoBs,
    esperadoPuntoUsd,
    esperadoZelleUsd
  };
}
