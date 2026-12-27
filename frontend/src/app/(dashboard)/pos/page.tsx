'use client';

import { useState, useEffect } from 'react';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { useCartStore, getProductPriceForSize, hasProductSizes } from '@/store/cart';
import { usePosSettingsStore } from '@/store/pos-settings';
import toast from 'react-hot-toast';
import { ShoppingCart } from 'lucide-react';
import type { Addon, Category, Product, Order } from '@/lib/types';
import {
  Drawer, DrawerContent, DrawerTrigger,
} from '@/components/ui/drawer';

import ProductGrid from '@/components/pos/ProductGrid';
import CartPanel from '@/components/pos/CartPanel';
import AddonModal from '@/components/pos/AddonModal';
import PosTopbar from '@/components/pos/PosTopbar';
import { usePrinterStore } from '@/hooks/usePrinter';

export default function POSPage() {
  const { currentTenant } = useAuthStore();
  const cart = useCartStore();
  const { autoPrintKot, autoPrintBill } = usePosSettingsStore();

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  // Modal state
  const [addonProduct, setAddonProduct] = useState<Product | null>(null);

  const currency = currentTenant?.currency === 'THB' ? '฿' : (currentTenant?.currency === 'INR' ? '₹' : 'Rs ');
  const { printBill, printKot, printMethod } = usePrinterStore();

  // Sync SQLite cloud auto-print settings into local POS store & cart toggles on mount
  useEffect(() => {
    api.get('/cloud-sync/status')
      .then((res) => {
        if (res.data?.success) {
          const settingsStore = usePosSettingsStore.getState();
          if (typeof res.data.autoPrintBill === 'boolean') {
            settingsStore.setAutoPrintBill(res.data.autoPrintBill);
            useCartStore.getState().setPrintReceipt(res.data.autoPrintBill);
          }
          if (typeof res.data.autoPrintKot === 'boolean') {
            settingsStore.setAutoPrintKot(res.data.autoPrintKot);
            useCartStore.getState().setPrintKot(res.data.autoPrintKot);
          }
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let isMounted = true;
    let isFetching = false;

    const fetchData = async (isInitial = false) => {
      if (isFetching) return;
      isFetching = true;
      try {
        const [catRes, prodRes] = await Promise.all([
          api.get('/categories?active=1'),
          api.get('/products?active=1'),
        ]);
        if (!isMounted) return;
        setCategories((catRes.data.categories as Category[]) || []);
        setProducts((prodRes.data.products as Product[]) || []);
      } catch (err) {
        console.warn('Menu fetch failed:', err);
        // Only show toast error on initial page load if no products are loaded yet
        if (isInitial) {
          toast.error('Failed to load menu data');
        }
      } finally {
        isFetching = false;
      }
    };

    fetchData(true);

    // Only listen for menu updates (price/item changes from cloud), NOT order syncs
    const handleMenuSync = () => {
      fetchData(false);
    };

    window.addEventListener('flo:menu-synced', handleMenuSync);

    return () => {
      isMounted = false;
      window.removeEventListener('flo:menu-synced', handleMenuSync);
    };
  }, []);

  const handleProductClick = (product: Product) => {
    if ((product.addon_groups && product.addon_groups.length > 0) || hasProductSizes(product)) {
      setAddonProduct(product);
    } else {
      cart.addItem(product);
    }
  };

  const handleAddonAdd = (product: Product, quantity: number, addons: Addon[], instructions: string, size?: string) => {
    cart.addItem(product, quantity, addons, instructions, size);
  };

  const handlePlaceOrder = async () => {
    if (cart.items.length === 0) {
      toast.error('Cart is empty');
      return;
    }

    const chosenPaymentMethod = cart.paymentMethod || 'cash';
    const customerName = cart.customerName ? cart.customerName.trim() : undefined;
    const deliveryAddress = cart.deliveryAddress ? cart.deliveryAddress.trim() : undefined;
    const isDelivery = cart.orderType === 'delivery' || Boolean(deliveryAddress);
    const finalOrderType = isDelivery ? 'delivery' : (cart.orderType || 'takeaway');
    const safeDeliveryFee = isDelivery ? Math.max(0, Number(cart.deliveryFee) || 0) : 0;
    
    // Only accept real phone number entered by user (no fake dummy 03333333 or fallback from token)
    const rawPhone = cart.customerPhone ? cart.customerPhone.trim() : '';
    const isFakePhone = !rawPhone || rawPhone.length < 7 || /^03{4,}$/.test(rawPhone.replace(/\D/g, '')) || /^0+$/.test(rawPhone.replace(/\D/g, ''));
    const customerPhone = isFakePhone ? undefined : rawPhone;

    const notesParts: string[] = [];
    if (finalOrderType === 'dine_in' && cart.orderNumberInput?.trim()) {
      notesParts.push(`Table: ${cart.orderNumberInput.trim()}`);
    } else if (cart.orderNumberInput?.trim()) {
      notesParts.push(`Token: ${cart.orderNumberInput.trim()}`);
    }
    if (customerName) {
      notesParts.push(`Customer: ${customerName}`);
    }
    if (customerPhone) {
      notesParts.push(`Phone: ${customerPhone}`);
    }
    if (cart.orderCrust) {
      const crustLabel = cart.orderCrust === 'thin' ? 'Thin Crust' : 'Normal / Pan';
      notesParts.push(`[Crust: ${crustLabel}]`);
    }
    if (cart.orderNote?.trim()) {
      notesParts.push(`[Note: ${cart.orderNote.trim()}]`);
    }
    const orderSpecialInstructions = notesParts.length > 0 ? notesParts.join(' | ') : null;

    setSubmitting(true);
    const isRecreateUpdate = Boolean(cart.recreatingOrderId);

    try {
      const orderItemsPayload = cart.items.map((item) => {
        const itemSize = item.size ? `Size: ${item.size}` : '';
        const instructionsCombined = [itemSize, item.special_instructions].filter(Boolean).join(' | ');
        const effectivePrice = item.unit_price ?? getProductPriceForSize(item.product, item.size);

        return {
          product_id: String(item.product?.id || `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
          product_name: item.product?.name || 'Item',
          quantity: item.quantity,
          unit_price: effectivePrice,
          addons: item.addons.length > 0
            ? item.addons.map((a) => ({ id: a.id, name: a.name, price: a.price }))
            : null,
          special_instructions: instructionsCombined || null,
          variant_selection: item.size || null,
          detail: item.size || null,
          items_included: (item.product as any)?.items_included ? JSON.stringify((item.product as any).items_included) : (item.product.description || null),
        };
      });

      let data: any;
      if (isRecreateUpdate) {
        // Recreate existing order keeping SAME ID & SAME Order Number!
        const res = await api.post(`/orders/${cart.recreatingOrderId}/recreate`, {
          mode: 'update',
          shop_id: (currentTenant as any)?.shop_id || undefined,
          type: finalOrderType,
          customer_name: customerName || null,
          customer_phone: customerPhone || null,
          delivery_address: deliveryAddress || null,
          delivery_fee: safeDeliveryFee,
          payment_method: chosenPaymentMethod,
          special_instructions: orderSpecialInstructions,
          items: orderItemsPayload,
        });
        data = res.data;
        toast.success(`Order #${data.order.order_number} Recreated & Updated! (Same ID preserved)`);
      } else {
        const res = await api.post('/orders', {
          shop_id: (currentTenant as any)?.shop_id || undefined,
          table_id: null,
          customer_id: null,
          customer_name: customerName || null,
          customer_phone: customerPhone || null,
          phone: customerPhone || null,
          type: finalOrderType,
          payment_method: chosenPaymentMethod,
          guest_count: 1,
          delivery_charge: safeDeliveryFee,
          delivery_fee: safeDeliveryFee,
          delivery_address: deliveryAddress || null,
          crust: cart.orderCrust ? (cart.orderCrust === 'thin' ? 'Thin Crust' : 'Normal / Pan') : null,
          order_note: cart.orderNote?.trim() || null,
          special_instructions: orderSpecialInstructions,
          items: orderItemsPayload,
        });
        data = res.data;
        toast.success(`Order #${data.order.order_number} placed!`);
      }

      const shouldPrintKot = cart.printKot;
      const shouldPrintBill = cart.printReceipt;
      cart.clearCart();
      setMobileCartOpen(false);
      // Unlock POS checkout button immediately so cashier can take the next order right away (~0.1s)!
      setSubmitting(false);

      // Run bill accounting + thermal printing cleanly in background (never blocks cashier UI)
      const orderIdToProcess = data.order.id;
      const orderSnapshot = data.order;
      void (async () => {
        // 1. Auto-generate bill & mark as paid for accounting/closing records (non-blocking for printing)
        let billForBrowserPrint: any = null;
        try {
          const billRes = await api.post('/bills/generate', { order_id: orderIdToProcess });
          const generatedBill = billRes.data?.bill;

          if (generatedBill) {
            try {
              const payRes = await api.post(`/bills/${generatedBill.id}/payment`, {
                method: chosenPaymentMethod,
                amount: generatedBill.total,
              });
              billForBrowserPrint = payRes.data?.bill || generatedBill;
            } catch {
              billForBrowserPrint = generatedBill;
            }
          }
        } catch (billErr) {
          console.error('Auto bill generation error (printing will still proceed):', billErr);
        }

        // 2. Reliable Automatic Slip Printing (Customer Copy & Kitchen KOT)
        const willPrintBill = Boolean(shouldPrintBill);
        const willPrintKot = Boolean(shouldPrintKot);

        if (willPrintBill || willPrintKot) {
          if (printMethod !== 'browser') {
            const printType = willPrintBill && willPrintKot ? 'both' : (willPrintBill ? 'bill' : 'kot');
            try {
              const printRes = await api.post('/printers/print-order', {
                orderId: orderIdToProcess,
                printType,
              });
              if (!printRes.data?.success) {
                toast.error(printRes.data?.error || 'Auto-print failed — check printer connection');
              } else if (willPrintBill && printRes.data?.billSuccess === false) {
                toast.error('Customer Copy print failed — check Counter Printer in Settings');
              } else if (willPrintKot && printRes.data?.kotSuccess === false) {
                toast.error('KOT print failed — check Kitchen Printer in Settings');
              }
            } catch (printErr: any) {
              console.error('Auto-print error:', printErr);
              const errMsg = printErr?.response?.data?.error || 'Slip print failed — check printer connection';
              toast.error(errMsg);
            }
          } else {
            const finalCustomerObj = orderSnapshot?.customer || (customerName || customerPhone ? { name: customerName || '', phone: customerPhone || '' } : undefined);
            if (willPrintBill) {
              try {
                const billToPrint = {
                  ...(billForBrowserPrint || {
                    id: orderIdToProcess,
                    order_id: orderIdToProcess,
                    bill_number: orderSnapshot.order_number,
                    subtotal: orderSnapshot.subtotal || orderSnapshot.total,
                    total: orderSnapshot.total,
                    created_at: orderSnapshot.created_at,
                  }),
                  payment_method: chosenPaymentMethod,
                  order: {
                    ...(billForBrowserPrint?.order || orderSnapshot),
                    payment_method: chosenPaymentMethod,
                    customer_name: orderSnapshot?.customer_name || customerName,
                    customer_phone: orderSnapshot?.customer_phone || customerPhone,
                    delivery_address: orderSnapshot?.delivery_address || deliveryAddress,
                    customer: finalCustomerObj,
                  },
                };
                await printBill(billToPrint, {
                  business_name: currentTenant?.business_name || 'Sole What POS',
                  currency,
                });
              } catch {
                toast.error('Customer Copy print failed — check printer settings');
              }
            }
            if (willPrintKot) {
              try {
                const orderForKot = {
                  ...orderSnapshot,
                  payment_method: chosenPaymentMethod,
                  customer_name: orderSnapshot?.customer_name || customerName,
                  customer_phone: orderSnapshot?.customer_phone || customerPhone,
                  delivery_address: orderSnapshot?.delivery_address || deliveryAddress,
                  customer: finalCustomerObj,
                };
                await printKot(orderForKot as Order);
              } catch {
                toast.error('KOT print failed — check printer connection');
              }
            }
          }
        }
      })();
    } catch (err: unknown) {
      console.error('Order placement error:', err);
      const error = err as { response?: { data?: { error?: string; message?: string } }; message?: string };
      const msg = error.response?.data?.message || error.response?.data?.error || error.message || 'Failed to place order';
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const cartPanelProps = {
    currency,
    submitting,
    onPlaceOrder: handlePlaceOrder,
  };

  const itemCount = cart.itemCount();

  return (
    <>
      <PosTopbar />

      {/* Main content area */}
      <div className="flex flex-1 min-h-0 overflow-hidden p-4 gap-4">
        {/* Product Grid — full width on mobile, flex-1 on desktop */}
        <div className="flex-1 min-w-0 h-full flex flex-col">
          <ProductGrid
            categories={categories}
            products={products}
            selectedCategory={selectedCategory}
            setSelectedCategory={setSelectedCategory}
            search={search}
            setSearch={setSearch}
            currency={currency}
            onProductClick={handleProductClick}
          />
        </div>

        {/* Desktop Cart — hidden on mobile */}
        <div className="hidden md:flex md:w-88 lg:w-92 xl:w-96 md:shrink-0 h-full">
          <CartPanel {...cartPanelProps} />
        </div>
      </div>

      {/* Mobile: Floating Cart Button + Bottom Sheet — outside flex container */}
      <Drawer open={mobileCartOpen} onOpenChange={setMobileCartOpen}>
        <DrawerTrigger asChild>
          <button className="fixed bottom-5 right-5 z-40 w-14 h-14 bg-brand text-white rounded-full shadow-lg flex items-center justify-center hover:bg-brand-hover transition-colors md:hidden">
            <ShoppingCart size={22} />
            {itemCount > 0 && (
              <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs w-5 h-5 rounded-full flex items-center justify-center font-bold">
                {itemCount}
              </span>
            )}
          </button>
        </DrawerTrigger>
        <DrawerContent className="max-h-[85vh]">
          <div className="overflow-y-auto max-h-[80vh] px-2 pb-2">
            <CartPanel {...cartPanelProps} variant="drawer" />
          </div>
        </DrawerContent>
      </Drawer>

      {/* Addon Modal */}
      {addonProduct && (
        <AddonModal
          product={addonProduct}
          currency={currency}
          onAdd={handleAddonAdd}
          onClose={() => setAddonProduct(null)}
        />
      )}
    </>
  );
}
