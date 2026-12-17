import { SalePayment } from '../types';

export interface FiscalPaymentMethodDef {
  code: string;
  key: string;
  printerLabel: string;
  label: string;
  defaultCurrency: 'BS' | 'USD';
  allowCurrencyToggle?: boolean;
  requiresFlag50?: boolean;
  supportsReference?: boolean;
  icon: string;
  isPrimary?: boolean;
}

export const FISCAL_PAYMENT_METHODS: FiscalPaymentMethodDef[] = [
  { code: '01', key: 'EFECTIVO', printerLabel: 'EFECTIVO', label: '01 · EFECTIVO (Bs.)', defaultCurrency: 'BS', icon: '💵', isPrimary: true },
  { code: '02', key: 'CHEQUE', printerLabel: 'CHEQUE', label: '02 · CHEQUE', defaultCurrency: 'BS', supportsReference: true, icon: '🧾' },
  { code: '03', key: 'T_CREDITO', printerLabel: 'T. CREDITO', label: '03 · T. CREDITO', defaultCurrency: 'BS', supportsReference: true, icon: '💳', isPrimary: true },
  { code: '04', key: 'T_DEBITO', printerLabel: 'T. DEBITO', label: '04 · T. DEBITO', defaultCurrency: 'BS', supportsReference: true, icon: '💳', isPrimary: true },
  { code: '05', key: 'CESTATICKET', printerLabel: 'CESTATICKET', label: '05 · CESTATICKET', defaultCurrency: 'BS', supportsReference: true, icon: '🎫' },
  { code: '06', key: 'BIOPAGO', printerLabel: 'BIOPAGO', label: '06 · BIOPAGO', defaultCurrency: 'BS', supportsReference: true, icon: '🪪', isPrimary: true },
  { code: '07', key: 'PAGO_MOVIL', printerLabel: 'PAGO MOVIL', label: '07 · PAGO MOVIL', defaultCurrency: 'BS', supportsReference: true, icon: '📱', isPrimary: true },
  { code: '08', key: 'TRAN_BANCARIA', printerLabel: 'TRAN. BANCARIA', label: '08 · TRAN. BANCARIA', defaultCurrency: 'BS', supportsReference: true, icon: '🏦', isPrimary: true },
  { code: '09', key: 'ANTICIPO', printerLabel: 'ANTICIPO', label: '09 · ANTICIPO', defaultCurrency: 'BS', allowCurrencyToggle: true, supportsReference: true, icon: '📥' },
  { code: '10', key: 'CREDITO', printerLabel: 'CREDITO', label: '10 · CREDITO', defaultCurrency: 'USD', allowCurrencyToggle: true, supportsReference: true, icon: '👤', isPrimary: true },
  { code: '11', key: 'NOTA_CREDITO', printerLabel: 'NOTA DE CREDIT', label: '11 · NOTA DE CREDIT', defaultCurrency: 'BS', supportsReference: true, icon: '📄' },
  { code: '12', key: 'RETENCIONES', printerLabel: 'RETENCIONES', label: '12 · RETENCIONES', defaultCurrency: 'BS', supportsReference: true, icon: '🏛️' },
  { code: '13', key: 'VUELTO', printerLabel: 'VUELTO', label: '13 · VUELTO', defaultCurrency: 'BS', allowCurrencyToggle: true, icon: '🔄' },
  { code: '14', key: 'DIVISAS', printerLabel: 'DIVISAS', label: '14 · DIVISAS ($ USD)', defaultCurrency: 'USD', icon: '💵', isPrimary: true },
  { code: '15', key: 'TARJETA_3', printerLabel: 'TARJETA 3', label: '15 · TARJETA 3', defaultCurrency: 'BS', supportsReference: true, icon: '💳' },
  { code: '16', key: 'TARJETA_4', printerLabel: 'TARJETA 4', label: '16 · TARJETA 4', defaultCurrency: 'BS', supportsReference: true, icon: '💳' },
  { code: '17', key: 'TARJETA_5', printerLabel: 'TARJETA 5', label: '17 · TARJETA 5', defaultCurrency: 'BS', supportsReference: true, icon: '💳' },
  { code: '18', key: 'TARJETA_6', printerLabel: 'TARJETA 6', label: '18 · TARJETA 6', defaultCurrency: 'BS', supportsReference: true, icon: '💳' },
  { code: '19', key: 'TICKET_1', printerLabel: 'TICKET 1', label: '19 · TICKET 1', defaultCurrency: 'BS', supportsReference: true, icon: '🎟️' },
  { code: '20', key: 'DIVISA_1', printerLabel: 'DIVISA 1(*)', label: '20 · DIVISA 1(*)', defaultCurrency: 'USD', allowCurrencyToggle: true, requiresFlag50: true, supportsReference: true, icon: '💲' },
  { code: '21', key: 'DIVISA_2', printerLabel: 'DIVISA 2(*)', label: '21 · DIVISA 2(*)', defaultCurrency: 'USD', allowCurrencyToggle: true, requiresFlag50: true, supportsReference: true, icon: '💲' },
  { code: '22', key: 'DIVISA_3', printerLabel: 'DIVISA 3(*)', label: '22 · DIVISA 3(*)', defaultCurrency: 'USD', allowCurrencyToggle: true, requiresFlag50: true, supportsReference: true, icon: '💲' },
  { code: '23', key: 'DIVISA_4', printerLabel: 'DIVISA 4(*)', label: '23 · DIVISA 4(*)', defaultCurrency: 'USD', allowCurrencyToggle: true, requiresFlag50: true, supportsReference: true, icon: '💲' },
  { code: '24', key: 'DIVISA_5', printerLabel: 'DIVISA 5(*)', label: '24 · DIVISA 5(*)', defaultCurrency: 'USD', allowCurrencyToggle: true, requiresFlag50: true, supportsReference: true, icon: '💲' },
];

