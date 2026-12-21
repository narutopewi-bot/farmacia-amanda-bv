import React, { useState, useMemo, useEffect } from 'react';
import { 
  Search, ShoppingCart, Trash2, Plus, Minus, CreditCard, 
  Banknote, ArrowRightLeft, UserCheck, AlertCircle, CheckCircle2,
  DollarSign, Smartphone, Edit3, X, Check, Package, RefreshCw,
  ChevronDown, Wallet, Receipt, ChevronRight, Clock,
  Lock, Unlock, Printer, AlertTriangle, Calculator, UserPlus,
  Landmark, FileText, Activity, Sparkles
} from 'lucide-react';
import { Product, Customer, Employee, Sale, Settings, SalePayment } from '../types';
import { Caja } from './CashRegisterView';
import { mapSaleItemsToFiscal } from '../utils/fiscal';
import {
  FISCAL_PAYMENT_METHODS,
  FiscalPaymentMethodDef,
  mapSalePaymentsToFiscal,
  getPaymentMethodDisplay
} from '../utils/fiscalPayments';
import { formatVeDateTime } from '../utils/veDate';
import { computeCajaClosingSummary, resolveDeclaredBsToUsd } from '../utils/cashClosing';

interface ExtraFiscalPaymentLine {
  code: string;
  key: string;
  label: string;
  currency: 'BS' | 'USD';
  allowCurrencyToggle?: boolean;
  requiresFlag50?: boolean;
  amount: string;
  reference: string;
}

interface PosViewProps {
  products: Product[];
  customers: Customer[];
  employees: Employee[];
  settings: Settings;
  currentUser?: Employee | null;
  onUpdateExchangeRate?: (rate: number) => Promise<void>;
  onSaleComplete: (sale: Sale, printMode?: 'fiscal' | 'thermal') => void;
  onRefresh?: () => void;
}

interface CartItem {
  product: Product;
  quantity: number;
}

