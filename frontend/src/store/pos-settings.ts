import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type PaperSize = 'thermal58' | 'thermal80' | 'a4' | 'a5';
export type PrinterPrintMode = 'escpos' | 'browser';
export type BillTemplate = 'classic' | 'compact' | 'detailed';
export type KotFontSize = 'small' | 'medium' | 'large' | 'xlarge';

interface PosSettingsState {
  showProductImages: boolean;
  customerMandatory: boolean;
  phoneDigits: number;
  // Printer settings
  printerPaperSize: PaperSize;
  printerEnabled: boolean;
  printerPrintMode: PrinterPrintMode;
  autoPrintKot: boolean;
  autoPrintBill: boolean;
  kotFontSize: KotFontSize;
  whatsappShareEnabled: boolean;
  // Web print settings
  defaultPrintMode: 'thermal' | 'web';
  webPrintSize: PaperSize;
  includeGstOnBill: boolean;
  // Bill template settings
  billTemplate: BillTemplate;
  billFooterMessage: string;
  billGstin: string;
  billAddress: string;
  billPhone: string;
  billShowName: boolean;
  billShowAddress: boolean;
  billShowPhone: boolean;
  billShowGstn: boolean;
  // Receipt payment & contact details
  easypaisaNumber: string;
  easypaisaTitle: string;
  complaintNumber: string;
  // Actions
  setShowProductImages: (show: boolean) => void;
  setCustomerMandatory: (mandatory: boolean) => void;
  setPhoneDigits: (digits: number) => void;
  setPrinterPaperSize: (size: PaperSize) => void;
  setPrinterEnabled: (enabled: boolean) => void;
  setPrinterPrintMode: (mode: PrinterPrintMode) => void;
  setAutoPrintKot: (enabled: boolean) => void;
  setAutoPrintBill: (enabled: boolean) => void;
  setKotFontSize: (size: KotFontSize) => void;
  setWhatsappShareEnabled: (enabled: boolean) => void;
  setDefaultPrintMode: (mode: 'thermal' | 'web') => void;
  setWebPrintSize: (size: PaperSize) => void;
  setIncludeGstOnBill: (include: boolean) => void;
  setBillTemplate: (t: BillTemplate) => void;
  setBillFooterMessage: (m: string) => void;
  setBillGstin: (g: string) => void;
  setBillAddress: (a: string) => void;
  setBillPhone: (p: string) => void;
  setBillShowName: (v: boolean) => void;
  setBillShowAddress: (v: boolean) => void;
  setBillShowPhone: (v: boolean) => void;
  setBillShowGstn: (v: boolean) => void;
  setEasypaisaNumber: (n: string) => void;
  setEasypaisaTitle: (t: string) => void;
  setComplaintNumber: (c: string) => void;
}

export const usePosSettingsStore = create<PosSettingsState>()(
  persist(
    (set) => ({
      showProductImages: true,
      customerMandatory: false,
      phoneDigits: 10,
      // Printer defaults
      printerPaperSize: 'thermal58',
      printerEnabled: true,
      printerPrintMode: 'escpos',
      autoPrintKot: true,
      autoPrintBill: true,
      kotFontSize: 'large',
      whatsappShareEnabled: true,
      // Web print defaults
      defaultPrintMode: 'thermal',
      webPrintSize: 'a4',
      includeGstOnBill: false,
      // Bill template defaults
      billTemplate: 'classic',
      billFooterMessage: '',
      billGstin: '',
      billAddress: '',
      billPhone: '',
      billShowName: true,
      billShowAddress: true,
      billShowPhone: true,
      billShowGstn: false,
      easypaisaNumber: '',
      easypaisaTitle: '',
      complaintNumber: '',
      // Actions
      setShowProductImages: (show) => set({ showProductImages: show }),
      setCustomerMandatory: (mandatory) => set({ customerMandatory: mandatory }),
      setPhoneDigits: (digits) => set({ phoneDigits: digits }),
      setPrinterPaperSize: (size) => set({ printerPaperSize: size }),
      setPrinterEnabled: (enabled) => set({ printerEnabled: enabled }),
      setPrinterPrintMode: (mode) => set({ printerPrintMode: mode }),
      setAutoPrintKot: (enabled) => set({ autoPrintKot: enabled }),
      setAutoPrintBill: (enabled) => set({ autoPrintBill: enabled }),
      setKotFontSize: (size) => set({ kotFontSize: size }),
      setWhatsappShareEnabled: (enabled) => set({ whatsappShareEnabled: enabled }),
      setDefaultPrintMode: (mode) => set({ defaultPrintMode: mode }),
      setWebPrintSize: (size) => set({ webPrintSize: size }),
      setIncludeGstOnBill: (include) => set({ includeGstOnBill: include }),
      setBillTemplate: (t) => set({ billTemplate: t }),
      setBillFooterMessage: (m) => set({ billFooterMessage: m }),
      setBillGstin: (g) => set({ billGstin: g }),
      setBillAddress: (a) => set({ billAddress: a }),
      setBillPhone: (p) => set({ billPhone: p }),
      setBillShowName: (v) => set({ billShowName: v }),
      setBillShowAddress: (v) => set({ billShowAddress: v }),
      setBillShowPhone: (v) => set({ billShowPhone: v }),
      setBillShowGstn: (v) => set({ billShowGstn: v }),
      setEasypaisaNumber: (n) => set({ easypaisaNumber: n }),
      setEasypaisaTitle: (t) => set({ easypaisaTitle: t }),
      setComplaintNumber: (c) => set({ complaintNumber: c }),
    }),
    { name: 'pos-settings' }
  )
);
