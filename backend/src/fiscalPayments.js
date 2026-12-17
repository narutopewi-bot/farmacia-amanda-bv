export const FISCAL_PAYMENT_METHODS = [
  { code: '01', key: 'EFECTIVO', printerLabel: 'EFECTIVO', label: 'Efectivo (Bs.)', currency: 'BS', bucket: 'efectivo', primary: true },
  { code: '02', key: 'CHEQUE', printerLabel: 'CHEQUE', label: 'Cheque', currency: 'BS', bucket: 'punto', primary: false },
  { code: '03', key: 'T_CREDITO', printerLabel: 'T. CREDITO', label: 'T. Crédito', currency: 'BS', bucket: 'punto', primary: true },
  { code: '04', key: 'T_DEBITO', printerLabel: 'T. DEBITO', label: 'T. Débito', currency: 'BS', bucket: 'punto', primary: true },
  { code: '05', key: 'CESTATICKET', printerLabel: 'CESTATICKET', label: 'Cestaticket', currency: 'BS', bucket: 'punto', primary: false },
  { code: '06', key: 'BIOPAGO', printerLabel: 'BIOPAGO', label: 'Biopago', currency: 'BS', bucket: 'punto', primary: true },
  { code: '07', key: 'PAGO_MOVIL', printerLabel: 'PAGO MOVIL', label: 'Pago Móvil', currency: 'BS', bucket: 'pagomovil', primary: true },
  { code: '08', key: 'TRAN_BANCARIA', printerLabel: 'TRAN. BANCARIA', label: 'Tran. Bancaria', currency: 'BS', bucket: 'pagomovil', primary: true },
  { code: '09', key: 'ANTICIPO', printerLabel: 'ANTICIPO', label: 'Anticipo', currency: 'BS', bucket: 'pagomovil', primary: false },
  { code: '10', key: 'CREDITO', printerLabel: 'CREDITO', label: 'Crédito', currency: 'USD', bucket: 'credito', primary: true },
  { code: '11', key: 'NOTA_CREDITO', printerLabel: 'NOTA DE CREDIT', label: 'Nota de Crédit', currency: 'BS', bucket: 'punto', primary: false },
  { code: '12', key: 'RETENCIONES', printerLabel: 'RETENCIONES', label: 'Retenciones', currency: 'BS', bucket: 'punto', primary: false },
  { code: '13', key: 'VUELTO', printerLabel: 'VUELTO', label: 'Vuelto', currency: 'BS', bucket: 'efectivo', primary: false },
  { code: '14', key: 'DIVISAS', printerLabel: 'DIVISAS', label: 'Divisas ($ USD)', currency: 'USD', bucket: 'efectivo', primary: true },
  { code: '15', key: 'TARJETA_3', printerLabel: 'TARJETA 3', label: 'Tarjeta 3', currency: 'BS', bucket: 'punto', primary: false },
  { code: '16', key: 'TARJETA_4', printerLabel: 'TARJETA 4', label: 'Tarjeta 4', currency: 'BS', bucket: 'punto', primary: false },
  { code: '17', key: 'TARJETA_5', printerLabel: 'TARJETA 5', label: 'Tarjeta 5', currency: 'BS', bucket: 'punto', primary: false },
  { code: '18', key: 'TARJETA_6', printerLabel: 'TARJETA 6', label: 'Tarjeta 6', currency: 'BS', bucket: 'punto', primary: false },
  { code: '19', key: 'TICKET_1', printerLabel: 'TICKET 1', label: 'Ticket 1', currency: 'BS', bucket: 'punto', primary: false },
  { code: '20', key: 'DIVISA_1', printerLabel: 'DIVISA 1(*)', label: 'Divisa 1 (*) IGTF', currency: 'USD', bucket: 'efectivo', requiresFlag50: true, primary: false },
  { code: '21', key: 'DIVISA_2', printerLabel: 'DIVISA 2(*)', label: 'Divisa 2 (*) IGTF', currency: 'USD', bucket: 'efectivo', requiresFlag50: true, primary: false },
  { code: '22', key: 'DIVISA_3', printerLabel: 'DIVISA 3(*)', label: 'Divisa 3 (*) IGTF', currency: 'USD', bucket: 'efectivo', requiresFlag50: true, primary: false },
  { code: '23', key: 'DIVISA_4', printerLabel: 'DIVISA 4(*)', label: 'Divisa 4 (*) IGTF', currency: 'USD', bucket: 'efectivo', requiresFlag50: true, primary: false },
  { code: '24', key: 'DIVISA_5', printerLabel: 'DIVISA 5(*)', label: 'Divisa 5 (*) IGTF', currency: 'USD', bucket: 'efectivo', requiresFlag50: true, primary: false },
];

