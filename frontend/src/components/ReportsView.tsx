import React, { useState, useEffect, useMemo } from 'react';
import { 
  BarChart3, DollarSign, TrendingUp, Package, 
  Calendar, CreditCard, PieChart, ArrowUpRight, Download, Filter,
  Printer, RefreshCw, Landmark, ShieldCheck, FileText, CheckCircle2,
  Percent, ArrowRight, HelpCircle, ArrowLeft, Truck, Layers,
  Sparkles, Check, ChevronRight, X, AlertTriangle, Trash2, Receipt, Search
} from 'lucide-react';
import { Settings } from '../types';
import { mapSaleItemsToFiscal } from '../utils/fiscal';
import { getPaymentMethodDisplay, getCanonicalPaymentGroupKey } from '../utils/fiscalPayments';
import { InventoryReportView } from './InventoryReportView';
import { OnlineOrdersReportView } from './OnlineOrdersReportView';

interface Props {
  settings?: Settings | null;
}

export const ReportsView: React.FC<Props> = ({ settings }) => {
  const [selectedReport, setSelectedReport] = useState<'HUB' | 'FINANCIAL' | 'INVENTORY' | 'ONLINE'>('HUB');

  const now = new Date();
  const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
  const todayStr = now.toISOString().split('T')[0];

  const [startDate, setStartDate] = useState(firstDayOfMonth);
  const [endDate, setEndDate] = useState(todayStr);
  const [quickFilter, setQuickFilter] = useState<'TODAY' | 'YESTERDAY' | 'WEEK' | 'MONTH' | 'PREV_MONTH' | 'ALL'>('MONTH');
  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'SENIAT' | 'PAYMENTS' | 'PRODUCTS' | 'INVOICES'>('OVERVIEW');
  const [reportData, setReportData] = useState<any>(null);
    const [loading, setLoading] = useState(true);

  // Estados para Anulaciones y Notas de Crédito SENIAT
  const [saleToVoid, setSaleToVoid] = useState<any>(null);
  const [targetFiscalNumber, setTargetFiscalNumber] = useState<string>('');
  const [targetFiscalSerial, setTargetFiscalSerial] = useState<string>('ZZP0014899');
  const [voidReason, setVoidReason] = useState<string>('Devolución de cliente / Corrección de factura');
  const [transmitToFiscalPrinter, setTransmitToFiscalPrinter] = useState<boolean>(true);
  const [isVoidingSale, setIsVoidingSale] = useState<boolean>(false);
  const [invoiceSearch, setInvoiceSearch] = useState<string>('');
  const [invoiceMethodFilter, setInvoiceMethodFilter] = useState<string>('ALL');
  const [selectedPaymentFilter, setSelectedPaymentFilter] = useState<{
    groupKey: string;
    label: string;
    icon: string;
    code: string;
  } | null>(null);
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Estados para Nota de Crédito Manual / Fiscal Directa
  const [showManualNcModal, setShowManualNcModal] = useState<boolean>(false);
  const [manualNcNumber, setManualNcNumber] = useState<string>('');
  const [manualNcSerial, setManualNcSerial] = useState<string>('ZZP0014899');
  const [manualNcDate, setManualNcDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [manualNcConcept, setManualNcConcept] = useState<string>('Devolución de medicamentos');
  const [manualNcAmountUsd, setManualNcAmountUsd] = useState<string>('');
  const [manualNcAmountBs, setManualNcAmountBs] = useState<string>('');
  const [isSendingManualNc, setIsSendingManualNc] = useState<boolean>(false);

  const showToast = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 5500);
  };

  const downloadCsvReport = (filename: string, headers: string[], rows: (string | number)[][]) => {
    const escapeCell = (val: string | number) => {
      const s = String(val ?? '');
      return `"${s.replace(/"/g, '""')}"`;
    };
    const csvContent = '\uFEFF' + [headers, ...rows].map(r => r.map(escapeCell).join(';')).join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const getInvoicePaymentMatch = (inv: any, groupKey: string, fallbackRate: number) => {
    const paymentsList: any[] = Array.isArray(inv.payments) ? inv.payments : [];
    if (paymentsList.length > 0) {
      const matched = paymentsList.filter(
        (p) => (p.group_key || getCanonicalPaymentGroupKey(p.payment_method, p.currency)) === groupKey
      );
      if (matched.length === 0) return null;
      const paidUsd = matched.reduce((sum, p) => sum + (Number(p.amount_usd) || 0), 0);
      const paidBs = matched.reduce((sum, p) => sum + (Number(p.amount_bs) || 0), 0);
      const references = matched.map((p) => String(p.reference || '').trim()).filter(Boolean).join(', ');
      return { paidUsd, paidBs, references };
    }
    if (getCanonicalPaymentGroupKey(inv.payment_method, 'BS') === groupKey) {
      const totalUsd = Number(inv.total) || 0;
      const totalBs = Number(inv.total_bs) || totalUsd * (Number(inv.exchange_rate) || fallbackRate);
      return { paidUsd: totalUsd, paidBs: totalBs, references: '' };
    }
    return null;
  };

  const handleOpenVoidModal = (inv: any) => {
    setSaleToVoid(inv);
    const defaultNum = inv.fiscal_invoice_number || (inv.invoice_number ? inv.invoice_number.replace(/\D/g, '') : '00000003');
    setTargetFiscalNumber(defaultNum || '00016621');
    setTargetFiscalSerial(inv.fiscal_serial || 'ZZP0014899');
    setVoidReason('Devolución de cliente / Corrección de factura');
    setTransmitToFiscalPrinter(true);
  };

  const handleExecuteVoidSale = async () => {
    if (!saleToVoid) return;
    setIsVoidingSale(true);
    try {
      let fullSale = saleToVoid;
      try {
        const detRes = await fetch(`/api/sales/${saleToVoid.id}`);
        if (detRes.ok) {
          fullSale = await detRes.json();
        }
      } catch (e) {
        console.warn('Could not fetch sale details, using existing info', e);
      }

      // Anular en backend (reversión de inventario de lotes y estado VOIDED)
      const voidRes = await fetch(`/api/sales/${saleToVoid.id}/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: voidReason || 'Devolución de mercancía',
          employeeId: 1
        })
      });
      let voidData: any = null;
      try {
        voidData = await voidRes.json();
      } catch (e) {
        throw new Error(`Error en el servidor (${voidRes.status}): Verifique el servicio.`);
      }
      if (!voidRes.ok) throw new Error(voidData?.error || 'Error al anular la venta en sistema');

      // Transmitir Nota de Crédito a la impresora fiscal física en localhost:9095 si está habilitado
      if (transmitToFiscalPrinter) {
        try {
          const LOCAL_BRIDGE = 'http://127.0.0.1:9095';
          const effectiveRate = Number(fullSale.exchange_rate) || (settings?.exchange_rate || 889.58);
          const printerPort = settings?.fiscal_printer_port || 'USB';

          const saleItems = (fullSale.items && fullSale.items.length > 0) ? fullSale.items : [
            {
              product_name: 'MEDICAMENTO / DEVOLUCION',
              quantity: 1,
              unit_price: Number(fullSale.total || 0),
              tax: 0
            }
          ];

          const creditPayload = {
            originalInvoiceNumber: targetFiscalNumber || fullSale.fiscal_invoice_number || '00016621',
            originalPrinterSerial: targetFiscalSerial || fullSale.fiscal_serial || 'ZZP0014899',
            originalInvoiceDate: fullSale.created_at || new Date().toISOString().split('T')[0],
            port: printerPort,
            model: settings?.fiscal_printer_model || 'ACLAS PP9 - PLUS',
            client: {
              name: fullSale.customer_name || 'CONSUMIDOR FINAL',
              ci: fullSale.customer_id_number || 'V-00000000',
              address: 'ARENALES, TORRES, LARA',
              phone: ''
            },
            items: mapSaleItemsToFiscal(saleItems, effectiveRate),
            total: Number(fullSale.total || 0) * effectiveRate,
            exchangeRate: effectiveRate,
            isConvertedToVes: true,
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
            const ncNum = ncData.creditNoteNumber || ncData.fiscalInvoiceNumber || targetFiscalNumber;
            const ncSerial = ncData.printerSerial || targetFiscalSerial || 'ZZP0014899';
            await fetch(`/api/sales/${saleToVoid.id}/credit-note-confirm`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                credit_note_number: ncNum,
                credit_note_serial: ncSerial
              })
            }).catch(console.warn);

            showToast(`✓ Nota de Crédito #${ncNum} emitida con éxito en impresora fiscal ACLAS PP9 y stock devuelto a inventario.`, 'success');
          } else {
            showToast(`Venta anulada e inventario devuelto en sistema. Aviso impresora: ${ncData.error || 'Verifique conexión del puente fiscal'}`, 'info');
          }
        } catch (fErr: any) {
          showToast(`Venta anulada e inventario devuelto en sistema. No se pudo conectar al puente fiscal local (localhost:9095)`, 'info');
        }
      } else {
        showToast(`✓ Venta anulada exitosamente en el sistema e inventario devuelto.`, 'success');
      }

      setSaleToVoid(null);
      fetchFinancialReport(startDate, endDate);
    } catch (err: any) {
      showToast(`Error al anular la venta: ${err.message}`, 'error');
    } finally {
      setIsVoidingSale(false);
    }
  };

  const handleExecuteManualCreditNote = async () => {
    if (!manualNcNumber) {
      showToast('Por favor introduce el número de factura fiscal afectada.', 'error');
      return;
    }
    setIsSendingManualNc(true);
    try {
      const LOCAL_BRIDGE = 'http://127.0.0.1:9095';
      const effectiveRate = Number(settings?.exchange_rate) || 889.58;
      const amountBs = parseFloat(manualNcAmountBs) || ((parseFloat(manualNcAmountUsd) || 0) * effectiveRate);

      if (amountBs <= 0) {
        throw new Error('El monto de la Nota de Crédito debe ser mayor a cero.');
      }

      const payload = {
        originalInvoiceNumber: manualNcNumber,
        originalPrinterSerial: manualNcSerial || 'ZZP0014899',
        originalInvoiceDate: manualNcDate,
        port: settings?.fiscal_printer_port || 'USB',
        model: settings?.fiscal_printer_model || 'ACLAS PP9 - PLUS',
        client: {
          name: 'CONSUMIDOR FINAL',
          ci: 'V-00000000',
          address: 'ARENALES, TORRES, LARA',
          phone: ''
        },
        items: [
          {
            name: manualNcConcept || 'DEVOLUCION DE MEDICAMENTOS',
            quantity: 1,
            salePrice: amountBs,
            taxPercentage: 0
          }
        ],
        total: amountBs,
        exchangeRate: effectiveRate,
        isConvertedToVes: true,
        reason: manualNcConcept || 'DEVOLUCION DE MERCANCIA'
      };

      const res = await fetch(`${LOCAL_BRIDGE}/api/fiscal/credit-note`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(35000)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'La impresora fiscal rechazó el comando de Nota de Crédito.');
      }

      showToast(`✓ Nota de Crédito #${data.creditNoteNumber || manualNcNumber} emitida exitosamente en ACLAS PP9.`, 'success');
      setShowManualNcModal(false);
      setManualNcNumber('');
      setManualNcAmountUsd('');
      setManualNcAmountBs('');
    } catch (err: any) {
      showToast(`Error emitiendo Nota de Crédito manual: ${err.message}`, 'error');
    } finally {
      setIsSendingManualNc(false);
    }
  };

  const fetchFinancialReport = async (start = startDate, end = endDate) => {
    setLoading(true);
    try {
      const queryParams = new URLSearchParams();
      if (start) queryParams.append('startDate', start);
      if (end) queryParams.append('endDate', end);

      const res = await fetch(`/api/reports/financial?${queryParams.toString()}`);
      if (!res.ok) throw new Error('Error al cargar reporte financiero');
      const data = await res.json();
      setReportData(data);
    } catch (err) {
      console.error('Error fetching financial report:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchFinancialReport(startDate, endDate);
  }, []);

  const handleApplyFilter = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    fetchFinancialReport(startDate, endDate);
  };

  const setQuickRange = (type: 'TODAY' | 'YESTERDAY' | 'WEEK' | 'MONTH' | 'PREV_MONTH' | 'ALL') => {
    setQuickFilter(type);
    const curr = new Date();
    let s = '';
    let e = curr.toISOString().split('T')[0];

    if (type === 'TODAY') {
      s = e;
    } else if (type === 'YESTERDAY') {
      const yest = new Date(curr.getTime() - 24 * 60 * 60 * 1000);
      s = yest.toISOString().split('T')[0];
      e = s;
    } else if (type === 'WEEK') {
      const lastWeek = new Date(curr.getTime() - 7 * 24 * 60 * 60 * 1000);
      s = lastWeek.toISOString().split('T')[0];
    } else if (type === 'MONTH') {
      s = new Date(curr.getFullYear(), curr.getMonth(), 1).toISOString().split('T')[0];
    } else if (type === 'PREV_MONTH') {
      const prevFirst = new Date(curr.getFullYear(), curr.getMonth() - 1, 1).toISOString().split('T')[0];
      const prevLast = new Date(curr.getFullYear(), curr.getMonth(), 0).toISOString().split('T')[0];
      s = prevFirst;
      e = prevLast;
    } else if (type === 'ALL') {
      s = '';
      e = '';
    }

    setStartDate(s);
    setEndDate(e);
    fetchFinancialReport(s, e);
  };

  // Sub-views switching
  if (selectedReport === 'INVENTORY') {
    return <InventoryReportView onBack={() => setSelectedReport('HUB')} />;
  }

  if (selectedReport === 'ONLINE') {
    return <OnlineOrdersReportView settings={settings || null} onBack={() => setSelectedReport('HUB')} />;
  }

  if (selectedReport === 'HUB') {
    return (
      <div className="space-y-6">
        {/* Hub Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div>
            <h2 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2">
              <span className="p-2 rounded-xl bg-[#006837] text-white shadow-md text-base">
                📊
              </span>
              <span>Centro de Reportes y Analítica</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Accede a los módulos de auditoría financiera, valoración de existencias e informes de ventas.
            </p>
          </div>
        </div>

        {/* Catalog Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {/* Card 1: Reporte Financiero SENIAT */}
          <div 
            onClick={() => setSelectedReport('FINANCIAL')}
            className="group relative bg-slate-900 hover:bg-slate-850 border border-slate-800 hover:border-emerald-600/60 rounded-2xl p-6 transition-all duration-200 cursor-pointer shadow-md hover:shadow-xl flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 group-hover:scale-110 transition-transform">
                  <Landmark className="w-6 h-6" />
                </div>
                <span className="text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-800/80">
                  Fiscal & Contable
                </span>
              </div>

              <h3 className="text-lg font-black text-white group-hover:text-emerald-400 transition-colors">
                Reportes Financieros y Fiscales (SENIAT)
              </h3>
              <p className="text-xs text-slate-400 mt-2 line-clamp-3">
                Auditoría de ingresos brutos, costo de reposición de mercancía (COGS), ganancia neta real y cálculo de débito fiscal IVA para declaraciones.
              </p>

              <div className="mt-4 pt-4 border-t border-slate-800/80 space-y-1.5 text-xs text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Auditoría de Ventas e Ingresos Totales</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Cálculo de IVA y Libro de Ventas</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Distribución de métodos de pago</span>
                </div>
              </div>
            </div>

            <div className="mt-6 pt-3 flex items-center justify-between text-xs font-black text-emerald-400 group-hover:translate-x-1 transition-transform">
              <span>Abrir Reporte Financiero</span>
              <ArrowRight className="w-4 h-4" />
            </div>
          </div>

          {/* Card 2: Reporte de Inventario y Existencias */}
          <div 
            onClick={() => setSelectedReport('INVENTORY')}
            className="group relative bg-slate-900 hover:bg-slate-850 border border-slate-800 hover:border-blue-600/60 rounded-2xl p-6 transition-all duration-200 cursor-pointer shadow-md hover:shadow-xl flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="p-3 rounded-xl bg-blue-500/10 text-blue-400 border border-blue-500/20 group-hover:scale-110 transition-transform">
                  <Package className="w-6 h-6" />
                </div>
                <span className="text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-full bg-blue-950/80 text-blue-300 border border-blue-800/80">
                  Inventario & Costos
                </span>
              </div>

              <h3 className="text-lg font-black text-white group-hover:text-blue-400 transition-colors">
                Reportes de Inventario y Existencias
              </h3>
              <p className="text-xs text-slate-400 mt-2 line-clamp-3">
                Total de artículos registrados, valoración a precio costo y venta, margen proyectado, poco stock, más vendidos y artículos sin rotación.
              </p>

              <div className="mt-4 pt-4 border-t border-slate-800/80 space-y-1.5 text-xs text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                  <span>Valoración en $ y Bs. (Tasa BCV)</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                  <span>Artículos con Poco Stock y Agotados</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                  <span>Top Más Vendidos vs Artículos Sin Rotación</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                  <span>Desglose por Categorías y Lotes por Vencer</span>
                </div>
              </div>
            </div>

            <div className="mt-6 pt-3 flex items-center justify-between text-xs font-black text-blue-400 group-hover:translate-x-1 transition-transform">
              <span>Abrir Reporte de Inventario</span>
              <ArrowRight className="w-4 h-4" />
            </div>
          </div>

          {/* Card 3: Reporte de Ventas Web & Delivery */}
          <div 
            onClick={() => setSelectedReport('ONLINE')}
            className="group relative bg-slate-900 hover:bg-slate-850 border border-slate-800 hover:border-purple-600/60 rounded-2xl p-6 transition-all duration-200 cursor-pointer shadow-md hover:shadow-xl flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="p-3 rounded-xl bg-purple-500/10 text-purple-400 border border-purple-500/20 group-hover:scale-110 transition-transform">
                  <Truck className="w-6 h-6" />
                </div>
                <span className="text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-full bg-purple-950/80 text-purple-300 border border-purple-800/80">
                  Comercio Digital
                </span>
              </div>

              <h3 className="text-lg font-black text-white group-hover:text-purple-400 transition-colors">
                Reportes de Ventas Web & Delivery
              </h3>
              <p className="text-xs text-slate-400 mt-2 line-clamp-3">
                Historial de pedidos recibidos por la tienda online, recaudación en divisas y bolívares, y logística de entregas a domicilio y pickup.
              </p>

              <div className="mt-4 pt-4 border-t border-slate-800/80 space-y-1.5 text-xs text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                  <span>Envíos a Domicilio y Retiros en Tienda</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                  <span>Verificación de Comprobantes de Pago</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                  <span>Medicamentos con Mayor Demanda Online</span>
                </div>
              </div>
            </div>

            <div className="mt-6 pt-3 flex items-center justify-between text-xs font-black text-purple-400 group-hover:translate-x-1 transition-transform">
              <span>Abrir Reporte Digital</span>
              <ArrowRight className="w-4 h-4" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const summary = reportData?.summary || {};
  const totalRev = summary.totalRevenueUsd || 0;
  const totalCogs = summary.totalCogsUsd || 0;
  const grossProfit = summary.grossProfitUsd || 0;
  const totalTax = summary.totalTaxUsd || 0;
  const rate = summary.avgRate || 85.0;

  // Percentage distribution of each gross dollar
  const cogsPct = totalRev > 0 ? ((totalCogs / totalRev) * 100) : 0;
  const profitPct = totalRev > 0 ? ((grossProfit / totalRev) * 100) : 0;
  const taxPct = totalRev > 0 ? ((totalTax / totalRev) * 100) : 0;

  return (
    <div className="space-y-6 print:m-0 print:p-0">
      
      {/* Top Header & Export Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-800 print:hidden">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setSelectedReport('HUB')}
            className="p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition shadow-sm cursor-pointer flex items-center gap-1.5 text-xs font-bold mr-1"
            title="Volver a la lista de reportes"
          >
            <ArrowLeft className="w-4 h-4 text-emerald-400" />
            <span className="hidden sm:inline">Volver a Reportes</span>
          </button>

          <div>
            <h2 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2">
              <span className="p-2 rounded-xl bg-[#006837] text-white shadow-md text-base">
                📊
              </span>
              <span>Reportes Financieros y Fiscales (SENIAT)</span>
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Auditoría de ingresos brutos, costo de reposición de mercancía, ganancia neta real e IVA a declarar.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => fetchFinancialReport(startDate, endDate)}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 font-bold text-xs flex items-center gap-1.5 shadow-md transition active:scale-95 cursor-pointer"
            title="Refrescar datos"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>

          <button
            onClick={() => window.print()}
            className="px-4 py-2 rounded-xl bg-[#006837] hover:bg-[#00522c] text-white font-extrabold text-xs flex items-center gap-1.5 shadow-md shadow-emerald-900/20 transition active:scale-95 cursor-pointer"
            title="Imprimir informe contable o guardar en PDF"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Imprimir / PDF</span>
          </button>
        </div>
      </div>

      {/* Printable Header (Visible only when printing) */}
      <div className="hidden print:block mb-6 border-b-2 border-slate-900 pb-3">
        <div className="flex justify-between items-center">
          <div>
            <h1 className="text-xl font-black text-slate-900">Expendio de Medicinas Amanda B&V C.A.</h1>
            <p className="text-xs text-slate-600">RIF: J-40192841-0 &bull; SICM: 50530 &bull; Caracas, Venezuela</p>
            <p className="text-xs font-bold text-slate-800 mt-1">
              INFORME FINANCIERO Y DECLARACIÓN DE DÉBITO FISCAL (SENIAT)
            </p>
          </div>
          <div className="text-right text-xs">
            <p className="font-mono font-bold">Período: {startDate || 'Inicio'} hasta {endDate || 'Hoy'}</p>
            <p className="text-slate-500">Emitido: {new Date().toLocaleString()}</p>
            <p className="text-slate-500">Tasa de Cambio Oficial: Bs. {rate.toFixed(2)}</p>
          </div>
        </div>
      </div>

      {/* Date Range Filter Bar (Calendario) */}
      <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 shadow-md print:hidden space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          
          {/* Quick Filter Buttons */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
            <span className="text-[11px] font-bold text-slate-400 flex items-center gap-1 mr-1">
              <Calendar className="w-3.5 h-3.5" /> Período:
            </span>
            {[
              { key: 'TODAY', label: 'Hoy' },
              { key: 'YESTERDAY', label: 'Ayer' },
              { key: 'WEEK', label: 'Últimos 7 Días' },
              { key: 'MONTH', label: 'Este Mes' },
              { key: 'PREV_MONTH', label: 'Mes Anterior' },
              { key: 'ALL', label: 'Todo el Historial' }
            ].map(f => (
              <button
                key={f.key}
                type="button"
                onClick={() => setQuickRange(f.key as any)}
                className={`px-3 py-1.5 rounded-xl font-bold transition whitespace-nowrap cursor-pointer ${
                  quickFilter === f.key
                    ? 'bg-[#006837] text-white shadow-md'
                    : 'bg-[#0f172a] text-slate-300 hover:bg-slate-800 border border-slate-800'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Date Picker Form */}
          <form onSubmit={handleApplyFilter} className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-[#0f172a] border border-slate-700 rounded-xl px-2.5 py-1 text-xs">
              <span className="text-slate-400 text-[10px] font-bold uppercase">Desde</span>
              <input
                type="date"
                value={startDate}
                onChange={e => {
                  setStartDate(e.target.value);
                  setQuickFilter('ALL');
                }}
                className="bg-transparent font-semibold text-white text-xs focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 bg-[#0f172a] border border-slate-700 rounded-xl px-2.5 py-1 text-xs">
              <span className="text-slate-400 text-[10px] font-bold uppercase">Hasta</span>
              <input
                type="date"
                value={endDate}
                onChange={e => {
                  setEndDate(e.target.value);
                  setQuickFilter('ALL');
                }}
                className="bg-transparent font-semibold text-white text-xs focus:outline-none"
              />
            </div>

            <button
              type="submit"
              className="px-4 py-2 bg-[#cf152b] hover:bg-[#b01023] active:scale-95 text-white font-bold text-xs rounded-xl shadow-md transition cursor-pointer"
            >
              Filtrar
            </button>
          </form>
        </div>
      </div>

      {/* 4 Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        
        {/* 1. Total Ventas */}
        <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-md relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              1. Ventas Totales Facturadas
            </span>
            <div className="w-8 h-8 rounded-xl bg-blue-950/70 text-blue-400 border border-blue-800/80 flex items-center justify-center font-bold">
              💵
            </div>
          </div>
          <div className="mt-2">
            <p className="text-2xl font-black text-white font-mono">
              ${totalRev.toFixed(2)}
            </p>
            <p className="text-xs font-extrabold text-blue-400 font-mono mt-0.5">
              Bs. {(totalRev * rate).toFixed(2)}
            </p>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
            <span>{summary.totalInvoices || 0} facturas</span>
            <span>{summary.totalUnitsSold || 0} unidades</span>
          </div>
        </div>

        {/* 2. Costo Mercancía Vendida */}
        <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-md relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              2. Costo Mercancía (Para Reponer)
            </span>
            <div className="w-8 h-8 rounded-xl bg-amber-950/70 text-amber-400 border border-amber-800/80 flex items-center justify-center font-bold">
              📦
            </div>
          </div>
          <div className="mt-2">
            <p className="text-2xl font-black text-amber-400 font-mono">
              ${totalCogs.toFixed(2)}
            </p>
            <p className="text-xs font-extrabold text-slate-400 font-mono mt-0.5">
              Bs. {(totalCogs * rate).toFixed(2)}
            </p>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-800 text-[11px] text-amber-300 font-semibold truncate">
            {cogsPct.toFixed(1)}% del ingreso bruto (A droguerías)
          </div>
        </div>

        {/* 3. Tu Ganancia Neta Real */}
        <div className="bg-gradient-to-br from-emerald-950/80 via-slate-900 to-emerald-950/50 p-5 rounded-2xl border-2 border-emerald-500 shadow-lg relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-emerald-400 uppercase tracking-wider">
              3. Tu Ganancia Neta Real
            </span>
            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950">
              +{summary.profitMarginPercent || 0}% Margen
            </span>
          </div>
          <div className="mt-2">
            <p className="text-3xl font-black text-emerald-400 font-mono">
              +${grossProfit.toFixed(2)}
            </p>
            <p className="text-xs font-black text-emerald-300 font-mono mt-0.5">
              +Bs. {(grossProfit * rate).toFixed(2)}
            </p>
          </div>
          <div className="mt-3 pt-2.5 border-t border-emerald-800/80 text-[11px] text-emerald-300 font-bold">
            Utilidad neta limpia en tu bolsillo ({profitPct.toFixed(1)}% de la venta)
          </div>
        </div>

        {/* 4. IVA a Pagar al SENIAT */}
        <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-md relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              4. IVA a Pagar al SENIAT
            </span>
            <div className="w-8 h-8 rounded-xl bg-purple-950/70 text-purple-400 border border-purple-800/80 flex items-center justify-center font-bold">
              🏛️
            </div>
          </div>
          <div className="mt-2">
            <p className="text-2xl font-black text-purple-300 font-mono">
              ${totalTax.toFixed(2)}
            </p>
            <p className="text-xs font-extrabold text-purple-400 font-mono mt-0.5">
              Bs. {(totalTax * rate).toFixed(2)}
            </p>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-800 text-[11px] text-slate-400">
            16% sobre artículos gravados (No es ganancia)
          </div>
        </div>

      </div>

      {/* Visual Flow Distribution Banner */}
      <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-md space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
          <div>
            <h4 className="font-extrabold text-white text-sm flex items-center gap-1.5">
              <span>🎯</span>
              <span>Distribución Real del Dinero Ingresado:</span>
            </h4>
            <p className="text-xs text-slate-400">
              Desglose visual exacto de cómo se divide cada dólar y bolívar facturado en el período:
            </p>
          </div>
          <span className="text-xs font-bold font-mono text-emerald-400 bg-[#0f172a] border border-slate-800 px-3 py-1 rounded-xl">
            Tasa Oficial: 1 USD = Bs. {rate.toFixed(2)}
          </span>
        </div>

        {/* Visual 3-part Progress Bar */}
        <div className="w-full h-5 rounded-xl bg-slate-800 overflow-hidden flex shadow-inner">
          <div 
            style={{ width: `${Math.max(cogsPct, 1)}%` }} 
            className="bg-amber-500 h-full flex items-center justify-center text-[10px] text-white font-extrabold transition-all duration-500"
            title={`Costo Mercancía: $${totalCogs.toFixed(2)} (${cogsPct.toFixed(1)}%)`}
          >
            {cogsPct > 15 && `Mercancía ${cogsPct.toFixed(0)}%`}
          </div>
          <div 
            style={{ width: `${Math.max(profitPct, 1)}%` }} 
            className="bg-[#006837] h-full flex items-center justify-center text-[10px] text-white font-extrabold transition-all duration-500"
            title={`Tu Ganancia Real: $${grossProfit.toFixed(2)} (${profitPct.toFixed(1)}%)`}
          >
            {profitPct > 15 && `Tu Ganancia ${profitPct.toFixed(0)}%`}
          </div>
          <div 
            style={{ width: `${Math.max(taxPct, 1)}%` }} 
            className="bg-purple-700 h-full flex items-center justify-center text-[10px] text-white font-extrabold transition-all duration-500"
            title={`IVA SENIAT: $${totalTax.toFixed(2)} (${taxPct.toFixed(1)}%)`}
          >
            {taxPct > 8 && `IVA ${taxPct.toFixed(0)}%`}
          </div>
        </div>

        {/* Distribution Pills */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 text-xs">
          <div className="p-3 bg-amber-950/40 border border-amber-800/70 rounded-xl flex items-center justify-between">
            <div>
              <span className="text-[10px] font-black uppercase text-amber-300 block">Costo de Mercancía</span>
              <strong className="text-sm font-mono text-white">${totalCogs.toFixed(2)}</strong>
              <span className="text-[10px] text-slate-400 font-mono block">Bs. {(totalCogs * rate).toFixed(2)}</span>
            </div>
            <span className="text-xs font-black text-amber-200 bg-amber-900/60 border border-amber-700/80 px-2 py-1 rounded-lg">
              {cogsPct.toFixed(1)}%
            </span>
          </div>

          <div className="p-3 bg-emerald-950/40 border border-emerald-700/70 rounded-xl flex items-center justify-between">
            <div>
              <span className="text-[10px] font-black uppercase text-emerald-400 block">Tu Ganancia Neta</span>
              <strong className="text-sm font-mono text-emerald-400">+${grossProfit.toFixed(2)}</strong>
              <span className="text-[10px] text-emerald-300 font-mono block">+Bs. {(grossProfit * rate).toFixed(2)}</span>
            </div>
            <span className="text-xs font-black text-emerald-950 bg-emerald-400 px-2 py-1 rounded-lg font-bold">
              {profitPct.toFixed(1)}%
            </span>
          </div>

          <div className="p-3 bg-purple-950/40 border border-purple-800/70 rounded-xl flex items-center justify-between">
            <div>
              <span className="text-[10px] font-black uppercase text-purple-300 block">Para Pagar al SENIAT</span>
              <strong className="text-sm font-mono text-purple-300">${totalTax.toFixed(2)}</strong>
              <span className="text-[10px] text-purple-300/80 font-mono block">Bs. {(totalTax * rate).toFixed(2)}</span>
            </div>
            <span className="text-xs font-black text-purple-200 bg-purple-900/60 border border-purple-700/80 px-2 py-1 rounded-lg">
              {taxPct.toFixed(1)}%
            </span>
          </div>
        </div>
      </div>

      {/* Tabs Navigation Bar */}
      <div className="border-b border-slate-800 flex gap-2 overflow-x-auto text-xs font-bold print:hidden">
        <button
          onClick={() => setActiveTab('OVERVIEW')}
          className={`pb-2.5 px-3 border-b-2 transition whitespace-nowrap cursor-pointer ${
            activeTab === 'OVERVIEW'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          📊 Resumen y Tendencia
        </button>

        <button
          onClick={() => setActiveTab('SENIAT')}
          className={`pb-2.5 px-3 border-b-2 transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
            activeTab === 'SENIAT'
              ? 'border-purple-500 text-purple-400'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <span>🏛️</span>
          <span>Reporte Fiscal SENIAT (IVA 16%)</span>
          {totalTax > 0 && (
            <span className="bg-purple-950/80 text-purple-300 border border-purple-800/80 text-[10px] font-black px-1.5 py-0.2 rounded-full">
              ${totalTax.toFixed(0)}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveTab('PAYMENTS')}
          className={`pb-2.5 px-3 border-b-2 transition whitespace-nowrap cursor-pointer ${
            activeTab === 'PAYMENTS'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          💳 Cobros por Forma de Pago
        </button>

        <button
          onClick={() => setActiveTab('PRODUCTS')}
          className={`pb-2.5 px-3 border-b-2 transition whitespace-nowrap cursor-pointer ${
            activeTab === 'PRODUCTS'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          💊 Rentabilidad por Medicamento
        </button>

        <button
          onClick={() => setActiveTab('INVOICES')}
          className={`pb-2.5 px-3 border-b-2 transition whitespace-nowrap cursor-pointer ${
            activeTab === 'INVOICES'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          🧾 Libro de Facturas Emitidas
        </button>
      </div>

      {/* TAB 1: OVERVIEW & TENDENCIA */}
      {(activeTab === 'OVERVIEW' || activeTab === 'PRODUCTS') && (
        <div className="space-y-6">
          {/* Daily Trend Bars */}
          {reportData?.dailyTimeline && reportData.dailyTimeline.length > 0 && (
            <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-md space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-extrabold text-white text-sm flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-emerald-400" />
                  <span>Evolución Diaria: Ventas Totales vs Ganancia Neta</span>
                </h4>
                <span className="text-xs text-slate-400">Por fecha en el período</span>
              </div>

              <div className="space-y-2 pt-2">
                {reportData.dailyTimeline.map((day: any) => {
                  const maxVal = Math.max(...reportData.dailyTimeline.map((d: any) => d.total_sales)) || 1;
                  const salesWidth = (day.total_sales / maxVal) * 100;
                  const profitWidth = (day.daily_profit / maxVal) * 100;

                  return (
                    <div key={day.sale_date} className="p-2.5 bg-[#0f172a] rounded-xl border border-slate-800 space-y-1.5 text-xs">
                      <div className="flex justify-between items-center font-bold">
                        <span className="text-slate-300 font-mono">{day.sale_date} ({day.count} ventas)</span>
                        <div className="flex items-center gap-3 font-mono">
                          <span className="text-white">Ventas: ${day.total_sales.toFixed(2)}</span>
                          <span className="text-emerald-400 font-black">Ganancia: +${day.daily_profit.toFixed(2)}</span>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                          <div className="bg-blue-500 h-full rounded-full" style={{ width: `${salesWidth}%` }} />
                        </div>
                        <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                          <div className="bg-emerald-500 h-full rounded-full" style={{ width: `${profitWidth}%` }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: REPORTE FISCAL SENIAT (IVA 16%) */}
      {activeTab === 'SENIAT' && (
        <div className="space-y-6">
          
          {/* SENIAT Summary Header */}
          <div className="bg-gradient-to-r from-purple-950 via-indigo-950 to-slate-900 text-white p-6 rounded-3xl shadow-lg space-y-4 border border-purple-800/40">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="text-xs font-extrabold uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
                  <Landmark className="w-4 h-4" />
                  <span>Servicio Nacional Integrado de Administración Aduanera y Tributaria (SENIAT)</span>
                </span>
                <h3 className="text-xl sm:text-2xl font-black mt-1 text-white">
                  Resumen Oficial de Débito Fiscal e IVA 16%
                </h3>
              </div>
              <div className="bg-white/10 backdrop-blur-md px-3.5 py-1.5 rounded-xl border border-white/20 text-xs font-mono text-purple-200">
                Tasa Oficial: Bs. {rate.toFixed(2)} / USD
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
              
              {/* Ventas Exentas */}
              <div className="bg-white/10 backdrop-blur-md p-3.5 rounded-2xl border border-white/10">
                <span className="text-[10px] uppercase font-bold text-purple-200 block">
                  1. Ventas Exentas (Medicinas 0% IVA)
                </span>
                <p className="text-2xl font-black font-mono mt-1 text-white">
                  ${(summary.exemptSalesUsd || 0).toFixed(2)}
                </p>
                <p className="text-xs text-purple-200 font-mono mt-0.5">
                  Bs. {((summary.exemptSalesUsd || 0) * rate).toFixed(2)}
                </p>
                <span className="text-[10px] text-purple-300 block mt-1">
                  Exención según Ley del Medicamento
                </span>
              </div>

              {/* Base Imponible Gravada */}
              <div className="bg-white/10 backdrop-blur-md p-3.5 rounded-2xl border border-white/10">
                <span className="text-[10px] uppercase font-bold text-purple-200 block">
                  2. Base Imponible (Gravada 16%)
                </span>
                <p className="text-2xl font-black font-mono mt-1 text-white">
                  ${(summary.taxedSalesBaseUsd || 0).toFixed(2)}
                </p>
                <p className="text-xs text-purple-200 font-mono mt-0.5">
                  Bs. {((summary.taxedSalesBaseUsd || 0) * rate).toFixed(2)}
                </p>
                <span className="text-[10px] text-purple-300 block mt-1">
                  Cosméticos, suplementos e higiene
                </span>
              </div>

              {/* Débito Fiscal a Pagar al SENIAT */}
              <div className="bg-purple-950/80 p-3.5 rounded-2xl border-2 border-purple-500">
                <span className="text-[10px] uppercase font-extrabold text-amber-300 block flex items-center gap-1">
                  <span>⚡</span> Débito Fiscal (IVA a Pagar al SENIAT)
                </span>
                <p className="text-2xl font-black font-mono mt-1 text-amber-300">
                  ${totalTax.toFixed(2)}
                </p>
                <p className="text-xs text-white font-mono font-bold mt-0.5">
                  Bs. {(totalTax * rate).toFixed(2)}
                </p>
                <span className="text-[10px] text-purple-300 block mt-1">
                  16% exacto de la base gravada
                </span>
              </div>

            </div>
          </div>

          {/* Detailed Tax Invoices Table */}
          <div className="bg-slate-900 rounded-2xl border border-slate-800 shadow-md overflow-hidden">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h4 className="font-bold text-white text-xs">
                  Libro de Ventas Fiscales y Desglose por Comprobante
                </h4>
                <p className="text-[11px] text-slate-400">
                  Auditoría detallada de facturas emitidas en el rango seleccionado
                </p>
              </div>
              <span className="text-xs font-mono font-bold text-purple-300 bg-purple-950/60 border border-purple-800/80 px-2.5 py-1 rounded-xl">
                {reportData?.invoices?.length || 0} Registros
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-800/80 border-b border-slate-800 text-slate-300 text-[10px] uppercase font-bold tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3">Comprobante</th>
                    <th className="py-2.5 px-3">Fecha</th>
                    <th className="py-2.5 px-3">Cliente / Cédula</th>
                    <th className="py-2.5 px-3 text-right">Subtotal Base</th>
                    <th className="py-2.5 px-3 text-right text-purple-400">IVA (16%)</th>
                    <th className="py-2.5 px-3 text-right">Total Facturado ($)</th>
                    <th className="py-2.5 px-3 text-right">Total Facturado (Bs.)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {reportData?.invoices?.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center py-6 text-slate-400">
                        No hay facturas emitidas en este período de fechas.
                      </td>
                    </tr>
                  ) : (
                    reportData?.invoices?.map((inv: any) => (
                      <tr key={inv.id} className="hover:bg-slate-800/40 transition">
                        <td className="py-2.5 px-3 font-mono font-bold text-white">
                          {inv.invoice_number}
                        </td>
                        <td className="py-2.5 px-3 text-slate-400">
                          {new Date(inv.created_at).toLocaleDateString()}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-bold text-white">{inv.customer_name || 'Consumidor Final'}</span>
                          {inv.customer_id_number && (
                            <span className="text-[10px] text-slate-400 block font-mono">
                              CI/RIF: {inv.customer_id_number}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-300">
                          ${inv.subtotal.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-purple-400">
                          {inv.tax > 0 ? `+$${inv.tax.toFixed(2)}` : 'Exento'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-black text-white">
                          ${inv.total.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-400">
                          Bs. {inv.total_bs ? inv.total_bs.toFixed(2) : (inv.total * rate).toFixed(2)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

        </div>
      )}

      {/* TAB 3: COBROS POR FORMA DE PAGO */}
      {activeTab === 'PAYMENTS' && (
        <div className="space-y-6">
          <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-md space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h4 className="font-extrabold text-white text-sm flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-emerald-400" />
                  <span>Ingresos Reales por Modalidad de Cobro y Moneda</span>
                </h4>
                <p className="text-xs text-slate-400">
                  Haz clic en cualquier método de pago para auditar sus facturas y descargar el reporte:
                </p>
              </div>
              {selectedPaymentFilter && (
                <button
                  type="button"
                  onClick={() => setSelectedPaymentFilter(null)}
                  className="text-xs font-bold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 rounded-xl transition cursor-pointer self-start sm:self-auto"
                >
                  Limpiar selección
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
              {reportData?.paymentsBreakdown?.map((p: any) => {
                const disp = getPaymentMethodDisplay(p.payment_method, p.currency);
                const groupKey = p.group_key || getCanonicalPaymentGroupKey(p.payment_method, p.currency);
                const isSelected = selectedPaymentFilter?.groupKey === groupKey;
                let borderCol = 'border-slate-700 bg-slate-800/50 hover:border-emerald-500/60';
                if (disp.code === '14') borderCol = 'border-emerald-800/80 bg-emerald-950/30 hover:border-emerald-500';
                else if (disp.code === '01') borderCol = 'border-teal-800/80 bg-teal-950/30 hover:border-teal-500';
                else if (disp.code === '07' || disp.code === '08') borderCol = 'border-blue-800/80 bg-blue-950/30 hover:border-blue-500';
                else if (disp.code === '03' || disp.code === '04' || disp.code === '06') borderCol = 'border-indigo-800/80 bg-indigo-950/30 hover:border-indigo-500';
                else if (disp.code === '10') borderCol = 'border-amber-800/80 bg-amber-950/30 hover:border-amber-500';
                else if (groupKey === 'ZELLE') borderCol = 'border-purple-800/80 bg-purple-950/30 hover:border-purple-500';

                return (
                  <button
                    key={groupKey}
                    type="button"
                    onClick={() =>
                      setSelectedPaymentFilter((prev) =>
                        prev?.groupKey === groupKey
                          ? null
                          : { groupKey, label: disp.label, icon: disp.icon, code: disp.code }
                      )
                    }
                    className={`text-left p-4 rounded-2xl border transition cursor-pointer space-y-2 ${borderCol} ${
                      isSelected ? 'ring-2 ring-emerald-500 shadow-lg' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold text-xs text-slate-200 flex items-center gap-1.5">
                        <span>{disp.icon}</span> {disp.label}
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300 shrink-0">
                        {p.count} {p.count === 1 ? 'cobro' : 'cobros'}
                      </span>
                    </div>
                    <div className="flex items-end justify-between gap-2">
                      <div>
                        <span className="text-xl font-black text-white font-mono block">
                          ${Number(p.total_usd || 0).toFixed(2)}
                        </span>
                        {(p.currency === 'BS' || Number(p.total_bs) > 0) && (
                          <span className="text-xs font-bold text-slate-400 font-mono block">
                            Bs. {Number(p.total_bs || p.total_native || 0).toFixed(2)}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-bold text-emerald-400 flex items-center gap-0.5 shrink-0">
                        <span>{isSelected ? 'Viendo facturas' : 'Ver facturas'}</span>
                        <ChevronRight className="w-3 h-3" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* DETALLE DE FACTURAS DEL MÉTODO DE PAGO SELECCIONADO */}
          {selectedPaymentFilter && (() => {
            const matchedRows = (reportData?.invoices || [])
              .map((inv: any) => {
                const match = getInvoicePaymentMatch(inv, selectedPaymentFilter.groupKey, rate);
                return match ? { inv, ...match } : null;
              })
              .filter(Boolean) as { inv: any; paidUsd: number; paidBs: number; references: string }[];

            const totalMethodUsd = matchedRows.reduce((acc, r) => acc + r.paidUsd, 0);
            const totalMethodBs = matchedRows.reduce((acc, r) => acc + r.paidBs, 0);

            const handleDownloadMethodCsv = () => {
              const safeName = selectedPaymentFilter.label.replace(/[^a-zA-Z0-9_-]+/g, '_');
              const headers = [
                'Comprobante',
                'Nro Fiscal SENIAT',
                'Fecha y Hora',
                'Cliente',
                'CI / RIF',
                'Atendido Por',
                'Metodo Seleccionado',
                'Monto Metodo (USD)',
                'Monto Metodo (Bs)',
                'Referencia / Lote',
                'Total Factura (USD)',
                'Estado'
              ];
              const rows = matchedRows.map(({ inv, paidUsd, paidBs, references }) => [
                inv.invoice_number || `FAC-${inv.id}`,
                inv.fiscal_invoice_number ? `SENIAT #${inv.fiscal_invoice_number}` : 'No fiscal',
                new Date(inv.created_at).toLocaleString('es-VE'),
                inv.customer_name || 'Consumidor Final',
                inv.customer_id_number || 'V-00000000',
                inv.employee_name || 'Cajero',
                selectedPaymentFilter.label,
                paidUsd.toFixed(2),
                paidBs.toFixed(2),
                references || '-',
                Number(inv.total || 0).toFixed(2),
                inv.status === 'VOIDED' ? 'ANULADA' : 'COBRADA'
              ]);
              downloadCsvReport(`Cobros_${safeName}_${startDate || 'inicio'}_a_${endDate || 'fin'}.csv`, headers, rows);
              showToast(`Descargado reporte CSV de ${selectedPaymentFilter.label} (${matchedRows.length} registros).`, 'success');
            };

            return (
              <div className="bg-slate-900 rounded-2xl border border-slate-800 shadow-md overflow-hidden animate-in fade-in duration-150">
                <div className="p-4 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h4 className="font-extrabold text-white text-sm flex items-center gap-2">
                      <span>{selectedPaymentFilter.icon}</span>
                      <span>Facturas Cobradas con {selectedPaymentFilter.label}</span>
                      <span className="text-[11px] font-mono font-black px-2 py-0.5 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-800">
                        {matchedRows.length} {matchedRows.length === 1 ? 'factura' : 'facturas'}
                      </span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Total en este método: <strong className="text-emerald-400 font-mono">${totalMethodUsd.toFixed(2)} USD</strong> &bull; <strong className="text-slate-300 font-mono">Bs. {totalMethodBs.toFixed(2)}</strong>
                    </p>
                  </div>

                  <div className="flex items-center flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setInvoiceMethodFilter(selectedPaymentFilter.groupKey);
                        setActiveTab('INVOICES');
                      }}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Ver en Libro de Facturas</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleDownloadMethodCsv}
                      disabled={matchedRows.length === 0}
                      className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black transition flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Descargar CSV (Excel)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedPaymentFilter(null)}
                      className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg cursor-pointer"
                      title="Cerrar detalle"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-800/80 border-b border-slate-800 text-slate-300 text-[10px] uppercase font-bold tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3">Comprobante</th>
                        <th className="py-2.5 px-3">Nro. Fiscal</th>
                        <th className="py-2.5 px-3">Fecha / Hora</th>
                        <th className="py-2.5 px-3">Cliente</th>
                        <th className="py-2.5 px-3">Atendió</th>
                        <th className="py-2.5 px-3">Ref. / Lote</th>
                        <th className="py-2.5 px-3 text-right">Pagado en Método</th>
                        <th className="py-2.5 px-3 text-right">Total Factura</th>
                        <th className="py-2.5 px-3 text-center">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {matchedRows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-10 text-center text-slate-400 text-xs">
                            No se encontraron facturas asociadas a este método en el período seleccionado.
                          </td>
                        </tr>
                      ) : (
                        matchedRows.map(({ inv, paidUsd, paidBs, references }) => {
                          const isVoided = inv.status === 'VOIDED';
                          return (
                            <tr key={inv.id} className="hover:bg-slate-800/40 transition-colors">
                              <td className="py-2.5 px-3 font-mono font-bold text-white">{inv.invoice_number}</td>
                              <td className="py-2.5 px-3 font-mono">
                                {inv.fiscal_invoice_number ? (
                                  <span className="text-blue-400 font-bold px-2 py-0.5 rounded bg-blue-950/60 border border-blue-800/60 text-[11px]">
                                    SENIAT #{inv.fiscal_invoice_number}
                                  </span>
                                ) : (
                                  <span className="text-slate-500 text-[11px] italic">No fiscal</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-slate-400 text-[11px] whitespace-nowrap">
                                {new Date(inv.created_at).toLocaleString('es-VE')}
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-white">
                                {inv.customer_name || 'Consumidor Final'}
                              </td>
                              <td className="py-2.5 px-3 text-slate-300">{inv.employee_name || 'Cajero'}</td>
                              <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400">
                                {references || '-'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-black text-emerald-400">
                                <div>${paidUsd.toFixed(2)}</div>
                                <div className="text-[10px] text-slate-400">Bs. {paidBs.toFixed(2)}</div>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold text-white">
                                ${Number(inv.total || 0).toFixed(2)}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <span className={`text-[10px] font-black px-2 py-0.5 rounded border ${
                                  isVoided
                                    ? 'bg-rose-950/80 text-rose-300 border-rose-800'
                                    : 'bg-emerald-950/80 text-emerald-300 border-emerald-800'
                                }`}>
                                  {isVoided ? 'ANULADA' : 'COBRADA'}
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* TAB 4: RENTABILIDAD POR MEDICAMENTO */}
      {activeTab === 'PRODUCTS' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 shadow-md overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <div>
              <h4 className="font-bold text-white text-xs">
                Medicamentos con Mayor Margen y Ganancia Neta
              </h4>
              <p className="text-[11px] text-slate-400">
                Productos ordenados por la ganancia limpia que le dejaron a la farmacia en el período
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 border-b border-slate-800 text-slate-300 text-[10px] uppercase font-bold tracking-wider">
                <tr>
                  <th className="py-2.5 px-3">Medicamento</th>
                  <th className="py-2.5 px-3 text-center">Unidades</th>
                  <th className="py-2.5 px-3 text-right">Venta Total ($)</th>
                  <th className="py-2.5 px-3 text-right text-amber-400">Costo Total ($)</th>
                  <th className="py-2.5 px-3 text-right text-emerald-400">Ganancia Neta ($)</th>
                  <th className="py-2.5 px-3 text-center">Margen Comercial</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {reportData?.topProfitableProducts?.map((prod: any, idx: number) => {
                  const marginPct = prod.total_cost > 0 
                    ? ((prod.net_profit / prod.total_cost) * 100).toFixed(0) 
                    : 100;

                  return (
                    <tr key={prod.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-2.5 px-3 font-semibold text-slate-200">
                        <div className="flex items-center gap-2">
                          <span className="w-5 h-5 rounded-full bg-slate-800 text-slate-300 font-bold flex items-center justify-center text-[10px]">
                            {idx + 1}
                          </span>
                          <div>
                            <span className="font-bold text-white">{prod.name}</span>
                            <span className="text-[10px] text-slate-400 block">{prod.category}</span>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-300">
                        {prod.qty_sold} und
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-white">
                        ${prod.total_revenue.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-amber-400 font-bold">
                        ${prod.total_cost.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-black text-emerald-400">
                        +${prod.net_profit.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span className="inline-block text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-950/70 text-emerald-300 border border-emerald-800/80">
                          +{marginPct}%
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: AUDITORÍA DE FACTURAS Y ANULACIONES SENIAT */}
      {activeTab === 'INVOICES' && (() => {
        const allInvoices = reportData?.invoices || [];
        const filteredInvoices = allInvoices.filter((inv: any) => {
          if (invoiceMethodFilter !== 'ALL' && !getInvoicePaymentMatch(inv, invoiceMethodFilter, rate)) {
            return false;
          }
          if (!invoiceSearch.trim()) return true;
          const q = invoiceSearch.toLowerCase().trim();
          const paymentTexts = [
            inv.payment_method || '',
            ...(Array.isArray(inv.payments)
              ? inv.payments.map((p: any) => `${p.payment_method || ''} ${p.reference || ''} ${getPaymentMethodDisplay(p.payment_method, p.currency).label}`)
              : [])
          ]
            .join(' ')
            .toLowerCase();

          return (
            (inv.invoice_number && inv.invoice_number.toLowerCase().includes(q)) ||
            (inv.fiscal_invoice_number && inv.fiscal_invoice_number.toLowerCase().includes(q)) ||
            (inv.customer_name && inv.customer_name.toLowerCase().includes(q)) ||
            (inv.customer_id_number && inv.customer_id_number.toLowerCase().includes(q)) ||
            (inv.employee_name && inv.employee_name.toLowerCase().includes(q)) ||
            paymentTexts.includes(q)
          );
        });

        const handleDownloadInvoicesCsv = () => {
          const headers = [
            'Comprobante',
            'Nro Fiscal SENIAT',
            'Fecha / Hora',
            'Cliente',
            'CI / RIF',
            'Cajero',
            'Metodo de Pago',
            'Total (USD)',
            'Total (Bs)',
            'Estado'
          ];
          const rows = filteredInvoices.map((inv: any) => {
            const pList = Array.isArray(inv.payments) && inv.payments.length > 0
              ? inv.payments.map((p: any) => `${getPaymentMethodDisplay(p.payment_method, p.currency).label} ($${Number(p.amount_usd || 0).toFixed(2)})`).join(' + ')
              : inv.payment_method || 'EFECTIVO';
            return [
              inv.invoice_number,
              inv.fiscal_invoice_number ? `SENIAT #${inv.fiscal_invoice_number}` : 'No fiscal',
              new Date(inv.created_at).toLocaleString('es-VE'),
              inv.customer_name || 'Consumidor Final',
              inv.customer_id_number || '-',
              inv.employee_name || 'Cajero',
              pList,
              Number(inv.total || 0).toFixed(2),
              (inv.total_bs || (inv.total * (inv.exchange_rate || rate))).toFixed(2),
              inv.status === 'VOIDED' ? 'ANULADA' : 'COBRADA'
            ];
          });
          downloadCsvReport(`Libro_Facturas_${startDate || 'inicio'}_a_${endDate || 'fin'}.csv`, headers, rows);
          showToast(`Descargado Libro de Facturas (${filteredInvoices.length} registros).`, 'success');
        };

        return (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 shadow-md overflow-hidden space-y-0">
          <div className="p-4 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/90">
            <div>
              <h4 className="font-bold text-white text-sm flex items-center gap-2">
                <Receipt className="w-4 h-4 text-emerald-400" />
                <span>Auditoría de Facturación y Anulaciones SENIAT</span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-slate-800 text-emerald-300 border border-slate-700">
                  {filteredInvoices.length} de {allInvoices.length}
                </span>
              </h4>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Facturas emitidas, correlativos fiscales SENIAT, filtro por forma de pago y emisión de Notas de Crédito.
              </p>
            </div>

            <div className="flex items-center flex-wrap gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={invoiceSearch}
                  onChange={e => setInvoiceSearch(e.target.value)}
                  placeholder="Buscar factura, cliente, cajero o método..."
                  className="bg-slate-800/90 border border-slate-700 rounded-xl pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500 w-56 sm:w-64"
                />
              </div>

              <select
                value={invoiceMethodFilter}
                onChange={e => setInvoiceMethodFilter(e.target.value)}
                className="bg-slate-800/90 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-200 focus:outline-none focus:border-emerald-500 cursor-pointer"
                title="Filtrar facturas por método de pago"
              >
                <option value="ALL">Todas las formas de pago</option>
                {(reportData?.paymentsBreakdown || []).map((p: any) => {
                  const disp = getPaymentMethodDisplay(p.payment_method, p.currency);
                  const gKey = p.group_key || getCanonicalPaymentGroupKey(p.payment_method, p.currency);
                  return (
                    <option key={gKey} value={gKey}>
                      {disp.icon} {disp.label} ({p.count})
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                onClick={handleDownloadInvoicesCsv}
                disabled={filteredInvoices.length === 0}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                title="Descargar listado filtrado en Excel / CSV"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar CSV</span>
              </button>

              <button
                type="button"
                onClick={() => setShowManualNcModal(true)}
                className="px-3 py-1.5 bg-rose-950/60 hover:bg-rose-900/80 border border-rose-800 text-rose-300 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm"
                title="Emitir Nota de Crédito por número a la impresora fiscal"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                <span>NC Fiscal Libre</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 border-b border-slate-800 text-slate-300 text-[10px] uppercase font-bold tracking-wider">
                <tr>
                  <th className="py-2.5 px-4">Comprobante</th>
                  <th className="py-2.5 px-4">Nro. Fiscal SENIAT</th>
                  <th className="py-2.5 px-4">Fecha / Hora</th>
                  <th className="py-2.5 px-4">Cliente</th>
                  <th className="py-2.5 px-4">Cajero</th>
                  <th className="py-2.5 px-4">Método(s)</th>
                  <th className="py-2.5 px-4 text-right">Total ($)</th>
                  <th className="py-2.5 px-4 text-center">Estado</th>
                  <th className="py-2.5 px-4 text-center">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-500 text-xs">
                      No se encontraron facturas con los filtros aplicados en este período.
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((inv: any) => {
                    const isVoided = inv.status === 'VOIDED';
                    const invPayments: any[] = Array.isArray(inv.payments) ? inv.payments : [];
                    return (
                      <tr key={inv.id} className="hover:bg-slate-800/40 transition-colors">
                        <td className="py-2.5 px-4 font-mono font-bold text-white">
                          {inv.invoice_number}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {inv.fiscal_invoice_number ? (
                            <span className="text-blue-400 font-bold px-2 py-0.5 rounded bg-blue-950/60 border border-blue-800/60 text-[11px]">
                              SENIAT #{inv.fiscal_invoice_number}
                            </span>
                          ) : (
                            <span className="text-slate-500 text-[11px] italic">No fiscal / Pendiente</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-slate-400 text-[11px] whitespace-nowrap">
                          {new Date(inv.created_at).toLocaleString('es-VE')}
                        </td>
                        <td className="py-2.5 px-4 font-semibold text-white">
                          {inv.customer_name || 'Consumidor Final'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">{inv.employee_name || 'Cajero'}</td>
                        <td className="py-2.5 px-4">
                          {invPayments.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {invPayments.map((p: any, idx: number) => {
                                const d = getPaymentMethodDisplay(p.payment_method, p.currency);
                                return (
                                  <span
                                    key={p.id || idx}
                                    className="text-[10px] font-bold px-2 py-0.5 rounded bg-[#0f172a] border border-slate-700 text-slate-300 whitespace-nowrap"
                                    title={`${d.label}: $${Number(p.amount_usd || 0).toFixed(2)}`}
                                  >
                                    {d.icon} {d.printerLabel}{invPayments.length > 1 ? ` ($${Number(p.amount_usd || 0).toFixed(2)})` : ''}
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-[#0f172a] border border-slate-700 text-slate-300 uppercase">
                              {inv.payment_method}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-black text-white">
                          <div>${inv.total?.toFixed(2)}</div>
                          <div className="text-[10px] text-slate-400">Bs. {(inv.total_bs || (inv.total * (inv.exchange_rate || rate))).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                        </td>
                        <td className="py-2.5 px-4 text-center">
                          {isVoided ? (
                            <div className="inline-flex flex-col items-center">
                              <span className="text-[10px] font-black px-2 py-0.5 rounded bg-rose-950/80 text-rose-300 border border-rose-800">
                                ANULADA
                              </span>
                              {inv.credit_note_number && (
                                <span className="text-[9px] font-mono text-rose-400 mt-0.5">
                                  NC #{inv.credit_note_number}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-[10px] font-black px-2 py-0.5 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-800">
                              COBRADA
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-center">
                          {isVoided ? (
                            <span className="text-[11px] text-slate-500 italic">Venta Reversada</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleOpenVoidModal(inv)}
                              className="px-2.5 py-1 bg-rose-950/40 hover:bg-rose-900 border border-rose-700 text-rose-200 hover:text-white rounded-lg text-[11px] font-bold transition flex items-center gap-1 mx-auto cursor-pointer"
                              title="Anular venta y emitir Nota de Crédito SENIAT"
                            >
                              <Trash2 className="w-3 h-3 text-rose-400" />
                              <span>Anular & NC</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}

      {/* MODAL PARA ANULAR VENTA Y EMITIR NOTA DE CRÉDITO */}
      {saleToVoid && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in overflow-y-auto">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl p-5 sm:p-6 w-full max-w-xl text-white shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-6 h-6 text-rose-400" />
                <div>
                  <h3 className="text-lg font-black text-white">Anulación y Nota de Crédito SENIAT</h3>
                  <p className="text-xs text-slate-400">Factura #{saleToVoid.invoice_number}</p>
                </div>
              </div>
              <button
                onClick={() => setSaleToVoid(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 bg-slate-900/90 rounded-2xl border border-slate-800 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Cliente:</span>
                <span className="font-semibold text-white">{saleToVoid.customer_name || 'Consumidor Final'} ({saleToVoid.customer_id_number || 'V-12345678'})</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Fecha de Factura:</span>
                <span className="font-mono text-slate-300">{new Date(saleToVoid.created_at).toLocaleString('es-VE')}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Total a Revertir:</span>
                <span className="font-mono font-bold text-emerald-400">${saleToVoid.total?.toFixed(2)} / Bs. {(saleToVoid.total_bs || (saleToVoid.total * (saleToVoid.exchange_rate || rate))).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                  Nro. Factura Fiscal Afectada (Verificar en ticket físico):
                </label>
                <input
                  type="text"
                  value={targetFiscalNumber}
                  onChange={e => setTargetFiscalNumber(e.target.value)}
                  placeholder="Ej: 00016621"
                  className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-blue-400 focus:outline-none focus:border-blue-500"
                />
                <span className="text-[10px] text-slate-400 mt-0.5 block">
                  Coloca los dígitos que salieron impresos en el encabezado del ticket fiscal.
                </span>
              </div>

              <div>
                <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                  Motivo de Anulación:
                </label>
                <input
                  type="text"
                  value={voidReason}
                  onChange={e => setVoidReason(e.target.value)}
                  placeholder="Ej: Devolución de medicamentos, error en orden..."
                  className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="chkFiscal"
                  checked={transmitToFiscalPrinter}
                  onChange={e => setTransmitToFiscalPrinter(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-700 text-emerald-500 focus:ring-emerald-400 bg-slate-900 cursor-pointer"
                />
                <label htmlFor="chkFiscal" className="text-xs text-slate-300 cursor-pointer">
                  Transmitir Nota de Crédito oficial a la <strong>Impresora Fiscal ACLAS PP9 Plus</strong> (localhost:9095)
                </label>
              </div>

              <div className="p-2.5 bg-amber-950/20 border border-amber-800/40 rounded-xl text-[11px] text-amber-200">
                ⚠️ Al confirmar, el sistema restituirá automáticamente las cantidades vendidas a sus respectivos lotes de inventario y marcará la factura como ANULADA.
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setSaleToVoid(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isVoidingSale}
                onClick={handleExecuteVoidSale}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-md shadow-rose-950/50"
              >
                {isVoidingSale ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{isVoidingSale ? 'Procesando Anulación...' : 'Confirmar Anulación y Emitir NC'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL PARA NOTA DE CRÉDITO FISCAL MANUAL (TICKET LIBRE) */}
      {showManualNcModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in overflow-y-auto">
          <div className="bg-[#162032] border border-slate-800 rounded-3xl p-5 sm:p-6 w-full max-w-lg text-white shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <Receipt className="w-6 h-6 text-rose-400" />
                <div>
                  <h3 className="text-lg font-black text-white">Nota de Crédito Fiscal Manual</h3>
                  <p className="text-xs text-slate-400">Emisión directa hacia la impresora ACLAS PP9 Plus</p>
                </div>
              </div>
              <button
                onClick={() => setShowManualNcModal(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                  Número de Factura Afectada (del ticket físico):
                </label>
                <input
                  type="text"
                  value={manualNcNumber}
                  onChange={e => setManualNcNumber(e.target.value)}
                  placeholder="Ej: 00016621"
                  className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-emerald-400 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                    Monto en USD ($):
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualNcAmountUsd}
                    onChange={e => {
                      const v = e.target.value;
                      setManualNcAmountUsd(v);
                      const bs = ((parseFloat(v) || 0) * (settings?.exchange_rate || 889.58)).toFixed(2);
                      setManualNcAmountBs(bs);
                    }}
                    placeholder="2.27"
                    className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                    Monto en Bolívares (Bs.):
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualNcAmountBs}
                    onChange={e => setManualNcAmountBs(e.target.value)}
                    placeholder="2019.35"
                    className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] uppercase font-bold text-slate-300 block mb-1">
                  Concepto / Medicamento devuelto:
                </label>
                <input
                  type="text"
                  value={manualNcConcept}
                  onChange={e => setManualNcConcept(e.target.value)}
                  placeholder="Ej: Devolución de Bromhexina"
                  className="w-full bg-[#0f172a] border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowManualNcModal(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isSendingManualNc || !manualNcNumber}
                onClick={handleExecuteManualCreditNote}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-md shadow-rose-950/50"
              >
                {isSendingManualNc ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                <span>{isSendingManualNc ? 'Transmitiendo a Impresora...' : 'Emitir Nota de Crédito en Impresora'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOAST FLOTANTE */}
      {toastMessage && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-2xl shadow-2xl border text-xs font-bold flex items-center gap-2 animate-in slide-in-from-bottom ${
          toastMessage.type === 'success' 
            ? 'bg-emerald-950 border-emerald-500 text-emerald-200' 
            : toastMessage.type === 'error'
            ? 'bg-rose-950 border-rose-500 text-rose-200'
            : 'bg-blue-950 border-blue-500 text-blue-200'
        }`}>
          <span>{toastMessage.text}</span>
        </div>
      )}

    </div>
  );
};
