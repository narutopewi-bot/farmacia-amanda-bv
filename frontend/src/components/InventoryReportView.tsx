import React, { useState, useEffect, useRef } from 'react';
import { 
  Package, DollarSign, TrendingUp, AlertTriangle, 
  Award, Archive, RefreshCw, Printer, Search, 
  ArrowLeft, Layers, Calendar, CheckCircle2, 
  ArrowUpRight, AlertCircle, ShieldAlert, Sparkles,
  BarChart3, ArrowDownRight, Warehouse
} from 'lucide-react';

const getVeTodayStr = (offsetDays = 0): string => {
  const dt = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dt);
};

const getVeMonthStartStr = (): string => {
  const today = getVeTodayStr(0);
  return `${today.slice(0, 7)}-01`;
};

const fmtNum = (val: number | string | undefined | null, decimals = 2): string => {
  const n = Number(val);
  if (!Number.isFinite(n)) return (0).toLocaleString('es-VE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return n.toLocaleString('es-VE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};

const fmtUsd = (val: number | string | undefined | null): string => `$${fmtNum(val, 2)}`;
const fmtBs = (val: number | string | undefined | null): string => `Bs. ${fmtNum(val, 2)}`;
const fmtInt = (val: number | string | undefined | null): string => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString('es-VE');
};
const fmtPct = (val: number | string | undefined | null): string => `${fmtNum(val, 1)}%`;

interface InventoryReportData {
  date_range?: {
    startDate: string;
    endDate: string;
  };
  summary: {
    total_products: number;
    total_units: number;
    valuation_cost_usd: number;
    valuation_cost_bs: number;
    valuation_retail_usd: number;
    valuation_retail_bs: number;
    projected_profit_usd: number;
    projected_profit_bs: number;
    margin_percentage: string;
    low_stock_count: number;
    out_of_stock_count: number;
    dead_stock_count: number;
    bcv_rate: number;
    period_invoices_count?: number;
    period_products_sold_count?: number;
    period_units_sold?: number;
    period_revenue_usd?: number;
    period_revenue_bs?: number;
    period_cost_usd?: number;
    period_profit_usd?: number;
    period_margin_pct?: string;
  };
  low_stock_items: Array<{
    id: number;
    code: string;
    name: string;
    generic_name?: string;
    category?: string;
    presentation?: string;
    laboratory?: string;
    min_stock: number;
    cost_price: number;
    selling_price: number;
    warehouse_location?: string;
    total_stock: number;
    stock_status: 'OUT' | 'LOW';
  }>;
  top_sellers: Array<{
    id: number;
    code: string;
    name: string;
    generic_name?: string;
    category?: string;
    presentation?: string;
    selling_price: number;
    cost_price: number;
    total_units_sold: number;
    total_revenue_usd: number;
    total_revenue_bs?: number;
    current_stock: number;
  }>;
  sales_by_product?: Array<{
    id: number;
    code: string;
    name: string;
    generic_name?: string;
    category?: string;
    presentation?: string;
    units_sold: number;
    invoices_count: number;
    revenue_usd: number;
    revenue_bs: number;
    cost_usd: number;
    profit_usd: number;
    margin_pct: number;
    current_stock: number;
  }>;
  sales_by_category?: Array<{
    category: string;
    products_count: number;
    units_sold: number;
    revenue_usd: number;
    revenue_bs: number;
    cost_usd: number;
    profit_usd: number;
    margin_pct: number;
  }>;
  sales_by_batch?: Array<{
    batch_id: number | null;
    batch_number: string;
    expiry_date: string;
    product_id: number;
    product_code: string;
    product_name: string;
    category?: string;
    units_sold: number;
    revenue_usd: number;
    revenue_bs: number;
    unit_cost_usd: number;
    cost_usd: number;
    profit_usd: number;
    margin_pct: number;
    remaining_stock: number;
  }>;
  dead_stock: Array<{
    id: number;
    code: string;
    name: string;
    generic_name?: string;
    category?: string;
    presentation?: string;
    laboratory?: string;
    cost_price: number;
    selling_price: number;
    warehouse_location?: string;
    current_stock: number;
    locked_capital_usd: number;
  }>;
  categories: Array<{
    category: string;
    products_count: number;
    units_count: number;
    cost_usd: number;
    retail_usd: number;
  }>;
  expiring_batches: Array<{
    id: number;
    batch_number: string;
    expiry_date: string;
    stock: number;
    cost_price: number;
    product_id: number;
    product_name: string;
    product_code: string;
    category?: string;
    status: 'EXPIRED' | 'EXPIRING';
  }>;
}

interface Props {
  onBack: () => void;
}

