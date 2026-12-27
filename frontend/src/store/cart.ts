import { create } from 'zustand';
import type { Customer, Product, Addon, CartItem } from '@/lib/types';

export type CrustOption = '' | 'normal' | 'thin';

interface CartState {
  items: CartItem[];
  orderType: 'dine_in' | 'takeaway' | 'delivery' | 'online';
  paymentMethod: 'cash' | 'online' | 'paid' | 'already_paid' | 'unpaid';
  tableId: number | null;
  customerId: number | null;
  customer: Customer | null;
  customerName: string;
  customerPhone: string;
  orderNumberInput: string;
  deliveryFee: number;
  deliveryAddress: string;
  guestCount: number;
  orderCrust: CrustOption;
  orderNote: string;
  printKot: boolean;
  printReceipt: boolean;
  recreatingOrderId: number | null;
  recreatingOrderNumber: string | null;

  addItem: (product: Product, quantity?: number, addons?: Addon[], specialInstructions?: string, size?: string) => void;
  updateItemSize: (cartItemId: string, size: string) => void;
  removeItem: (cartItemId: string) => void;
  updateQuantity: (cartItemId: string, quantity: number) => void;
  clearCart: () => void;
  loadItems: (items: CartItem[], tableId: number | null, customerId: number | null, guestCount: number) => void;
  setRecreatingOrder: (id: number | null, orderNumber: string | null) => void;
  setOrderType: (type: CartState['orderType']) => void;
  setPaymentMethod: (method: CartState['paymentMethod']) => void;
  setTableId: (id: number | null) => void;
  setCustomerId: (id: number | null) => void;
  setCustomer: (customer: Customer | null) => void;
  setCustomerName: (name: string) => void;
  setCustomerPhone: (phone: string) => void;
  setOrderNumberInput: (num: string) => void;
  setDeliveryFee: (fee: number) => void;
  setDeliveryAddress: (address: string) => void;
  setGuestCount: (count: number) => void;
  setOrderCrust: (crust: CrustOption) => void;
  setOrderNote: (note: string) => void;
  setPrintKot: (val: boolean) => void;
  setPrintReceipt: (val: boolean) => void;

  subtotal: () => number;
  itemCount: () => number;
}

function generateCartItemId(productId: number, addons: Addon[], specialInstructions: string, size?: string): string {
  const parts = [String(productId)];
  if (size) {
    parts.push(`size:${size}`);
  }
  if (addons.length > 0) {
    parts.push(addons.map((a) => a.id).sort((a, b) => a - b).join(','));
  }
  if (specialInstructions) {
    parts.push(specialInstructions);
  }
  return parts.join('-');
}

export interface NormalizedVariation {
  id: string;
  name: string;
  price: number;
  is_default?: boolean;
}

export function getProductVariations(product: Product): NormalizedVariation[] {
  if (!product?.variations || !Array.isArray(product.variations)) return [];
  return product.variations
    .filter((v: any) => v && String(v.name || '').trim().length > 0)
    .map((v: any, idx: number) => ({
      id: String(v.id || `var-${idx}`),
      name: String(v.name).trim(),
      price: Number(v.price) || 0,
      is_default: Boolean(v.is_default),
    }));
}

export function getDefaultVariationName(product: Product): string {
  const vars = getProductVariations(product);
  if (vars.length === 0) return '';
  const def = vars.find((v) => v.is_default);
  return (def || vars[0]).name;
}

export function hasProductSizes(product: Product): boolean {
  return getProductVariations(product).length > 0;
}

export function getProductPriceForSize(product: Product, size?: string): number {
  const basePrice = Number(product.price) || 0;
  const vars = getProductVariations(product);
  if (vars.length === 0) return basePrice;

  const targetSize = size || getDefaultVariationName(product);
  if (!targetSize) return basePrice;

  const sLower = targetSize.toLowerCase().trim();

  // 1. Exact case-insensitive match first (supports custom sizes like 500ml, 1.5L, XL, Family, etc.)
  const exactMatch = vars.find((v) => v.name.toLowerCase().trim() === sLower);
  if (exactMatch && exactMatch.price > 0) {
    return exactMatch.price;
  }

  // 2. Smart fallback for standard size labels
  const match = vars.find((v) => {
    const vName = v.name.toLowerCase().trim();
    if (sLower.includes('small') && vName.includes('small')) return true;
    if (sLower.includes('medium') && (vName.includes('medium') || vName.includes('big'))) return true;
    if (sLower === 'large' && vName.includes('large') && !vName.includes('extra') && !vName.includes('xl')) return true;
    if ((sLower.includes('extra') || sLower === 'xl') && (vName.includes('extra') || vName.includes('xl'))) return true;
    return false;
  });

  if (match && match.price > 0) {
    return match.price;
  }

  return basePrice;
}