function normalizeMethodToken(value = ''): string {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[_\-.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveFiscalCodeFromMethod(methodName?: string, currency = 'BS'): string {
  const raw = String(methodName || '').trim();
  const norm = normalizeMethodToken(raw);
  const curr = String(currency || '').trim().toUpperCase();

  if (/^\d{1,2}$/.test(norm)) {
    const n = Number(norm);
    if (n >= 1 && n <= 24) return String(n).padStart(2, '0');
  }

  for (const [idx, code] of [[1, '20'], [2, '21'], [3, '22'], [4, '23'], [5, '24']] as const) {
    if (norm.includes(`DIVISA ${idx}`) || norm.includes(`DIVISA${idx}`)) return code;
  }
  for (const [idx, code] of [[3, '15'], [4, '16'], [5, '17'], [6, '18']] as const) {
    if (norm.includes(`TARJETA ${idx}`) || norm.includes(`TARJETA${idx}`)) return code;
  }
  if (norm.includes('TICKET 1') || norm.includes('TICKET1')) return '19';

  if (norm.includes('CHEQUE')) return '02';
  if (norm.includes('NOTA DE CREDIT') || norm.includes('NOTA CREDITO')) return '11';
  if (norm.includes('T CREDITO') || norm.includes('TARJETA CREDITO') || norm.includes('TARJETA DE CREDITO')) return '03';
  if (norm.includes('T DEBITO') || norm.includes('DEBITO') || norm.includes('CARD BS') || norm.includes('PUNTO') || norm === 'CARD') return '04';
  if (norm.includes('CESTATICKET') || norm.includes('CESTA TICKET')) return '05';
  if (norm.includes('BIOPAGO') || norm.includes('BIO PAGO')) return '06';
  if (norm.includes('PAGO MOVIL') || norm.includes('PAGOMOVIL') || norm.includes('MOVIL')) return '07';
  if (norm.includes('TRAN BANCARIA') || norm.includes('TRANSFER') || norm.includes('TRANSF')) return '08';
  if (norm.includes('ANTICIPO')) return '09';
  if (norm.includes('RETENCION')) return '12';
  if (norm.includes('VUELTO')) return '13';
  if (norm === 'CREDITO' || norm === 'CREDIT' || norm === 'CREDIT USD') return '10';

  if (
    norm.includes('DIVISA') ||
    norm.includes('CASH USD') ||
    norm.includes('EFECTIVO USD') ||
    norm.includes('ZELLE') ||
    raw.includes('$') ||
    curr === 'USD'
  ) {
    return '14';
  }

  return '01';
}

export function getCanonicalPaymentGroupKey(methodName?: string, currency?: string): string {
  const norm = normalizeMethodToken(methodName || '');
  if (norm.includes('ZELLE')) return 'ZELLE';
  return resolveFiscalCodeFromMethod(methodName, currency || 'BS');
}

export function getPaymentMethodDisplay(methodName?: string, currency?: string): {
  code: string;
  label: string;
  printerLabel: string;
  icon: string;
} {
  const norm = normalizeMethodToken(methodName || '');
  if (norm.includes('ZELLE')) {
    return { code: '14', label: 'Zelle ($ USD)', printerLabel: 'DIVISAS', icon: '⚡' };
  }
  if (norm === 'MIXED' || norm === 'MIXTO') {
    return { code: '00', label: 'Pago Mixto', printerLabel: 'MIXTO', icon: '🔀' };
  }
  const code = resolveFiscalCodeFromMethod(methodName, currency || 'BS');
  const found = FISCAL_PAYMENT_METHODS.find(m => m.code === code);
  if (found) {
    return { code: found.code, label: found.label, printerLabel: found.printerLabel, icon: found.icon };
  }
  return { code: '01', label: methodName || '01 · EFECTIVO', printerLabel: 'EFECTIVO', icon: '💵' };
}

export function mapSalePaymentsToFiscal(
  payments: SalePayment[] | undefined,
  fallbackMethod: string | undefined,
  totalUsd: number,
  effectiveRate: number
) {
  if (payments && payments.length > 0) {
    return payments.map(p => ({
      method: p.payment_method || 'EFECTIVO',
      fiscal_code: resolveFiscalCodeFromMethod(p.payment_method, p.currency),
      amount: p.currency === 'USD' ? Number(p.amount) * effectiveRate : Number(p.amount),
      currency: 'VES'
    }));
  }
  return [
    {
      method: fallbackMethod || 'EFECTIVO',
      fiscal_code: resolveFiscalCodeFromMethod(fallbackMethod, 'BS'),
      amount: Number(totalUsd || 0) * effectiveRate,
      currency: 'VES'
    }
  ];
}