export const InventoryReportView: React.FC<Props> = ({ onBack }) => {
  const [data, setData] = useState<InventoryReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<
    'OVERVIEW' | 'DAILY_SALES' | 'SALES_CATEGORIES' | 'SALES_BATCHES' | 'LOW_STOCK' | 'TOP_SELLERS' | 'DEAD_STOCK' | 'CATEGORIES' | 'EXPIRIES'
  >('OVERVIEW');
  const [searchTerm, setSearchTerm] = useState('');
  const [startDate, setStartDate] = useState<string>(() => getVeTodayStr(0));
  const [endDate, setEndDate] = useState<string>(() => getVeTodayStr(0));
  const requestIdRef = useRef(0);

  const fetchInventoryReport = async (from = startDate, to = endDate, signal?: AbortSignal) => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams({ startDate: from, endDate: to }).toString();
      const res = await fetch(`/api/reports/inventory?${qs}`, { signal });
      if (!res.ok) throw new Error('Error al cargar reporte de inventario');
      const json = await res.json();
      if (reqId === requestIdRef.current) {
        setData(json);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.error('Error fetching inventory report:', err);
      if (reqId === requestIdRef.current) {
        setErrorMsg(err?.message || 'No se pudo cargar el reporte para el rango seleccionado.');
      }
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    fetchInventoryReport(startDate, endDate, controller.signal);
    return () => controller.abort();
  }, [startDate, endDate]);

  const displayStartDate = data?.date_range?.startDate || (startDate <= endDate ? startDate : endDate);
  const displayEndDate = data?.date_range?.endDate || (startDate <= endDate ? endDate : startDate);

  const applyPresetRange = (preset: 'TODAY' | 'YESTERDAY' | 'WEEK' | 'MONTH') => {
    if (preset === 'TODAY') {
      const d = getVeTodayStr(0);
      setStartDate(d);
      setEndDate(d);
    } else if (preset === 'YESTERDAY') {
      const d = getVeTodayStr(-1);
      setStartDate(d);
      setEndDate(d);
    } else if (preset === 'WEEK') {
      setStartDate(getVeTodayStr(-6));
      setEndDate(getVeTodayStr(0));
    } else {
      setStartDate(getVeMonthStartStr());
      setEndDate(getVeTodayStr(0));
    }
  };

  const summary = data?.summary || {
    total_products: 0,
    total_units: 0,
    valuation_cost_usd: 0,
    valuation_cost_bs: 0,
    valuation_retail_usd: 0,
    valuation_retail_bs: 0,
    projected_profit_usd: 0,
    projected_profit_bs: 0,
    margin_percentage: '0.0',
    low_stock_count: 0,
    out_of_stock_count: 0,
    dead_stock_count: 0,
    bcv_rate: 85.0
  };

  const bcvRate = summary.bcv_rate || 85.0;

  // Filter lists based on search
  const term = searchTerm.toLowerCase().trim();

  const filteredLowStock = (data?.low_stock_items || []).filter(item => 
    !term || 
    item.name.toLowerCase().includes(term) || 
    item.code.toLowerCase().includes(term) || 
    (item.category && item.category.toLowerCase().includes(term))
  );

  const filteredTopSellers = (data?.top_sellers || []).filter(item => 
    !term || 
    item.name.toLowerCase().includes(term) || 
    item.code.toLowerCase().includes(term)
  );

  const filteredDeadStock = (data?.dead_stock || []).filter(item => 
    !term || 
    item.name.toLowerCase().includes(term) || 
    item.code.toLowerCase().includes(term) ||
    (item.category && item.category.toLowerCase().includes(term))
  );

  const filteredCategories = (data?.categories || []).filter(cat =>
    !term || (cat.category || 'Sin categoría').toLowerCase().includes(term)
  );

  const filteredExpiring = (data?.expiring_batches || []).filter(b =>
    !term || 
    b.product_name.toLowerCase().includes(term) || 
    b.batch_number.toLowerCase().includes(term)
  );

  const filteredSalesByProduct = (data?.sales_by_product || []).filter(item =>
    !term ||
    item.name.toLowerCase().includes(term) ||
    item.code.toLowerCase().includes(term) ||
    (item.category && item.category.toLowerCase().includes(term))
  );

  const filteredSalesByCategory = (data?.sales_by_category || []).filter(cat =>
    !term || (cat.category || 'Sin categoría').toLowerCase().includes(term)
  );

  const filteredSalesByBatch = (data?.sales_by_batch || []).filter(b =>
    !term ||
    b.product_name.toLowerCase().includes(term) ||
    b.product_code.toLowerCase().includes(term) ||
    b.batch_number.toLowerCase().includes(term) ||
    (b.category && b.category.toLowerCase().includes(term))
  );

  return (
    <div className="space-y-6 print:m-0 print:p-0">
      
      {/* Top Header & Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800 print:hidden">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition shadow-sm cursor-pointer flex items-center gap-1.5 text-xs font-bold"
            title="Volver a la lista de reportes"
          >
            <ArrowLeft className="w-4 h-4 text-emerald-400" />
            <span className="hidden sm:inline">Volver a Reportes</span>
          </button>

          <div>
            <h2 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2">
              <span className="p-2 rounded-xl bg-[#006837] text-white shadow-md text-base">
                📦
              </span>
              <span>Reporte de Inventario y Existencias</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Valoración a precio costo y venta, rotación de artículos, stock crítico y capital inmovilizado.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => fetchInventoryReport(startDate, endDate)}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 font-bold text-xs flex items-center gap-1.5 shadow-md transition active:scale-95 cursor-pointer"
            title="Refrescar reporte"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>

          <button
            onClick={() => window.print()}
            className="px-4 py-2 rounded-xl bg-[#006837] hover:bg-[#00522c] text-white font-extrabold text-xs flex items-center gap-1.5 shadow-md shadow-emerald-900/20 transition active:scale-95 cursor-pointer"
            title="Imprimir informe de inventario o guardar en PDF"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Imprimir / PDF</span>
          </button>
        </div>
      </div>

      {/* Selector de Rango de Fechas para Ventas (Horario Venezuela UTC-4) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/90 border border-slate-800 rounded-2xl p-3 shadow-sm print:hidden">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-extrabold text-slate-300 flex items-center gap-1.5 mr-1">
            <Calendar className="w-4 h-4 text-emerald-400" />
            <span>Rango de Ventas:</span>
          </span>
          <label className="flex items-center gap-1.5 text-slate-400 font-bold">
            <span>Desde</span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-850 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-emerald-500"
            />
          </label>
          <label className="flex items-center gap-1.5 text-slate-400 font-bold">
            <span>Hasta</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-850 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-emerald-500"
            />
          </label>
          <div className="flex items-center gap-1 ml-1">
            <button onClick={() => applyPresetRange('TODAY')} className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-700 text-slate-200 hover:text-white text-[11px] font-bold transition cursor-pointer">Hoy</button>
            <button onClick={() => applyPresetRange('YESTERDAY')} className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-700 text-slate-200 hover:text-white text-[11px] font-bold transition cursor-pointer">Ayer</button>
            <button onClick={() => applyPresetRange('WEEK')} className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-700 text-slate-200 hover:text-white text-[11px] font-bold transition cursor-pointer">7 días</button>
            <button onClick={() => applyPresetRange('MONTH')} className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-700 text-slate-200 hover:text-white text-[11px] font-bold transition cursor-pointer">Este mes</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          <span className="px-2.5 py-1 rounded-lg bg-emerald-950/60 border border-emerald-700/50 text-emerald-300 font-bold">
            Ventas: {fmtUsd(summary.period_revenue_usd)} / {fmtBs(summary.period_revenue_bs)}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-blue-950/60 border border-blue-700/50 text-blue-300 font-bold">
            {fmtInt(summary.period_units_sold)} und. • {fmtInt(summary.period_invoices_count)} fact.
          </span>
        </div>
      </div>

      {/* Printable Header (Visible only when printing) */}
      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-700/60 text-rose-300 text-xs font-bold flex items-center justify-between print:hidden">
          <span>⚠️ {errorMsg}</span>
          <button onClick={() => fetchInventoryReport(startDate, endDate)} className="underline cursor-pointer">Reintentar</button>
        </div>
      )}

      <div className="hidden print:block mb-6 border-b-2 border-slate-900 pb-3">
        <div className="flex justify-between items-center">
          <div>
            <h1 className="text-xl font-black text-slate-900">Expendio de Medicinas Amanda B&V C.A.</h1>
            <p className="text-xs text-slate-600">RIF: J-503951060 &bull; SICM: 50530 &bull; Arenales, Edo. Lara, Venezuela</p>
            <p className="text-xs font-bold text-slate-800 mt-1 uppercase tracking-wider">
              INFORME DE INVENTARIO, EXISTENCIAS Y VENTAS ({displayStartDate} al {displayEndDate})
            </p>
          </div>
          <div className="text-right text-xs">
            <p className="font-mono font-bold">Fecha de Emisión: {new Date().toLocaleDateString('es-VE')} {new Date().toLocaleTimeString('es-VE')}</p>
            <p className="text-slate-600">Tasa Oficial BCV: {fmtBs(bcvRate)}</p>
            <p className="text-slate-600 font-bold">Total Artículos: {fmtInt(summary.total_products)} | Unidades Físicas: {fmtInt(summary.total_units)}</p>
          </div>
        </div>
      </div>

      {/* KPI Cards: Resumen de Capital y Existencias */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Artículos y Unidades */}
        <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 shadow-md">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-extrabold uppercase tracking-wider">Catálogo y Stock</span>
            <div className="p-2 rounded-xl bg-blue-500/10 text-blue-400">
              <Package className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-white">{fmtInt(summary.total_products)}</span>
            <span className="text-xs text-slate-400 font-bold">artículos reg.</span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
            <span className="text-slate-400">Unidades en existencias:</span>
            <span className="font-extrabold text-blue-400">{fmtInt(summary.total_units)} und.</span>
          </div>
        </div>

        {/* Capital a Precio Costo */}
        <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 shadow-md">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-extrabold uppercase tracking-wider">Capital a Precio Costo</span>
            <div className="p-2 rounded-xl bg-amber-500/10 text-amber-400">
              <DollarSign className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-black text-amber-400 font-mono">{fmtUsd(summary.valuation_cost_usd)}</span>
            <span className="text-[11px] text-slate-500 font-bold">USD</span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
            <span className="text-slate-400">Equivalente BCV:</span>
            <span className="font-extrabold text-slate-200 font-mono">{fmtBs(summary.valuation_cost_bs)}</span>
          </div>
        </div>

        {/* Capital a Precio Venta */}
        <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 shadow-md">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-extrabold uppercase tracking-wider">Capital a Precio Venta</span>
            <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-black text-emerald-400 font-mono">{fmtUsd(summary.valuation_retail_usd)}</span>
            <span className="text-[11px] text-slate-500 font-bold">USD</span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
            <span className="text-slate-400">Equivalente BCV:</span>
            <span className="font-extrabold text-slate-200 font-mono">{fmtBs(summary.valuation_retail_bs)}</span>
          </div>
        </div>

        {/* Margen y Ganancia Proyectada */}
        <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 shadow-md">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-extrabold uppercase tracking-wider">Margen y Ganancia Est.</span>
            <div className="p-2 rounded-xl bg-purple-500/10 text-purple-400">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-purple-400 font-mono">{fmtUsd(summary.projected_profit_usd)}</span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 font-extrabold font-mono">
              {fmtPct(summary.margin_percentage)}
            </span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
            <span className="text-slate-400">Ganancia en Bolívares:</span>
            <span className="font-extrabold text-slate-200 font-mono">{fmtBs(summary.projected_profit_bs)}</span>
          </div>
        </div>
      </div>

      {/* Mini Alert Cards (Poco stock, Huesos, Vencimientos) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 print:hidden">
        <button
          onClick={() => setActiveTab('LOW_STOCK')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-center justify-between ${
            activeTab === 'LOW_STOCK'
              ? 'bg-amber-950/40 border-amber-600 text-amber-200 shadow-sm'
              : 'bg-slate-900/70 border-slate-800 hover:border-amber-600/50 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs font-bold">Poco Stock / Agotados</p>
              <p className="text-[11px] text-slate-400">{summary.low_stock_count} artículos requieren reposición</p>
            </div>
          </div>
          <span className="text-lg font-black text-amber-400">{summary.low_stock_count}</span>
        </button>

        <button
          onClick={() => setActiveTab('TOP_SELLERS')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-center justify-between ${
            activeTab === 'TOP_SELLERS'
              ? 'bg-emerald-950/40 border-emerald-600 text-emerald-200 shadow-sm'
              : 'bg-slate-900/70 border-slate-800 hover:border-emerald-600/50 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-400">
              <Award className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs font-bold">Más Vendidos (Top)</p>
              <p className="text-[11px] text-slate-400">Mayor rotación comercial</p>
            </div>
          </div>
          <span className="text-lg font-black text-emerald-400">{data?.top_sellers?.length || 0}</span>
        </button>

        <button
          onClick={() => setActiveTab('DEAD_STOCK')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-center justify-between ${
            activeTab === 'DEAD_STOCK'
              ? 'bg-rose-950/40 border-rose-600 text-rose-200 shadow-sm'
              : 'bg-slate-900/70 border-slate-800 hover:border-rose-600/50 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-rose-500/15 text-rose-400">
              <Archive className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs font-bold">Sin Rotación ("Huesos")</p>
              <p className="text-[11px] text-slate-400">{summary.dead_stock_count} artículos con 0 ventas</p>
            </div>
          </div>
          <span className="text-lg font-black text-rose-400">{summary.dead_stock_count}</span>
        </button>
      </div>

      {/* Tabs and Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-900 p-2.5 rounded-2xl border border-slate-800 print:hidden">
        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto pb-1 sm:pb-0">
          <button
            onClick={() => setActiveTab('OVERVIEW')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer ${
              activeTab === 'OVERVIEW'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            📊 Resumen General
          </button>

          <button
            onClick={() => setActiveTab('DAILY_SALES')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'DAILY_SALES'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            📋 Ventas Diarias / Artículos
            {(summary.period_products_sold_count || 0) > 0 && (
              <span className="px-1.5 py-0.2 bg-emerald-400 text-slate-950 font-black rounded-full text-[10px]">
                {summary.period_products_sold_count}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('SALES_CATEGORIES')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer ${
              activeTab === 'SALES_CATEGORIES'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            🗂️ Ventas x Categoría
          </button>

          <button
            onClick={() => setActiveTab('SALES_BATCHES')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer ${
              activeTab === 'SALES_BATCHES'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            📦 Ventas x Lote
          </button>

          <button
            onClick={() => setActiveTab('LOW_STOCK')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'LOW_STOCK'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            ⚠️ Poco Stock / Agotados
            {summary.low_stock_count > 0 && (
              <span className="px-1.5 py-0.2 bg-amber-500 text-slate-950 font-black rounded-full text-[10px]">
                {summary.low_stock_count}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('TOP_SELLERS')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'TOP_SELLERS'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            🏆 Más Vendidos
          </button>

          <button
            onClick={() => setActiveTab('DEAD_STOCK')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'DEAD_STOCK'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            🛑 Sin Ventas ("Huesos")
          </button>

          <button
            onClick={() => setActiveTab('CATEGORIES')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer ${
              activeTab === 'CATEGORIES'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            🏷️ Por Categorías
          </button>

          <button
            onClick={() => setActiveTab('EXPIRIES')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap cursor-pointer ${
              activeTab === 'EXPIRIES'
                ? 'bg-[#006837] text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            ⏰ Lotes por Vencer
          </button>
        </div>

        {/* Quick Search in Report */}
        <div className="relative min-w-[200px] sm:w-64">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            placeholder="Buscar medicamento..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-850 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Tab 1: OVERVIEW (Resumen Ejecutivo Completo) */}
      {activeTab === 'OVERVIEW' && (
        <div className="space-y-6">
          {/* Executive Balance Breakdown */}
          <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md">
            <h3 className="text-sm font-extrabold text-white uppercase tracking-wider mb-4 flex items-center gap-2">
              <DollarSign className="w-4 h-4 text-emerald-400" />
              <span>Balance de Valoración Económica y Rentabilidad</span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-xs text-slate-400 font-bold">Costo Total de Reposición</span>
                <p className="text-xl font-black text-amber-400 font-mono mt-1">{fmtUsd(summary.valuation_cost_usd)}</p>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">{fmtBs(summary.valuation_cost_bs)}</p>
                <p className="text-[11px] text-slate-500 mt-2">Capital neto que tienes invertido en la botica.</p>
              </div>

              <div className="p-4 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-xs text-slate-400 font-bold">Valor Estimado a la Venta</span>
                <p className="text-xl font-black text-emerald-400 font-mono mt-1">{fmtUsd(summary.valuation_retail_usd)}</p>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">{fmtBs(summary.valuation_retail_bs)}</p>
                <p className="text-[11px] text-slate-500 mt-2">Ingreso bruto al vender la totalidad del stock actual.</p>
              </div>

              <div className="p-4 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-xs text-slate-400 font-bold">Ganancia Bruta Proyectada</span>
                <p className="text-xl font-black text-purple-400 font-mono mt-1">{fmtUsd(summary.projected_profit_usd)}</p>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">{fmtBs(summary.projected_profit_bs)}</p>
                <p className="text-[11px] text-purple-300 mt-2 font-bold">Margen comercial global: {fmtPct(summary.margin_percentage)}</p>
              </div>
            </div>
          </div>

          {/* Resumen rápido de ventas en el rango seleccionado */}
          <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h4 className="text-sm font-extrabold text-white flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-emerald-400" />
                <span>Resumen de Ventas del Período ({displayStartDate} al {displayEndDate})</span>
              </h4>
              <button
                onClick={() => setActiveTab('DAILY_SALES')}
                className="text-xs text-emerald-400 hover:text-emerald-300 font-bold cursor-pointer"
              >
                Ver detalle por artículo →
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-slate-400 font-bold block">Facturas / Unidades</span>
                <span className="text-lg font-black text-white font-mono">{fmtInt(summary.period_invoices_count)} / {fmtInt(summary.period_units_sold)}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-slate-400 font-bold block">Total Vendido</span>
                <span className="text-lg font-black text-emerald-400 font-mono">{fmtUsd(summary.period_revenue_usd)}</span>
                <span className="text-[10px] text-slate-400 font-mono block">{fmtBs(summary.period_revenue_bs)}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-slate-400 font-bold block">Costo Vendido</span>
                <span className="text-lg font-black text-amber-400 font-mono">{fmtUsd(summary.period_cost_usd)}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-850 border border-slate-800">
                <span className="text-slate-400 font-bold block">Ganancia / Margen</span>
                <span className="text-lg font-black text-purple-400 font-mono">{fmtUsd(summary.period_profit_usd)}</span>
                <span className="text-[10px] text-purple-300 font-mono font-bold block">{fmtPct(summary.period_margin_pct)}</span>
              </div>
            </div>
          </div>

          {/* Top 5 Best Sellers Preview & Top 5 Low Stock Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* Top 5 Vendidos */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-extrabold text-white flex items-center gap-2">
                  <Award className="w-4 h-4 text-emerald-400" />
                  <span>Artículos con Mayor Venta</span>
                </h4>
                <button
                  onClick={() => setActiveTab('TOP_SELLERS')}
                  className="text-xs text-emerald-400 hover:text-emerald-300 font-bold cursor-pointer"
                >
                  Ver todos →
                </button>
              </div>

              <div className="space-y-2">
                {(data?.top_sellers || []).slice(0, 5).map((item, idx) => (
                  <div key={item.id} className="p-2.5 rounded-xl bg-slate-850 border border-slate-800 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-slate-800 text-slate-300 flex items-center justify-center font-black text-[10px]">
                        {idx + 1}
                      </span>
                      <div>
                        <p className="font-extrabold text-white">{item.name}</p>
                        <p className="text-[10px] text-slate-400 font-mono">{item.code} {item.presentation ? `• ${item.presentation}` : ''}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-emerald-400">{fmtInt(item.total_units_sold)} vendidos</span>
                      <p className="text-[10px] text-slate-400 font-mono">{fmtUsd(item.total_revenue_usd)}</p>
                    </div>
                  </div>
                ))}
                {(data?.top_sellers || []).length === 0 && (
                  <p className="text-xs text-slate-500 text-center py-4">No hay ventas en el rango {displayStartDate} al {displayEndDate}.</p>
                )}
              </div>
            </div>

            {/* Top 5 Poco Stock */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-extrabold text-white flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  <span>Artículos con Poco Stock o Agotados</span>
                </h4>
                <button
                  onClick={() => setActiveTab('LOW_STOCK')}
                  className="text-xs text-amber-400 hover:text-amber-300 font-bold cursor-pointer"
                >
                  Ver todos →
                </button>
              </div>

              <div className="space-y-2">
                {(data?.low_stock_items || []).slice(0, 5).map((item) => (
                  <div key={item.id} className="p-2.5 rounded-xl bg-slate-850 border border-slate-800 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-extrabold text-white">{item.name}</p>
                      <p className="text-[10px] text-slate-400 font-mono">
                        {item.code} • Mínimo req: {item.min_stock} und.
                      </p>
                    </div>
                    <div className="text-right">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        item.total_stock <= 0
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-800'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-800'
                      }`}>
                        {item.total_stock <= 0 ? 'AGOTADO' : `${item.total_stock} und.`}
                      </span>
                      {item.warehouse_location && (
                        <p className="text-[10px] text-slate-400 mt-0.5">Ubic: {item.warehouse_location}</p>
                      )}
                    </div>
                  </div>
                ))}
                {(data?.low_stock_items || []).length === 0 && (
                  <p className="text-xs text-slate-500 text-center py-4">Excelente: no hay artículos con stock crítico.</p>
                )}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Tab 2: DAILY_SALES (Ventas Diarias / Por Artículos) */}
      {activeTab === 'DAILY_SALES' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-emerald-400" />
                <span>Ventas Diarias por Artículo ({displayStartDate} al {displayEndDate})</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Detalle exacto de cada artículo vendido en el período (sin facturas anuladas), en horario oficial de Venezuela.
              </p>
            </div>
            <span className="text-xs font-bold text-emerald-400 font-mono">
              {fmtInt(filteredSalesByProduct.length)} artículos • {fmtUsd(summary.period_revenue_usd)}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">Código</th>
                  <th className="py-2.5 px-3">Artículo</th>
                  <th className="py-2.5 px-3">Categoría</th>
                  <th className="py-2.5 px-3 text-center">Cant. Vendida</th>
                  <th className="py-2.5 px-3 text-center">Fact.</th>
                  <th className="py-2.5 px-3 text-right">Venta ($)</th>
                  <th className="py-2.5 px-3 text-right">Venta (Bs.)</th>
                  <th className="py-2.5 px-3 text-right">Costo ($)</th>
                  <th className="py-2.5 px-3 text-right">Ganancia ($)</th>
                  <th className="py-2.5 px-3 text-right">Margen</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">Stock Actual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredSalesByProduct.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-850/60 transition">
                    <td className="py-2 px-3 font-mono text-slate-400">{item.code}</td>
                    <td className="py-2 px-3">
                      <p className="font-extrabold text-white">{item.name}</p>
                      {item.presentation && <p className="text-[10px] text-slate-400">{item.presentation}</p>}
                    </td>
                    <td className="py-2 px-3 text-slate-300">{item.category || 'General'}</td>
                    <td className="py-2 px-3 text-center font-black text-emerald-400 font-mono">{fmtInt(item.units_sold)}</td>
                    <td className="py-2 px-3 text-center text-slate-400 font-mono">{fmtInt(item.invoices_count)}</td>
                    <td className="py-2 px-3 text-right font-mono font-extrabold text-white">{fmtUsd(item.revenue_usd)}</td>
                    <td className="py-2 px-3 text-right font-mono text-slate-300">{fmtBs(item.revenue_bs)}</td>
                    <td className="py-2 px-3 text-right font-mono text-amber-400">{fmtUsd(item.cost_usd)}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-purple-400">{fmtUsd(item.profit_usd)}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-purple-300">{fmtPct(item.margin_pct)}</td>
                    <td className="py-2 px-3 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold font-mono ${
                        item.current_stock <= 5 ? 'bg-amber-500/20 text-amber-300' : 'bg-slate-800 text-slate-300'
                      }`}>
                        {fmtInt(item.current_stock)} und.
                      </span>
                    </td>
                  </tr>
                ))}
                {filteredSalesByProduct.length === 0 && (
                  <tr>
                    <td colSpan={11} className="py-8 text-center text-slate-500">
                      No hay artículos vendidos entre {displayStartDate} y {displayEndDate}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: SALES_CATEGORIES (Ventas por Categoría en el rango) */}
      {activeTab === 'SALES_CATEGORIES' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-400" />
                <span>Ventas por Categoría ({displayStartDate} al {displayEndDate})</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Desempeño comercial de cada línea de medicamentos dentro del rango seleccionado.
              </p>
            </div>
            <span className="text-xs font-bold text-slate-400 font-mono">
              {fmtInt(filteredSalesByCategory.length)} categorías con ventas
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">Categoría</th>
                  <th className="py-2.5 px-3 text-center">Artículos Distintos</th>
                  <th className="py-2.5 px-3 text-center">Unidades Vendidas</th>
                  <th className="py-2.5 px-3 text-right">Venta ($)</th>
                  <th className="py-2.5 px-3 text-right">Venta (Bs.)</th>
                  <th className="py-2.5 px-3 text-right">Costo ($)</th>
                  <th className="py-2.5 px-3 text-right">Ganancia ($)</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-right">Margen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredSalesByCategory.map((cat) => (
                  <tr key={cat.category} className="hover:bg-slate-850/60 transition">
                    <td className="py-2.5 px-3 font-extrabold text-white">{cat.category}</td>
                    <td className="py-2.5 px-3 text-center font-mono text-slate-300">{fmtInt(cat.products_count)}</td>
                    <td className="py-2.5 px-3 text-center font-mono font-black text-blue-400">{fmtInt(cat.units_sold)}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-extrabold text-emerald-400">{fmtUsd(cat.revenue_usd)}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-300">{fmtBs(cat.revenue_bs)}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-amber-400">{fmtUsd(cat.cost_usd)}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-purple-400">{fmtUsd(cat.profit_usd)}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-purple-300">{fmtPct(cat.margin_pct)}</td>
                  </tr>
                ))}
                {filteredSalesByCategory.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      No hay ventas por categoría entre {displayStartDate} y {displayEndDate}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 4: SALES_BATCHES (Ventas por Lote en el rango) */}
      {activeTab === 'SALES_BATCHES' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Warehouse className="w-4 h-4 text-emerald-400" />
                <span>Ventas por Lote ({displayStartDate} al {displayEndDate})</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Trazabilidad exacta de qué número de lote y vencimiento salió en las ventas del período.
              </p>
            </div>
            <span className="text-xs font-bold text-slate-400 font-mono">
              {fmtInt(filteredSalesByBatch.length)} lotes vendidos
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">N° Lote</th>
                  <th className="py-2.5 px-3 text-center">Vencimiento</th>
                  <th className="py-2.5 px-3">Artículo</th>
                  <th className="py-2.5 px-3 text-center">Vendidos</th>
                  <th className="py-2.5 px-3 text-right">Venta ($)</th>
                  <th className="py-2.5 px-3 text-right">Venta (Bs.)</th>
                  <th className="py-2.5 px-3 text-right">Costo Unit.</th>
                  <th className="py-2.5 px-3 text-right">Ganancia ($)</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">Stock Rest. Lote</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredSalesByBatch.map((b, idx) => (
                  <tr key={`${b.product_id}-${b.batch_id ?? 'none'}-${idx}`} className="hover:bg-slate-850/60 transition">
                    <td className="py-2 px-3 font-mono font-bold text-amber-300">{b.batch_number}</td>
                    <td className="py-2 px-3 text-center font-mono text-slate-300">{b.expiry_date || '-'}</td>
                    <td className="py-2 px-3">
                      <p className="font-extrabold text-white">{b.product_name}</p>
                      <p className="text-[10px] text-slate-400 font-mono">{b.product_code} • {b.category || 'General'}</p>
                    </td>
                    <td className="py-2 px-3 text-center font-black text-emerald-400 font-mono">{fmtInt(b.units_sold)}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-white">{fmtUsd(b.revenue_usd)}</td>
                    <td className="py-2 px-3 text-right font-mono text-slate-300">{fmtBs(b.revenue_bs)}</td>
                    <td className="py-2 px-3 text-right font-mono text-amber-400">{fmtUsd(b.unit_cost_usd)}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-purple-400">{fmtUsd(b.profit_usd)}</td>
                    <td className="py-2 px-3 text-center font-mono font-bold text-slate-200">{fmtInt(b.remaining_stock)} und.</td>
                  </tr>
                ))}
                {filteredSalesByBatch.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-500">
                      No hay ventas registradas por lote entre {displayStartDate} y {displayEndDate}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: LOW_STOCK (Poco Stock / Agotados) */}
      {activeTab === 'LOW_STOCK' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <span>Artículos que requieren Reabastecimiento Urgente</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Medicamentos cuyo stock actual es menor o igual a la cantidad mínima de seguridad fijada.
              </p>
            </div>
            <span className="text-xs font-bold text-slate-400">
              Total listados: {filteredLowStock.length}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">Código</th>
                  <th className="py-2.5 px-3">Artículo / Medicamento</th>
                  <th className="py-2.5 px-3">Categoría</th>
                  <th className="py-2.5 px-3 text-center">Stock Actual</th>
                  <th className="py-2.5 px-3 text-center">Stock Mínimo</th>
                  <th className="py-2.5 px-3 text-right">Costo ($)</th>
                  <th className="py-2.5 px-3 text-right">Precio Venta ($)</th>
                  <th className="py-2.5 px-3 text-center">Ubicación</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredLowStock.map(item => (
                  <tr key={item.id} className="hover:bg-slate-850/60 transition">
                    <td className="py-2 px-3 font-mono font-bold text-slate-300">{item.code}</td>
                    <td className="py-2 px-3">
                      <p className="font-extrabold text-white">{item.name}</p>
                      {item.generic_name && (
                        <p className="text-[10px] text-slate-400">{item.generic_name}</p>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-300">{item.category || 'General'}</td>
                    <td className="py-2 px-3 text-center font-extrabold">
                      <span className={item.total_stock <= 0 ? 'text-rose-400' : 'text-amber-400'}>
                        {item.total_stock}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-center text-slate-400 font-mono">{item.min_stock}</td>
                    <td className="py-2 px-3 text-right font-mono text-slate-300">{fmtUsd(item.cost_price)}</td>
                    <td className="py-2 px-3 text-right font-mono text-emerald-400 font-extrabold">{fmtUsd(item.selling_price)}</td>
                    <td className="py-2 px-3 text-center text-slate-400">{item.warehouse_location || 'Estante'}</td>
                    <td className="py-2 px-3 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                        item.stock_status === 'OUT'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-800'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-800'
                      }`}>
                        {item.stock_status === 'OUT' ? 'Agotado' : 'Bajo'}
                      </span>
                    </td>
                  </tr>
                ))}
                {filteredLowStock.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-6 text-center text-slate-500">
                      No se encontraron artículos con bajo stock para el filtro actual.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: TOP_SELLERS (Más Vendidos) */}
      {activeTab === 'TOP_SELLERS' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Award className="w-4 h-4 text-emerald-400" />
                <span>Ranking de Artículos Más Vendidos (Mayor Rotación)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Productos con mayor volumen de salida y recaudación de ingresos.
              </p>
            </div>
            <span className="text-xs font-bold text-slate-400">
              Total: {filteredTopSellers.length} artículos
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg text-center">Puesto</th>
                  <th className="py-2.5 px-3">Código</th>
                  <th className="py-2.5 px-3">Medicamento / Artículo</th>
                  <th className="py-2.5 px-3">Categoría</th>
                  <th className="py-2.5 px-3 text-center">Unid. Vendidas</th>
                  <th className="py-2.5 px-3 text-right">Precio Venta</th>
                  <th className="py-2.5 px-3 text-right">Recaudación USD</th>
                  <th className="py-2.5 px-3 text-right">Recaudación Bs.</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">Stock Actual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredTopSellers.map((item, idx) => (
                  <tr key={item.id} className="hover:bg-slate-850/60 transition">
                    <td className="py-2 px-3 text-center font-black">
                      {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-400">{item.code}</td>
                    <td className="py-2 px-3">
                      <p className="font-extrabold text-white">{item.name}</p>
                      {item.presentation && (
                        <p className="text-[10px] text-slate-400">{item.presentation}</p>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-300">{item.category || 'General'}</td>
                    <td className="py-2 px-3 text-center font-extrabold text-emerald-400 text-sm font-mono">
                      {fmtInt(item.total_units_sold)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-300">{fmtUsd(item.selling_price)}</td>
                    <td className="py-2 px-3 text-right font-mono font-extrabold text-emerald-400">
                      {fmtUsd(item.total_revenue_usd)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-300">
                      {fmtBs(item.total_revenue_bs ?? item.total_revenue_usd * bcvRate)}
                    </td>
                    <td className="py-2 px-3 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold font-mono ${
                        item.current_stock <= 5 ? 'bg-amber-500/20 text-amber-300' : 'bg-slate-800 text-slate-300'
                      }`}>
                        {fmtInt(item.current_stock)} und.
                      </span>
                    </td>
                  </tr>
                ))}
                {filteredTopSellers.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-6 text-center text-slate-500">
                      No hay artículos vendidos registrados.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 4: DEAD_STOCK (Sin Rotación / "Huesos") */}
      {activeTab === 'DEAD_STOCK' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Archive className="w-4 h-4 text-rose-400" />
                <span>Artículos Sin Ventas ("Huesos" y Capital Inmovilizado)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Medicamentos registrados que tienen 0 unidades vendidas, ocupan espacio y representan dinero estancado.
              </p>
            </div>
            <span className="text-xs font-bold text-rose-400">
              {filteredDeadStock.length} artículos inmovilizados
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">Código</th>
                  <th className="py-2.5 px-3">Artículo / Medicamento</th>
                  <th className="py-2.5 px-3">Categoría</th>
                  <th className="py-2.5 px-3 text-center">Stock Actual</th>
                  <th className="py-2.5 px-3 text-right">Costo Unit. ($)</th>
                  <th className="py-2.5 px-3 text-right">Precio Venta ($)</th>
                  <th className="py-2.5 px-3 text-right">Dinero Estancado ($)</th>
                  <th className="py-2.5 px-3 text-right">Dinero Estancado (Bs.)</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">Ubicación</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredDeadStock.map(item => (
                  <tr key={item.id} className="hover:bg-slate-850/60 transition">
                    <td className="py-2 px-3 font-mono text-slate-400">{item.code}</td>
                    <td className="py-2 px-3">
                      <p className="font-extrabold text-white">{item.name}</p>
                      {item.laboratory && (
                        <p className="text-[10px] text-slate-400">Lab: {item.laboratory}</p>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-300">{item.category || 'General'}</td>
                    <td className="py-2 px-3 text-center font-bold text-slate-200 font-mono">
                      {fmtInt(item.current_stock)} und.
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-400">{fmtUsd(item.cost_price)}</td>
                    <td className="py-2 px-3 text-right font-mono text-slate-300">{fmtUsd(item.selling_price)}</td>
                    <td className="py-2 px-3 text-right font-mono font-black text-rose-400">
                      {fmtUsd(item.locked_capital_usd)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-400">
                      {fmtBs(item.locked_capital_usd * bcvRate)}
                    </td>
                    <td className="py-2 px-3 text-center text-slate-400">{item.warehouse_location || 'Depósito'}</td>
                  </tr>
                ))}
                {filteredDeadStock.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-6 text-center text-slate-500">
                      Excelente: todos los artículos registrados han tenido rotación.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 5: CATEGORIES (Valoración por Categorías) */}
      {activeTab === 'CATEGORIES' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-400" />
                <span>Distribución y Valoración por Categorías Farmacéuticas</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Cuánto dinero y cuántas existencias tienes en cada línea de producto.
              </p>
            </div>
            <span className="text-xs font-bold text-slate-400">
              {filteredCategories.length} categorías registradas
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">Categoría</th>
                  <th className="py-2.5 px-3 text-center">Variedad de Artículos</th>
                  <th className="py-2.5 px-3 text-center">Unidades Totales</th>
                  <th className="py-2.5 px-3 text-right">Inversión a Costo ($)</th>
                  <th className="py-2.5 px-3 text-right">Inversión a Costo (Bs.)</th>
                  <th className="py-2.5 px-3 text-right">Proyección Venta ($)</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">% del Inventario</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredCategories.map(cat => {
                  const pct = summary.valuation_cost_usd > 0
                    ? ((cat.cost_usd / summary.valuation_cost_usd) * 100).toFixed(1)
                    : '0.0';

                  return (
                    <tr key={cat.category || 'Sin categoría'} className="hover:bg-slate-850/60 transition">
                      <td className="py-2.5 px-3 font-extrabold text-white">
                        {cat.category || 'Sin Categoría Asignada'}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-300">
                        {cat.products_count}
                      </td>
                      <td className="py-2.5 px-3 text-center font-extrabold text-blue-400 font-mono">
                        {fmtInt(cat.units_count)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-amber-400">
                        {fmtUsd(cat.cost_usd)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-400">
                        {fmtBs(cat.cost_usd * bcvRate)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-400">
                        {fmtUsd(cat.retail_usd)}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <div className="w-16 bg-slate-800 rounded-full h-1.5 overflow-hidden">
                            <div className="bg-emerald-500 h-full rounded-full" style={{ width: `${Math.min(100, Number(pct))}%` }}></div>
                          </div>
                          <span className="font-mono text-[10px] text-slate-300 font-bold">{fmtPct(pct)}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredCategories.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-slate-500">
                      No hay categorías para mostrar.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 6: EXPIRIES (Lotes Próximos a Vencer) */}
      {activeTab === 'EXPIRIES' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                <Calendar className="w-4 h-4 text-amber-400" />
                <span>Lotes Próximos a Vencer (&lt; 60 Días) o Vencidos</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Control preventivo de fechas de caducidad para evitar mermas o pérdidas en farmacia.
              </p>
            </div>
            <span className="text-xs font-bold text-slate-400">
              {filteredExpiring.length} lotes en observación
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800/80 text-slate-300 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">N° Lote</th>
                  <th className="py-2.5 px-3">Artículo / Medicamento</th>
                  <th className="py-2.5 px-3">Código</th>
                  <th className="py-2.5 px-3 text-center">Fecha Caducidad</th>
                  <th className="py-2.5 px-3 text-center">Unidades Afectadas</th>
                  <th className="py-2.5 px-3 text-right">Costo en Riesgo ($)</th>
                  <th className="py-2.5 px-3 rounded-r-lg text-center">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredExpiring.map(batch => (
                  <tr key={batch.id} className="hover:bg-slate-850/60 transition">
                    <td className="py-2 px-3 font-mono font-bold text-slate-300">{batch.batch_number}</td>
                    <td className="py-2 px-3 font-extrabold text-white">{batch.product_name}</td>
                    <td className="py-2 px-3 font-mono text-slate-400">{batch.product_code}</td>
                    <td className="py-2 px-3 text-center font-mono font-bold text-slate-300">{batch.expiry_date}</td>
                    <td className="py-2 px-3 text-center font-extrabold text-amber-400 font-mono">{fmtInt(batch.stock)} und.</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-rose-400">
                      {fmtUsd(batch.stock * batch.cost_price)}
                    </td>
                    <td className="py-2 px-3 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                        batch.status === 'EXPIRED'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-800'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-800'
                      }`}>
                        {batch.status === 'EXPIRED' ? 'Vencido' : 'Próximo a Vencer'}
                      </span>
                    </td>
                  </tr>
                ))}
                {filteredExpiring.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-slate-500">
                      Excelente: no hay lotes vencidos ni por vencer en los próximos 60 días.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Printable Tables Section (Rendered when user prints the entire report) */}
      <div className="hidden print:block space-y-6 text-slate-900 text-xs">
        <div>
          <h3 className="font-black text-sm uppercase border-b border-slate-900 pb-1 mb-2">
            1. Resumen de Valoración y Capital
          </h3>
          <table className="w-full border-collapse border border-slate-400 text-left text-xs mb-4">
            <tbody>
              <tr className="border-b border-slate-300">
                <td className="p-2 font-bold bg-slate-100 w-1/3">Total Artículos Registrados:</td>
                <td className="p-2">{fmtInt(summary.total_products)} productos</td>
                <td className="p-2 font-bold bg-slate-100 w-1/3">Total Unidades Físicas:</td>
                <td className="p-2">{fmtInt(summary.total_units)} und.</td>
              </tr>
              <tr className="border-b border-slate-300">
                <td className="p-2 font-bold bg-slate-100">Capital a Precio Costo:</td>
                <td className="p-2 font-bold">{fmtUsd(summary.valuation_cost_usd)} ({fmtBs(summary.valuation_cost_bs)})</td>
                <td className="p-2 font-bold bg-slate-100">Capital a Precio Venta:</td>
                <td className="p-2 font-bold">{fmtUsd(summary.valuation_retail_usd)} ({fmtBs(summary.valuation_retail_bs)})</td>
              </tr>
              <tr>
                <td className="p-2 font-bold bg-slate-100">Ganancia Proyectada:</td>
                <td className="p-2 font-bold text-slate-900">{fmtUsd(summary.projected_profit_usd)} ({fmtBs(summary.projected_profit_bs)})</td>
                <td className="p-2 font-bold bg-slate-100">Margen Comercial Estimado:</td>
                <td className="p-2 font-bold">{fmtPct(summary.margin_percentage)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div>
          <h3 className="font-black text-sm uppercase border-b border-slate-900 pb-1 mb-2">
            2. Artículos con Poco Stock o Agotados ({data?.low_stock_items?.length || 0})
          </h3>
          <table className="w-full border-collapse border border-slate-400 text-left text-[10px]">
            <thead>
              <tr className="bg-slate-200">
                <th className="p-1 border border-slate-400">Código</th>
                <th className="p-1 border border-slate-400">Artículo</th>
                <th className="p-1 border border-slate-400 text-center">Stock</th>
                <th className="p-1 border border-slate-400 text-center">Mínimo</th>
                <th className="p-1 border border-slate-400 text-right">P. Venta</th>
                <th className="p-1 border border-slate-400 text-center">Ubicación</th>
              </tr>
            </thead>
            <tbody>
              {(data?.low_stock_items || []).slice(0, 20).map(item => (
                <tr key={item.id} className="border-b border-slate-300">
                  <td className="p-1 font-mono">{item.code}</td>
                  <td className="p-1 font-bold">{item.name}</td>
                  <td className="p-1 text-center font-bold">{item.total_stock}</td>
                  <td className="p-1 text-center">{item.min_stock}</td>
                  <td className="p-1 text-right font-mono">{fmtUsd(item.selling_price)}</td>
                  <td className="p-1 text-center">{item.warehouse_location || 'Estante'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div>
          <h3 className="font-black text-sm uppercase border-b border-slate-900 pb-1 mb-2">
            3. Top Artículos Más Vendidos ({data?.top_sellers?.length || 0})
          </h3>
          <table className="w-full border-collapse border border-slate-400 text-left text-[10px]">
            <thead>
              <tr className="bg-slate-200">
                <th className="p-1 border border-slate-400">Código</th>
                <th className="p-1 border border-slate-400">Artículo</th>
                <th className="p-1 border border-slate-400 text-center">Vendidos</th>
                <th className="p-1 border border-slate-400 text-right">Total USD</th>
                <th className="p-1 border border-slate-400 text-center">Stock Actual</th>
              </tr>
            </thead>
            <tbody>
              {(data?.top_sellers || []).slice(0, 15).map(item => (
                <tr key={item.id} className="border-b border-slate-300">
                  <td className="p-1 font-mono">{item.code}</td>
                  <td className="p-1 font-bold">{item.name}</td>
                  <td className="p-1 text-center font-bold">{item.total_units_sold}</td>
                  <td className="p-1 text-right font-mono">{fmtUsd(item.total_revenue_usd)}</td>
                  <td className="p-1 text-center">{item.current_stock}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
};