export const useCartStore = create<CartState>((set, get) => ({
  items: [],
  orderType: 'dine_in',
  paymentMethod: 'cash',
  tableId: null,
  customerId: null,
  customer: null,
  customerName: '',
  customerPhone: '',
  orderNumberInput: '',
  deliveryFee: 0,
  deliveryAddress: '',
  guestCount: 1,
  orderCrust: '',
  orderNote: '',
  printKot: true,
  printReceipt: true,
  recreatingOrderId: null,
  recreatingOrderNumber: null,

  setRecreatingOrder: (id, orderNumber) => set({ recreatingOrderId: id, recreatingOrderNumber: orderNumber }),

  addItem: (product, quantity = 1, addons = [], specialInstructions = '', size = '') => {
    const items = get().items;
    const isSized = hasProductSizes(product);
    const effectiveSize = isSized ? (size || getDefaultVariationName(product) || undefined) : undefined;
    const itemId = generateCartItemId(product.id, addons, specialInstructions, effectiveSize);
    const existing = items.find((i) => i.id === itemId);
    const unitPrice = isSized ? getProductPriceForSize(product, effectiveSize) : (Number(product.price) || 0);

    if (existing) {
      set({
        items: items.map((i) =>
          i.id === itemId ? { ...i, quantity: i.quantity + quantity, unit_price: unitPrice } : i
        ),
      });
    } else {
      set({
        items: [
          ...items,
          {
            id: itemId,
            product,
            quantity,
            addons,
            special_instructions: specialInstructions,
            size: effectiveSize,
            variant_selection: effectiveSize,
            unit_price: unitPrice,
          },
        ],
      });
    }
  },

  updateItemSize: (cartItemId, newSize) => {
    const items = get().items;
    const targetItem = items.find((i) => i.id === cartItemId);
    if (!targetItem) return;

    const newId = generateCartItemId(targetItem.product.id, targetItem.addons, targetItem.special_instructions, newSize);
    const newUnitPrice = getProductPriceForSize(targetItem.product, newSize);

    set({
      items: items.map((i) =>
        i.id === cartItemId
          ? {
              ...i,
              id: newId,
              size: newSize || undefined,
              variant_selection: newSize || undefined,
              unit_price: newUnitPrice,
            }
          : i
      ),
    });
  },

  removeItem: (cartItemId) => {
    set({ items: get().items.filter((i) => i.id !== cartItemId) });
  },

  updateQuantity: (cartItemId, quantity) => {
    if (quantity <= 0) {
      get().removeItem(cartItemId);
      return;
    }
    set({
      items: get().items.map((i) =>
        i.id === cartItemId ? { ...i, quantity } : i
      ),
    });
  },

  clearCart: () => {
    set({
      items: [],
      paymentMethod: 'cash',
      tableId: null,
      customerId: null,
      customer: null,
      customerName: '',
      customerPhone: '',
      orderNumberInput: '',
      guestCount: 1,
      deliveryFee: 0,
      deliveryAddress: '',
      orderCrust: '',
      orderNote: '',
      recreatingOrderId: null,
      recreatingOrderNumber: null,
    });
  },

  loadItems: (items, tableId, customerId, guestCount) => {
    set({ items, tableId, customerId, guestCount });
  },

  setOrderType: (type) => set({ orderType: type }),
  setPaymentMethod: (method) => set({ paymentMethod: method }),
  setTableId: (id) => set({ tableId: id }),
  setCustomerId: (id) => set({ customerId: id }),
  setCustomer: (customer) => set({
    customer,
    customerId: customer?.id ?? null,
    customerName: customer?.name || get().customerName,
    customerPhone: customer?.phone || get().customerPhone,
    deliveryAddress: customer?.address || get().deliveryAddress,
  }),
  setCustomerName: (name) => set({ customerName: name }),
  setCustomerPhone: (phone) => set({ customerPhone: phone }),
  setOrderNumberInput: (num) => set({ orderNumberInput: num }),
  setDeliveryFee: (fee) => set({ deliveryFee: Math.max(0, Number(fee) || 0) }),
  setDeliveryAddress: (address) => set({ deliveryAddress: address }),
  setGuestCount: (count) => set({ guestCount: count }),
  setOrderCrust: (crust) => set({ orderCrust: crust }),
  setOrderNote: (note) => set({ orderNote: note }),
  setPrintKot: (val) => set({ printKot: val }),
  setPrintReceipt: (val) => set({ printReceipt: val }),

  subtotal: () => {
    return get().items.reduce((sum, item) => {
      const itemBase = item.unit_price ?? getProductPriceForSize(item.product, item.size);
      const addonTotal = item.addons.reduce((a, addon) => a + Number(addon.price), 0);
      return sum + (itemBase + addonTotal) * item.quantity;
    }, 0);
  },

  itemCount: () => {
    return get().items.reduce((sum, item) => sum + item.quantity, 0);
  },
}));
