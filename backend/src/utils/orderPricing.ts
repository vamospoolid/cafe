export interface PricingItemInput {
  price: number;
  qty: number;
  addonsTotalPerUnit?: number;
}

export interface OrderPricingOptions {
  subtotal?: number;
  discount?: number;
  taxRate?: number;
  serviceChargeRate?: number;
  includeTax?: boolean;
  deliveryFee?: number;
}

export interface OrderPricingResult {
  subtotal: number;
  discount: number;
  taxableAmount: number;
  taxRate: number;
  serviceChargeRate: number;
  includeTax: boolean;
  tax: number;
  serviceCharge: number;
  deliveryFee: number;
  total: number;
}

/**
 * Modul terpusat untuk menghitung subtotal, diskon, pajak (PB1/PPN), service charge, dan total order.
 * Digunakan baik di Frontend (POSView, CheckoutModal, DineInView) maupun Backend (POST /api/orders, POST /api/orders/dinein)
 * agar tidak ada perbedaan pembulatan atau hardcode persentase pajak.
 */
export function calculateOrderTotals(
  items: PricingItemInput[] = [],
  options: OrderPricingOptions = {}
): OrderPricingResult {
  const computedItemsSubtotal = items.reduce((sum, item) => {
    const unitPrice = Math.max(0, Number(item.price) || 0) + Math.max(0, Number(item.addonsTotalPerUnit) || 0);
    const qty = Math.max(0, Number(item.qty) || 0);
    return sum + Math.round(unitPrice * qty);
  }, 0);

  const subtotal =
    options.subtotal !== undefined && options.subtotal !== null && items.length === 0
      ? Math.max(0, Math.round(Number(options.subtotal) || 0))
      : computedItemsSubtotal;

  const discount = Math.max(0, Math.min(Math.round(Number(options.discount) || 0), subtotal));
  const taxableAmount = Math.max(0, subtotal - discount);

  const taxRate = Math.max(0, Number(options.taxRate) || 0);
  const serviceChargeRate = Math.max(0, Number(options.serviceChargeRate) || 0);
  const includeTax = Boolean(options.includeTax);
  const deliveryFee = Math.max(0, Math.round(Number(options.deliveryFee) || 0));

  const serviceCharge = Math.round(taxableAmount * (serviceChargeRate / 100));

  // Jika includeTax = true, pajak sudah termasuk di dalam harga menu (inklusif), sehingga tidak menambah grand total
  const tax = includeTax
    ? Math.round(taxableAmount - taxableAmount / (1 + taxRate / 100))
    : Math.round(taxableAmount * (taxRate / 100));

  const total = includeTax
    ? Math.max(0, taxableAmount + serviceCharge + deliveryFee)
    : Math.max(0, taxableAmount + tax + serviceCharge + deliveryFee);

  return {
    subtotal,
    discount,
    taxableAmount,
    taxRate,
    serviceChargeRate,
    includeTax,
    tax,
    serviceCharge,
    deliveryFee,
    total
  };
}
