import { SaleItem } from '../types';

export interface FiscalItemPayload {
  name: string;
  quantity: number;
  salePrice: number;
  taxPercentage: number;
}

/**
 * Convierte ítems de una venta al formato del puente fiscal en bolívares,
 * preservando si el producto es exento (0%) o gravado con su alícuota real.
 */
export function mapSaleItemsToFiscal(items: SaleItem[] = [], exchangeRate: number): FiscalItemPayload[] {
  return items.map(item => ({
    name: item.product_name || 'MEDICAMENTO',
    quantity: Number(item.quantity) || 1,
    salePrice: Number(item.unit_price || 0) * exchangeRate,
    taxPercentage: item.has_iva === 1 ? Number(item.iva_percent ?? 16) : 0
  }));
}