export const PosView: React.FC<PosViewProps> = ({
  products,
  customers,
  employees,
  settings,
  currentUser,
  onSaleComplete,
  onRefresh
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number>(1);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<number>(() => currentUser?.id || employees[0]?.id || 1);
  const [discount, setDiscount] = useState<string>('0');

  useEffect(() => {
    if (currentUser?.id) {
      setSelectedEmployeeId(currentUser.id);
    } else if (employees.length > 0 && !employees.some(e => e.id === selectedEmployeeId)) {
      const firstActive = employees.find(e => e.active !== 0) || employees[0];
      if (firstActive) setSelectedEmployeeId(firstActive.id);
    }
  }, [currentUser?.id, employees]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Local customers list state & Quick Registration
  const [customersList, setCustomersList] = useState<Customer[]>(customers);

  useEffect(() => {
    setCustomersList(customers);
  }, [customers]);

  const [showNewCustomerModal, setShowNewCustomerModal] = useState(false);
  const [newCustIdType, setNewCustIdType] = useState('V-');
  const [newCustIdNum, setNewCustIdNum] = useState('');
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustEmail, setNewCustEmail] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');
  const [newCustCreditLimit, setNewCustCreditLimit] = useState('0');
  const [newCustCreditDays, setNewCustCreditDays] = useState('30');
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);
  const [customerSuccessToast, setCustomerSuccessToast] = useState<string | null>(null);

  const handleSaveNewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustName.trim()) {
      alert('Por favor ingrese el nombre del cliente.');
      return;
    }

    setIsSavingCustomer(true);
    try {
      const fullId = newCustIdNum.trim() ? `${newCustIdType}${newCustIdNum.trim()}` : '';
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_number: fullId,
          name: newCustName.trim(),
          phone: newCustPhone.trim(),
          email: newCustEmail.trim(),
          address: newCustAddress.trim(),
          credit_limit: Number(newCustCreditLimit) || 0,
          credit_days: Number(newCustCreditDays) || 30
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al registrar cliente');

      const created: Customer = data.customer || {
        id: data.id,
        id_number: fullId,
        name: newCustName.trim(),
        phone: newCustPhone.trim(),
        email: newCustEmail.trim(),
        address: newCustAddress.trim(),
        credit_limit: Number(newCustCreditLimit) || 0,
        current_debt: 0,
        credit_days: Number(newCustCreditDays) || 30,
        notes: ''
      };

      setCustomersList(prev => {
        const exists = prev.some(c => c.id === created.id);
        return exists ? prev : [...prev, created];
      });
      setSelectedCustomerId(created.id);

      setNewCustIdNum('');
      setNewCustName('');
      setNewCustPhone('');
      setNewCustEmail('');
      setNewCustAddress('');
      setNewCustCreditLimit('0');
      setNewCustCreditDays('30');
      setShowNewCustomerModal(false);

      if (onRefresh) onRefresh();

      setCustomerSuccessToast(`✓ Cliente "${created.name}" registrado y seleccionado para esta venta`);
      setTimeout(() => setCustomerSuccessToast(null), 3500);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setIsSavingCustomer(false);
    }
  };

  // Prolago Multi-currency cashier state (sincronizado con ACLAS PP9-PLUS 01..24)
  const [saleType, setSaleType] = useState<'CONTADO' | 'CREDITO'>('CONTADO');
  const [payCashUsd, setPayCashUsd] = useState<string>('');          // 14: DIVISAS
  const [payCashBs, setPayCashBs] = useState<string>('');            // 01: EFECTIVO (Bs)
  const [payCardBs, setPayCardBs] = useState<string>('');            // 04: T. DEBITO
  const [refCard, setRefCard] = useState<string>('');
  const [payTCreditoBs, setPayTCreditoBs] = useState<string>('');    // 03: T. CREDITO
  const [refTCredito, setRefTCredito] = useState<string>('');
  const [payBiopagoBs, setPayBiopagoBs] = useState<string>('');      // 06: BIOPAGO
  const [refBiopago, setRefBiopago] = useState<string>('');
  const [payPagoMovilBs, setPayPagoMovilBs] = useState<string>('');  // 07: PAGO MOVIL
  const [refPagoMovil, setRefPagoMovil] = useState<string>('');
  const [payTranBancariaBs, setPayTranBancariaBs] = useState<string>(''); // 08: TRAN. BANCARIA
  const [refTranBancaria, setRefTranBancaria] = useState<string>('');
  const [payZelleUsd, setPayZelleUsd] = useState<string>('');        // Zelle ($ USD -> 14 DIVISAS)
  const [refZelle, setRefZelle] = useState<string>('');
  const [payCreditUsd, setPayCreditUsd] = useState<string>('');      // 10: CREDITO
  const [extraFiscalPayments, setExtraFiscalPayments] = useState<ExtraFiscalPaymentLine[]>([]);
  const [showOtherFiscalMethods, setShowOtherFiscalMethods] = useState<boolean>(false);
  const [creditDays, setCreditDays] = useState<number>(15);
  const [changeCurrency, setChangeCurrency] = useState<'USD' | 'BS'>('USD');
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState<boolean>(false);
  const [showMobileCart, setShowMobileCart] = useState<boolean>(false);
  const [showProductImages, setShowProductImages] = useState<boolean>(true);

  // Historial de Ventas y Anulaciones (Notas de Crédito SENIAT)
  const [showSalesHistoryModal, setShowSalesHistoryModal] = useState<boolean>(false);
  const [salesHistorySearch, setSalesHistorySearch] = useState<string>('');
  const [recentSalesList, setRecentSalesList] = useState<any[]>([]);
  const [isLoadingSalesHistory, setIsLoadingSalesHistory] = useState<boolean>(false);
  const [saleToVoid, setSaleToVoid] = useState<any | null>(null);
  const [voidReason, setVoidReason] = useState<string>('Devolución de mercancía');
  const [isVoidingSale, setIsVoidingSale] = useState<boolean>(false);
  const [posTargetFiscalNumber, setPosTargetFiscalNumber] = useState<string>('');

  const fetchRecentSales = async () => {
    setIsLoadingSalesHistory(true);
    try {
      const res = await fetch('/api/sales');
      if (res.ok) {
        const data = await res.json();
        setRecentSalesList(data);
      }
    } catch (err) {
      console.warn('Error fetching sales history:', err);
    } finally {
      setIsLoadingSalesHistory(false);
    }
  };

  const handleOpenSalesHistory = () => {
    fetchRecentSales();
    setShowSalesHistoryModal(true);
  };

  const handleExecuteVoidSale = async (sale: any) => {
    if (!sale) return;
    setIsVoidingSale(true);
    try {
      // 1. Llamar al backend para anular la venta y reponer inventario
      const res = await fetch(`/api/sales/${sale.id}/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: voidReason || 'Devolución de mercancía',
          employeeId: currentUser?.id || selectedEmployeeId || employees[0]?.id || 1
        })
      });
      let data: any = null;
      try {
        data = await res.json();
      } catch (e) {
        throw new Error(`Error en el servidor (${res.status}): Verifique que el servicio esté activo.`);
      }
      if (!res.ok) throw new Error(data?.error || 'Error al anular la venta');

      const voidedSale = data.sale;

      // 2. Transmitir Nota de Crédito a la impresora fiscal física en localhost:9095
      try {
        const LOCAL_BRIDGE = 'http://127.0.0.1:9095';
        const effectiveRate = Number(voidedSale.exchange_rate || rate || 889.58);
        const printerPort = settings?.fiscal_printer_port || 'USB';

        const creditPayload = {
          originalInvoiceNumber: posTargetFiscalNumber || voidedSale.fiscal_invoice_number || voidedSale.invoice_number,
          originalPrinterSerial: voidedSale.fiscal_serial || 'ACLAS-PP9',
          originalInvoiceDate: voidedSale.created_at,
          port: printerPort,
          model: settings?.fiscal_printer_model || 'ACLAS PP9 - PLUS',
          client: {
            name: voidedSale.customer_name || 'CONSUMIDOR FINAL',
            ci: voidedSale.customer_id_number || 'V-00000000',
            address: 'ARENALES, TORRES, LARA',
            phone: ''
          },
          items: mapSaleItemsToFiscal(voidedSale.items || [], effectiveRate),
          total: Number(voidedSale.total || 0) * effectiveRate,
          exchangeRate: effectiveRate,
          isConvertedToVes: true,
          cashierName: voidedSale.employee_name || currentUser?.name || '',
          reason: voidReason || 'DEVOLUCION DE MERCANCIA'
        };

        const ncRes = await fetch(`${LOCAL_BRIDGE}/api/fiscal/credit-note`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(creditPayload),
          signal: AbortSignal.timeout(35000)
        });

        let ncData: any = null;
        try {
          ncData = await ncRes.json();
        } catch (e) {
          ncData = { success: false, error: 'Respuesta inválida del puente fiscal local' };
        }
        if (ncRes.ok && ncData.success) {
          const ncNum = ncData.creditNoteNumber || ncData.fiscalInvoiceNumber || '';
          const ncSerial = ncData.printerSerial || 'ACLAS-PP9';
          await fetch(`/api/sales/${sale.id}/credit-note-confirm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              credit_note_number: ncNum,
              credit_note_serial: ncSerial
            })
          }).catch(console.warn);

          showPosNotification(`✓ Nota de Crédito #${ncNum} emitida en ACLAS PP9-PLUS y mercancía devuelta al inventario`, 'success');
        } else {
          showPosNotification(`Venta anulada en sistema. Aviso impresora: ${ncData.error || 'Verifique el puente fiscal'}`, 'error');
        }
      } catch (fErr: any) {
        showPosNotification(`Venta anulada en inventario. No se pudo conectar al puente fiscal (localhost:9095)`, 'error');
      }

      setSaleToVoid(null);
      fetchRecentSales();
      if (onRefresh) onRefresh();
    } catch (err: any) {
      showPosNotification(`Error al anular venta: ${err.message}`, 'error');
    } finally {
      setIsVoidingSale(false);
    }
  };

  const rate = settings?.exchange_rate || 85.0;

  // =========================================================================
  // CAJA (CASH REGISTER) MULTI-TERMINAL STATE DIRECTLY IN POS (VENTAS)
  // =========================================================================
  const [cajasAbiertas, setCajasAbiertas] = useState<Caja[]>([]);
  const [cajasOcupadasNombres, setCajasOcupadasNombres] = useState<string[]>([]);
  const [selectedCajaId, setSelectedCajaId] = useState<number | null>(null);
  const [showPosOpenModal, setShowPosOpenModal] = useState(false);
  const [showPosCloseModal, setShowPosCloseModal] = useState(false);
  const [showPosTicketModal, setShowPosTicketModal] = useState(false);
  const [cajaTicket, setCajaTicket] = useState<Caja | null>(null);
  const [posActionLoading, setPosActionLoading] = useState(false);
  const [posToast, setPosToast] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Form states for Apertura de Caja in POS
  const [posOpenNombre, setPosOpenNombre] = useState('Caja 1');
  const [posOpenUsd, setPosOpenUsd] = useState('100.00');
  const [posOpenBs, setPosOpenBs] = useState((100 * (settings?.exchange_rate || 85.0)).toFixed(2));
  const [posOpenEmpleadoId, setPosOpenEmpleadoId] = useState<number>(1);
  const [posOpenNotes, setPosOpenNotes] = useState('');

  // Form states for Cierre de Caja in POS (en Bs. y $ USD reales)
  const [posCloseDecEfectivoBs, setPosCloseDecEfectivoBs] = useState('');
  const [posCloseDecEfectivoDivisas, setPosCloseDecEfectivoDivisas] = useState('');
  const [posCloseDecZelle, setPosCloseDecZelle] = useState('0.00');
  const [posCloseDecPagoMovilBs, setPosCloseDecPagoMovilBs] = useState('0.00');
  const [posCloseDecPuntoBs, setPosCloseDecPuntoBs] = useState('0.00');
  const [posCloseNotes, setPosCloseNotes] = useState('');

  const currentActiveCaja = useMemo(() => {
    return cajasAbiertas.find(c => c.id === selectedCajaId) || null;
  }, [cajasAbiertas, selectedCajaId]);

  const posClosingSummary = useMemo(
    () => computeCajaClosingSummary(currentActiveCaja, settings?.exchange_rate || currentActiveCaja?.tasa_bcv_apertura || 1),
    [currentActiveCaja, settings?.exchange_rate]
  );

  const expectedEfectivoPos = posClosingSummary.esperadoEfTotalUsd;
  const posCashTouched = posCloseDecEfectivoBs !== '' || posCloseDecEfectivoDivisas !== '';
  const posDecEfBsNum = Math.max(0, parseFloat(posCloseDecEfectivoBs) || 0);
  const posDecEfDivNum = Math.max(0, parseFloat(posCloseDecEfectivoDivisas) || 0);
  const posDecEfBsUsdEquiv = resolveDeclaredBsToUsd(
    posDecEfBsNum,
    posClosingSummary.esperadoEfBs,
    posClosingSummary.esperadoEfBsUsd,
    posClosingSummary.rate
  );
  const posTotalDecEfectivoUsd = Number((posDecEfDivNum + posDecEfBsUsdEquiv).toFixed(2));
  const posDecPmUsdEquiv = Number(resolveDeclaredBsToUsd(
    Math.max(0, parseFloat(posCloseDecPagoMovilBs) || 0),
    posClosingSummary.esperadoPmBs,
    posClosingSummary.esperadoPmUsd,
    posClosingSummary.rate
  ).toFixed(2));
  const posDecPuntoUsdEquiv = Number(resolveDeclaredBsToUsd(
    Math.max(0, parseFloat(posCloseDecPuntoBs) || 0),
    posClosingSummary.esperadoPuntoBs,
    posClosingSummary.esperadoPuntoUsd,
    posClosingSummary.rate
  ).toFixed(2));
  const difCierrePos = !posCashTouched ? 0 : Number((posTotalDecEfectivoUsd - expectedEfectivoPos).toFixed(2));
  const difCierrePosBs = Number((difCierrePos * posClosingSummary.rate).toFixed(2));

  const showPosNotification = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setPosToast({ text, type });
    setTimeout(() => setPosToast(null), 4500);
  };

  // =========================================================================
  // ESTADO Y SONDEO EN TIEMPO REAL DEL AGENTE FISCAL BRIDGE (ACLAS PP9-PLUS)
  // =========================================================================
  const [fiscalBridgeStatus, setFiscalBridgeStatus] = useState<{
    online: boolean;
    loading: boolean;
    info?: any;
    error?: string;
  }>({ online: false, loading: true });
  const [showFiscalDiagnosticModal, setShowFiscalDiagnosticModal] = useState(false);
  const [fiscalDiagnosticLoading, setFiscalDiagnosticLoading] = useState(false);
  const [fiscalTestResult, setFiscalTestResult] = useState<any>(null);
  const [selectedFiscalPort, setSelectedFiscalPort] = useState<string>(() => {
    return settings?.fiscal_printer_port || 'USB';
  });

  const checkFiscalBridge = async () => {
    try {
      // 1. Sondeo directo ultra-rápido en PC local (localhost:9095)
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      try {
        const directRes = await fetch('http://127.0.0.1:9095/api/status', {
          signal: controller.signal,
          headers: { 'Accept': 'application/json' }
        });
        clearTimeout(timeoutId);
        if (directRes.ok) {
          const directData = await directRes.json();
          setFiscalBridgeStatus({ online: true, loading: false, info: directData });
          if (directData.assignedPort && (!selectedFiscalPort || selectedFiscalPort === 'USB')) {
            // Keep USB as default if that's what's set
          }
          return;
        }
      } catch (directErr) {
        clearTimeout(timeoutId);
      }

      // 2. Fallback a través del backend (/api/fiscal/status)
      const backRes = await fetch('/api/fiscal/status');
      const backData = await backRes.json();
      if (backData.online) {
        setFiscalBridgeStatus({ online: true, loading: false, info: backData });
      } else {
        setFiscalBridgeStatus({
          online: false,
          loading: false,
          error: backData.message || 'Puente fiscal no responde en localhost:9095'
        });
      }
    } catch (err: any) {
      setFiscalBridgeStatus({ online: false, loading: false, error: 'Puente cerrado' });
    }
  };

  useEffect(() => {
    checkFiscalBridge();
    const interval = setInterval(checkFiscalBridge, 8000);
    return () => clearInterval(interval);
  }, []);

  const handleTestFiscalPing = async () => {
    setFiscalDiagnosticLoading(true);
    setFiscalTestResult(null);
    try {
      const targetPort = selectedFiscalPort || settings?.fiscal_printer_port || 'USB';
      let data = null;

      // 1. Probar directamente contra el puente en localhost (PC de caja física)
      try {
        const directTest = await fetch('http://127.0.0.1:9095/api/fiscal/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'ACLAS PP9 - PLUS',
            port: targetPort
          }),
          signal: AbortSignal.timeout(8000)
        });
        if (directTest.ok) {
          data = await directTest.json();
        }
      } catch (e) {
        // Fallback al backend
      }

      // 2. Si no respondió directo, consultar a través del backend
      if (!data) {
        const res = await fetch('/api/fiscal/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port: targetPort })
        });
        data = await res.json();
      }

      setFiscalTestResult(data);
      if (data.success) {
        showPosNotification('✓ Comunicación con ACLAS PP9-PLUS verificada con éxito', 'success');
        checkFiscalBridge();
      } else {
        showPosNotification(`⚠️ Aviso fiscal: ${data.error || data.message}`, 'error');
      }
    } catch (err: any) {
      showPosNotification(`Error de comunicación: ${err.message}`, 'error');
    } finally {
      setFiscalDiagnosticLoading(false);
    }
  };

  const handleOpenDrawerFiscal = async () => {
    try {
      let data = null;
      try {
        const localRes = await fetch('http://127.0.0.1:9095/api/fiscal/open-drawer', {
          method: 'POST',
          signal: AbortSignal.timeout(3000)
        });
        if (localRes.ok) data = await localRes.json();
      } catch {}

      if (!data) {
        const res = await fetch('/api/fiscal/open-drawer', { method: 'POST' });
        data = await res.json();
      }

      if (data.success) {
        showPosNotification('✓ Pulso enviado: Gaveta de dinero abierta', 'success');
      } else {
        showPosNotification(data.error || 'No se pudo abrir la gaveta', 'error');
      }
    } catch (err: any) {
      showPosNotification(err.message, 'error');
    }
  };

  const [fiscalReportLoading, setFiscalReportLoading] = useState<'x' | 'z' | null>(null);

  const handleExecuteFiscalReport = async (type: 'x' | 'z') => {
    if (type === 'z') {
      if (!window.confirm('¿Está seguro de emitir el REPORTE Z de Cierre Fiscal Diario? Esta acción grabará las ventas en la memoria fiscal del SENIAT y cerrará la jornada del día.')) {
        return;
      }
    }
    setFiscalReportLoading(type);
    try {
      const targetPort = selectedFiscalPort || settings?.fiscal_printer_port || 'USB';
      let data = null;

      // 1. Probar directamente contra el puente fiscal en localhost (PC de caja física)
      try {
        const localRes = await fetch(`http://127.0.0.1:9095/api/fiscal/report-${type}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'ACLAS PP9 - PLUS',
            port: targetPort
          }),
          signal: AbortSignal.timeout(type === 'z' ? 35000 : 20000)
        });
        if (localRes.ok) {
          data = await localRes.json();
        } else {
          const errData = await localRes.json();
          throw new Error(errData.error || errData.message || 'Error en hardware fiscal');
        }
      } catch (localErr: any) {
        console.warn(`Local bridge direct call error for report-${type}:`, localErr);
        if (localErr.message && !localErr.message.includes('Failed to fetch')) {
          throw localErr;
        }
      }

      // 2. Si no respondió directo, consultar a través del backend
      if (!data) {
        const res = await fetch(`/api/fiscal/report-${type}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port: targetPort })
        });
        data = await res.json();
      }

      if (data.success) {
        showPosNotification(data.message || `✓ Reporte ${type.toUpperCase()} emitido exitosamente por la ACLAS PP9-PLUS`, 'success');
        checkFiscalBridge();
      } else {
        showPosNotification(`⚠️ Aviso fiscal: ${data.error || data.message}`, 'error');
      }
    } catch (err: any) {
      showPosNotification(`Error emitiendo Reporte ${type.toUpperCase()}: ${err.message}`, 'error');
    } finally {
      setFiscalReportLoading(null);
    }
  };

  const fetchCajasPos = async () => {
    try {
      const res = await fetch('/api/cajas/estado');
      if (res.ok) {
        const data = await res.json();
        const abiertas: Caja[] = data.cajas_abiertas || [];
        setCajasAbiertas(abiertas);
        setCajasOcupadasNombres(data.cajas_ocupadas_nombres || []);

        const savedId = localStorage.getItem('pos_active_caja_id');
        if (savedId) {
          const numId = Number(savedId);
          const found = abiertas.find(c => c.id === numId);
          if (found) {
            setSelectedCajaId(found.id);
            return;
          }
        }

        if (abiertas.length === 1) {
          setSelectedCajaId(abiertas[0].id);
          localStorage.setItem('pos_active_caja_id', String(abiertas[0].id));
        } else if (abiertas.length === 0) {
          setSelectedCajaId(null);
          localStorage.removeItem('pos_active_caja_id');
        }
      }
    } catch (err) {
      console.error('Error al sincronizar estado de cajas en POS:', err);
    }
  };

  useEffect(() => {
    fetchCajasPos();
  }, []);

  const handleOpenPosAbrir = () => {
    const ocupadas = cajasOcupadasNombres || [];
    let suggested = 'Caja 1';
    if (ocupadas.includes('Caja 1')) suggested = 'Caja 2';
    if (ocupadas.includes('Caja 1') && ocupadas.includes('Caja 2')) suggested = 'Caja 3';
    if (ocupadas.includes('Caja 1') && ocupadas.includes('Caja 2') && ocupadas.includes('Caja 3')) suggested = 'Caja 4';

    setPosOpenNombre(suggested);
    setPosOpenUsd('100.00');
    setPosOpenBs((100 * rate).toFixed(2));
    setPosOpenEmpleadoId(selectedEmployeeId || employees[0]?.id || 1);
    setPosOpenNotes('');
    setShowPosOpenModal(true);
  };

  const handleOpenPosCerrar = (caja: Caja) => {
    const sum = computeCajaClosingSummary(caja, settings?.exchange_rate || caja.tasa_bcv_apertura || 1);
    setPosCloseDecEfectivoBs('');
    setPosCloseDecEfectivoDivisas('');
    setPosCloseDecZelle(sum.esperadoZelleUsd.toFixed(2));
    setPosCloseDecPagoMovilBs(sum.esperadoPmBs.toFixed(2));
    setPosCloseDecPuntoBs(sum.esperadoPuntoBs.toFixed(2));
    setPosCloseNotes('');
    setShowPosCloseModal(true);
  };

  const handleSwitchCaja = (cajaId: number) => {
    setSelectedCajaId(cajaId);
    localStorage.setItem('pos_active_caja_id', String(cajaId));
    const target = cajasAbiertas.find(c => c.id === cajaId);
    if (target) {
      showPosNotification(`Conectado a ${target.nombre_caja} (Turno #${target.numero} - ${target.usuario_apertura_nombre})`, 'info');
    }
  };

  const handleSubmitPosAbrir = async (e: React.FormEvent) => {
    e.preventDefault();
    setPosActionLoading(true);
    const emp = employees.find(x => x.id === posOpenEmpleadoId) || employees[0];

    try {
      const res = await fetch('/api/cajas/abrir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombre_caja: posOpenNombre,
          monto_apertura_usd: parseFloat(posOpenUsd) || 0,
          monto_apertura_bs: parseFloat(posOpenBs) || 0,
          observaciones: posOpenNotes,
          employee_id: emp?.id || 1,
          employee_name: emp?.name || 'Cajero'
        })
      });

      const data = await res.json();
      if (res.ok) {
        setShowPosOpenModal(false);
        setSelectedCajaId(data.caja.id);
        localStorage.setItem('pos_active_caja_id', String(data.caja.id));
        showPosNotification(`¡${data.caja.nombre_caja} abierta con éxito! Turno #${data.caja.numero} por ${emp?.name || 'Cajero'}`, 'success');
        await fetchCajasPos();
      } else {
        showPosNotification(data.detail || data.error || 'Error al abrir caja', 'error');
      }
    } catch (err: any) {
      showPosNotification(err.message || 'Error de conexión al abrir caja', 'error');
    } finally {
      setPosActionLoading(false);
    }
  };

  const handleSubmitPosCierre = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentActiveCaja) return;
    setPosActionLoading(true);

    try {
      const res = await fetch('/api/cajas/cerrar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caja_id: currentActiveCaja.id,
          declarado_efectivo_bs: posDecEfBsNum,
          declarado_efectivo_divisas: posDecEfDivNum,
          declarado_efectivo: posTotalDecEfectivoUsd,
          declarado_zelle: parseFloat(posCloseDecZelle) || 0,
          declarado_pagomovil_bs: Math.max(0, parseFloat(posCloseDecPagoMovilBs) || 0),
          declarado_pagomovil: posDecPmUsdEquiv,
          declarado_punto_bs: Math.max(0, parseFloat(posCloseDecPuntoBs) || 0),
          declarado_punto: posDecPuntoUsdEquiv,
          observaciones: posCloseNotes,
          usuario_cierre_id: currentActiveCaja.usuario_apertura_id,
          usuario_cierre_nombre: currentActiveCaja.usuario_apertura_nombre
        })
      });

      const data = await res.json();
      if (res.ok) {
        setShowPosCloseModal(false);
        localStorage.removeItem('pos_active_caja_id');
        setSelectedCajaId(null);
        showPosNotification(`¡Turno #${data.caja.numero} de ${data.caja.nombre_caja} cerrado con éxito!`, 'success');
        await fetchCajasPos();
        setCajaTicket(data.caja);
        setShowPosTicketModal(true);
      } else {
        showPosNotification(data.detail || data.error || 'Error al cerrar caja', 'error');
      }
    } catch (err: any) {
      showPosNotification(err.message || 'Error al procesar el cierre de caja', 'error');
    } finally {
      setPosActionLoading(false);
    }
  };

  // Categories list matching mockup
  const categories = useMemo(() => {
    const rawCategories = Array.from(new Set(products.map(p => p.category))).filter(Boolean);
    const standardOrder = ['Antibióticos', 'Analgésicos', 'Cuidado Personal', 'Vitaminas', 'Inyectables', 'Pediatría'];
    const rest = rawCategories.filter(c => !standardOrder.includes(c));
    return ['ALL', ...standardOrder.filter(c => rawCategories.includes(c)), ...rest];
  }, [products]);

  // Filtered products
  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      const q = search.toLowerCase();
      const matchSearch = 
        p.name.toLowerCase().includes(q) ||
        (p.generic_name && p.generic_name.toLowerCase().includes(q)) ||
        (p.code && p.code.toLowerCase().includes(q)) ||
        (p.laboratory && p.laboratory.toLowerCase().includes(q));
      const matchCat = selectedCategory === 'ALL' || p.category === selectedCategory;
      return matchSearch && matchCat;
    });
  }, [products, search, selectedCategory]);

  const selectedCustomer = customersList.find(c => c.id === selectedCustomerId) || customers.find(c => c.id === selectedCustomerId);

  // Financial calculations
  const subtotal = cart.reduce((acc, item) => acc + item.product.selling_price * item.quantity, 0);
  const taxUsd = cart.reduce((acc, item) => {
    if (item.product.has_iva === 1) {
      const pct = item.product.iva_percent ?? 16.0;
      return acc + (item.product.selling_price * item.quantity * (pct / 100));
    }
    return acc;
  }, 0);
  const numDiscount = Number(discount) || 0;
  const totalUsd = Math.max(0, subtotal + taxUsd - numDiscount);
  const totalBs = totalUsd * rate;

  // Multi-currency real-time calculations (ACLAS PP9-PLUS 01..24)
  const numPayCashUsd = parseFloat(payCashUsd) || 0;
  const numPayZelleUsd = parseFloat(payZelleUsd) || 0;
  const numPayCreditUsd = parseFloat(payCreditUsd) || 0;

  const numPayPagoMovilBs = parseFloat(payPagoMovilBs) || 0;
  const eqPagoMovilUsd = numPayPagoMovilBs > 0 ? numPayPagoMovilBs / rate : 0;

  const numPayTranBancariaBs = parseFloat(payTranBancariaBs) || 0;
  const eqTranBancariaUsd = numPayTranBancariaBs > 0 ? numPayTranBancariaBs / rate : 0;

  const numPayCardBs = parseFloat(payCardBs) || 0;
  const eqCardUsd = numPayCardBs > 0 ? numPayCardBs / rate : 0;

  const numPayTCreditoBs = parseFloat(payTCreditoBs) || 0;
  const eqTCreditoUsd = numPayTCreditoBs > 0 ? numPayTCreditoBs / rate : 0;

  const numPayBiopagoBs = parseFloat(payBiopagoBs) || 0;
  const eqBiopagoUsd = numPayBiopagoBs > 0 ? numPayBiopagoBs / rate : 0;

  const numPayCashBs = parseFloat(payCashBs) || 0;
  const eqCashBsUsd = numPayCashBs > 0 ? numPayCashBs / rate : 0;

  const extraPaymentsUsd = extraFiscalPayments.reduce((acc, item) => {
    const val = parseFloat(item.amount) || 0;
    if (val <= 0) return acc;
    return acc + (item.currency === 'USD' ? val : val / rate);
  }, 0);

  const totalPaidUsd =
    numPayCashUsd +
    numPayZelleUsd +
    numPayCreditUsd +
    eqPagoMovilUsd +
    eqTranBancariaUsd +
    eqCardUsd +
    eqTCreditoUsd +
    eqBiopagoUsd +
    eqCashBsUsd +
    extraPaymentsUsd;
  const totalPaidBs = totalPaidUsd * rate;

  const diffUsd = totalUsd - totalPaidUsd;
  const diffBs = diffUsd * rate;

  const remainingUsd = diffUsd > 0.009 ? diffUsd : 0;
  const remainingBs = remainingUsd * rate;

  const changeUsd = diffUsd < -0.009 ? Math.abs(diffUsd) : 0;
  const changeBs = changeUsd * rate;

  // Quantity in cart map
  const cartQuantityMap = useMemo(() => {
    const map: Record<number, number> = {};
    cart.forEach(item => {
      map[item.product.id] = item.quantity;
    });
    return map;
  }, [cart]);

  // Cart operations
  const addToCart = (product: Product) => {
    if (product.total_stock <= 0) {
      alert(`¡"${product.name}" está agotado en inventario!`);
      return;
    }

    setCart(prev => {
      const existing = prev.find(item => item.product.id === product.id);
      if (existing) {
        if (existing.quantity >= product.total_stock) {
          alert(`Stock máximo disponible alcanzado: ${product.total_stock} unidades.`);
          return prev;
        }
        return prev.map(item =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [...prev, { product, quantity: 1 }];
    });
  };

  const updateQuantity = (productId: number, qty: number) => {
    if (qty <= 0) {
      removeFromCart(productId);
      return;
    }
    const prod = products.find(p => p.id === productId);
    if (prod && qty > prod.total_stock) {
      alert(`Stock máximo disponible: ${prod.total_stock}`);
      return;
    }
    setCart(prev =>
      prev.map(item =>
        item.product.id === productId ? { ...item, quantity: qty } : item
      )
    );
  };

  const removeFromCart = (productId: number) => {
    setCart(prev => prev.filter(item => item.product.id !== productId));
  };

  type PrimaryMethodSlot =
    | 'cashUsd'
    | 'zelleUsd'
    | 'pagoMovilBs'
    | 'tranBancariaBs'
    | 'cardBs'
    | 'tCreditoBs'
    | 'biopagoBs'
    | 'cashBs'
    | 'creditUsd';

  const getPrimaryOthersUsd = (exclude?: PrimaryMethodSlot, excludeExtraCode?: string) => {
    let othersUsd = 0;
    if (exclude !== 'cashUsd') othersUsd += numPayCashUsd;
    if (exclude !== 'zelleUsd') othersUsd += numPayZelleUsd;
    if (exclude !== 'pagoMovilBs') othersUsd += eqPagoMovilUsd;
    if (exclude !== 'tranBancariaBs') othersUsd += eqTranBancariaUsd;
    if (exclude !== 'cardBs') othersUsd += eqCardUsd;
    if (exclude !== 'tCreditoBs') othersUsd += eqTCreditoUsd;
    if (exclude !== 'biopagoBs') othersUsd += eqBiopagoUsd;
    if (exclude !== 'cashBs') othersUsd += eqCashBsUsd;
    if (exclude !== 'creditUsd') othersUsd += numPayCreditUsd;

    for (const item of extraFiscalPayments) {
      if (excludeExtraCode && item.code === excludeExtraCode) continue;
      const val = parseFloat(item.amount) || 0;
      if (val > 0) {
        othersUsd += item.currency === 'USD' ? val : val / rate;
      }
    }
    return othersUsd;
  };

  const assignRemainingToMethod = (method: PrimaryMethodSlot) => {
    const othersUsd = getPrimaryOthersUsd(method);
    const remaining = Math.max(0, Math.round((totalUsd - othersUsd) * 100) / 100);
    const remainingInBs = Math.max(0, Math.round((remaining * rate) * 100) / 100);

    if (method === 'cashUsd') setPayCashUsd(remaining > 0 ? remaining.toFixed(2) : '');
    else if (method === 'zelleUsd') setPayZelleUsd(remaining > 0 ? remaining.toFixed(2) : '');
    else if (method === 'pagoMovilBs') setPayPagoMovilBs(remainingInBs > 0 ? remainingInBs.toFixed(2) : '');
    else if (method === 'tranBancariaBs') setPayTranBancariaBs(remainingInBs > 0 ? remainingInBs.toFixed(2) : '');
    else if (method === 'cardBs') setPayCardBs(remainingInBs > 0 ? remainingInBs.toFixed(2) : '');
    else if (method === 'tCreditoBs') setPayTCreditoBs(remainingInBs > 0 ? remainingInBs.toFixed(2) : '');
    else if (method === 'biopagoBs') setPayBiopagoBs(remainingInBs > 0 ? remainingInBs.toFixed(2) : '');
    else if (method === 'cashBs') setPayCashBs(remainingInBs > 0 ? remainingInBs.toFixed(2) : '');
    else if (method === 'creditUsd') setPayCreditUsd(remaining > 0 ? remaining.toFixed(2) : '');
  };

  const assignRemainingToExtraMethod = (code: string) => {
    const target = extraFiscalPayments.find(e => e.code === code);
    if (!target) return;
    const othersUsd = getPrimaryOthersUsd(undefined, code);
    const remainingUsdVal = Math.max(0, Math.round((totalUsd - othersUsd) * 100) / 100);
    const remainingNative = target.currency === 'USD'
      ? remainingUsdVal
      : Math.max(0, Math.round((remainingUsdVal * rate) * 100) / 100);
    setExtraFiscalPayments(prev =>
      prev.map(e => (e.code === code ? { ...e, amount: remainingNative > 0 ? remainingNative.toFixed(2) : '' } : e))
    );
  };

  const toggleAddExtraFiscalMethod = (def: FiscalPaymentMethodDef) => {
    setExtraFiscalPayments(prev => {
      if (prev.some(p => p.code === def.code)) return prev;
      return [
        ...prev,
        {
          code: def.code,
          key: def.key,
          label: def.label,
          currency: def.defaultCurrency,
          allowCurrencyToggle: def.allowCurrencyToggle,
          requiresFlag50: def.requiresFlag50,
          amount: '',
          reference: ''
        }
      ];
    });
  };

  const removeExtraFiscalMethod = (code: string) => {
    setExtraFiscalPayments(prev => prev.filter(p => p.code !== code));
  };

  const resetAllPaymentInputs = () => {
    setPayCashUsd('');
    setPayZelleUsd('');
    setRefZelle('');
    setPayPagoMovilBs('');
    setRefPagoMovil('');
    setPayTranBancariaBs('');
    setRefTranBancaria('');
    setPayCardBs('');
    setRefCard('');
    setPayTCreditoBs('');
    setRefTCredito('');
    setPayBiopagoBs('');
    setRefBiopago('');
    setPayCashBs('');
    setPayCreditUsd('');
    setExtraFiscalPayments([]);
    setShowOtherFiscalMethods(false);
  };

  const assignAllToCredit = () => {
    resetAllPaymentInputs();
    setPayCreditUsd(totalUsd.toFixed(2));
  };

  const clearCart = () => {
    setCart([]);
    resetAllPaymentInputs();
    setDiscount('0');
    setErrorMsg('');
    setIsPaymentModalOpen(false);
  };

  const handleOpenCheckoutModal = () => {
    if (cart.length === 0) {
      alert('El carrito está vacío. Seleccione medicamentos del catálogo.');
      return;
    }

    if (!currentActiveCaja) {
      alert('⚠️ Para facturar debe abrir o tener una caja activa asignada en este terminal (ej: Caja 1 o Caja 2). Abriendo ventana de apertura...');
      handleOpenPosAbrir();
      return;
    }

    if (saleType === 'CREDITO') {
      if (!selectedCustomer || selectedCustomer.id === 1) {
        alert('Para emitir una factura a crédito, debe seleccionar un cliente registrado (no Consumidor Final).');
        return;
      }
      assignAllToCredit();
    } else {
      resetAllPaymentInputs();
    }
    setErrorMsg('');
    setIsPaymentModalOpen(true);
  };

  // Cobro Principal (Fiscal o Térmico)
  const handleExecuteCheckout = async (printMode: 'fiscal' | 'thermal' = 'fiscal') => {
    if (cart.length === 0) {
      setErrorMsg('El carrito está vacío');
      return;
    }

    if (!currentActiveCaja) {
      setErrorMsg('No hay una caja activa asignada a este terminal. Debe abrir una caja para cobrar.');
      handleOpenPosAbrir();
      return;
    }

    if (diffUsd > 0.009) {
      setErrorMsg(`Monto incompleto. Falta por cubrir: $${diffUsd.toFixed(2)} USD o Bs. ${diffBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} VES.`);
      return;
    }

    const isCredit = saleType === 'CREDITO' || numPayCreditUsd > 0;
    if (isCredit && (!selectedCustomer || selectedCustomer.id === 1)) {
      setErrorMsg('Para venta a crédito, debe seleccionar un cliente registrado.');
      return;
    }

    const paymentsToSave: SalePayment[] = [];
    if (numPayCashUsd > 0) {
      paymentsToSave.push({
        payment_method: 'DIVISAS',
        currency: 'USD',
        amount: numPayCashUsd,
        amount_usd: numPayCashUsd,
        amount_bs: numPayCashUsd * rate,
        reference: ''
      });
    }
    if (numPayCashBs > 0) {
      paymentsToSave.push({
        payment_method: 'EFECTIVO',
        currency: 'BS',
        amount: numPayCashBs,
        amount_usd: eqCashBsUsd,
        amount_bs: numPayCashBs,
        reference: ''
      });
    }
    if (numPayCardBs > 0) {
      paymentsToSave.push({
        payment_method: 'T_DEBITO',
        currency: 'BS',
        amount: numPayCardBs,
        amount_usd: eqCardUsd,
        amount_bs: numPayCardBs,
        reference: refCard
      });
    }
    if (numPayTCreditoBs > 0) {
      paymentsToSave.push({
        payment_method: 'T_CREDITO',
        currency: 'BS',
        amount: numPayTCreditoBs,
        amount_usd: eqTCreditoUsd,
        amount_bs: numPayTCreditoBs,
        reference: refTCredito
      });
    }
    if (numPayBiopagoBs > 0) {
      paymentsToSave.push({
        payment_method: 'BIOPAGO',
        currency: 'BS',
        amount: numPayBiopagoBs,
        amount_usd: eqBiopagoUsd,
        amount_bs: numPayBiopagoBs,
        reference: refBiopago
      });
    }
    if (numPayPagoMovilBs > 0) {
      paymentsToSave.push({
        payment_method: 'PAGO_MOVIL',
        currency: 'BS',
        amount: numPayPagoMovilBs,
        amount_usd: eqPagoMovilUsd,
        amount_bs: numPayPagoMovilBs,
        reference: refPagoMovil
      });
    }
    if (numPayTranBancariaBs > 0) {
      paymentsToSave.push({
        payment_method: 'TRAN_BANCARIA',
        currency: 'BS',
        amount: numPayTranBancariaBs,
        amount_usd: eqTranBancariaUsd,
        amount_bs: numPayTranBancariaBs,
        reference: refTranBancaria
      });
    }
    if (numPayZelleUsd > 0) {
      paymentsToSave.push({
        payment_method: 'ZELLE_USD',
        currency: 'USD',
        amount: numPayZelleUsd,
        amount_usd: numPayZelleUsd,
        amount_bs: numPayZelleUsd * rate,
        reference: refZelle
      });
    }
    if (numPayCreditUsd > 0) {
      paymentsToSave.push({
        payment_method: 'CREDITO',
        currency: 'USD',
        amount: numPayCreditUsd,
        amount_usd: numPayCreditUsd,
        amount_bs: numPayCreditUsd * rate,
        reference: `Plazo: ${creditDays} días`
      });
    }
    for (const extra of extraFiscalPayments) {
      const val = parseFloat(extra.amount) || 0;
      if (val <= 0) continue;
      paymentsToSave.push({
        payment_method: extra.key,
        currency: extra.currency,
        amount: val,
        amount_usd: extra.currency === 'USD' ? val : val / rate,
        amount_bs: extra.currency === 'USD' ? val * rate : val,
        reference: extra.reference || ''
      });
    }

    if (paymentsToSave.length === 0) {
      setErrorMsg('Debe ingresar un monto en al menos un método de pago.');
      return;
    }

    setIsProcessing(true);
    setErrorMsg('');

    try {
      const payload = {
        cash_register_id: currentActiveCaja?.id || null,
        customer_id: selectedCustomerId,
        employee_id: selectedEmployeeId,
        sale_type: isCredit ? 'CREDIT' : 'CONTADO',
        payment_method: paymentsToSave.length === 1 ? paymentsToSave[0].payment_method : (isCredit ? 'CREDITO' : 'MIXED'),
        discount: numDiscount,
        tax: Number(taxUsd.toFixed(2)),
        exchange_rate: rate,
        change_currency: changeCurrency,
        change_amount: changeCurrency === 'USD' ? changeUsd : changeBs,
        payments: paymentsToSave,
        items: cart.map(i => ({
          product_id: i.product.id,
          unit_price: i.product.selling_price,
          quantity: i.quantity
        }))
      };

      const res = await fetch('/api/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al procesar la venta');

      let fullSale = await (await fetch(`/api/sales/${data.saleId}`)).json();

      // Transmisión directa a la impresora fiscal física en el puerto local 9095
      try {
        const LOCAL_BRIDGE = 'http://127.0.0.1:9095';
        const effectiveRate = Number(fullSale.exchange_rate || rate || 889.58);
        const printerPort = settings?.fiscal_printer_port || 'USB';

        const selectedEmp = employees.find(e => e.id === selectedEmployeeId);
        const resolvedCashierName = fullSale.employee_name || selectedEmp?.name || currentUser?.name || '';

        const fiscalPayload = {
          receiptNumber: fullSale.invoice_number || fullSale.id,
          saleId: fullSale.id,
          port: printerPort,
          model: settings?.fiscal_printer_model || 'ACLAS PP9 - PLUS',
          cashierName: resolvedCashierName,
          client: {
            name: selectedCustomer?.name || 'CONSUMIDOR FINAL',
            ci: selectedCustomer?.id_number || 'V-00000000',
            address: 'ARENALES, TORRES, LARA',
            phone: ''
          },
          items: mapSaleItemsToFiscal(fullSale.items || [], effectiveRate),
          total: Number(fullSale.total || 0) * effectiveRate,
          exchangeRate: effectiveRate,
          isConvertedToVes: true,
          payments: mapSalePaymentsToFiscal(paymentsToSave, payload.payment_method, Number(fullSale.total || 0), effectiveRate)
        };

        const fiscalRes = await fetch(`${LOCAL_BRIDGE}/api/fiscal/invoice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(fiscalPayload),
          signal: AbortSignal.timeout(35000)
        });

        const fiscalData = await fiscalRes.json();
        if (fiscalRes.ok && fiscalData.success) {
          const fNum = fiscalData.fiscalInvoiceNumber || '';
          const fSer = fiscalData.printerSerial || 'ACLAS-PP9';
          fullSale.fiscal_invoice_number = fNum;
          fullSale.fiscal_serial = fSer;

          // Guardar correlativo real en servidor
          await fetch(`/api/sales/${data.saleId}/fiscal-confirm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fiscal_invoice_number: fNum,
              fiscal_serial: fSer
            })
          }).catch(console.warn);

          showPosNotification(`✓ Factura Fiscal #${fNum} emitida en ACLAS PP9-PLUS`, 'success');
        } else {
          showPosNotification(`⚠️ Venta guardada pero aviso fiscal: ${fiscalData.error || 'Error en impresora'}`, 'error');
        }
      } catch (fErr: any) {
        console.warn('Error emitiendo factura fiscal local:', fErr);
        showPosNotification('Venta guardada. No se pudo conectar a la impresora fiscal local (localhost:9095)', 'error');
      }

      setIsPaymentModalOpen(false);
      clearCart();
      fetchCajasPos();
      onSaleComplete(fullSale, 'fiscal');
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="bg-[#0f172a] text-slate-100 rounded-2xl p-3 sm:p-4 lg:p-5 space-y-3 shadow-2xl border border-slate-800">
      
      {/* ========================================================================= */}
      {/* 1. FILA SUPERIOR: TÍTULO DESPEJADO + CONTROLES OPERATIVOS EN 1 LÍNEA       */}
      {/* ========================================================================= */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-800">
        
        {/* Brand Title with Green Cross Icon */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#10b981] to-[#059669] flex items-center justify-center shadow-md shadow-emerald-950/40 shrink-0">
            <span className="text-white font-black text-lg leading-none select-none">✚</span>
          </div>
          <h1 className="text-lg sm:text-xl font-black tracking-tight text-white uppercase leading-none">
            VENTAS
          </h1>
        </div>

        {/* Controles compactos en una línea uniforme: Caja + Impresora + Ventas & Anulaciones */}
        <div className="flex items-center flex-wrap gap-2">
          {currentActiveCaja ? (
            <div className="flex items-center flex-wrap gap-1.5 bg-[#162032] border border-emerald-500/40 rounded-xl px-2.5 py-1.5 shadow-xs">
              <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span className="text-xs font-black text-white tracking-wide">
                {currentActiveCaja.nombre_caja}
              </span>
              <span className="text-[10px] bg-emerald-950/80 text-emerald-300 font-bold px-1.5 py-0.5 rounded border border-emerald-800">
                Turno #{currentActiveCaja.numero}
              </span>

              {/* Selector si hay más de 1 caja abierta en la farmacia */}
              {cajasAbiertas.length > 1 && (
                <select
                  value={currentActiveCaja.id}
                  onChange={(e) => handleSwitchCaja(Number(e.target.value))}
                  className="bg-[#0f172a] text-slate-200 text-[10px] font-bold py-0.5 px-1.5 rounded-lg border border-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer"
                  title="Cambiar caja activa en este terminal"
                >
                  {cajasAbiertas.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.nombre_caja} ({c.usuario_apertura_nombre})
                    </option>
                  ))}
                </select>
              )}

              {/* Botón Cerrar Caja */}
              <button
                type="button"
                onClick={() => handleOpenPosCerrar(currentActiveCaja)}
                className="ml-0.5 px-2.5 py-1 bg-rose-600/20 hover:bg-rose-600 border border-rose-500/40 hover:border-rose-600 text-rose-300 hover:text-white rounded-lg text-[11px] font-black transition-all flex items-center gap-1 cursor-pointer"
                title={`Cerrar turno de ${currentActiveCaja.nombre_caja} (${currentActiveCaja.usuario_apertura_nombre}) y emitir arqueo Z`}
              >
                <Lock className="w-3 h-3" />
                <span>Cerrar Caja</span>
              </button>

              {/* Botón Abrir otra caja si quedan libres */}
              {cajasOcupadasNombres.length < 4 && (
                <button
                  type="button"
                  onClick={handleOpenPosAbrir}
                  className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 cursor-pointer"
                  title="Abrir un terminal adicional (ej: Caja 2)"
                >
                  <Plus className="w-3 h-3 text-emerald-400" />
                  <span>Abrir otra</span>
                </button>
              )}
            </div>
          ) : (
            <div className="flex items-center flex-wrap gap-2">
              <button
                type="button"
                onClick={handleOpenPosAbrir}
                className="px-3.5 py-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black text-xs rounded-xl shadow-md flex items-center gap-1.5 border border-emerald-400/40 transition-all cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5 text-emerald-200" />
                <span>ABRIR CAJA</span>
              </button>

              {cajasAbiertas.length > 0 ? (
                <div className="flex items-center gap-1.5 bg-[#162032] border border-amber-500/40 rounded-xl px-2.5 py-1">
                  <span className="text-[10px] text-amber-300 font-bold">Conectar a:</span>
                  <select
                    onChange={(e) => handleSwitchCaja(Number(e.target.value))}
                    defaultValue=""
                    className="bg-[#0f172a] text-slate-200 text-[10px] font-bold py-0.5 px-1.5 rounded-lg border border-slate-700 focus:outline-none focus:border-amber-500 cursor-pointer"
                  >
                    <option value="" disabled>Seleccionar caja...</option>
                    {cajasAbiertas.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.nombre_caja} ({c.usuario_apertura_nombre} - #{c.numero})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <span className="text-[11px] text-amber-400/90 font-semibold bg-amber-950/40 border border-amber-800/40 px-2.5 py-1.5 rounded-xl">
                  ⚠️ Sin caja activa
                </span>
              )}
            </div>
          )}

          {/* INDICADOR COMPACTO DEL PUENTE FISCAL (ACLAS PP9-PLUS) */}
          <button
            type="button"
            onClick={() => setShowFiscalDiagnosticModal(true)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border transition-all cursor-pointer shadow-xs text-left ${
              fiscalBridgeStatus.online
                ? 'bg-[#121c2e] border-blue-500/50 hover:border-blue-400 text-blue-200'
                : 'bg-[#22171d] border-amber-500/40 hover:border-amber-400 text-amber-300'
            }`}
            title={
              fiscalBridgeStatus.online
                ? `Impresora Fiscal en línea • Serial: ${fiscalBridgeStatus.info?.printerSerial || 'ZZP0014899'} • Próx. Factura: #${fiscalBridgeStatus.info?.nextInvoiceNumber || '00016622'} (clic para diagnóstico)`
                : 'Impresora Fiscal desconectada (clic para abrir diagnóstico y ayuda)'
            }
          >
            <div className={`w-2 h-2 rounded-full shrink-0 ${
              fiscalBridgeStatus.online ? 'bg-blue-400 animate-pulse' : 'bg-amber-500'
            }`} />
            <span className="text-xs font-black text-white whitespace-nowrap">ACLAS PP9-PLUS</span>
            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase tracking-wider whitespace-nowrap ${
              fiscalBridgeStatus.online
                ? 'bg-blue-500/20 text-blue-300 border-blue-400/40'
                : 'bg-amber-500/20 text-amber-300 border-amber-400/40'
            }`}>
              {fiscalBridgeStatus.online
                ? `EN LÍNEA · #${fiscalBridgeStatus.info?.nextInvoiceNumber || 'OK'}`
                : 'DESCONECTADO'}
            </span>
          </button>

          {/* BOTÓN COMPACTO HISTORIAL DE VENTAS Y ANULACIONES */}
          <button
            type="button"
            onClick={handleOpenSalesHistory}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 bg-[#162032] hover:bg-[#1e293b] hover:border-slate-600 text-slate-200 transition cursor-pointer shadow-xs text-xs font-black whitespace-nowrap"
            title="Ver historial de ventas y emitir Notas de Crédito / Anulaciones SENIAT"
          >
            <Receipt className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Ventas & Anulaciones</span>
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. FILA DE BÚSQUEDA + MODO RÁPIDO (SIN FOTOS / CON FOTOS)                 */}
      {/* ========================================================================= */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-2xl">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Buscar medicamentos (nombre, código, principio activo)..."
              className="w-full bg-[#1e293b] border border-slate-700/80 rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500 transition font-medium"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 cursor-pointer"
                title="Limpiar búsqueda"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="text-[10px] font-bold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 px-2.5 py-2 rounded-xl border border-slate-700 transition cursor-pointer shrink-0"
            >
              Ver todos ({products.length})
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* View mode toggle: Sin fotos (Rapido) vs Con fotos */}
          <button
            type="button"
            onClick={() => setShowProductImages(prev => !prev)}
            className={`shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-bold transition flex items-center gap-1.5 border cursor-pointer ${
              showProductImages 
                ? 'bg-blue-600/20 text-blue-300 border-blue-500/40 hover:bg-blue-600/30' 
                : 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-600/30'
            }`}
            title={showProductImages ? 'Cambiar a modo rápido sin imágenes' : 'Ver productos con imágenes'}
          >
            <span>{showProductImages ? '🖼️ Con Fotos' : '⚡ Sin Fotos (Rápido)'}</span>
          </button>

          {/* Mobile Cart Button */}
          <button
            type="button"
            onClick={() => setShowMobileCart(true)}
            className="lg:hidden relative p-2 bg-emerald-600 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 shadow-md"
          >
            <ShoppingCart className="w-4 h-4" />
            {cart.length > 0 && (
              <span className="w-5 h-5 bg-rose-500 text-white rounded-full text-[10px] flex items-center justify-center font-black">
                {cart.reduce((a, b) => a + b.quantity, 0)}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 3. CATEGORY FILTER PILLS                                                  */}
      {/* ========================================================================= */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5 select-none">
        {categories.map(cat => {
          const isSelected = selectedCategory === cat;
          return (
            <button
              key={cat}
              onClick={() => {
                setSelectedCategory(cat);
                if (cat === 'ALL') setSearch('');
              }}
              className={`px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                isSelected
                  ? 'bg-[#10b981] text-white shadow-sm'
                  : 'bg-[#1e293b] text-slate-300 hover:bg-[#334155] hover:text-white border border-slate-700/60'
              }`}
            >
              {cat === 'ALL' ? 'Todos los Medicamentos' : cat}
            </button>
          );
        })}
      </div>

      {/* ========================================================================= */}
      {/* 3. MAIN WORKSPACE: 50-50 BALANCED GRID (6 COLS CATALOG + 6 COLS FACTURACION) */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        
        {/* ----------------------------------------------------------------------- */}
        {/* LEFT: COMPACT PRODUCT SEARCH & CATALOG (6 cols on Desktop - 50% width)   */}
        {/* ----------------------------------------------------------------------- */}
        <div className="lg:col-span-6 xl:col-span-6 space-y-2">
          {/* Status info bar: Count + active search tag */}
          <div className="flex items-center justify-between text-[11px] text-slate-400 px-1">
            <span>
              Mostrando <strong className="text-white font-mono">{filteredProducts.length}</strong> medicamentos
              {search && <span> para "<strong className="text-emerald-400">{search}</strong>"</span>}
            </span>
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="text-[10px] text-rose-400 hover:text-rose-300 underline font-bold cursor-pointer"
              >
                Limpiar busqueda
              </button>
            )}
          </div>

          {filteredProducts.length === 0 ? (
            <div className="bg-[#162032] border border-slate-800 rounded-2xl p-10 text-center text-slate-400 space-y-2">
              <Package className="w-10 h-10 mx-auto text-slate-600 mb-1" />
              <p className="font-extrabold text-white text-sm">No se encontraron medicamentos</p>
              <p className="text-xs text-slate-400">Intenta con otro termino de busqueda o selecciona otra categoria.</p>
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="mt-2 px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition cursor-pointer"
                >
                  Ver todos los medicamentos
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-y-auto max-h-[calc(100vh-230px)] min-h-[380px] pr-1 scrollbar-thin">
              {!showProductImages ? (
                /* HIGH DENSITY FAST LIST/GRID (SIN IMAGENES) - MAXIMO ESPACIO */
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {filteredProducts.map(product => {
                    const qtyInCart = cartQuantityMap[product.id] || 0;
                    const isOutOfStock = product.total_stock <= 0;

                    return (
                      <div
                        key={product.id}
                        onClick={() => !isOutOfStock && addToCart(product)}
                        className={`bg-[#162032] border rounded-xl p-2.5 flex flex-col justify-between transition-all select-none shadow-xs cursor-pointer hover:border-emerald-500/80 hover:bg-[#1b273d] active:scale-[0.98] group ${
                          isOutOfStock
                            ? 'border-slate-800/60 opacity-50 cursor-not-allowed'
                            : 'border-slate-800/90'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="min-w-0 flex-1">
                            <h3 className="text-white font-extrabold text-xs leading-snug truncate group-hover:text-emerald-300" title={product.name}>
                              {product.name}
                            </h3>
                            <p className="text-slate-400 text-[10px] font-medium truncate mt-0.5">
                              {product.generic_name || product.presentation || 'Medicamento'} {product.laboratory ? `• ${product.laboratory}` : ''}
                            </p>
                          </div>
                          <div className="shrink-0 flex flex-col items-end gap-1">
                            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded shadow-xs ${
                              isOutOfStock 
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' 
                                : 'bg-[#10b981] text-white'
                            }`}>
                              {isOutOfStock ? 'Agotado' : `${product.total_stock} disp.`}
                            </span>
                            {qtyInCart > 0 && (
                              <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-600 text-white flex items-center gap-0.5 shadow-xs">
                                ✓ {qtyInCart}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-2 pt-1.5 border-t border-slate-800/80 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-white font-black text-sm sm:text-base font-mono block leading-tight">
                              Bs. {(product.selling_price * rate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </span>
                            <span className="text-emerald-400 font-bold text-[11px] font-mono block leading-tight mt-0.5">
                              ${product.selling_price.toFixed(2)} USD
                            </span>
                          </div>
                          <span className="text-[10px] font-bold text-emerald-300 bg-emerald-950/80 group-hover:bg-emerald-900 group-hover:text-white px-2 py-0.5 rounded border border-emerald-700/50 shrink-0 transition">
                            + Cargar
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* MODO TARJETAS CON FOTOS (OPCIONAL) */
                <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-3">
                  {filteredProducts.map(product => {
                    const qtyInCart = cartQuantityMap[product.id] || 0;
                    const isOutOfStock = product.total_stock <= 0;

                    return (
                      <div
                        key={product.id}
                        onClick={() => !isOutOfStock && addToCart(product)}
                        className={`bg-[#162032] border rounded-2xl p-3 flex flex-col justify-between transition-all select-none shadow-sm cursor-pointer hover:border-emerald-500/70 hover:shadow-xl hover:-translate-y-0.5 active:scale-[0.98] relative group ${
                          isOutOfStock
                            ? 'border-slate-800/60 opacity-50 cursor-not-allowed'
                            : 'border-slate-800/90'
                        }`}
                      >
                        <div className="w-full bg-white rounded-xl h-24 sm:h-28 flex items-center justify-center p-2 relative overflow-hidden shadow-inner">
                          <span className={`absolute top-2 right-2 text-[10px] font-black px-2 py-0.5 rounded-md shadow-xs ${
                            isOutOfStock 
                              ? 'bg-red-500 text-white' 
                              : 'bg-[#10b981] text-white'
                          }`}>
                            {isOutOfStock ? 'Agotado' : `${product.total_stock} disp.`}
                          </span>

                          {qtyInCart > 0 && (
                            <span className="absolute top-2 left-2 bg-emerald-600 text-white text-[9px] font-black px-2 py-0.5 rounded-md shadow-xs flex items-center gap-1">
                              <Check className="w-3 h-3" />
                              {qtyInCart} en orden
                            </span>
                          )}

                          {product.image_url ? (
                            <img
                              src={product.image_url}
                              alt={product.name}
                              loading="lazy"
                              className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform duration-200"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col justify-between p-1 select-none">
                              <div className="h-2 w-full bg-gradient-to-r from-emerald-500 to-teal-400 rounded-full"></div>
                              <div className="text-center my-auto">
                                <span className="text-slate-900 font-extrabold text-xs block leading-tight truncate px-1">
                                  {product.name}
                                </span>
                                <span className="text-slate-400 font-semibold text-[9px] block truncate">
                                  {product.laboratory || 'Uso Farmaceutico'}
                                </span>
                              </div>
                              <div className="flex justify-between items-center text-[8px] text-slate-400 font-bold px-1 border-t border-slate-100 pt-0.5">
                                <span>{product.presentation || 'Caja'}</span>
                                <span className="text-emerald-700 font-extrabold">RX</span>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="mt-2.5 mb-1.5 min-w-0">
                          <h3 className="text-white font-extrabold text-xs sm:text-sm leading-snug truncate group-hover:text-emerald-300 transition">
                            {product.name}
                          </h3>
                          <p className="text-slate-400 text-[11px] font-medium truncate mt-0.5">
                            {product.generic_name || product.presentation || 'Medicamento'}
                          </p>
                        </div>

                        <div className="mt-1 pt-1.5 border-t border-slate-800/80">
                          <span className="text-white font-black text-base sm:text-lg font-mono block leading-tight">
                            Bs. {(product.selling_price * rate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                          <span className="text-emerald-400 font-bold text-[11px] sm:text-xs font-mono block leading-tight mt-0.5">
                            ${product.selling_price.toFixed(2)} USD
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ----------------------------------------------------------------------- */}
        {/* RIGHT: FACTURACION Y ORDEN DE COBRO (6 cols on Desktop - 50% width)      */}
        {/* ----------------------------------------------------------------------- */}
        <div className="hidden lg:flex lg:col-span-6 xl:col-span-6 flex-col bg-[#162032] border border-slate-800/90 rounded-2xl p-3 sm:p-4 shadow-xl text-white max-h-[calc(100vh-210px)] justify-between">
          
          {/* Top Cart Header */}
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-800 shrink-0">
            <div className="flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm sm:text-base font-black text-white tracking-wide">
                Facturacion y Orden de Cobro
              </h2>
              <span className="text-emerald-400 font-extrabold font-mono text-xs bg-emerald-950/80 px-2 py-0.5 rounded-full border border-emerald-800/60">
                {cart.reduce((a, b) => a + b.quantity, 0)} items
              </span>
            </div>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={clearCart}
                className="text-[11px] text-slate-400 hover:text-rose-400 hover:bg-slate-800/60 px-2 py-1 rounded-lg transition cursor-pointer flex items-center gap-1"
                title="Vaciar orden"
              >
                <X className="w-3.5 h-3.5" />
                <span>Vaciar</span>
              </button>
            )}
          </div>

          {/* Cart Items List - Ultra Compact High-Density without Images */}
          <div className="py-2 space-y-1.5 flex-1 overflow-y-auto max-h-[220px] xl:max-h-[260px] pr-1">
            {cart.length === 0 ? (
              <div className="py-8 text-center text-slate-500 space-y-1">
                <Package className="w-8 h-8 mx-auto text-slate-600 mb-1" />
                <p className="text-xs font-bold text-slate-300">El carrito de facturacion esta vacio</p>
                <p className="text-[11px] text-slate-500">Toca cualquier medicamento del catalogo para cargarlo a la orden.</p>
              </div>
            ) : (
              cart.map(({ product, quantity }) => (
                <div
                  key={product.id}
                  className="bg-[#0f172a] rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 border border-slate-800/80 hover:border-slate-700/80 transition shadow-xs group"
                >
                  {/* Name and unit price */}
                  <div className="flex-1 min-w-0 pr-1">
                    <h4 className="text-white font-extrabold text-xs leading-tight truncate" title={product.name}>
                      {product.name}
                    </h4>
                    <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                      <span className="truncate max-w-[120px] font-medium">
                        {product.presentation || product.generic_name || 'Uso Farmaceutico'}
                      </span>
                      <span className="text-slate-600 font-mono">&bull;</span>
                      <span className="text-slate-300 font-mono font-semibold">${product.selling_price.toFixed(2)}</span>
                    </div>
                  </div>

                  {/* Stepper (- / +) */}
                  <div className="flex items-center gap-1 shrink-0 bg-slate-800/90 rounded-lg p-0.5 border border-slate-700/60">
                    <button
                      type="button"
                      onClick={() => updateQuantity(product.id, quantity - 1)}
                      className="w-5 h-5 rounded bg-slate-700 hover:bg-slate-600 text-slate-100 flex items-center justify-center text-xs font-black transition cursor-pointer active:scale-95"
                      title="Restar 1 unidad"
                    >
                      -
                    </button>
                    <span className="text-xs font-black text-emerald-400 font-mono w-5 text-center select-none">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateQuantity(product.id, quantity + 1)}
                      className="w-5 h-5 rounded bg-slate-700 hover:bg-slate-600 text-slate-100 flex items-center justify-center text-xs font-black transition cursor-pointer active:scale-95"
                      title="Sumar 1 unidad"
                    >
                      +
                    </button>
                  </div>

                  {/* Line Total */}
                  <div className="text-right shrink-0 min-w-[82px]">
                    <span className="text-white font-black text-xs sm:text-sm font-mono block leading-none">
                      Bs. {(product.selling_price * quantity * rate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    <span className="text-emerald-400 text-[10px] font-bold font-mono block leading-none mt-1">
                      ${(product.selling_price * quantity).toFixed(2)} USD
                    </span>
                  </div>

                  {/* Delete */}
                  <button
                    type="button"
                    onClick={() => removeFromCart(product.id)}
                    className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 rounded cursor-pointer transition shrink-0"
                    title="Eliminar de la orden"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-400/80 group-hover:text-rose-400" />
                  </button>
                </div>
              ))
            )}
          </div>

          {/* Bottom Summary and Cobrar Button */}
          <div className="pt-2 border-t border-slate-800 space-y-2 shrink-0">
            {/* 3-Col Financial Mini-Strip */}
            <div className="grid grid-cols-3 gap-1.5 p-1.5 bg-[#0f172a] rounded-xl border border-slate-800/90 text-center">
              <div>
                <span className="text-[9px] uppercase font-bold text-slate-400 block leading-tight">Subtotal</span>
                <span className="text-xs font-mono font-bold text-white leading-tight">${subtotal.toFixed(2)}</span>
              </div>
              <div>
                <span className="text-[9px] uppercase font-bold text-slate-400 block leading-tight">IVA (16%)</span>
                <span className="text-xs font-mono font-bold text-amber-400 leading-tight">
                  {taxUsd > 0 ? `$${taxUsd.toFixed(2)}` : 'Exento'}
                </span>
              </div>
              <div>
                <span className="text-[9px] uppercase font-bold text-slate-400 block leading-tight">Tasa BCV</span>
                <span className="text-xs font-mono font-extrabold text-white leading-tight">Bs. {rate.toFixed(2)}</span>
              </div>
            </div>

            {/* Total Banner */}
            <div className="flex items-center justify-between px-3 py-1.5 bg-gradient-to-r from-emerald-950/40 via-slate-900 to-slate-900 rounded-xl border border-emerald-500/30">
              <div>
                <span className="text-[10px] uppercase font-black text-slate-300 tracking-wider block">Total a Pagar</span>
                <span className="text-[9px] text-slate-400">Impuestos y tasa oficial incluidos</span>
              </div>
              <div className="text-right">
                <span className="text-xl sm:text-2xl font-black text-white font-mono block leading-none">
                  Bs. {(totalUsd * rate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <span className="text-xs font-bold text-emerald-400 font-mono mt-1 block leading-none">
                  ${totalUsd.toFixed(2)} USD
                </span>
              </div>
            </div>

            {/* Cliente & Tipo de Venta (Contado / Credito) on One Compact Row */}
            <div className="grid grid-cols-12 gap-1.5 items-center">
              {/* Cliente Selector (8 cols) */}
              <div className="col-span-8">
                <div className="flex items-center justify-between mb-0.5">
                  <label className="text-[9px] uppercase font-bold text-slate-400 flex items-center gap-1">
                    <UserCheck className="w-3 h-3 text-emerald-400" />
                    <span>Cliente</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowNewCustomerModal(true)}
                    className="text-[9px] font-black text-emerald-400 hover:text-emerald-300 flex items-center gap-0.5 bg-emerald-500/10 hover:bg-emerald-500/20 px-1.5 py-0.2 rounded border border-emerald-500/30 transition cursor-pointer"
                  >
                    <UserPlus className="w-2.5 h-2.5" />
                    <span>+ Nuevo</span>
                  </button>
                </div>
                <div className="relative">
                  <select
                    value={selectedCustomerId}
                    onChange={e => setSelectedCustomerId(Number(e.target.value))}
                    className="w-full bg-[#0f172a] border border-slate-800 rounded-lg px-2 py-1 text-xs text-white appearance-none focus:outline-none focus:border-emerald-500 cursor-pointer font-medium pr-6 truncate"
                  >
                    {customersList.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.id_number ? `(${c.id_number})` : ''}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>

              {/* Contado / Credito Toggle (4 cols) */}
              <div className="col-span-4">
                <label className="text-[9px] uppercase font-bold text-slate-400 block mb-0.5">Condicion</label>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => setSaleType('CONTADO')}
                    className={`py-1 rounded-lg text-[10px] font-black transition cursor-pointer border text-center ${
                      saleType === 'CONTADO'
                        ? 'bg-emerald-600 text-white border-emerald-500 shadow-xs'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                    }`}
                  >
                    Contado
                  </button>
                  <button
                    type="button"
                    onClick={() => setSaleType('CREDITO')}
                    className={`py-1 rounded-lg text-[10px] font-black transition cursor-pointer border text-center ${
                      saleType === 'CREDITO'
                        ? 'bg-amber-600 text-white border-amber-500 shadow-xs'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                    }`}
                  >
                    Credito
                  </button>
                </div>
              </div>
            </div>

            {/* Cobrar Button */}
            <button
              type="button"
              disabled={cart.length === 0}
              onClick={handleOpenCheckoutModal}
              className="w-full py-2.5 sm:py-3 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-black text-sm sm:text-base rounded-xl transition shadow-lg shadow-emerald-950/50 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              title="Cobrar orden de venta y emitir factura fiscal SENIAT"
            >
              <CreditCard className="w-4 h-4 text-emerald-100" />
              <span>Cobrar (Factura Fiscal) &bull; ${totalUsd.toFixed(2)}</span>
            </button>
          </div>

        </div>

      </div>

      {/* ========================================================================= */}
      {/* 4. MODAL DE PAGO / COBRO MULTIMONEDA INTELIGENTE (ADAPTADO DE PROLAGO)     */}
      {/* ========================================================================= */}
      {isPaymentModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in overflow-y-auto">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl p-5 sm:p-7 w-full max-w-xl text-white shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
            
            {/* Header con Identificación Clara */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-black text-white">Cobro Multimoneda Inteligente</h3>
                  <span className={`px-2.5 py-0.5 rounded-full font-bold text-[11px] uppercase border ${
                    saleType === 'CREDITO'
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                      : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                  }`}>
                    {saleType === 'CREDITO' ? 'A Crédito (Por Cobrar)' : 'Contado'}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap text-xs text-slate-400 mt-0.5">
                  <span>Cliente: <strong className="text-white">{selectedCustomer?.name || 'Consumidor Final'}</strong> {selectedCustomer?.id_number ? `(${selectedCustomer.id_number})` : ''}</span>
                  <button
                    type="button"
                    onClick={() => setShowNewCustomerModal(true)}
                    className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 underline flex items-center gap-1 cursor-pointer ml-1"
                  >
                    <UserPlus className="w-3 h-3" />
                    <span>+ Registrar / Cambiar</span>
                  </button>
                  <span>&bull; Tasa BCV: <strong className="text-amber-400 font-mono">{rate.toFixed(2)} Bs./$</strong></span>
                  <span className="inline-flex items-center gap-1">
                    &bull; Atiende:
                    <select
                      value={selectedEmployeeId}
                      onChange={e => setSelectedEmployeeId(Number(e.target.value))}
                      className="bg-[#0f172a] border border-slate-700 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-emerald-300 focus:ring-1 focus:ring-emerald-500 cursor-pointer"
                    >
                      {(employees.filter(e => e.active !== 0).length > 0
                        ? employees.filter(e => e.active !== 0)
                        : employees
                      ).map(emp => (
                        <option key={emp.id} value={emp.id}>{emp.name}</option>
                      ))}
                    </select>
                  </span>
                </div>
              </div>
              <button
                onClick={() => setIsPaymentModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Banner de Total Factura Multimoneda */}
            <div className="grid grid-cols-2 gap-3 bg-[#0f172a] border border-slate-800 p-4 rounded-2xl shadow-inner">
              <div>
                <span className="text-[10px] font-extrabold text-slate-400 block uppercase tracking-wider">Total en Bolívares</span>
                <span className="text-2xl sm:text-3xl font-black text-white font-mono">
                  Bs. {totalBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <div className="text-right">
                <span className="text-[10px] font-extrabold text-slate-400 block uppercase tracking-wider">Total Factura ($)</span>
                <span className="text-lg sm:text-xl font-black text-emerald-400 font-mono">${totalUsd.toFixed(2)}</span>
              </div>
            </div>

            {/* SECCIÓN ESPECIAL CUANDO ES VENTA A CRÉDITO */}
            {saleType === 'CREDITO' && (
              <div className="p-3.5 bg-rose-950/30 border border-rose-800/60 rounded-2xl space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-rose-300 text-xs flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-rose-400" />
                    Plazo de Vencimiento:
                  </span>
                  <select
                    value={creditDays}
                    onChange={e => setCreditDays(Number(e.target.value))}
                    className="px-3 py-1 bg-[#0f172a] border border-rose-800/80 rounded-lg text-xs font-bold text-rose-200 focus:outline-none cursor-pointer"
                  >
                    <option value={7}>7 días</option>
                    <option value={15}>15 días</option>
                    <option value={30}>30 días</option>
                    <option value={45}>45 días</option>
                  </select>
                </div>
                <div className="flex">
                  <button
                    type="button"
                    onClick={assignAllToCredit}
                    className="w-full py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl font-bold text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <DollarSign className="w-4 h-4" />
                    <span>Dejar Totalidad a Crédito (100%)</span>
                  </button>
                </div>
                <p className="text-[10px] text-rose-400/90 font-medium text-center">
                  Si el cliente abona una inicial, ingrésela abajo en Efectivo o Pago Móvil y el saldo restante quedará a crédito.
                </p>
              </div>
            )}

            {/* INDICADOR EN VIVO DE SALDO PENDIENTE O VUELTO */}
            <div className={`p-4 rounded-2xl border transition-all ${
              diffUsd > 0.009
                ? 'bg-rose-950/30 border-rose-800/70 text-rose-200'
                : diffUsd < -0.009
                ? 'bg-blue-950/30 border-blue-800/70 text-blue-200'
                : 'bg-emerald-950/30 border-emerald-800/70 text-emerald-200'
            }`}>
              <div className="flex items-center justify-between">
                <div>
                  <span className={`text-xs font-black uppercase tracking-wider block ${
                    diffUsd > 0.009 ? 'text-rose-400' : diffUsd < -0.009 ? 'text-blue-400' : 'text-emerald-400'
                  }`}>
                    {diffUsd > 0.009
                      ? (saleType === 'CREDITO' ? 'Resta por asignar a crédito o inicial:' : 'Resta por pagar:')
                      : diffUsd < -0.009
                      ? 'Cambio / Vuelto a entregar:'
                      : (saleType === 'CREDITO' ? 'Total asignado (Inicial + Crédito):' : 'Pago completado:')}
                  </span>
                  <div className="flex items-baseline gap-2 mt-0.5">
                    <span className={`text-2xl sm:text-3xl font-black font-mono ${
                      diffUsd > 0.009 ? 'text-rose-400' : diffUsd < -0.009 ? 'text-blue-400' : 'text-emerald-400'
                    }`}>
                      ${diffUsd > 0.009 ? diffUsd.toFixed(2) : diffUsd < -0.009 ? changeUsd.toFixed(2) : '0.00'} USD
                    </span>
                    <span className="text-xs font-bold text-slate-400">o</span>
                    <span className={`text-lg sm:text-xl font-black font-mono ${
                      diffUsd > 0.009 ? 'text-rose-300' : diffUsd < -0.009 ? 'text-blue-300' : 'text-emerald-300'
                    }`}>
                      Bs. {Number((diffUsd > 0.009 ? diffBs : diffUsd < -0.009 ? changeBs : 0).toFixed(2)).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} VES
                    </span>
                  </div>
                </div>

                {/* Vuelto Currency Selector when there is change */}
                {diffUsd < -0.009 && (
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-[10px] text-blue-300 font-bold uppercase">Entregar en:</span>
                    <div className="flex gap-1 bg-[#0f172a] p-0.5 rounded-lg border border-blue-900/50">
                      <button
                        type="button"
                        onClick={() => setChangeCurrency('USD')}
                        className={`px-2 py-0.5 rounded text-xs font-black transition cursor-pointer ${
                          changeCurrency === 'USD' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        $ USD
                      </button>
                      <button
                        type="button"
                        onClick={() => setChangeCurrency('BS')}
                        className={`px-2 py-0.5 rounded text-xs font-black transition cursor-pointer ${
                          changeCurrency === 'BS' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Bs. VES
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <p className="text-[11px] font-semibold text-slate-300 mt-2 pt-2 border-t border-slate-800/60">
                {diffUsd > 0.009
                  ? `Si el cliente cancela el restante en Bolívares (Pago Móvil / Punto / Efectivo Bs.), debe pagar exactamente: Bs. ${Number(diffBs.toFixed(2)).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
                  : diffUsd < -0.009
                  ? `Entregar vuelto al cliente: $${changeUsd.toFixed(2)} USD o su equivalente Bs. ${Number(changeBs.toFixed(2)).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
                  : 'El monto cobrado cubre exactamente la totalidad de la factura.'}
              </p>
            </div>

            {errorMsg && (
              <div className="p-2.5 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* LISTA DE FORMAS DE PAGO SINCRONIZADAS CON IMPRESORA FISCAL ACLAS PP9-PLUS (01–24) */}
            <div className="space-y-2.5 text-xs max-h-[46vh] overflow-y-auto pr-1">

              {/* 04. T. DEBITO (Bs. VES) — OPCIÓN 1 */}
              <div className="p-3 bg-amber-950/20 hover:bg-amber-950/30 rounded-2xl border border-amber-900/40 transition space-y-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-amber-300 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40">04</span>
                    <span>T. DEBITO (Punto de Venta Bs.)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('cardBs')}
                    className="text-[10px] bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en Bs.
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-8 relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payCardBs}
                      onChange={e => setPayCardBs(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-10 pr-3 py-2 bg-[#0f172a] border border-amber-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-amber-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4 text-right bg-[#0f172a] p-2 rounded-xl border border-amber-900/40">
                    <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                    <span className="font-mono font-black text-amber-400 text-xs">${eqCardUsd.toFixed(2)} USD</span>
                  </div>
                </div>
                <input
                  type="text"
                  value={refCard}
                  onChange={e => setRefCard(e.target.value)}
                  placeholder="# Lote / Aprobación Débito (Opcional)..."
                  className="w-full px-3 py-1.5 bg-[#0f172a] border border-amber-800/60 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              {/* 01. EFECTIVO (Bs. VES) */}
              <div className="p-3 bg-[#0f172a] hover:bg-[#131d33] rounded-2xl border border-slate-800 transition space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300 border border-teal-500/40">01</span>
                    <span>EFECTIVO (Bolívares Bs.)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('cashBs')}
                    className="text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en Bs.
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-8 relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payCashBs}
                      onChange={e => setPayCashBs(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-10 pr-3 py-2 bg-[#162032] border border-slate-700 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4 text-right bg-[#162032] p-2 rounded-xl border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                    <span className="font-mono font-black text-emerald-400 text-xs">${eqCashBsUsd.toFixed(2)} USD</span>
                  </div>
                </div>
              </div>

              {/* 03. T. CREDITO (Bs. VES) */}
              <div className="p-3 bg-indigo-950/20 hover:bg-indigo-950/30 rounded-2xl border border-indigo-900/40 transition space-y-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-indigo-300 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-200 border border-indigo-500/40">03</span>
                    <span>T. CREDITO (Tarjeta de Crédito Bs.)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('tCreditoBs')}
                    className="text-[10px] bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en Bs.
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-8 relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payTCreditoBs}
                      onChange={e => setPayTCreditoBs(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-10 pr-3 py-2 bg-[#0f172a] border border-indigo-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4 text-right bg-[#0f172a] p-2 rounded-xl border border-indigo-900/40">
                    <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                    <span className="font-mono font-black text-indigo-400 text-xs">${eqTCreditoUsd.toFixed(2)} USD</span>
                  </div>
                </div>
                <input
                  type="text"
                  value={refTCredito}
                  onChange={e => setRefTCredito(e.target.value)}
                  placeholder="# Lote / Aprobación Crédito (Opcional)..."
                  className="w-full px-3 py-1.5 bg-[#0f172a] border border-indigo-800/60 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                />
              </div>

              {/* 06. BIOPAGO (Bs. VES) */}
              <div className="p-3 bg-cyan-950/20 hover:bg-cyan-950/30 rounded-2xl border border-cyan-900/40 transition space-y-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-cyan-300 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-200 border border-cyan-500/40">06</span>
                    <span>BIOPAGO (Bs.)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('biopagoBs')}
                    className="text-[10px] bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en Bs.
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-8 relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payBiopagoBs}
                      onChange={e => setPayBiopagoBs(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-10 pr-3 py-2 bg-[#0f172a] border border-cyan-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4 text-right bg-[#0f172a] p-2 rounded-xl border border-cyan-900/40">
                    <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                    <span className="font-mono font-black text-cyan-400 text-xs">${eqBiopagoUsd.toFixed(2)} USD</span>
                  </div>
                </div>
                <input
                  type="text"
                  value={refBiopago}
                  onChange={e => setRefBiopago(e.target.value)}
                  placeholder="# Recibo / Aprobación Biopago (Opcional)..."
                  className="w-full px-3 py-1.5 bg-[#0f172a] border border-cyan-800/60 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-cyan-500 focus:outline-none"
                />
              </div>

              {/* 07. PAGO MOVIL (Bs. VES) */}
              <div className="p-3 bg-blue-950/20 hover:bg-blue-950/30 rounded-2xl border border-blue-900/40 transition space-y-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-blue-300 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-200 border border-blue-500/40">07</span>
                    <span>PAGO MOVIL (Bs.)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('pagoMovilBs')}
                    className="text-[10px] bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 border border-blue-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en Bs.
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-8 relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payPagoMovilBs}
                      onChange={e => setPayPagoMovilBs(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-10 pr-3 py-2 bg-[#0f172a] border border-blue-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4 text-right bg-[#0f172a] p-2 rounded-xl border border-blue-900/40">
                    <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                    <span className="font-mono font-black text-blue-400 text-xs">${eqPagoMovilUsd.toFixed(2)} USD</span>
                  </div>
                </div>
                <input
                  type="text"
                  value={refPagoMovil}
                  onChange={e => setRefPagoMovil(e.target.value)}
                  placeholder="# Referencia Pago Móvil (Opcional)..."
                  className="w-full px-3 py-1.5 bg-[#0f172a] border border-blue-800/60 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              {/* 08. TRAN. BANCARIA (Bs. VES) */}
              <div className="p-3 bg-sky-950/20 hover:bg-sky-950/30 rounded-2xl border border-sky-900/40 transition space-y-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-sky-300 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 border border-sky-500/40">08</span>
                    <span>TRAN. BANCARIA (Bs.)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('tranBancariaBs')}
                    className="text-[10px] bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en Bs.
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-8 relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payTranBancariaBs}
                      onChange={e => setPayTranBancariaBs(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-10 pr-3 py-2 bg-[#0f172a] border border-sky-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-sky-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4 text-right bg-[#0f172a] p-2 rounded-xl border border-sky-900/40">
                    <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                    <span className="font-mono font-black text-sky-400 text-xs">${eqTranBancariaUsd.toFixed(2)} USD</span>
                  </div>
                </div>
                <input
                  type="text"
                  value={refTranBancaria}
                  onChange={e => setRefTranBancaria(e.target.value)}
                  placeholder="# Referencia Transferencia Bancaria (Opcional)..."
                  className="w-full px-3 py-1.5 bg-[#0f172a] border border-sky-800/60 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-sky-500 focus:outline-none"
                />
              </div>

              {/* ZELLE ($ USD -> Fiscal 14 DIVISAS) */}
              <div className="p-3 bg-purple-950/20 hover:bg-purple-950/30 rounded-2xl border border-purple-900/40 transition space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-purple-300 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-200 border border-purple-500/40">14</span>
                    <span>Zelle ($ USD &rarr; Fiscal DIVISAS)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('zelleUsd')}
                    className="text-[10px] bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 border border-purple-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en $
                  </button>
                </div>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={payZelleUsd}
                    onChange={e => setPayZelleUsd(e.target.value)}
                    placeholder="0.00"
                    className="w-full pl-8 pr-3 py-2 bg-[#0f172a] border border-purple-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                  />
                </div>
                <input
                  type="text"
                  value={refZelle}
                  onChange={e => setRefZelle(e.target.value)}
                  placeholder="Titular / correo de envío (Opcional)..."
                  className="w-full px-3 py-1.5 bg-[#0f172a] border border-purple-800/60 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                />
              </div>

              {/* 14. DIVISAS ($ USD) — AL FINAL DE CONTADO */}
              <div className="p-3 bg-[#0f172a] hover:bg-[#131d33] rounded-2xl border border-slate-800 transition">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">14</span>
                    <span>DIVISAS ($ USD Efectivo)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => assignRemainingToMethod('cashUsd')}
                    className="text-[10px] bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                  >
                    Pagar restante en $
                  </button>
                </div>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={payCashUsd}
                    onChange={e => setPayCashUsd(e.target.value)}
                    placeholder="0.00"
                    className="w-full pl-8 pr-3 py-2 bg-[#162032] border border-slate-700 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* 10. CREDITO ($ USD) */}
              {(saleType === 'CREDITO' || (selectedCustomer && selectedCustomer.id !== 1)) && (
                <div className="p-3 bg-rose-950/20 hover:bg-rose-950/30 rounded-2xl border border-rose-900/40 transition space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-rose-300 flex items-center gap-1.5">
                      <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-200 border border-rose-500/40">10</span>
                      <span>CREDITO ($ USD)</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => assignRemainingToMethod('creditUsd')}
                      className="text-[10px] bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 px-2.5 py-0.5 rounded-lg font-bold transition cursor-pointer"
                    >
                      Dejar restante a crédito
                    </button>
                  </div>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">$</span>
                    <input
                      type="number"
                      step="0.01"
                      value={payCreditUsd}
                      onChange={e => setPayCreditUsd(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-8 pr-3 py-2 bg-[#0f172a] border border-rose-800/60 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-rose-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* FILAS DINÁMICAS DE OTROS MÉTODOS FISCALES AGREGADOS */}
              {extraFiscalPayments.map(extra => {
                const numVal = parseFloat(extra.amount) || 0;
                const eqUsdVal = extra.currency === 'USD' ? numVal : numVal / rate;
                return (
                  <div key={extra.code} className="p-3 bg-slate-900/80 rounded-2xl border border-slate-700 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-200 flex items-center gap-1.5">
                        <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-slate-700 text-emerald-300">{extra.code}</span>
                        <span>{extra.label.replace(`${extra.code} · `, '')}</span>
                        {extra.requiresFlag50 && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold">
                            Flag 50=01 / IGTF 3%
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {extra.allowCurrencyToggle && (
                          <button
                            type="button"
                            onClick={() =>
                              setExtraFiscalPayments(prev =>
                                prev.map(p => (p.code === extra.code ? { ...p, currency: p.currency === 'USD' ? 'BS' : 'USD', amount: '' } : p))
                              )
                            }
                            className="text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 px-2 py-0.5 rounded-lg font-bold cursor-pointer"
                          >
                            {extra.currency === 'USD' ? '$ USD' : 'Bs. VES'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => assignRemainingToExtraMethod(extra.code)}
                          className="text-[10px] bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-lg font-bold cursor-pointer"
                        >
                          Restante
                        </button>
                        <button
                          type="button"
                          onClick={() => removeExtraFiscalMethod(extra.code)}
                          className="text-slate-400 hover:text-rose-400 p-0.5 cursor-pointer"
                          title="Quitar método"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <div className="sm:col-span-8 relative">
                        <span className="absolute inset-y-0 left-0 pl-3 flex items-center font-bold text-slate-400">
                          {extra.currency === 'USD' ? '$' : 'Bs.'}
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          value={extra.amount}
                          onChange={e =>
                            setExtraFiscalPayments(prev =>
                              prev.map(p => (p.code === extra.code ? { ...p, amount: e.target.value } : p))
                            )
                          }
                          placeholder="0.00"
                          className="w-full pl-10 pr-3 py-2 bg-[#0f172a] border border-slate-700 rounded-xl font-mono font-bold text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-4 text-right bg-[#0f172a] p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">Equivale a:</span>
                        <span className="font-mono font-black text-emerald-400 text-xs">${eqUsdVal.toFixed(2)} USD</span>
                      </div>
                    </div>

                    <input
                      type="text"
                      value={extra.reference}
                      onChange={e =>
                        setExtraFiscalPayments(prev =>
                          prev.map(p => (p.code === extra.code ? { ...p, reference: e.target.value } : p))
                        )
                      }
                      placeholder="# Referencia / Comprobante (Opcional)..."
                      className="w-full px-3 py-1.5 bg-[#0f172a] border border-slate-700 rounded-xl text-xs font-mono font-bold text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                );
              })}

              {/* SELECTOR PARA AGREGAR CUALQUIERA DE LOS OTROS MÉTODOS 02..24 DE LA IMPRESORA */}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowOtherFiscalMethods(v => !v)}
                  className="w-full py-2 px-3 bg-slate-900 hover:bg-slate-800 border border-dashed border-slate-700 rounded-xl text-[11px] font-bold text-slate-300 flex items-center justify-between cursor-pointer transition"
                >
                  <span>➕ Otros métodos de la impresora fiscal (02 Cheque, 05 Cestaticket, 09–13, 15–24...)</span>
                  <ChevronDown className={`w-4 h-4 transition-transform ${showOtherFiscalMethods ? 'rotate-180' : ''}`} />
                </button>

                {showOtherFiscalMethods && (
                  <div className="mt-2 p-2.5 bg-[#0b1120] border border-slate-800 rounded-2xl flex flex-wrap gap-1.5">
                    {FISCAL_PAYMENT_METHODS.filter(m => !m.isPrimary).map(def => {
                      const alreadyAdded = extraFiscalPayments.some(e => e.code === def.code);
                      return (
                        <button
                          key={def.code}
                          type="button"
                          disabled={alreadyAdded}
                          onClick={() => toggleAddExtraFiscalMethod(def)}
                          className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                            alreadyAdded
                              ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-400 opacity-60 cursor-default'
                              : def.requiresFlag50
                              ? 'bg-amber-950/30 hover:bg-amber-900/40 border-amber-800/60 text-amber-200'
                              : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
                          }`}
                          title={def.requiresFlag50 ? 'Divisa IGTF 3% (requiere Flag 50 = 01 en la impresora)' : def.printerLabel}
                        >
                          {def.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

            </div>

            {/* Actions: Botón único de cobro automático según configuración */}
            <div className="pt-2 flex flex-col sm:flex-row items-stretch gap-2.5">
              <button
                type="button"
                onClick={() => setIsPaymentModalOpen(false)}
                className="py-3 px-5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs rounded-xl transition cursor-pointer order-last sm:order-first"
              >
                Cancelar
              </button>

              <button
                type="button"
                disabled={isProcessing || diffUsd > 0.009}
                onClick={() => handleExecuteCheckout('fiscal')}
                className="flex-1 py-3.5 px-6 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-black text-sm rounded-xl transition shadow-xl shadow-emerald-950/60 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                title="Completar y registrar el cobro"
              >
                {isProcessing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-white" />
                    <span>Procesando Cobro...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-5 h-5 text-emerald-200" />
                    <span>Completar Cobro &bull; ${totalUsd.toFixed(2)}</span>
                  </>
                )}
              </button>
            </div>

          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 6. MOBILE CART SLIDE-OVER                                                 */}
      {/* ========================================================================= */}
      {showMobileCart && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex justify-end animate-in fade-in">
          <div className="bg-[#162032] border-l border-slate-800 w-full max-w-sm h-full p-4 flex flex-col justify-between text-white overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-emerald-400" />
                <h3 className="font-black text-sm text-white">Cart ({cart.reduce((a, b) => a + b.quantity, 0)})</h3>
              </div>
              <button onClick={() => setShowMobileCart(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-3 space-y-2 flex-1 overflow-y-auto">
              {cart.map(({ product, quantity }) => (
                <div key={product.id} className="p-2 rounded-xl bg-[#0f172a] border border-slate-800 flex items-center justify-between text-xs">
                  <div className="flex-1 min-w-0 pr-2">
                    <p className="font-bold text-white truncate">{product.name}</p>
                    <p className="text-[10px] text-slate-400">${product.selling_price.toFixed(2)}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => updateQuantity(product.id, quantity - 1)} className="p-1 bg-slate-800 rounded">
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="font-black font-mono w-5 text-center">{quantity}</span>
                    <button onClick={() => updateQuantity(product.id, quantity + 1)} className="p-1 bg-slate-800 rounded">
                      <Plus className="w-3 h-3" />
                    </button>
                    <button onClick={() => removeFromCart(product.id)} className="p-1 text-slate-500 hover:text-rose-400">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-slate-800 space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">Total:</span>
                <span className="font-mono font-black text-emerald-400 text-base">${totalUsd.toFixed(2)}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowMobileCart(false);
                  handleOpenCheckoutModal();
                }}
                className="w-full py-3 bg-[#10b981] text-white font-black text-xs rounded-xl shadow-md flex items-center justify-center gap-1.5"
              >
                <span>Cobrar Venta &bull; ${totalUsd.toFixed(2)}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 7. MODAL: APERTURA DE CAJA EN VENTAS (PRO LAGO MULTI-TERMINAL)            */}
      {/* ========================================================================= */}
      {showPosOpenModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl shadow-2xl max-w-lg w-full p-6 text-slate-100 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center">
                  <Unlock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base text-white">Apertura de Caja &bull; Ventas</h3>
                  <p className="text-xs text-slate-400">Inicia tu turno de caja para habilitar cobros en este terminal</p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setShowPosOpenModal(false)} 
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitPosAbrir} className="space-y-4 text-xs">
              {/* Selector de Terminal */}
              <div>
                <label className="block font-bold text-slate-300 uppercase tracking-wider mb-2">
                  Selecciona el Terminal / Caja:
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {['Caja 1', 'Caja 2', 'Caja 3', 'Caja 4'].map((boxName) => {
                    const isOccupied = cajasOcupadasNombres.includes(boxName);
                    const isSelected = posOpenNombre === boxName;
                    const occupyingCaja = cajasAbiertas.find(c => c.nombre_caja === boxName);

                    return (
                      <button
                        key={boxName}
                        type="button"
                        disabled={isOccupied}
                        onClick={() => setPosOpenNombre(boxName)}
                        className={`p-3 rounded-xl border text-left flex flex-col justify-between transition-all ${
                          isOccupied
                            ? 'bg-slate-900/50 border-slate-800 opacity-50 cursor-not-allowed'
                            : isSelected
                            ? 'bg-emerald-600/20 border-emerald-500 ring-2 ring-emerald-500/30 text-white'
                            : 'bg-[#0f172a] border-slate-700 hover:border-slate-600 text-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span className="font-extrabold text-sm">{boxName}</span>
                          {isOccupied ? (
                            <span className="text-[9px] bg-rose-950/80 text-rose-400 border border-rose-800/80 px-1.5 py-0.5 rounded font-bold">
                              Ocupada
                            </span>
                          ) : (
                            <span className="text-[9px] bg-emerald-950/80 text-emerald-400 border border-emerald-800/80 px-1.5 py-0.5 rounded font-bold">
                              Disponible
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-slate-400 mt-1 truncate">
                          {isOccupied ? `Turno de: ${occupyingCaja?.usuario_apertura_nombre || 'En uso'}` : 'Lista para iniciar'}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cajero Responsable */}
              <div>
                <label className="block font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Cajero Responsable:
                </label>
                <div className="relative">
                  <UserCheck className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <select
                    value={posOpenEmpleadoId}
                    onChange={(e) => setPosOpenEmpleadoId(Number(e.target.value))}
                    className="w-full pl-9 pr-3 py-2.5 bg-[#0f172a] border border-slate-700 rounded-xl text-slate-200 font-bold focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    {employees.map(emp => (
                      <option key={emp.id} value={emp.id}>
                        {emp.name} ({emp.role})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Fondo Inicial USD y Bs */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Fondo Inicial (USD $):
                  </label>
                  <div className="relative">
                    <DollarSign className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="number"
                      step="0.01"
                      value={posOpenUsd}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPosOpenUsd(val);
                        const n = parseFloat(val) || 0;
                        setPosOpenBs((n * rate).toFixed(2));
                      }}
                      placeholder="100.00"
                      className="w-full pl-8 pr-3 py-2 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Equivalente en Bs. (Tasa {rate.toFixed(2)}):
                  </label>
                  <div className="relative">
                    <span className="text-[11px] font-bold text-slate-400 absolute left-3 top-1/2 -translate-y-1/2">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      value={posOpenBs}
                      onChange={(e) => setPosOpenBs(e.target.value)}
                      className="w-full pl-9 pr-3 py-2 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono font-bold focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {/* Observaciones */}
              <div>
                <label className="block font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Observaciones de Apertura (Opcional):
                </label>
                <input
                  type="text"
                  value={posOpenNotes}
                  onChange={(e) => setPosOpenNotes(e.target.value)}
                  placeholder="Ej: Billetes de baja denominación para cambio..."
                  className="w-full px-3 py-2 bg-[#0f172a] border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Botones de acción */}
              <div className="pt-3 flex justify-end gap-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowPosOpenModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={posActionLoading || !posOpenNombre}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-black rounded-xl shadow-lg shadow-emerald-950/50 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Unlock className="w-4 h-4" />
                  <span>{posActionLoading ? 'Abriendo...' : 'Iniciar Turno y Habilitar Cobros'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 8. MODAL: ARQUEO Y CIERRE DE CAJA EN VENTAS                               */}
      {/* ========================================================================= */}
      {showPosCloseModal && currentActiveCaja && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl shadow-2xl max-w-xl w-full p-6 text-slate-100 overflow-y-auto max-h-[92vh]">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 flex items-center justify-center">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base text-white">
                    Arqueo y Cierre de Caja &bull; {currentActiveCaja.nombre_caja}
                  </h3>
                  <p className="text-xs text-slate-400">
                    Turno #{currentActiveCaja.numero} &bull; Cajero: {currentActiveCaja.usuario_apertura_nombre}
                  </p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setShowPosCloseModal(false)} 
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitPosCierre} className="space-y-4 text-xs">
              {/* Tarjeta de Resumen en Sistema */}
              <div className="p-3.5 bg-[#0f172a] rounded-2xl border border-slate-800 space-y-2.5">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                  Resumen de Movimientos en el Turno:
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="p-2 bg-slate-900/60 rounded-xl border border-slate-800">
                    <p className="text-[10px] text-slate-400">Fondo Inicial</p>
                    <p className="text-xs font-black font-mono text-white">${currentActiveCaja.monto_apertura_usd.toFixed(2)}</p>
                  </div>
                  <div className="p-2 bg-slate-900/60 rounded-xl border border-slate-800">
                    <p className="text-[10px] text-slate-400">Efectivo Cobrado (Bs.)</p>
                    <p className="text-xs font-black font-mono text-amber-400">
                      Bs. {posClosingSummary.esperadoEfBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                  </div>
                  <div className="p-2 bg-slate-900/60 rounded-xl border border-slate-800">
                    <p className="text-[10px] text-slate-400">Electrónico (Bs.)</p>
                    <p className="text-xs font-black font-mono text-blue-400">
                      Bs. {(posClosingSummary.esperadoPmBs + posClosingSummary.esperadoPuntoBs).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                  </div>
                  <div className="p-2 bg-emerald-950/40 rounded-xl border border-emerald-800/50">
                    <p className="text-[10px] text-emerald-300 font-bold">Total Gaveta ($ / Bs.)</p>
                    <p className="text-xs font-black font-mono text-emerald-300">
                      ${expectedEfectivoPos.toFixed(2)}
                    </p>
                    <p className="text-[10px] font-mono text-slate-400">
                      Divisas Gaveta: ${posClosingSummary.esperadoEfDivisas.toFixed(2)}
                    </p>
                  </div>
                </div>
              </div>

              {/* 1. Declarar Efectivo Físico Contado en Bolívares y Divisas por separado */}
              <div className="p-3 bg-[#0f172a] border border-slate-800 rounded-2xl space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-200 uppercase tracking-wider">
                    1. Conteo Físico en Gaveta (Bs. y $ USD):
                  </span>
                  <span className="text-[11px] font-mono font-bold text-emerald-400">
                    Combinado: ${posTotalDecEfectivoUsd.toFixed(2)} USD
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-bold text-amber-300 text-[11px] uppercase">Efectivo Contado (Bs.)</label>
                      <span className="text-[10px] font-mono text-slate-400">
                        Esp.: Bs. {posClosingSummary.esperadoEfBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-400 font-bold text-xs">Bs.</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={posCloseDecEfectivoBs}
                        onChange={(e) => setPosCloseDecEfectivoBs(e.target.value)}
                        placeholder="0.00"
                        className="w-full pl-10 pr-3 py-2 bg-[#070b14] border border-slate-700 rounded-xl text-amber-300 font-mono font-black text-sm focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <p className="text-[10px] text-slate-400 mt-1 font-mono">
                      Equivale a: <strong className="text-slate-200">${posDecEfBsUsdEquiv.toFixed(2)} USD</strong> (Tasa Bs. {posClosingSummary.rate.toFixed(2)})
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-bold text-emerald-300 text-[11px] uppercase">Efectivo Divisas ($ USD)</label>
                      <span className="text-[10px] font-mono text-slate-400">
                        Esp.: ${posClosingSummary.esperadoEfDivisas.toFixed(2)}
                      </span>
                    </div>
                    <div className="relative">
                      <DollarSign className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-emerald-400" />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={posCloseDecEfectivoDivisas}
                        onChange={(e) => setPosCloseDecEfectivoDivisas(e.target.value)}
                        placeholder="0.00"
                        className="w-full pl-8 pr-3 py-2 bg-[#070b14] border border-slate-700 rounded-xl text-emerald-400 font-mono font-black text-sm focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <p className="text-[10px] text-slate-400 mt-1 font-mono">
                      Billetes físicos $ USD (incluye Fondo Inicial)
                    </p>
                  </div>
                </div>
              </div>

              {/* Badge de Diferencia en tiempo real */}
              <div className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 font-bold ${
                !posCashTouched
                  ? 'bg-slate-900/60 border-slate-800 text-slate-400'
                  : Math.abs(difCierrePos) < 0.01
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                  : difCierrePos > 0
                  ? 'bg-blue-950/60 border-blue-500/50 text-blue-300'
                  : 'bg-rose-950/60 border-rose-500/50 text-rose-300'
              }`}>
                <span>Diferencia en Efectivo:</span>
                <span className="font-mono font-black text-sm">
                  {!posCashTouched
                    ? 'Ingrese monto contado arriba'
                    : Math.abs(difCierrePos) < 0.01
                    ? '✔ CUADRE EXACTO ($0.00 / Bs. 0,00)'
                    : difCierrePos > 0
                    ? `SOBRANTE: +$${difCierrePos.toFixed(2)} (+Bs. ${Math.abs(difCierrePosBs).toLocaleString('es-VE', { minimumFractionDigits: 2 })})`
                    : `FALTANTE: -$${Math.abs(difCierrePos).toFixed(2)} (-Bs. ${Math.abs(difCierrePosBs).toLocaleString('es-VE', { minimumFractionDigits: 2 })})`}
                </span>
              </div>

              {/* Balances electrónicos en su moneda real */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-1">Zelle ($ USD)</label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-purple-400 font-bold text-[11px]">$</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={posCloseDecZelle}
                      onChange={(e) => setPosCloseDecZelle(e.target.value)}
                      className="w-full pl-6 pr-2.5 py-1.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono font-bold"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-1">Pago Móvil / Transf (Bs.)</label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sky-400 font-bold text-[10px]">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={posCloseDecPagoMovilBs}
                      onChange={(e) => setPosCloseDecPagoMovilBs(e.target.value)}
                      className="w-full pl-8 pr-2.5 py-1.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono font-bold"
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-400 block mt-0.5">≈ ${posDecPmUsdEquiv.toFixed(2)} USD</span>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-1">Punto / Biopago (Bs.)</label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-amber-400 font-bold text-[10px]">Bs.</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={posCloseDecPuntoBs}
                      onChange={(e) => setPosCloseDecPuntoBs(e.target.value)}
                      className="w-full pl-8 pr-2.5 py-1.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono font-bold"
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-400 block mt-0.5">≈ ${posDecPuntoUsdEquiv.toFixed(2)} USD</span>
                </div>
              </div>

              {/* Observaciones de Cierre */}
              <div>
                <label className="block font-bold text-slate-300 uppercase tracking-wider mb-1">
                  Observaciones de Cierre:
                </label>
                <input
                  type="text"
                  value={posCloseNotes}
                  onChange={(e) => setPosCloseNotes(e.target.value)}
                  placeholder="Ej: Cuadre conforme sin novedades..."
                  className="w-full px-3 py-2 bg-[#0f172a] border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Botones de acción */}
              <div className="pt-3 flex justify-end gap-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowPosCloseModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={posActionLoading || !posCashTouched}
                  className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white font-black rounded-xl shadow-lg shadow-rose-950/50 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Lock className="w-4 h-4" />
                  <span>{posActionLoading ? 'Cerrando...' : 'Confirmar Cierre de Caja'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ========================================================================= */}
      {/* MODAL: HISTORIAL DE VENTAS Y ANULACIONES (NOTAS DE CRÉDITO SENIAT)         */}
      {/* ========================================================================= */}
      {showSalesHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in overflow-y-auto">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl p-5 sm:p-6 w-full max-w-6xl text-white shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <Receipt className="w-6 h-6 text-emerald-400" />
                <div>
                  <h3 className="text-lg font-black text-white">Historial de Ventas y Anulaciones SENIAT</h3>
                  <p className="text-xs text-slate-400">Emisión de Notas de Crédito fiscales, cajero que atendió y método de pago</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={salesHistorySearch}
                    onChange={e => setSalesHistorySearch(e.target.value)}
                    placeholder="Buscar factura, cliente, cajero o pago..."
                    className="bg-[#0f172a] border border-slate-700 rounded-xl pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500 w-56 sm:w-72"
                  />
                </div>
                <button
                  onClick={() => {
                    setShowSalesHistoryModal(false);
                    setSaleToVoid(null);
                  }}
                  className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Sub-panel si se seleccionó una venta para anular */}
            {saleToVoid && (
              <div className="p-4 bg-rose-950/30 border border-rose-800/80 rounded-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-rose-300 font-bold text-sm">
                    <AlertTriangle className="w-5 h-5 text-rose-400" />
                    <span>Confirmar Anulación de Factura #{saleToVoid.invoice_number || saleToVoid.id}</span>
                  </div>
                  <button
                    onClick={() => setSaleToVoid(null)}
                    className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
                <div className="text-xs text-slate-300 space-y-1">
                  <p><strong>Cliente:</strong> {saleToVoid.customer_name || 'CONSUMIDOR FINAL'} ({saleToVoid.customer_id_number || 'V-00000000'})</p>
                  <p><strong>Total Factura:</strong> ${saleToVoid.total?.toFixed(2)} / Bs. {(saleToVoid.total_bs || (saleToVoid.total * rate)).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                </div>
                <div>
                  <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                    Nro. Factura Fiscal Afectada (del ticket físico impreso):
                  </label>
                  <input
                    type="text"
                    value={posTargetFiscalNumber}
                    onChange={e => setPosTargetFiscalNumber(e.target.value)}
                    placeholder="Ej: 00016621"
                    className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-blue-400 focus:outline-none focus:border-blue-500"
                  />
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Confirma el número que imprimió la máquina en papel para que la Nota de Crédito sea válida.
                  </span>
                </div>
                <div>
                  <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">Motivo de Anulación / Devolución:</label>
                  <input
                    type="text"
                    value={voidReason}
                    onChange={e => setVoidReason(e.target.value)}
                    placeholder="Ej: Devolución de cliente, error de digitación..."
                    className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500"
                  />
                </div>
                <div className="p-2.5 bg-slate-900/80 rounded-xl border border-slate-800 text-[11px] text-slate-400">
                  ⚠️ Al anular esta venta, el sistema repondrá automáticamente el stock de los medicamentos al inventario y transmitirá la <strong>Nota de Crédito oficial</strong> a la impresora fiscal ACLAS PP9 Plus en el puerto USB.
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSaleToVoid(null)}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition cursor-pointer"
                  >
                    Regresar
                  </button>
                  <button
                    type="button"
                    disabled={isVoidingSale}
                    onClick={() => handleExecuteVoidSale(saleToVoid)}
                    className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-md shadow-rose-950/50"
                  >
                    {isVoidingSale ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    <span>{isVoidingSale ? 'Emitiendo Nota de Crédito...' : 'Confirmar Anulación y Emitir Nota de Crédito'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Listado de Ventas Recientes */}
            <div className="overflow-x-auto">
              {(() => {
                const q = salesHistorySearch.trim().toLowerCase();
                const filteredHistory = recentSalesList.filter(s => {
                  if (!q) return true;
                  const payTexts = [
                    s.payment_method || '',
                    ...(Array.isArray(s.payments)
                      ? s.payments.map((p: any) => `${p.payment_method || ''} ${p.reference || ''} ${getPaymentMethodDisplay(p.payment_method, p.currency).label}`)
                      : [])
                  ]
                    .join(' ')
                    .toLowerCase();
                  return (
                    String(s.invoice_number || `FAC-${s.id}`).toLowerCase().includes(q) ||
                    String(s.fiscal_invoice_number || '').toLowerCase().includes(q) ||
                    String(s.customer_name || '').toLowerCase().includes(q) ||
                    String(s.employee_name || '').toLowerCase().includes(q) ||
                    payTexts.includes(q)
                  );
                });

                if (isLoadingSalesHistory) {
                  return <div className="py-12 text-center text-slate-400 text-xs">Cargando ventas recientes...</div>;
                }
                if (filteredHistory.length === 0) {
                  return <div className="py-12 text-center text-slate-500 text-xs">No hay ventas que coincidan con tu búsqueda.</div>;
                }

                return (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0f172a] text-slate-400 uppercase text-[10px] font-bold border-b border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">Comprobante</th>
                      <th className="py-2.5 px-3">Fecha</th>
                      <th className="py-2.5 px-3">Cliente</th>
                      <th className="py-2.5 px-3">Atendió</th>
                      <th className="py-2.5 px-3">Método de Pago</th>
                      <th className="py-2.5 px-3 text-right">Total ($)</th>
                      <th className="py-2.5 px-3 text-right">Total (Bs.)</th>
                      <th className="py-2.5 px-3 text-center">Estado</th>
                      <th className="py-2.5 px-3 text-center">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredHistory.map(s => {
                      const isVoided = s.status === 'VOIDED';
                      const salePays: any[] = Array.isArray(s.payments) ? s.payments : [];
                      return (
                        <tr key={s.id} className="hover:bg-slate-800/40 transition">
                          <td className="py-2.5 px-3 font-mono font-bold text-white">
                            <div>{s.invoice_number || `FAC-${s.id}`}</div>
                            {s.fiscal_invoice_number && (
                              <span className="text-[10px] text-blue-400 font-mono block">
                                SENIAT: {s.fiscal_invoice_number}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-400 text-[11px] whitespace-nowrap">
                            {formatVeDateTime(s.created_at)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300 font-medium">
                            {s.customer_name || 'CONSUMIDOR FINAL'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-200 font-semibold whitespace-nowrap">
                            {s.employee_name || 'Sistema'}
                          </td>
                          <td className="py-2.5 px-3">
                            {salePays.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {salePays.map((p: any, idx: number) => {
                                  const d = getPaymentMethodDisplay(p.payment_method, p.currency);
                                  return (
                                    <span
                                      key={p.id || idx}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-[#0f172a] border border-slate-700 text-slate-200 whitespace-nowrap"
                                      title={`${d.label}: $${Number(p.amount_usd || 0).toFixed(2)}`}
                                    >
                                      <span>{d.icon}</span>
                                      <span>{d.printerLabel}</span>
                                      {salePays.length > 1 && (
                                        <span className="text-emerald-400 font-mono">(${Number(p.amount_usd || 0).toFixed(2)})</span>
                                      )}
                                    </span>
                                  );
                                })}
                              </div>
                            ) : (
                              <span className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-md bg-[#0f172a] border border-slate-700 text-slate-300 uppercase">
                                {s.payment_method || 'EFECTIVO'}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-400">
                            ${s.total?.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-300 text-[11px]">
                            Bs. {(s.total_bs || (s.total * rate)).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${
                              isVoided 
                                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40' 
                                : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            }`}>
                              {isVoided ? 'ANULADA' : 'PAGADA'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            {isVoided ? (
                              <span className="text-[10px] text-slate-500 italic">
                                {s.credit_note_number ? `NC: ${s.credit_note_number}` : 'Nota de Crédito'}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setSaleToVoid(s);
                                  setVoidReason('Devolución de mercancía');
                                  setPosTargetFiscalNumber(s.fiscal_invoice_number || '00016621');
                                }}
                                className="px-2.5 py-1 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white rounded-lg text-[10px] font-bold border border-rose-500/40 transition cursor-pointer"
                              >
                                Anular Venta
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* 9. MODAL: COMPROBANTE TÉRMICO 80MM DE CIERRE / ARQUEO Z                   */}
      {/* ========================================================================= */}
      {showPosTicketModal && cajaTicket && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-[#0b1120] border border-slate-800 rounded-3xl shadow-2xl max-w-md w-full p-6 text-slate-100 overflow-y-auto max-h-[92vh]">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4 print:hidden">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center text-sm font-bold">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-white">Comprobante de Cierre</h3>
                  <p className="text-xs text-slate-400">{cajaTicket.nombre_caja} &bull; Turno #{cajaTicket.numero}</p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setShowPosTicketModal(false)} 
                className="text-slate-400 hover:text-white text-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* SECCIÓN IMPRIMIBLE TICKET 80MM */}
            <div
              id="seccionTicketCajaPosImprimir"
              className="p-4 bg-white text-black rounded-xl border border-slate-300 text-xs font-mono space-y-3 shadow-inner"
            >
              <div className="text-center border-b border-dashed border-slate-400 pb-2">
                <h4 className="font-black text-sm uppercase">{settings?.pharmacy_name || 'EXPENDIO DE MEDICINAS AMANDA B&V C.A.'}</h4>
                <p className="text-[10px] text-slate-700">RIF: {settings?.rif || 'J-503951060'} &bull; {settings?.sanitary_license || 'SICM: 50530'}</p>
                <p className="font-bold mt-1 text-[11px] text-slate-900">CORTE Y CIERRE DE CAJA</p>
                <p className="text-[10px] text-slate-600">{cajaTicket.fecha_cierre || 'En curso'}</p>
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between"><span>Caja / Terminal:</span><strong className="text-emerald-800">{cajaTicket.nombre_caja}</strong></div>
                <div className="flex justify-between"><span>Turno Consecutivo:</span><strong>#{cajaTicket.numero}</strong></div>
                <div className="flex justify-between"><span>Apertura por:</span><span>{cajaTicket.usuario_apertura_nombre}</span></div>
                <div className="flex justify-between"><span>Cierre por:</span><span>{cajaTicket.usuario_cierre_nombre || cajaTicket.usuario_apertura_nombre}</span></div>
                <div className="flex justify-between"><span>Fecha Apertura:</span><span>{cajaTicket.fecha_apertura}</span></div>
              </div>

              <div className="border-t border-b border-dashed border-slate-400 py-2 space-y-1 text-[11px]">
                <div className="flex justify-between"><span>Fondo Inicial ($):</span><strong>${cajaTicket.monto_apertura_usd.toFixed(2)}</strong></div>
                <div className="flex justify-between"><span>Ventas Efectivo:</span><span>${cajaTicket.ventas_efectivo.toFixed(2)}</span></div>
                <div className="flex justify-between"><span>Ventas Zelle:</span><span>${cajaTicket.ventas_zelle.toFixed(2)}</span></div>
                <div className="flex justify-between font-bold"><span>Ventas Pago Móvil:</span><span>Bs. {(cajaTicket.ventas_pagomovil_bs || 0).toLocaleString('es-VE', { minimumFractionDigits: 2 })}</span></div>
                <div className="flex justify-between font-bold"><span>Ventas Punto de Venta:</span><span>Bs. {(cajaTicket.ventas_punto_bs || 0).toLocaleString('es-VE', { minimumFractionDigits: 2 })}</span></div>
                <div className="flex justify-between font-bold"><span>Ventas Crédito:</span><span>${cajaTicket.ventas_credito.toFixed(2)}</span></div>
                <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-300">
                  <span>TOTAL VENTAS ($):</span><strong>${cajaTicket.total_ventas.toFixed(2)}</strong>
                </div>
                <div className="flex justify-between font-black text-slate-900">
                  <span>TOTAL VENTAS (Bs.):</span>
                  <strong>Bs. {(cajaTicket.total_ventas_bs || (cajaTicket.total_ventas * (cajaTicket.tasa_bcv_apertura || 85.0))).toLocaleString('es-VE', { minimumFractionDigits: 2 })}</strong>
                </div>
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between font-bold"><span>Total Esperado Efectivo:</span><strong>${cajaTicket.total_esperado_efectivo.toFixed(2)}</strong></div>
                <div className="flex justify-between font-bold"><span>Efectivo Declarado:</span><strong>${cajaTicket.declarado_efectivo.toFixed(2)}</strong></div>
                {((cajaTicket.declarado_efectivo_bs || 0) > 0 || (cajaTicket.declarado_efectivo_divisas || 0) > 0) && (
                  <div className="flex justify-between text-[10px] text-slate-700 pl-2">
                    <span>• Conteo Gaveta:</span>
                    <span>Bs. {(cajaTicket.declarado_efectivo_bs || 0).toLocaleString('es-VE', { minimumFractionDigits: 2 })} + ${(cajaTicket.declarado_efectivo_divisas || 0).toFixed(2)} USD</span>
                  </div>
                )}
                {(cajaTicket.declarado_punto_bs || 0) > 0 && (
                  <div className="flex justify-between text-[10px] text-slate-700">
                    <span>Punto / Biopago Decl.:</span>
                    <span>Bs. {(cajaTicket.declarado_punto_bs || 0).toLocaleString('es-VE', { minimumFractionDigits: 2 })} (${cajaTicket.declarado_punto.toFixed(2)})</span>
                  </div>
                )}
                {(cajaTicket.declarado_pagomovil_bs || 0) > 0 && (
                  <div className="flex justify-between text-[10px] text-slate-700">
                    <span>Pago Móvil Decl.:</span>
                    <span>Bs. {(cajaTicket.declarado_pagomovil_bs || 0).toLocaleString('es-VE', { minimumFractionDigits: 2 })} (${cajaTicket.declarado_pagomovil.toFixed(2)})</span>
                  </div>
                )}
                <div className={`flex justify-between text-xs font-black pt-1 border-t border-slate-400 ${
                  cajaTicket.diferencia_efectivo === 0 ? 'text-slate-900' :
                  cajaTicket.diferencia_efectivo > 0 ? 'text-emerald-800' : 'text-rose-800'
                }`}>
                  <span>DIFERENCIA:</span>
                  <strong>{cajaTicket.diferencia_efectivo >= 0 ? '+$' : '-$'}{Math.abs(cajaTicket.diferencia_efectivo).toFixed(2)}</strong>
                </div>
              </div>

              {cajaTicket.observaciones_cierre && (
                <div className="border-t border-dashed border-slate-400 pt-1 text-[10px] text-slate-600">
                  <span>Nota: {cajaTicket.observaciones_cierre}</span>
                </div>
              )}

              {/* Firmas */}
              <div className="border-t border-dashed border-slate-400 pt-3 text-center text-[10px] space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="border-b border-slate-500 w-4/5 mx-auto mb-1"></div>
                    <span>Cajero Entrega</span>
                  </div>
                  <div>
                    <div className="border-b border-slate-500 w-4/5 mx-auto mb-1"></div>
                    <span>Supervisor Recibe</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2 print:hidden">
              <button
                type="button"
                onClick={() => setShowPosTicketModal(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-lg shadow-emerald-600/20"
              >
                <Printer className="w-4 h-4" />
                <span>Imprimir Ticket</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Registrar Nuevo Cliente (POS Rápido) */}
      {showNewCustomerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4 overflow-y-auto animate-in fade-in duration-150">
          <div className="bg-[#1e293b] text-slate-100 rounded-3xl max-w-lg w-full shadow-2xl border border-slate-700 overflow-hidden my-auto animate-in zoom-in-95 duration-150">
            
            {/* Header */}
            <div className="p-4 bg-gradient-to-r from-emerald-800 to-teal-800 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-emerald-300 font-bold shadow-md">
                  <UserPlus className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-sm">Registrar Nuevo Cliente (POS)</h3>
                  <p className="text-[11px] text-emerald-100">
                    Quedará guardado y seleccionado de inmediato para esta venta.
                  </p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setShowNewCustomerModal(false)} 
                className="p-1.5 text-white/70 hover:text-white rounded-lg hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveNewCustomer} className="p-5 space-y-3.5 text-xs">
              
              {/* Documento / Cédula / RIF */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-300 flex items-center justify-between">
                  <span>Cédula de Identidad / RIF:</span>
                  <span className="text-[10px] text-slate-400 font-normal">(Opcional)</span>
                </label>
                <div className="flex gap-2">
                  <select
                    value={newCustIdType}
                    onChange={(e) => setNewCustIdType(e.target.value)}
                    className="w-24 p-2.5 bg-[#0f172a] border border-slate-700 rounded-xl font-bold text-white focus:ring-2 focus:ring-emerald-500 outline-hidden"
                  >
                    <option value="V-">V- (Venezolano)</option>
                    <option value="E-">E- (Extranjero)</option>
                    <option value="J-">J- (Jurídico)</option>
                    <option value="G-">G- (Gubernamental)</option>
                  </select>
                  <input
                    type="text"
                    value={newCustIdNum}
                    onChange={(e) => setNewCustIdNum(e.target.value)}
                    placeholder="Ej: 18456123 o 40192841-0"
                    className="flex-1 p-2.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono focus:ring-2 focus:ring-emerald-500 outline-hidden"
                  />
                </div>
              </div>

              {/* Nombre y Apellido */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-300">
                  Nombre y Apellido / Razón Social: <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newCustName}
                  onChange={(e) => setNewCustName(e.target.value)}
                  placeholder="Ej: María González"
                  className="w-full p-2.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-semibold focus:ring-2 focus:ring-emerald-500 outline-hidden"
                />
              </div>

              {/* Teléfono & Email */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-300">Teléfono (WhatsApp):</label>
                  <input
                    type="text"
                    value={newCustPhone}
                    onChange={(e) => setNewCustPhone(e.target.value)}
                    placeholder="Ej: 0414-1234567"
                    className="w-full p-2.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white font-mono focus:ring-2 focus:ring-emerald-500 outline-hidden"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-300">Correo Electrónico:</label>
                  <input
                    type="email"
                    value={newCustEmail}
                    onChange={(e) => setNewCustEmail(e.target.value)}
                    placeholder="cliente@email.com"
                    className="w-full p-2.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white focus:ring-2 focus:ring-emerald-500 outline-hidden"
                  />
                </div>
              </div>

              {/* Dirección */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-300">Dirección de Domicilio / Entrega:</label>
                <input
                  type="text"
                  value={newCustAddress}
                  onChange={(e) => setNewCustAddress(e.target.value)}
                  placeholder="Ej: Calle Principal Los Rosales, Edif. 4, Apto 2"
                  className="w-full p-2.5 bg-[#0f172a] border border-slate-700 rounded-xl text-white focus:ring-2 focus:ring-emerald-500 outline-hidden"
                />
              </div>

              {/* Condiciones de Crédito */}
              <div className="p-3 bg-[#0f172a] rounded-2xl border border-slate-800 space-y-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Condiciones de Crédito (Cuentas por Cobrar)</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">Límite de Crédito ($ USD):</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={newCustCreditLimit}
                      onChange={(e) => setNewCustCreditLimit(e.target.value)}
                      placeholder="0.00"
                      className="w-full p-2 bg-[#1e293b] border border-slate-700 rounded-xl text-white font-mono font-bold focus:ring-2 focus:ring-emerald-500 outline-hidden"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">Plazo de Pago:</label>
                    <select
                      value={newCustCreditDays}
                      onChange={(e) => setNewCustCreditDays(e.target.value)}
                      className="w-full p-2 bg-[#1e293b] border border-slate-700 rounded-xl text-white font-semibold focus:ring-2 focus:ring-emerald-500 outline-hidden"
                    >
                      <option value="15">15 días</option>
                      <option value="30">30 días</option>
                      <option value="45">45 días</option>
                      <option value="60">60 días</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewCustomerModal(false)}
                  disabled={isSavingCustomer}
                  className="px-4 py-2 text-slate-300 hover:text-white font-bold rounded-xl transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingCustomer}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-black rounded-xl shadow-lg shadow-emerald-700/30 transition flex items-center gap-2 cursor-pointer active:scale-98"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{isSavingCustomer ? 'Guardando...' : 'Guardar y Seleccionar en Venta'}</span>
                </button>
              </div>

            </form>

          </div>
        </div>
      )}

      {/* Floating Customer Toast in POS */}
      {customerSuccessToast && (
        <div className="fixed bottom-5 left-5 z-50 px-4 py-3 rounded-2xl shadow-2xl border bg-emerald-950 border-emerald-500 text-emerald-200 flex items-center gap-2.5 text-xs font-bold animate-in slide-in-from-bottom-5">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>{customerSuccessToast}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: DIAGNÓSTICO Y CONEXIÓN DE IMPRESORA FISCAL (ACLAS PP9-PLUS)        */}
      {/* ========================================================================= */}
      {showFiscalDiagnosticModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl p-6 w-full max-w-lg text-white shadow-2xl space-y-4">
            
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-3">
                <div className={`p-2.5 rounded-xl border ${
                  fiscalBridgeStatus.online 
                    ? 'bg-blue-500/20 text-blue-400 border-blue-500/40' 
                    : 'bg-amber-500/20 text-amber-400 border-amber-500/40'
                }`}>
                  <Landmark className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-white flex items-center gap-2">
                    <span>Impresora Fiscal ACLAS PP9-PLUS</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                      fiscalBridgeStatus.online
                        ? 'bg-blue-500/20 text-blue-300 border border-blue-500/40'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    }`}>
                      {fiscalBridgeStatus.online ? '● Conectada' : '○ Desconectada'}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400">
                    Homologación Oficial SENIAT • The Factory HKA
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowFiscalDiagnosticModal(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Diagnostic Details */}
            <div className="bg-[#0f172a] rounded-2xl p-4 border border-slate-800 space-y-3 text-xs font-mono">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-slate-400">Microservicio Local:</span>
                <span className={fiscalBridgeStatus.online ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                  {fiscalBridgeStatus.online ? 'http://127.0.0.1:9095 (ONLINE)' : 'SIN RESPUESTA'}
                </span>
              </div>
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-slate-400">Modelo Homologado:</span>
                <span className="text-white font-bold">ACLAS PP9 - PLUS (The Factory HKA)</span>
              </div>
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-slate-400">Puerto de Comunicación:</span>
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedFiscalPort || settings?.fiscal_printer_port || 'USB'}
                    onChange={async (e) => {
                      const newPort = e.target.value;
                      setSelectedFiscalPort(newPort);
                      try {
                        await fetch('http://127.0.0.1:9095/api/fiscal/set-port', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ port: newPort })
                        });
                      } catch {}
                      try {
                        await fetch('/api/settings', {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ fiscal_printer_port: newPort })
                        });
                      } catch {}
                      showPosNotification(`Puerto fiscal actualizado a ${newPort}`, 'success');
                      checkFiscalBridge();
                    }}
                    className="bg-[#162032] border border-blue-500/50 text-blue-300 font-bold px-2 py-1 rounded-lg text-xs cursor-pointer focus:outline-none focus:border-blue-400"
                  >
                    <option value="USB">USB (Detección Automática)</option>
                    <option value="COM1">COM1</option>
                    <option value="COM2">COM2</option>
                    <option value="COM3">COM3</option>
                    <option value="COM4">COM4</option>
                    <option value="COM5">COM5</option>
                    <option value="COM6">COM6</option>
                    <option value="COM7">COM7</option>
                    <option value="COM8">COM8</option>
                    <option value="COM99">COM99 (Virtual The Factory)</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Protocolo SENIAT:</span>
                <span className="text-slate-200">The Factory HKA V8.5.0 (STX/ETX/LRC)</span>
              </div>
            </div>

            {/* Practical connection guidance */}
            <div className="p-3 bg-blue-950/30 border border-blue-800/40 rounded-xl text-[11px] text-blue-200/90 space-y-1">
              <p className="font-bold text-blue-300 flex items-center gap-1.5">
                <span>💡</span>
                <span>Configuración de Puerto:</span>
              </p>
              <p>• Si la impresora está conectada mediante cable USB estándar, déjala en <strong>USB (Detección Automática)</strong>. El sistema enviará el comando ENQ a todos los puertos serie USB hasta encontrar la ACLAS PP9 Plus.</p>
              <p>• Si conoces el puerto COM asignado por Windows en el Administrador de Dispositivos (ej. COM3 o COM4), selecciónalo arriba y haz clic en <strong>Probar Impresora (ENQ)</strong>.</p>
            </div>

            {/* Test result box */}
            {fiscalTestResult && (
              <div className={`p-3 rounded-xl border text-xs font-mono ${
                fiscalTestResult.success 
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200' 
                  : 'bg-rose-950/60 border-rose-500/40 text-rose-200'
              }`}>
                <div className="font-bold mb-1">
                  {fiscalTestResult.success ? '✓ Respuesta del Equipo Homologado:' : '⚠️ Diagnóstico de Comunicación:'}
                </div>
                <div>{fiscalTestResult.message || fiscalTestResult.error}</div>
                {fiscalTestResult.model && <div>• Modelo: {fiscalTestResult.model}</div>}
                {fiscalTestResult.port && <div>• Puerto probado: {fiscalTestResult.port}</div>}
              </div>
            )}

            {/* Help instructions if offline */}
            {!fiscalBridgeStatus.online && (
              <div className="p-3 bg-amber-950/40 border border-amber-800/40 rounded-xl text-xs text-amber-200/90 space-y-1">
                <p className="font-bold flex items-center gap-1.5 text-amber-300">
                  <AlertCircle className="w-4 h-4" />
                  <span>¿Cómo iniciar el puente fiscal?</span>
                </p>
                <p>1. Conecta la impresora ACLAS PP9-PLUS con el cable USB a la computadora de caja y enciéndela.</p>
                <p>2. Abre la carpeta <code>fiscal-bridge</code> en esta máquina y ejecuta <strong>iniciar-impresora-fiscal.bat</strong> (o <strong>INSTALAR-INICIO-AUTOMATICO.bat</strong>).</p>
                <p>3. Pulsa "Reintentar Conexión" a continuación.</p>
              </div>
            )}

            {/* Reportes Fiscales Oficiales SENIAT (X y Z) */}
            <div className="bg-[#0f172a] rounded-2xl p-4 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-xs text-white flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-blue-400" />
                  <span>Reportes Fiscales Oficiales (SENIAT)</span>
                </span>
                <span className="text-[10px] text-slate-400 font-mono">ACLAS PP9 - PLUS</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={fiscalReportLoading !== null}
                  onClick={() => handleExecuteFiscalReport('x')}
                  className="py-2.5 px-3 bg-blue-950/70 hover:bg-blue-900/80 border border-blue-700/60 text-blue-200 rounded-xl text-xs font-black transition flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-50 shadow-sm"
                  title="Emitir Reporte X (Lectura Parcial sin Cierre)"
                >
                  <span className="text-sm font-black flex items-center gap-1.5">
                    {fiscalReportLoading === 'x' && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    REPORTE X
                  </span>
                  <span className="text-[9px] text-blue-300 font-normal">Corte Parcial / Arqueo</span>
                </button>

                <button
                  type="button"
                  disabled={fiscalReportLoading !== null}
                  onClick={() => handleExecuteFiscalReport('z')}
                  className="py-2.5 px-3 bg-[#cf152b]/25 hover:bg-[#cf152b]/40 border border-red-700/60 text-red-200 rounded-xl text-xs font-black transition flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-50 shadow-sm"
                  title="Emitir Reporte Z (Cierre Fiscal Diario Oficial SENIAT)"
                >
                  <span className="text-sm font-black flex items-center gap-1.5">
                    {fiscalReportLoading === 'z' && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    REPORTE Z
                  </span>
                  <span className="text-[9px] text-red-300 font-normal">Cierre Fiscal Diario</span>
                </button>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={checkFiscalBridge}
                className="flex-1 py-2.5 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer border border-slate-700"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar Conexión</span>
              </button>

              <button
                type="button"
                onClick={handleTestFiscalPing}
                disabled={fiscalDiagnosticLoading}
                className="flex-1 py-2.5 px-3 bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-md"
              >
                <Sparkles className={`w-3.5 h-3.5 ${fiscalDiagnosticLoading ? 'animate-spin' : ''}`} />
                <span>{fiscalDiagnosticLoading ? 'Probando...' : 'Probar Impresora (ENQ)'}</span>
              </button>

              <button
                type="button"
                onClick={handleOpenDrawerFiscal}
                className="py-2.5 px-3 bg-slate-800 hover:bg-slate-700 text-amber-400 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer border border-slate-700"
                title="Enviar comando para abrir la gaveta de dinero conectada a la impresora"
              >
                <Landmark className="w-3.5 h-3.5" />
                <span>Abrir Gaveta</span>
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Floating Toast Notification in POS */}
      {posToast && (
        <div className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl shadow-2xl border flex items-center gap-2.5 text-xs font-bold animate-in slide-in-from-bottom-5 ${
          posToast.type === 'success' ? 'bg-emerald-950 border-emerald-500 text-emerald-200' :
          posToast.type === 'error' ? 'bg-rose-950 border-rose-500 text-rose-200' :
          'bg-slate-900 border-slate-700 text-slate-200'
        }`}>
          {posToast.type === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-amber-400" />}
          <span>{posToast.text}</span>
        </div>
      )}

      {/* Estilos para impresión de ticket térmico 80mm en POS */}
      <style>{`
        @media print {
          body * {
            visibility: hidden;
          }
          #seccionTicketCajaPosImprimir, #seccionTicketCajaPosImprimir * {
            visibility: visible;
          }
          #seccionTicketCajaPosImprimir {
            position: absolute;
            left: 0;
            top: 0;
            width: 80mm !important;
            max-width: 80mm !important;
            margin: 0 auto !important;
            padding: 4mm !important;
            background: white !important;
            color: black !important;
            font-family: monospace !important;
          }
          @page {
            margin: 2mm;
            size: 80mm auto;
          }
        }
      `}</style>

    </div>
  );
};