export const CASH_DRAWER_METHODS = [
  'CASH', 'CASH_USD', 'CASH_BS', 'EFECTIVO', 'DIVISAS', 'VUELTO',
  'DIVISA_1', 'DIVISA_2', 'DIVISA_3', 'DIVISA_4', 'DIVISA_5',
  '01', '13', '14', '20', '21', '22', '23', '24'
];

function normalizeToken(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[_\-.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveFiscalCode(methodName, currency = 'BS') {
  const raw = String(methodName || '').trim();
  const norm = normalizeToken(raw);
  const curr = String(currency || '').trim().toUpperCase();

  if (/^\d{1,2}$/.test(norm)) {
    const n = Number(norm);
    if (n >= 1 && n <= 24) return String(n).padStart(2, '0');
  }

  for (const [idx, code] of [[1, '20'], [2, '21'], [3, '22'], [4, '23'], [5, '24']]) {
    if (norm.includes(`DIVISA ${idx}`) || norm.includes(`DIVISA${idx}`)) return code;
  }
  for (const [idx, code] of [[3, '15'], [4, '16'], [5, '17'], [6, '18']]) {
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

export function classifyPaymentMethod(methodName = '') {
  const norm = normalizeToken(methodName);
  if (!norm) return 'efectivo';
  if (norm.includes('ZELLE')) return 'zelle';
  if (norm === 'CREDIT' || norm === 'CREDITO' || norm === 'CREDIT USD' || norm === '10') return 'credito';
  if (
    norm.includes('PAGO MOVIL') ||
    norm.includes('PAGOMOVIL') ||
    norm.includes('TRAN BANCARIA') ||
    norm.includes('TRANSFER') ||
    norm.includes('ANTICIPO') ||
    norm === '07' ||
    norm === '08' ||
    norm === '09'
  ) {
    return 'pagomovil';
  }
  if (
    norm.includes('T DEBITO') ||
    norm.includes('T CREDITO') ||
    norm.includes('CARD') ||
    norm.includes('PUNTO') ||
    norm.includes('BIOPAGO') ||
    norm.includes('CESTATICKET') ||
    norm.includes('CHEQUE') ||
    norm.includes('NOTA DE CREDIT') ||
    norm.includes('NOTA CREDITO') ||
    norm.includes('RETENCION') ||
    norm.includes('TARJETA') ||
    norm.includes('TICKET') ||
    ['02', '03', '04', '05', '06', '11', '12', '15', '16', '17', '18', '19'].includes(norm)
  ) {
    return 'punto';
  }
  return 'efectivo';
}

export function isCashDrawerMethod(methodName = '') {
  return classifyPaymentMethod(methodName) === 'efectivo';
}

export function getCanonicalPaymentGroup(methodName = '', currency = 'BS') {
  const norm = normalizeToken(methodName);
  if (norm.includes('ZELLE')) {
    return { group_key: 'ZELLE', fiscal_code: '14', payment_method: 'ZELLE_USD', currency: 'USD' };
  }
  const code = resolveFiscalCode(methodName, currency);
  const found = FISCAL_PAYMENT_METHODS.find((m) => m.code === code);
  if (found) {
    return {
      group_key: found.code,
      fiscal_code: found.code,
      payment_method: found.key,
      currency: found.currency || currency || 'BS',
    };
  }
  return {
    group_key: code || '01',
    fiscal_code: code || '01',
    payment_method: methodName || 'EFECTIVO',
    currency: currency || 'BS',
  };
}
