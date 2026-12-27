import * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync, exec, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { getDatabase } from '../db';

let defaultPrinter: any = null;
let kitchenPrinter: any = null;

export interface PrinterInfo {
  name: string;
  make: string;
  model: string;
  connectionType: 'usb' | 'network' | 'bluetooth';
  deviceUri: string;
  driver?: string;
  status: 'idle' | 'printing' | 'offline';
  isDefault: boolean;
}

export async function detectConnectedPrinters(): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  if (process.platform === 'darwin') {
    return await detectMacOSPrinters();
  }

  if (process.platform === 'win32') {
    return detectWindowsPrinters();
  }

  if (process.platform === 'linux') {
    return detectLinuxPrinters();
  }

  return printers;
}

async function detectMacOSPrinters(): Promise<PrinterInfo[]> {
  const printers: PrinterInfo[] = [];

  try {
    const lpStatOutput = execSync('lpstat -v 2>/dev/null', { encoding: 'utf8' });
    const lines = lpStatOutput.split('\n');

    const printerNames = new Set<string>();

    for (const line of lines) {
      const match = line.match(/device for (\S+):\s*(.+)/);
      if (match) {
        const name = match[1];
        const uri = match[2].trim();

        if (!printerNames.has(name)) {
          printerNames.add(name);

          const makeModel = await getMacOSPrinterDetails(name);
          const isDefault = await isMacOSDefaultPrinter(name);

          printers.push({
            name,
            make: makeModel.make,
            model: makeModel.model,
            connectionType: uri.includes('usb://') ? 'usb' :
                          uri.includes('socket://') || uri.includes('ipp://') ? 'network' : 'usb',
            deviceUri: uri,
            status: 'idle',
            isDefault
          });
        }
      }
    }
  } catch (err) {
    console.log('[Printer] Could not detect macOS printers:', err);
  }

  return printers;
}

async function getMacOSPrinterDetails(name: string): Promise<{ make: string; model: string }> {
  let make = 'Unknown';
  let model = 'Thermal Printer';

  try {
    const info = execSync(`lpoptions -p "${name}" -l 2>/dev/null`, { encoding: 'utf8' });

    const lower = info.toLowerCase();

    if (lower.includes('epson') || name.toLowerCase().includes('tm-')) {
      make = 'Epson';
      model = extractEpsonModel(name, info);
    } else if (lower.includes('xprinter') || name.toLowerCase().includes('xprinter')) {
      make = 'Xprinter';
      model = name.includes('80') ? 'Xprinter 80mm' : 'Xprinter 58mm';
    } else if (lower.includes('star') || name.toLowerCase().includes('tsp')) {
      make = 'Star';
      model = 'TSP Thermal';
    } else if (lower.includes('zjiang') || name.toLowerCase().includes('zj')) {
      make = 'Zjiang';
      model = '58mm Thermal';
    } else if (lower.includes('zebra')) {
      make = 'Zebra';
      model = 'Zebra Thermal';
    } else if (lower.includes('brother')) {
      make = 'Brother';
      model = 'Brother Thermal';
    } else if (lower.includes('canon')) {
      make = 'Canon';
      model = 'Canon Printer';
    } else if (lower.includes('hp') || lower.includes('hewlett')) {
      make = 'HP';
      model = 'HP Printer';
    } else {
      const nameLower = name.toLowerCase();
      if (nameLower.includes('58') || nameLower.includes('thermal')) {
        make = 'Generic';
        model = '58mm Thermal Printer';
      } else if (nameLower.includes('80')) {
        make = 'Generic';
        model = '80mm Thermal Printer';
      }
    }
  } catch {
    const nameLower = name.toLowerCase();
    if (nameLower.includes('epson') || nameLower.includes('tm-')) {
      make = 'Epson';
      model = 'TM Series';
    } else if (nameLower.includes('xprinter')) {
      make = 'Xprinter';
      model = nameLower.includes('80') ? 'Xprinter 80mm' : 'Xprinter 58mm';
    }
  }

  return { make, model };
}

function extractEpsonModel(name: string, info: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('tm-m30')) return 'TM-m30';
  if (lower.includes('tm-t88')) return 'TM-T88';
  if (lower.includes('tm-t82')) return 'TM-T82';
  if (lower.includes('tm-t20')) return 'TM-T20';
  if (lower.includes('tm-t60')) return 'TM-T60';
  if (lower.includes('tm-l90')) return 'TM-L90';
  if (lower.includes('tm-h600')) return 'TM-H600';
  if (lower.includes('tm-u')) return 'TM-U Series';
  if (lower.includes('tm-')) return 'TM Series';
  return 'Epson Thermal';
}

async function isMacOSDefaultPrinter(name: string): Promise<boolean> {
  try {
    const defaultPrinter = execSync('lpstat -d 2>/dev/null', { encoding: 'utf8' });
    return defaultPrinter.includes(name);
  } catch {
    return false;
  }
}

function detectWindowsPrinters(): PrinterInfo[] {
  const printers: PrinterInfo[] = [];

  try {
    const psCmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Printer | Select-Object Name, Default, PrinterStatus, ExtendedPrinterStatus, WorkOffline, DetectedErrorState, DriverName | ConvertTo-Json"`;
    const output = execSync(psCmd, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    if (!output || !output.trim()) return printers;

    const parsed = JSON.parse(output.trim());
    const list = Array.isArray(parsed) ? parsed : [parsed];

    for (const item of list) {
      if (!item || !item.Name) continue;
      const name = String(item.Name).trim();
      const isDefault = Boolean(item.Default);
      const isOffline = Boolean(item.WorkOffline) ||
                        item.ExtendedPrinterStatus === 9 ||
                        item.ExtendedPrinterStatus === 7 ||
                        item.DetectedErrorState === 1 ||
                        item.PrinterStatus === 1;
      const status = isOffline ? 'offline' : 'idle';
      const driver = String(item.DriverName || '');

      const makeModel = detectWindowsMakeModel(name, driver);

      printers.push({
        name,
        make: makeModel.make,
        model: makeModel.model,
        connectionType: 'usb',
        deviceUri: name,
        driver,
        status,
        isDefault
      });
    }
  } catch (err) {
    console.log('[Printer] Could not detect Windows printers:', err);
  }

  return printers;
}

function detectWindowsMakeModel(name: string, driver: string): { make: string; model: string } {
  let make = 'Unknown';
  let model = 'Thermal Printer';

  const lower = (name + ' ' + driver).toLowerCase();

  if (lower.includes('rongta') || lower.includes('80normal') || lower.includes('80series') || lower.includes('58normal')) {
    make = 'Rongta';
    model = lower.includes('58') ? 'Rongta 58mm' : 'Rongta 80mm';
  } else if (lower.includes('epson') || name.toLowerCase().includes('tm-')) {
    make = 'Epson';
    model = name.includes('TM-m30') ? 'TM-m30' :
            name.includes('TM-T88') ? 'TM-T88' :
            name.includes('TM-T82') ? 'TM-T82' :
            name.includes('TM-T20') ? 'TM-T20' : 'TM Series';
  } else if (lower.includes('xprinter')) {
    make = 'Xprinter';
    model = lower.includes('80') ? 'Xprinter 80mm' : 'Xprinter 58mm';
  } else if (lower.includes('star') || lower.includes('tsp')) {
    make = 'Star';
    model = 'TSP Thermal';
  } else if (lower.includes('zjiang')) {
    make = 'Zjiang';
    model = '58mm Thermal';
  } else if (lower.includes('zebra')) {
    make = 'Zebra';
    model = 'Zebra Thermal';
  } else if (lower.includes('brother')) {
    make = 'Brother';
    model = 'Brother Thermal';
  } else if (lower.includes('58') || lower.includes('thermal')) {
    make = 'Generic';
    model = '58mm Thermal';
  } else if (lower.includes('80')) {
    make = 'Generic';
    model = '80mm Thermal';
  }

  return { make, model };
}

function detectLinuxPrinters(): PrinterInfo[] {
  const printers: PrinterInfo[] = [];

  try {
    const output = execSync('lpstat -v 2>/dev/null', { encoding: 'utf8' });
    const lines = output.split('\n');

    for (const line of lines) {
      const match = line.match(/device for (\S+):\s*(.+)/);
      if (match) {
        const name = match[1];
        const uri = match[2].trim();

        printers.push({
          name,
          make: 'Generic',
          model: 'Thermal Printer',
          connectionType: uri.includes('/dev/usb') ? 'usb' : 'network',
          deviceUri: uri,
          status: 'idle',
          isDefault: false
        });
      }
    }
  } catch {
    console.log('[Printer] Could not detect Linux printers');
  }

  return printers;
}

export async function initPrinter(): Promise<void> {
  try {
    const db = getDatabase();
    defaultPrinter = db.prepare('SELECT * FROM printers WHERE is_default = 1').get();

    // Auto-detect printers on system
    const detected = await detectConnectedPrinters();
    console.log(`[Printer] Found ${detected.length} system printers:`, detected.map(p => p.name));

    // Look for thermal or default printer
    const realPrinter = detected.find(p => p.isDefault) || detected.find(p => p.make !== 'Unknown') || detected[0];

    if (realPrinter) {
      if (!defaultPrinter) {
        const id = 'printer-' + Date.now();
        db.prepare(`
          INSERT INTO printers (id, name, connection_type, paper_width, is_default, created_at, updated_at)
          VALUES (?, ?, 'usb', ?, 1, datetime('now'), datetime('now'))
        `).run(id, realPrinter.name, realPrinter.model.includes('58') ? '58mm' : '80mm');
        defaultPrinter = db.prepare('SELECT * FROM printers WHERE is_default = 1').get();
        console.log(`[Printer] Auto-configured default printer: ${realPrinter.name}`);
      } else if (defaultPrinter.name === 'Thermal Printer' && realPrinter.name !== 'Thermal Printer') {
        db.prepare("UPDATE printers SET name = ?, paper_width = ?, updated_at = datetime('now') WHERE id = ?")
          .run(realPrinter.name, realPrinter.model.includes('58') ? '58mm' : '80mm', defaultPrinter.id);
        defaultPrinter = db.prepare('SELECT * FROM printers WHERE is_default = 1').get();
        console.log(`[Printer] Updated default printer to real printer: ${realPrinter.name}`);
      }
    }

    if (defaultPrinter) {
      console.log(`[Printer] Default printer: ${defaultPrinter.name} (${defaultPrinter.connection_type})`);
      if (process.platform === 'win32' && defaultPrinter.connection_type === 'usb') {
        // Pre-warm persistent raw spooler worker in background so even the 1st slip prints in ~0.15s
        void startPersistentPrintWorker();
      }
    } else {
      console.log('[Printer] No default printer configured');
    }
  } catch (error) {
    console.log('[Printer] Printer initialization skipped (database not ready):', error);
  }
}

export async function printReceipt(
  order: any,
  bill: any,
  business?: any,
  template?: string,
  copyType: 'customer' | 'business' | 'both' = 'both'
): Promise<boolean> {
  try {
    const db = getDatabase();
    let effectiveCopyType = copyType;
    if (!effectiveCopyType || effectiveCopyType === 'both') {
      try {
        const copySetting = db.prepare("SELECT value FROM settings WHERE key = 'receipt_copies'").get() as any;
        if (copySetting?.value) {
          effectiveCopyType = copySetting.value as any;
        }
      } catch {}
    }
    if (!effectiveCopyType) effectiveCopyType = 'customer';

    console.log('[Printer] printReceipt called, template:', template, 'copyType:', effectiveCopyType);
    const printer = getPrinterConfig();
    if (!printer) {
      console.log('[Printer] No counter printer configured');
      return false;
    }
    console.log('[Printer] Using counter printer:', printer.name, printer.connection_type);
    
    const paperWidth = printer.paper_width || '80mm';
    const cols = paperWidth === '58mm' ? 42 : 48;
    
    let data: Buffer;
    try {
      data = formatReceipt(order, bill, business, template, cols, effectiveCopyType);
      console.log('[Printer] Receipt data length:', data.length, 'bytes');
    } catch (err) {
      console.error('[Printer] formatReceipt failed:', err);
      throw err;
    }
    
    return await dispatchPrint(printer, data);
  } catch (error: any) {
    console.error('[Printer] Print error:', error);
    return false;
  }
}

const kotRecentPrints = new Map<string, number>();

export type KotFontSize = 'small' | 'medium' | 'large' | 'xlarge';

export function getKotFontSize(): KotFontSize {
  try {
    const db = getDatabase();
    const row = db.prepare("SELECT value FROM settings WHERE key = 'kot_font_size'").get() as any;
    const val = String(row?.value || '').toLowerCase().trim();
    if (val === 'small' || val === 'medium' || val === 'large' || val === 'xlarge') {
      return val;
    }
  } catch {}
  return 'large';
}

export async function printKOT(
  order: any,
  items: any[],
  stationName: string,
  fontSizeOverride?: KotFontSize
): Promise<boolean> {
  try {
    const orderNum = String(order?.order_number || order?.id || '').trim();
    const now = Date.now();
    const isManualReprint =
      stationName &&
      (stationName.toLowerCase().includes('reprint') || stationName.toLowerCase().includes('test'));

    // Duplicate Prevention: If same order KOT was printed in the last 120 seconds, ignore duplicate
    if (orderNum && !isManualReprint) {
      const lastPrintTime = kotRecentPrints.get(orderNum);
      if (lastPrintTime && (now - lastPrintTime) < 120_000) {
        console.log(`[Printer] Skipping duplicate KOT print for Order #${orderNum} (Printed ${Math.round((now - lastPrintTime)/1000)}s ago)`);
        return true;
      }
      kotRecentPrints.set(orderNum, now);
      // Clean up old entries
      if (kotRecentPrints.size > 200) {
        for (const [k, t] of kotRecentPrints.entries()) {
          if (now - t > 300_000) kotRecentPrints.delete(k);
        }
      }
    }

    const fontSize: KotFontSize = fontSizeOverride || getKotFontSize();
    console.log('[Printer] printKOT called, items count:', items?.length || 0, 'fontSize:', fontSize);
    const printer = getKitchenPrinter() || getPrinterConfig();
    if (!printer) {
      console.log('[Printer] No kitchen or counter printer configured');
      return false;
    }
    console.log('[Printer] Using kitchen printer:', printer.name, printer.connection_type);
    
    const paperWidth = printer.paper_width || '80mm';
    const cols = paperWidth === '58mm' ? 42 : 48;
    
    const data = formatKOT(order, items, stationName, cols, fontSize);
    console.log('[Printer] KOT data length:', data.length, 'bytes');
    return await dispatchPrint(printer, data);
  } catch (error: any) {
    console.error('[Printer] KOT print error:', error);
    return false;
  }
}

export async function printDailyClosingReport(report: any, business?: any): Promise<boolean> {
  try {
    const printer = getPrinterConfig();
    if (!printer) {
      console.log('[Printer] No counter printer configured for Daily Closing Report');
      return false;
    }
    const paperWidth = printer.paper_width || '80mm';
    const cols = paperWidth === '58mm' ? 42 : 48;
    const data = formatDailyClosingSlip(report, business, cols);
    return await dispatchPrint(printer, data);
  } catch (error: any) {
    console.error('[Printer] Daily Closing print error:', error);
    return false;
  }
}

async function dispatchPrint(printer: any, data: Buffer): Promise<boolean> {
  switch (printer.connection_type) {
    case 'network':
      return await printViaNetwork(printer.ip_address, printer.port || 9100, data);
    case 'usb':
      return await printViaUSB(data, printer.name);
    case 'webusb':
      console.log('[Printer] WebUSB printer — not supported in Electron');
      return false;
    default:
      console.log(`[Printer] Unsupported connection type: ${printer.connection_type}`);
      return false;
  }
}

export function refreshPrinters(): { defaultPrinter: any; kitchenPrinter: any } {
  try {
    const db = getDatabase();
    defaultPrinter = db.prepare('SELECT * FROM printers WHERE is_default = 1').get() || null;
    
    const kitchenSetting = db.prepare("SELECT value FROM settings WHERE key = 'kitchen_printer_id'").get() as any;
    if (kitchenSetting?.value) {
      kitchenPrinter = db.prepare('SELECT * FROM printers WHERE id = ?').get(kitchenSetting.value) || null;
    }
    if (!kitchenPrinter) {
      kitchenPrinter = db.prepare('SELECT * FROM printers WHERE is_kitchen = 1').get() || null;
    }
    return { defaultPrinter, kitchenPrinter };
  } catch {
    return { defaultPrinter: null, kitchenPrinter: null };
  }
}

export function refreshDefaultPrinter(): any {
  return refreshPrinters().defaultPrinter;
}

export function getKitchenPrinter(): any {
  try {
    const db = getDatabase();
    const kitchenSetting = db.prepare("SELECT value FROM settings WHERE key = 'kitchen_printer_id'").get() as any;
    if (kitchenSetting?.value) {
      const p = db.prepare('SELECT * FROM printers WHERE id = ?').get(kitchenSetting.value);
      if (p) {
        kitchenPrinter = p;
        return p;
      }
    }
    const currentKitchen = db.prepare('SELECT * FROM printers WHERE is_kitchen = 1').get();
    if (currentKitchen) {
      kitchenPrinter = currentKitchen;
      return currentKitchen;
    }
  } catch {}
  return kitchenPrinter || getPrinterConfig();
}

export function getPrinterConfig(): any {
  try {
    const db = getDatabase();
    const current = db.prepare('SELECT * FROM printers WHERE is_default = 1').get();
    if (current) {
      defaultPrinter = current;
      return current;
    }
  } catch {}
  return defaultPrinter;
}

function formatReceipt(
  order: any,
  bill: any,
  business?: any,
  template?: string,
  cols: number = 48,
  copyType: 'customer' | 'business' | 'both' = 'customer'
): Buffer {
  console.log('[Printer] formatReceipt - template:', template, 'copyType:', copyType);
  console.log('[Printer] formatReceipt - order:', order?.order_number, 'bill:', bill?.bill_number);
  console.log('[Printer] formatReceipt - items count:', order?.items?.length || 0, 'cols:', cols);
  
  const biz = business || { name: 'PIZZA MAFIA', address: '', phone: '', gstin: '' };

  try {
    if (copyType === 'customer') {
      return formatSingleReceiptCopy(order, bill, biz, cols, 'Customer Copy');
    }
    if (copyType === 'business') {
      return formatSingleReceiptCopy(order, bill, biz, cols, 'Business Copy');
    }
    // Default 'both': Customer Copy + Cut + Business Copy + Cut
    const customerBuf = formatSingleReceiptCopy(order, bill, biz, cols, 'Customer Copy');
    const businessBuf = formatSingleReceiptCopy(order, bill, biz, cols, 'Business Copy');
    return Buffer.concat([customerBuf, businessBuf]);
  } catch (err) {
    console.error('[Printer] formatReceipt error:', err);
    throw err;
  }
}

/**
 * Format a single receipt copy (Customer Copy or Business Copy) matching Pizza Mafia layout.
 */
function formatSingleReceiptCopy(
  order: any,
  bill: any,
  biz: any,
  cols: number = 48,
  copyLabel: 'Customer Copy' | 'Business Copy' = 'Customer Copy'
): Buffer {
  const lines: string[] = [];
  const dateObj = order?.created_at ? new Date(order.created_at) : (bill?.created_at ? new Date(bill.created_at) : new Date());
  
  const month = dateObj.getMonth() + 1;
  const day = dateObj.getDate();
  const year = dateObj.getFullYear();
  const dateStr = `${month}/${day}/${year}`;
  const timeStr = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });

  const orderNum = order?.order_number || bill?.bill_number || '1';
  const orderType = formatOrderType(order?.type || order?.order_type || order?.order_source);

  const rawMethod = (
    bill?.payment_method ||
    order?.payment_method ||
    bill?.payment_details ||
    (Array.isArray(bill?.payments) && bill.payments[0]?.method) ||
    'cash'
  ).toString().toLowerCase();

  // Precise Payment Classification: Clean, Professional, No Duplicates
  const isDeliveryUnpaid = (order?.type === 'delivery' || order?.order_type === 'delivery') &&
    (order?.payment_status === 'unpaid' || bill?.payment_status === 'unpaid');

  let payLabel = 'PAID BY CASH';
  let bannerText = 'PAID BY CASH';

  if (
    rawMethod.includes('already') ||
    rawMethod === 'already_paid' ||
    rawMethod === 'paid_advance' ||
    rawMethod === 'advance'
  ) {
    payLabel = 'ALREADY PAID';
    bannerText = '*** ALREADY PAID ***';
  } else if (
    rawMethod.includes('online') ||
    rawMethod.includes('bank') ||
    rawMethod.includes('card') ||
    rawMethod.includes('upi') ||
    rawMethod.includes('transfer') ||
    rawMethod.includes('easypaisa') ||
    rawMethod.includes('jazzcash') ||
    rawMethod.includes('digital')
  ) {
    payLabel = 'PAID ONLINE';
    bannerText = 'PAID ONLINE';
  } else if (rawMethod.includes('split')) {
    payLabel = 'SPLIT PAYMENT';
    bannerText = 'SPLIT PAYMENT';
  } else if (isDeliveryUnpaid || rawMethod.includes('unpaid') || rawMethod.includes('cod')) {
    payLabel = 'CASH ON DELIVERY';
    bannerText = 'CASH ON DELIVERY';
  } else {
    payLabel = 'PAID BY CASH';
    bannerText = 'PAID BY CASH';
  }
  let customerName = order?.customer?.name || order?.customer_name || '';
  if (!customerName && order?.notes && order.notes.includes('Customer: ')) {
    customerName = order.notes.split('Customer: ')[1]?.split('|')[0]?.trim();
  }
  if (!customerName && order?.special_instructions && order.special_instructions.includes('Customer: ')) {
    customerName = order.special_instructions.split('Customer: ')[1]?.split('|')[0]?.trim();
  }
  const isPosOrder = order?.source === 'pos' || order?.order_source === 'pos' || String(order?.notes || '').includes('POS Terminal') || String(order?.notes || '').startsWith('POS:');
  if (!customerName && order?.order_source === 'online' && !isPosOrder) {
    customerName = 'Online Customer';
  }

  let customerPhone = '';
  const notesText = `${order?.special_instructions || ''} ${order?.notes || ''}`;
  if (notesText.includes('Phone: ')) {
    const rawP = notesText.split('Phone: ')[1]?.split('|')[0]?.split('[')[0]?.trim();
    if (rawP && rawP.length >= 7) customerPhone = rawP;
  }
  if (!customerPhone) {
    const directP = (order?.customer_phone || order?.customer?.phone || '').trim();
    if (directP && directP !== '03345725942') customerPhone = directP;
  }
  if (!customerPhone && (order?.customer_phone || order?.customer?.phone)) {
    customerPhone = (order.customer_phone || order.customer?.phone).trim();
  }
  // Filter out any fake/dummy phone numbers (e.g. 03333333, repeating digits, or less than 7 chars)
  if (customerPhone && (/^03{4,}$/.test(customerPhone.replace(/\D/g, '')) || /^0+$/.test(customerPhone.replace(/\D/g, '')) || customerPhone.length < 7)) {
    customerPhone = '';
  }
  // Resolve shop name directly from database settings if not explicitly provided or if default
  let restaurantName = (biz?.name || biz?.business_name || '').trim();
  let shopAddress = (biz?.address || '').trim();
  let shopPhone = (biz?.phone || '').trim();

  try {
    const db = getDatabase();
    if (!restaurantName || restaurantName.toUpperCase() === 'PIZZA MAFIA') {
      const row = db.prepare("SELECT value FROM settings WHERE key IN ('business_name', 'cloud_shop_name', 'shop_name') AND value IS NOT NULL AND value != '' ORDER BY CASE key WHEN 'business_name' THEN 1 WHEN 'cloud_shop_name' THEN 2 ELSE 3 END LIMIT 1").get() as any;
      if (row?.value?.trim()) {
        restaurantName = row.value.trim();
      }
    }
    if (!shopAddress) {
      const addrRow = db.prepare("SELECT value FROM settings WHERE key IN ('business_address', 'address') AND value IS NOT NULL AND value != '' LIMIT 1").get() as any;
      if (addrRow?.value?.trim()) shopAddress = addrRow.value.trim();
    }
    if (!shopPhone) {
      const phoneRow = db.prepare("SELECT value FROM settings WHERE key IN ('business_phone', 'phone') AND value IS NOT NULL AND value != '' LIMIT 1").get() as any;
      if (phoneRow?.value?.trim()) shopPhone = phoneRow.value.trim();
    }
  } catch {}

  if (!restaurantName) restaurantName = 'Sole What POS';
  restaurantName = restaurantName.toUpperCase();

  const dash = '-'.repeat(cols);

  // 1. Initialize & Header
  lines.push('{INIT}');
  lines.push('{CENTER}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}{BOLD}' + restaurantName + '{/BOLD}{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/CENTER}');
  if (shopAddress) {
    lines.push('{CENTER}{BOLD}' + shopAddress + '{/BOLD}{/CENTER}');
  }
  if (shopPhone) {
    lines.push('{CENTER}{BOLD}Tel: ' + shopPhone + '{/BOLD}{/CENTER}');
  }
  lines.push('{CENTER}{BOLD}' + copyLabel + '{/BOLD}{/CENTER}');
  lines.push('{CENTER}{BOLD}Order #: ' + orderNum + '{/BOLD}{/CENTER}');
  lines.push('{CENTER}{BOLD}Date: ' + dateStr + '  Time: ' + timeStr + '{/BOLD}{/CENTER}');
  lines.push('{CENTER}{BOLD}Type: ' + orderType + '{/BOLD}{/CENTER}');
  lines.push('{CENTER}{BOLD}Payment: ' + payLabel + '{/BOLD}{/CENTER}');
  if (customerName) {
    lines.push('{CENTER}{BOLD}Customer: ' + customerName + '{/BOLD}{/CENTER}');
  }
  if (customerPhone) {
    lines.push('{CENTER}{BOLD}Contact: ' + customerPhone + '{/BOLD}{/CENTER}');
  }
  const deliveryAddr = order?.delivery_address || order?.address;
  if (deliveryAddr && String(deliveryAddr).trim().toLowerCase() !== 'null') {
    lines.push('{CENTER}{BOLD}Address: ' + String(deliveryAddr).trim() + '{/BOLD}{/CENTER}');
  }

  // 2. Separator
  lines.push(dash);

  // 3. Items Table Header (3-column)
  const itemColWidth = cols >= 48 ? 30 : 16;
  const qtyColWidth = cols >= 48 ? 8 : 6;
  const priceColWidth = 10;
  
  const headerStr = 'Item'.padEnd(itemColWidth) + 'Quantity'.padStart(qtyColWidth) + 'Price'.padStart(priceColWidth);
  lines.push('{BOLD}' + headerStr + '{/BOLD}');
  lines.push(dash);

  // Items List
  const receiptItems = (Array.isArray(order?.items) && order.items.length > 0)
    ? order.items
    : ((Array.isArray(bill?.items) && bill.items.length > 0) ? bill.items : []);

  if (receiptItems && receiptItems.length > 0) {
    for (const item of receiptItems) {
      const name = item.product_name || item.name || item.title || 'Item';
      const qty = String(item.quantity || item.qty || 1).padStart(qtyColWidth);
      const unitPrice = Number(item.unit_price || item.price || 0);
      const itemTotal = Number(item.total !== undefined ? item.total : (unitPrice * Number(item.quantity || item.qty || 1)));
      const price = formatPriceNumber(itemTotal).padStart(priceColWidth);

      // Clean line wrapping for long names
      const wrappedLines = wrapText(name, itemColWidth);
      lines.push('{BOLD}' + wrappedLines[0].padEnd(itemColWidth) + qty + price + '{/BOLD}');
      for (let i = 1; i < wrappedLines.length; i++) {
        lines.push('{BOLD}' + wrappedLines[i] + '{/BOLD}');
      }

      // Format variant/size clearly
      const variantOrSize = cleanVariant(item.variant_selection || item.variant || item.size || item.selected_variation);
      if (variantOrSize) {
        lines.push('{BOLD}  >> SIZE / VARIANT: ' + variantOrSize.toUpperCase() + '{/BOLD}');
      }

      // Deal combo items included (e.g. 1 Pizza, 1 Burger, 1 Drink)
      const dealComponents = extractDealItems(item);
      if (dealComponents.length > 0) {
        lines.push('{BOLD}  >> INCLUDES:{/BOLD}');
        for (const dc of dealComponents) {
          lines.push('{BOLD}     * ' + dc + '{/BOLD}');
        }
      }

      // Addons
      const addons = parseAddons(item.addons);
      for (const addon of addons) {
        const addonPrice = addon.price ? ` (Rs ${formatPriceNumber(addon.price)})` : '';
        lines.push('{BOLD}  + ' + addon.name + addonPrice + '{/BOLD}');
      }

      // Special instructions
      const cleanInstruction = cleanNotesText(item.special_instructions);
      if (cleanInstruction && cleanInstruction.toUpperCase() !== variantOrSize?.toUpperCase()) {
        lines.push('{BOLD}  >> ' + cleanInstruction + '{/BOLD}');
      }
    }
  }

  lines.push(dash);

  // ── Customer Slip Note (Crust & Customer Note) ──
  const combinedInstructions = `${order?.special_instructions || ''} ${order?.notes || ''}`;
  let orderCrust = order?.crust || '';
  if (!orderCrust) {
    const crustMatch = combinedInstructions.match(/(?:\[Crust:\s*([^\]]+)\]|Crust:\s*([^|\[\n]+))/i);
    if (crustMatch) orderCrust = (crustMatch[1] || crustMatch[2] || '').trim();
  }

  let orderKitchenNote = order?.order_note || '';
  if (!orderKitchenNote) {
    const noteMatch = combinedInstructions.match(/(?:\[Note:\s*([^\]]+)\]|Note:\s*([^|\[\n]+))/i);
    if (noteMatch) orderKitchenNote = (noteMatch[1] || noteMatch[2] || '').trim();
  }

  if (orderKitchenNote || orderCrust) {
    const noteDisplayParts: string[] = [];
    if (orderKitchenNote) noteDisplayParts.push(orderKitchenNote);
    if (orderCrust) noteDisplayParts.push(`Crust: ${orderCrust}`);
    const noteLine = `Note: ${noteDisplayParts.join(' | ')}`;
    lines.push('{BOLD}' + truncate(noteLine, cols) + '{/BOLD}');
    lines.push(dash);
  }

  // Subtotal / Breakdown if discounts, delivery or taxes exist (order takes precedence over stale bill)
  const total = Number(order?.total !== undefined ? order.total : (bill?.total || 0));
  const subtotal = Number(order?.subtotal !== undefined ? order.subtotal : (bill?.subtotal || total));
  const discount = Number(order?.discount_amount !== undefined ? order.discount_amount : (bill?.discount_amount || 0));
  const delivery = Number(order?.delivery_charge !== undefined ? order.delivery_charge : (order?.delivery_fee !== undefined ? order.delivery_fee : (bill?.delivery_charge || 0)));
  const tax = Number(order?.tax_amount !== undefined ? order.tax_amount : (bill?.tax_amount || 0));

  if (discount > 0 || delivery > 0 || tax > 0) {
    lines.push('{BOLD}Subtotal' + rightAlign('Rs ' + formatPriceNumber(subtotal), cols - 8) + '{/BOLD}');
    if (discount > 0) {
      lines.push('{BOLD}Discount' + rightAlign('-Rs ' + formatPriceNumber(discount), cols - 8) + '{/BOLD}');
    }
    if (delivery > 0) {
      lines.push('{BOLD}Delivery' + rightAlign('Rs ' + formatPriceNumber(delivery), cols - 8) + '{/BOLD}');
    }
    if (tax > 0) {
      lines.push('{BOLD}Tax' + rightAlign('Rs ' + formatPriceNumber(tax), cols - 3) + '{/BOLD}');
    }
    lines.push(dash);
  }

  // 4. Prominent Centered Total
  lines.push('{CENTER}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}{BOLD}TOTAL: Rs ' + formatPriceNumber(total) + '{/BOLD}{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/CENTER}');
  lines.push(dash);

  // 4b. Clear Payment Method / Paid Status
  lines.push('{CENTER}{DOUBLE_HEIGHT}{BOLD}' + bannerText + '{/BOLD}{/DOUBLE_HEIGHT}{/CENTER}');
  lines.push(dash);

  // 5. Payment and Footer
  const epNumber = biz.easypaisa_number || biz.payment_phone || '';
  const epTitle = biz.easypaisa_title || biz.account_title || '';
  const compNumber = biz.complaint_number || biz.complaint_phone || biz.phone || '';

  if (epNumber) {
    lines.push('{BOLD}EasyPaisa: ' + epNumber + '{/BOLD}');
  }
  if (epTitle) {
    lines.push('{BOLD}' + epTitle + '{/BOLD}');
  }
  if (compNumber) {
    lines.push('{BOLD}Complaint: ' + compNumber + '{/BOLD}');
  }
  if (biz.footer_message) {
    lines.push('{BOLD}' + biz.footer_message + '{/BOLD}');
  }

  lines.push('');
  lines.push('{CENTER}{DOUBLE_HEIGHT}{BOLD}Thank You!{/BOLD}{/DOUBLE_HEIGHT}{/CENTER}');
  lines.push('{CUT}');

  return buildEscPos(lines);
}

function formatCompactReceipt(order: any, bill: any, biz: any, cols: number = 48): Buffer {
  return formatSingleReceiptCopy(order, bill, biz, cols, 'Customer Copy');
}

function formatClassicReceipt(order: any, bill: any, biz: any, cols: number = 48): Buffer {
  return formatSingleReceiptCopy(order, bill, biz, cols, 'Customer Copy');
}

function formatDetailedReceipt(order: any, bill: any, biz: any, cols: number = 48): Buffer {
  return formatSingleReceiptCopy(order, bill, biz, cols, 'Customer Copy');
}

function wrapText(text: string, maxWidth: number): string[] {
  if (!text) return [''];
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if ((current + ' ' + word).length <= maxWidth) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [text.substring(0, maxWidth)];
}

function formatPriceNumber(amount: number | string): string {
  const n = Number(amount) || 0;
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

function formatOrderType(type?: string): string {
  if (!type) return 'Takeaway';
  const clean = type.toLowerCase().replace(/[_\s-]+/g, '');
  if (clean.includes('take') || clean.includes('pickup') || clean.includes('togo')) {
    return 'Takeaway';
  }
  if (clean.includes('dine') || clean.includes('table')) {
    return 'Dine-in';
  }
  if (clean.includes('delivery')) {
    return 'Delivery';
  }
  if (clean.includes('online')) {
    return 'Online';
  }
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function parseAddons(addons: any): any[] {
  if (!addons) return [];
  if (typeof addons === 'string') {
    try {
      const parsed = JSON.parse(addons);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }
  return Array.isArray(addons) ? addons : [];
}

function formatCurrency(amount: number): string {
  return '₹' + (Number(amount) || 0).toFixed(2);
}

function rightAlign(text: string, width: number = 24): string {
  return ' '.repeat(Math.max(1, width - text.length)) + text;
}

function getTaxRate(item: any): number {
  if (item.tax_rate !== undefined && item.tax_rate !== null) return Number(item.tax_rate);
  if (item.tax_type && item.tax_type !== 'none') {
    const match = item.tax_type.match(/(\d+)/);
    if (match) return parseInt(match[1]);
  }
  if (item.unit_price && item.tax_amount) {
    const rate = (item.tax_amount / item.unit_price / item.quantity) * 100;
    return Math.round(rate);
  }
  return 0;
}

function truncate(text: string, length: number): string {
  return text.length > length ? text.substring(0, length - 2) + '..' : text;
}

export function cleanNotesText(notes: any): string {
  if (!notes) return '';
  let str = String(notes).trim();
  // Strip any variant=null or vraint=null anywhere in text
  str = str.replace(/(?:vraint|variant)\s*[:=]\s*null/gi, '');
  str = str.replace(/\bnull\b/gi, '');
  str = str.replace(/\|\s*\|/g, '|').replace(/^[\s|]+|[\s|]+$/g, '').trim();
  return str;
}

export function cleanVariant(v: any): string {
  if (!v) return '';
  if (typeof v === 'string') {
    let trimmed = v.trim();
    trimmed = trimmed.replace(/(?:vraint|variant)\s*[:=]\s*null/gi, '').trim();
    if (
      !trimmed ||
      trimmed.toLowerCase() === 'null' ||
      trimmed.toLowerCase() === 'undefined' ||
      trimmed === '{}' ||
      trimmed === '[]' ||
      /^(vraint|variant)\s*[:=]\s*null$/i.test(trimmed)
    ) {
      return '';
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || parsed === 'null' || parsed === 'undefined') return '';
      if (typeof parsed === 'string') return cleanVariant(parsed);
      if (typeof parsed === 'object') {
        if (parsed.name) return cleanVariant(String(parsed.name));
        if (parsed.title) return cleanVariant(String(parsed.title));
        const vals = Object.values(parsed)
          .map((x) => cleanVariant(x))
          .filter(Boolean);
        return vals.join(', ');
      }
    } catch {
      return trimmed;
    }
    return trimmed;
  }
  if (typeof v === 'object') {
    if (v.name) return cleanVariant(String(v.name));
    if (v.title) return cleanVariant(String(v.title));
    const vals = Object.values(v)
      .map((x) => cleanVariant(x))
      .filter(Boolean);
    return vals.join(', ');
  }
  return String(v);
}

/**
 * Extract deal/combo components included in a deal item.
 * Supports:
 * - Direct items_included or deal_items on order item
 * - SQLite deals table (by product_id or title)
 * - SQLite products table (items_included or description parsed for bullets/lines/plus/commas)
 */
export function extractDealItems(item: any, db?: any): string[] {
  if (!item) return [];

  const prodName = (item.product_name || item.name || item.title || '').trim();
  const prodNameLower = prodName.toLowerCase();
  const hasExplicitDealItems = (Array.isArray(item.deal_items) && item.deal_items.length > 0) ||
                               (Array.isArray(item.items_included) && item.items_included.length > 0) ||
                               (typeof item.items_included === 'string' && item.items_included.trim().length > 0);

  const isDeal =
    hasExplicitDealItems ||
    prodNameLower.includes('deal') ||
    prodNameLower.includes('bumper') ||
    prodNameLower.includes('combo') ||
    prodNameLower.includes('pack') ||
    prodNameLower.includes('super') ||
    prodNameLower.includes('platter') ||
    prodNameLower.startsWith('sd ') ||
    prodNameLower.startsWith('sd-') ||
    prodNameLower.startsWith('md ') ||
    prodNameLower.startsWith('md-');

  // Single food/drink items (pizzas, burgers, fries, wings) are NOT deals.
  // They must NEVER extract or print combo bullet items!
  if (!isDeal) {
    return [];
  }

  // 1. Direct items_included or deal_items on the item object
  if (Array.isArray(item.deal_items) && item.deal_items.length > 0) {
    return item.deal_items.map((s: any) => String(s).trim()).filter(Boolean);
  }
  if (Array.isArray(item.items_included) && item.items_included.length > 0) {
    return item.items_included.map((s: any) => String(s).trim()).filter(Boolean);
  }
  if (typeof item.items_included === 'string' && item.items_included.trim()) {
    try {
      const parsed = JSON.parse(item.items_included);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((s: any) => String(s).trim()).filter(Boolean);
      }
    } catch {
      const parts = item.items_included.split(',').map((s: string) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts;
    }
  }

  // 2. Lookup in SQLite database (deals & products)
  let description = item.description || '';
  let itemsIncluded = '';

  try {
    const activeDb = db || (typeof getDatabase === 'function' ? getDatabase() : null);
    if (activeDb) {
      const prodId = item.product_id || item.id;
      const itemPrice = Number(item.unit_price || item.price || 0);
      const prodIdStr = String(prodId || '');
      const isRealProdId = Boolean(prodIdStr && !prodIdStr.startsWith('item-') && !prodIdStr.startsWith('custom-'));

      // Check deals table first (SQLite column is deal_price, NOT price)
      try {
        const dealRow = activeDb.prepare(
          `SELECT items_included, description, deal_price as price FROM deals 
           WHERE (${isRealProdId ? 'product_id = ?' : '0=1'}) 
              OR title = ? 
              OR lower(title) = lower(?)
              OR lower(title) LIKE lower(?)
           ORDER BY 
              CASE WHEN (${isRealProdId ? 'product_id = ?' : '0=1'}) THEN 0 ELSE 1 END ASC,
              CASE WHEN lower(title) = lower(?) THEN 0 ELSE 1 END ASC,
              CASE WHEN ? > 0 THEN ABS(COALESCE(deal_price, 0) - ?) ELSE 0 END ASC,
              id ASC
           LIMIT 1`
        ).get(
          ...(isRealProdId ? [prodIdStr] : []),
          prodName,
          prodName,
          `%${prodName}%`,
          ...(isRealProdId ? [prodIdStr] : []),
          prodName,
          itemPrice,
          itemPrice
        ) as any;

        if (dealRow) {
          if (dealRow.items_included) itemsIncluded = dealRow.items_included;
          if (dealRow.description && !description) description = dealRow.description;
        }
      } catch {}

      // If not resolved from deals, check products table
      if (!itemsIncluded && !description) {
        try {
          const prodRow = activeDb.prepare(
            `SELECT description, items_included, price FROM products 
             WHERE (${isRealProdId ? 'id = ?' : '0=1'}) 
                OR name = ? 
                OR lower(name) = lower(?)
                OR lower(name) LIKE lower(?)
             ORDER BY 
                CASE WHEN (${isRealProdId ? 'id = ?' : '0=1'}) THEN 0 ELSE 1 END ASC,
                CASE WHEN lower(name) = lower(?) THEN 0 ELSE 1 END ASC,
                CASE WHEN ? > 0 THEN ABS(COALESCE(price, 0) - ?) ELSE 0 END ASC,
                id ASC
             LIMIT 1`
          ).get(
            ...(isRealProdId ? [prodIdStr] : []),
            prodName,
            prodName,
            `%${prodName}%`,
            ...(isRealProdId ? [prodIdStr] : []),
            prodName,
            itemPrice,
            itemPrice
          ) as any;

          if (prodRow) {
            if (prodRow.items_included) itemsIncluded = prodRow.items_included;
            if (prodRow.description) description = prodRow.description;
          }
        } catch {}
      }
    }
  } catch {}

  // Parse items_included if retrieved from DB
  if (itemsIncluded) {
    try {
      const parsed = JSON.parse(itemsIncluded);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((s: any) => String(s).trim()).filter(Boolean);
      }
    } catch {
      const parts = itemsIncluded.split(',').map((s: string) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts;
    }
  }


  // Parse from description
  if (description && typeof description === 'string') {
    const desc = description.trim();

    // Helper to clean bullets or list numbering while PRESERVING item quantities (e.g. "2 MEDIUM PIZZA", "1 CHICKEN BURGER")
    const cleanItemBullet = (s: string) =>
      s
        .replace(/^[•\-\*✓·]\s*/, '')
        .replace(/^\d+[\.\)]\s*/, '')
        .trim();

    // Bullet points "•" or "·"
    if (desc.includes('•') || desc.includes('·')) {
      const sep = desc.includes('•') ? '•' : '·';
      const parts = desc
        .split(sep)
        .map(cleanItemBullet)
        .filter(Boolean);
      if (parts.length > 0) return parts;
    }

    // Newlines "\n"
    if (desc.includes('\n')) {
      const lines = desc
        .split('\n')
        .map(cleanItemBullet)
        .filter(Boolean);
      if (lines.length > 1) return lines;
    }

    // Plus separated (e.g. "1 Regular Pizza + 1 Zinger Burger + 1 Drink")
    if (desc.includes('+')) {
      const parts = desc.split('+').map(cleanItemBullet).filter(Boolean);
      if (parts.length > 1) return parts;
    }

    // Comma separated if it's explicitly a deal
    if (isDeal && desc.includes(',')) {
      const parts = desc.split(',').map(cleanItemBullet).filter(Boolean);
      if (parts.length > 1) return parts;
    }

    if (isDeal && desc.length > 0) {
      return [cleanItemBullet(desc)];
    }
  }

  return [];
}

function formatKOT(
  order: any,
  items: any[],
  stationName: string,
  cols: number = 48,
  fontSize: KotFontSize = 'large'
): Buffer {
  const lines: string[] = [];
  const bar = '='.repeat(cols);
  const dash = '-'.repeat(cols);

  // Dynamic ESC/POS typography helpers controlled by kot_font_size setting
  const wrapStyle = (text: string, level: 'banner' | 'orderNum' | 'meta' | 'item' | 'detail', center = false) => {
    let open = '{BOLD}';
    let close = '{/BOLD}';
    if (fontSize === 'small') {
      if (level === 'banner') {
        open = '{DOUBLE_HEIGHT}{BOLD}';
        close = '{/BOLD}{/DOUBLE_HEIGHT}';
      } else {
        open = '{BOLD}';
        close = '{/BOLD}';
      }
    } else if (fontSize === 'medium') {
      if (level === 'banner' || level === 'orderNum' || level === 'item') {
        open = '{DOUBLE_HEIGHT}{BOLD}';
        close = '{/BOLD}{/DOUBLE_HEIGHT}';
      } else {
        open = '{BOLD}';
        close = '{/BOLD}';
      }
    } else if (fontSize === 'xlarge') {
      open = '{DOUBLE_HEIGHT}{DOUBLE_WIDTH}{BOLD}';
      close = '{/BOLD}{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}';
    } else {
      // 'large' (Default)
      if (level === 'banner' || level === 'orderNum' || level === 'item') {
        open = '{DOUBLE_HEIGHT}{DOUBLE_WIDTH}{BOLD}';
        close = '{/BOLD}{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}';
      } else {
        open = '{DOUBLE_HEIGHT}{BOLD}';
        close = '{/BOLD}{/DOUBLE_HEIGHT}';
      }
    }
    return center ? `{CENTER}${open}${text}${close}{/CENTER}` : `${open}${text}${close}`;
  };

  const itemWrapCols = fontSize === 'small' || fontSize === 'medium' ? cols : Math.floor(cols / 2);
  const detailWrapCols = fontSize === 'xlarge' ? Math.floor(cols / 2) : cols;

  const orderNum = order?.order_number || '1';
  const orderType = formatOrderType(order?.type || order?.order_type || order?.order_source);

  // Customer Name & Phone
  let customerName = order?.customer?.name || order?.customer_name || '';
  let customerPhone = order?.customer?.phone || order?.customer_phone || '';
  if (!customerName && order?.notes && order.notes.includes('Customer: ')) {
    customerName = order.notes.split('Customer: ')[1]?.split('|')[0]?.trim();
  }
  if (!customerName && order?.special_instructions && order.special_instructions.includes('Customer: ')) {
    customerName = order.special_instructions.split('Customer: ')[1]?.split('|')[0]?.trim();
  }
  if (!customerPhone && order?.notes && order.notes.includes('Phone: ')) {
    customerPhone = order.notes.split('Phone: ')[1]?.split('|')[0]?.trim();
  }
  if (!customerPhone && order?.special_instructions && order.special_instructions.includes('Phone: ')) {
    customerPhone = order.special_instructions.split('Phone: ')[1]?.split('|')[0]?.trim();
  }
  // Filter out any fake/dummy phone numbers (e.g. 03333333, repeating digits, or less than 7 chars)
  if (customerPhone && (/^03{4,}$/.test(customerPhone.replace(/\D/g, '')) || /^0+$/.test(customerPhone.replace(/\D/g, '')) || customerPhone.length < 7)) {
    customerPhone = '';
  }
  if (!customerName && order?.order_source === 'online') {
    customerName = 'Online Customer';
  }

  const dateObj = order?.created_at ? new Date(order.created_at) : new Date();
  const timeStr = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });

  lines.push('{INIT}');
  // 1. KOT Banner
  lines.push(wrapStyle('KITCHEN ORDER', 'banner', true));
  lines.push('{CENTER}{BOLD}STATION: ' + (stationName || 'Kitchen').toUpperCase() + '{/BOLD}{/CENTER}');
  lines.push(bar);

  // 2. Order # & Type
  for (const wl of wrapText('ORDER #: ' + orderNum, itemWrapCols)) {
    lines.push(wrapStyle(wl, 'orderNum'));
  }
  lines.push(wrapStyle('TYPE: ' + orderType.toUpperCase(), 'meta'));
  const kotRawMethod = (order?.payment_method || 'cash').toString().toLowerCase();
  let kotPayLabel = 'CASH';
  if (kotRawMethod.includes('already')) {
    kotPayLabel = 'ALREADY PAID';
  } else if (kotRawMethod.includes('unpaid') || kotRawMethod.includes('cod')) {
    kotPayLabel = 'PAY ON DELIVERY';
  } else if (kotRawMethod.includes('online') || kotRawMethod.includes('bank') || kotRawMethod.includes('card') || kotRawMethod.includes('upi')) {
    kotPayLabel = 'ONLINE';
  } else if (kotRawMethod === 'paid' || kotRawMethod.includes('paid')) {
    kotPayLabel = 'PAID';
  }
  lines.push(wrapStyle('PAYMENT: ' + kotPayLabel, 'meta'));

  if (order.table?.name || order.table) {
    const tName = typeof order.table === 'object' ? order.table.name : order.table;
    lines.push(wrapStyle('TABLE: ' + tName, 'meta'));
  }
  if (customerName) {
    lines.push('{BOLD}Customer: ' + customerName + '{/BOLD}');
  }
  if (customerPhone) {
    lines.push('{BOLD}Phone: ' + customerPhone + '{/BOLD}');
  }
  const deliveryAddr = order?.delivery_address || order?.address;
  if (deliveryAddr && String(deliveryAddr).trim().toLowerCase() !== 'null') {
    for (const wl of wrapText('Delivery: ' + String(deliveryAddr).trim(), detailWrapCols)) {
      lines.push(wrapStyle(wl, 'detail'));
    }
  }
  lines.push('{BOLD}Time: ' + timeStr + '{/BOLD}');
  lines.push(bar);

  // ── Crust & Kitchen Instructions Box (Solid 1px Border) ──
  const combinedInstructions = `${order?.special_instructions || ''} ${order?.notes || ''}`;
  let orderCrust = order?.crust || '';
  if (!orderCrust) {
    const crustMatch = combinedInstructions.match(/(?:\[Crust:\s*([^\]]+)\]|Crust:\s*([^|\[\n]+))/i);
    if (crustMatch) orderCrust = (crustMatch[1] || crustMatch[2] || '').trim();
  }

  let orderKitchenNote = order?.order_note || '';
  if (!orderKitchenNote) {
    const noteMatch = combinedInstructions.match(/(?:\[Note:\s*([^\]]+)\]|Note:\s*([^|\[\n]+))/i);
    if (noteMatch) orderKitchenNote = (noteMatch[1] || noteMatch[2] || '').trim();
  }

  if (orderCrust || orderKitchenNote) {
    const boxBorder = '+' + '-'.repeat(cols - 2) + '+';
    lines.push('{BOLD}' + boxBorder + '{/BOLD}');
    lines.push(wrapStyle('*** KITCHEN INSTRUCTIONS ***', 'meta', true));
    if (orderCrust) {
      for (const wl of wrapText(`CRUST: ${orderCrust.toUpperCase()}`, detailWrapCols)) {
        lines.push(wrapStyle(wl, 'detail'));
      }
    }
    if (orderKitchenNote) {
      for (const wl of wrapText(`NOTE: ${orderKitchenNote.toUpperCase()}`, detailWrapCols)) {
        lines.push(wrapStyle(wl, 'detail'));
      }
    }
    lines.push('{BOLD}' + boxBorder + '{/BOLD}');
    lines.push(dash);
  }

  lines.push('');

  // 3. Items (Scaled dynamically by kot_font_size: small / medium / large / xlarge)
  for (const item of (items || [])) {
    const qty = item.quantity || item.qty || 1;
    const name = item.product_name || item.name || 'Item';
    const itemTitle = `${qty}x  ${name}`;

    const wrapped = wrapText(itemTitle, itemWrapCols);
    for (const wl of wrapped) {
      lines.push(wrapStyle(wl, 'item'));
    }
    
    // Variant / Variation (strictly filtered to eliminate variant = null)
    const vText = cleanVariant(item.variant_selection || item.variant || item.selected_variation || item.selectedVariation);
    if (vText && vText.toLowerCase() !== 'null' && vText.toLowerCase() !== 'undefined' && !/^(vraint|variant)\s*[:=]\s*null$/i.test(vText)) {
      for (const wl of wrapText('  >> VARIANT: ' + vText.toUpperCase(), detailWrapCols)) {
        lines.push(wrapStyle(wl, 'detail'));
      }
    }

    // Deal items for Kitchen preparation
    const kotDealItems = extractDealItems(item);
    if (kotDealItems.length > 0) {
      lines.push(wrapStyle('  >> INCLUDES:', 'detail'));
      for (const dItem of kotDealItems) {
        for (const wl of wrapText('   * ' + dItem, detailWrapCols)) {
          lines.push(wrapStyle(wl, 'detail'));
        }
      }
    }

    // Addons
    const addons = parseAddons(item.addons);
    for (const addon of addons) {
      const addonQty = addon.quantity && addon.quantity > 1 ? ` x${addon.quantity}` : '';
      for (const wl of wrapText('  + ADDON: ' + addon.name.toUpperCase() + addonQty, detailWrapCols)) {
        lines.push(wrapStyle(wl, fontSize === 'xlarge' ? 'detail' : 'meta'));
      }
    }

    // Special instructions
    const cleanNotes = cleanNotesText(item.special_instructions);
    if (
      cleanNotes &&
      cleanNotes.toLowerCase() !== 'null' &&
      cleanNotes.toLowerCase() !== 'undefined' &&
      cleanNotes.toUpperCase() !== vText?.toUpperCase()
    ) {
      for (const wl of wrapText('  NOTE: ' + cleanNotes.toUpperCase(), detailWrapCols)) {
        lines.push(wrapStyle(wl, 'detail'));
      }
    }

    if (fontSize === 'xlarge') lines.push('');
    lines.push(dash);
  }

  lines.push('');
  lines.push(bar);
  lines.push('{CUT}');

  return buildEscPos(lines);
}

function formatDailyClosingSlip(report: any, business?: any, cols: number = 48): Buffer {
  const lines: string[] = [];
  const bar = '='.repeat(cols);
  const dash = '-'.repeat(cols);

  let shopName = (business?.name || report?.businessName || '').trim();
  if (!shopName) {
    try {
      const db = getDatabase();
      const row = db.prepare("SELECT value FROM settings WHERE key IN ('business_name', 'cloud_shop_name', 'shop_name') AND value != '' LIMIT 1").get() as any;
      if (row?.value) shopName = row.value.trim();
    } catch {}
  }
  shopName = (shopName || 'SOLE WHAT POS').toUpperCase();

  const isFinalClosing = Boolean(report?.isFinalClosing || report?.id);
  const title = isFinalClosing ? 'DAILY CLOSING REPORT' : 'LIVE SHIFT SUMMARY';
  const rowLine = (label: string, val: string) => {
    const gap = Math.max(1, cols - label.length - val.length);
    return '{BOLD}' + label + ' '.repeat(gap) + val + '{/BOLD}';
  };

  lines.push('{INIT}');
  lines.push('{CENTER}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}{BOLD}' + truncate(shopName, Math.floor(cols / 2)) + '{/BOLD}{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/CENTER}');
  lines.push('{CENTER}{DOUBLE_HEIGHT}{BOLD}' + title + '{/BOLD}{/DOUBLE_HEIGHT}{/CENTER}');
  lines.push(bar);

  lines.push('{BOLD}Date: ' + (report?.businessDate || new Date().toLocaleDateString()) + '{/BOLD}');
  if (report?.shiftStart) {
    lines.push('{BOLD}From: ' + new Date(report.shiftStart).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) + '{/BOLD}');
  }
  lines.push('{BOLD}Printed: ' + new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) + '{/BOLD}');
  if (report?.closedBy) {
    lines.push('{BOLD}Cashier: ' + report.closedBy + '{/BOLD}');
  }
  lines.push(bar);

  lines.push('{CENTER}{BOLD}PAYMENT BREAKDOWN{/BOLD}{/CENTER}');
  lines.push(dash);
  lines.push(rowLine(`CASH (${report?.cashOrders || 0} ord)`, `Rs ${formatPriceNumber(report?.cashTotal || 0)}`));
  if ((report?.codTotal || 0) > 0 || (report?.codOrders || 0) > 0) {
    lines.push(rowLine(`COD / UNPAID (${report?.codOrders || 0} ord)`, `Rs ${formatPriceNumber(report?.codTotal || 0)}`));
  }
  lines.push(rowLine(`ONLINE (${report?.onlineOrders || 0} ord)`, `Rs ${formatPriceNumber(report?.onlineTotal || 0)}`));
  if ((report?.alreadyPaidTotal || 0) > 0 || (report?.alreadyPaidOrders || 0) > 0) {
    lines.push(rowLine(`ALREADY PAID (${report?.alreadyPaidOrders || 0} ord)`, `Rs ${formatPriceNumber(report?.alreadyPaidTotal || 0)}`));
  }
  lines.push(dash);
  lines.push(rowLine('TOTAL CASH IN HAND', `Rs ${formatPriceNumber(report?.totalCashHand ?? ((report?.cashTotal || 0) + (report?.codTotal || 0)))}`));
  lines.push(rowLine('TOTAL ONLINE / DIGITAL', `Rs ${formatPriceNumber(report?.totalDigital ?? ((report?.onlineTotal || 0) + (report?.alreadyPaidTotal || 0)))}`));
  lines.push(bar);

  lines.push('{CENTER}{BOLD}ORDER TYPES{/BOLD}{/CENTER}');
  lines.push(dash);
  lines.push(rowLine(`Dine-In (${report?.dineInOrders || 0})`, `Rs ${formatPriceNumber(report?.dineInTotal || 0)}`));
  lines.push(rowLine(`Takeaway (${report?.takeawayOrders || 0})`, `Rs ${formatPriceNumber(report?.takeawayTotal || 0)}`));
  lines.push(rowLine(`Delivery (${report?.deliveryOrders || 0})`, `Rs ${formatPriceNumber(report?.deliveryTotal || 0)}`));
  if ((report?.deliveryFees || 0) > 0) {
    lines.push(rowLine('Delivery Fees Collected', `Rs ${formatPriceNumber(report.deliveryFees)}`));
  }
  lines.push(rowLine('Active Orders', String(report?.totalOrders || 0)));
  if ((report?.cancelledOrders || 0) > 0) {
    lines.push(rowLine(`Cancelled (${report.cancelledOrders})`, `Rs ${formatPriceNumber(report?.cancelledTotal || 0)}`));
  }
  lines.push(bar);

  lines.push('{CENTER}{DOUBLE_HEIGHT}{DOUBLE_WIDTH}{BOLD}TOTAL: Rs ' + formatPriceNumber(report?.netTotal || 0) + '{/BOLD}{/DOUBLE_WIDTH}{/DOUBLE_HEIGHT}{/CENTER}');
  lines.push(bar);

  if (report?.notes) {
    lines.push('{BOLD}Note: ' + truncate(String(report.notes), cols - 6) + '{/BOLD}');
    lines.push(dash);
  }

  lines.push('');
  lines.push('{CENTER}{BOLD}--- END OF CLOSING REPORT ---{/BOLD}{/CENTER}');
  lines.push('{CUT}');
  return buildEscPos(lines);
}

export function buildTestPage(paperWidth: string = '80mm', printerName?: string): Buffer {
  const width = paperWidth === '58mm' ? 32 : 48;
  const bar = '='.repeat(width);
  const lines = [
    '{INIT}',
    '{CENTER}{BOLD}FLO POS TEST PRINT{/BOLD}{/CENTER}',
    '{CENTER}--------------------------------{/CENTER}',
    '',
    `Printer: ${printerName || 'Thermal Printer'}`,
    `Paper Width: ${paperWidth}`,
    `Connection: Windows Spooler`,
    `Date: ${new Date().toLocaleDateString()}`,
    `Time: ${new Date().toLocaleTimeString()}`,
    '',
    bar,
    '{CENTER}{BOLD}PRINTER CONFIGURED OK!{/BOLD}{/CENTER}',
    '{CENTER}Flo POS Real Printing Ready{/CENTER}',
    bar,
    '',
    '',
    '{CUT}',
  ];
  return buildEscPos(lines);
}

function buildEscPos(lines: string[]): Buffer {
  const buf: number[] = [];

  const resetAllStyles = () => {
    buf.push(0x1B, 0x45, 0x00);
    buf.push(0x1B, 0x47, 0x00);
    buf.push(0x1B, 0x21, 0x00);
    buf.push(0x1B, 0x61, 0x00);
  };

  for (let line of lines) {
    if (line.includes('{INIT}')) {
      buf.push(0x1B, 0x40);
      resetAllStyles();
      continue;
    }

    if (line.includes('{FEED}')) {
      buf.push(0x1B, 0x64, 0x02);
      continue;
    }

    if (line.includes('{CUT}')) {
      buf.push(0x1B, 0x64, 0x04);
      buf.push(0x1D, 0x56, 0x00);
      continue;
    }

    let lineBold = line.includes('{BOLD}');
    let lineDH = line.includes('{DOUBLE_HEIGHT}');
    let lineDW = line.includes('{DOUBLE_WIDTH}');
    let center = line.startsWith('{CENTER}') && line.includes('{/CENTER}');

    line = line.replace(/\{CENTER\}/g, '').replace(/\{\/CENTER\}/g, '');
    line = line.replace(/\{BOLD\}/g, '').replace(/\{\/BOLD\}/g, '');
    line = line.replace(/\{DOUBLE_HEIGHT\}/g, '').replace(/\{\/DOUBLE_HEIGHT\}/g, '');
    line = line.replace(/\{DOUBLE_WIDTH\}/g, '').replace(/\{\/DOUBLE_WIDTH\}/g, '');

    buf.push(0x1B, 0x61, center ? 0x01 : 0x00);

    if (lineBold || lineDH || lineDW) {
      let mode = 0;
      if (lineDH) mode |= 0x10;
      if (lineDW) mode |= 0x20;
      if (lineBold) mode |= 0x08;
      buf.push(0x1B, 0x21, mode);
    } else {
      buf.push(0x1B, 0x21, 0x00);
    }

    if (lineBold) {
      buf.push(0x1B, 0x45, 0x01); // Emphasized mode ON
      buf.push(0x1B, 0x47, 0x01); // Double-strike mode ON (solid bold)
    } else {
      buf.push(0x1B, 0x45, 0x00);
      buf.push(0x1B, 0x47, 0x00);
    }

    buf.push(...Buffer.from(line, 'utf8'));
    buf.push(0x0A);
  }

  return Buffer.from(buf);
}

export async function printViaNetwork(ip: string, port: number, data: Buffer): Promise<boolean> {
  return new Promise((resolve) => {
    const client = new net.Socket();

    client.connect(port, ip, () => {
      client.write(data);
      client.end();
      resolve(true);
    });

    client.on('error', (err) => {
      console.error(`[Printer] Network error: ${err.message}`);
      resolve(false);
    });

    client.setTimeout(5000, () => {
      client.destroy();
      resolve(false);
    });
  });
}

export async function printViaUSB(data: Buffer, printerName?: string): Promise<boolean> {
  console.log('[Printer] printViaUSB called, platform:', process.platform, 'printer:', printerName);

  if (process.platform === 'darwin') {
    return await printViaUSBMacOS(data, printerName);
  }

  if (process.platform === 'win32') {
    return await printViaUSBWindows(data, printerName);
  }

  if (process.platform === 'linux') {
    return await printViaUSBLinux(data, printerName);
  }

  console.log('[Printer] Unsupported platform:', process.platform);
  return false;
}

async function printViaUSBMacOS(data: Buffer, printerName?: string): Promise<boolean> {
  const tmpFile = `/tmp/flo_print_${Date.now()}.bin`;

  try {
    fs.writeFileSync(tmpFile, data);
    console.log('[Printer] Data written to:', tmpFile, 'size:', data.length, 'bytes');
    console.log('[Printer] First 50 bytes:', Array.from(data.slice(0, 50)).map(b => b.toString(16)).join(' '));

    let cmd: string;
    if (printerName) {
      cmd = `lp -d "${printerName}" -o raw "${tmpFile}"`;
    } else {
      cmd = `lp -o raw "${tmpFile}"`;
    }

    console.log('[Printer] Executing:', cmd);
    const result = execSync(cmd, { encoding: 'utf8' });
    console.log('[Printer] Print sent successfully, result:', result);
    return true;
  } catch (err: any) {
    console.error('[Printer] macOS print error:', err.message);
    console.error('[Printer] Error details:', err);
    return false;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

export function ensureWindowsPrintScript(): string {
  const scriptPath = path.join(os.tmpdir(), 'flo-print-raw-windows.ps1');
  const ps1Script = `param(
    [string]$PrinterName = "RONGTA 58mm Series Printer",
    [string]$FilePath
)

$code = @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawPrinterHelper
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA
    {
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    public static bool SendFileToPrinter(string szPrinterName, string szFileName)
    {
        if (!File.Exists(szFileName)) return false;
        byte[] bytes = File.ReadAllBytes(szFileName);
        if (bytes.Length == 0) return true;

        IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
        Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);

        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA();
        di.pDocName = "Flo POS Document";
        di.pDataType = "RAW";

        bool success = false;
        if (OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero))
        {
            if (StartDocPrinter(hPrinter, 1, di))
            {
                int dwWritten = 0;
                success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out dwWritten);
                EndDocPrinter(hPrinter);
            }
            ClosePrinter(hPrinter);
        }
        Marshal.FreeCoTaskMem(pUnmanagedBytes);
        return success;
    }
}
"@

if (-not ([System.Management.Automation.PSTypeName]'RawPrinterHelper').Type) {
    Add-Type -TypeDefinition $code -Language CSharp
}
$res = [RawPrinterHelper]::SendFileToPrinter($PrinterName, $FilePath)
Write-Output $res
`;

  try {
    fs.writeFileSync(scriptPath, ps1Script, 'utf8');
  } catch (err) {
    console.error('[Printer] Could not write spooler script:', err);
  }
  return scriptPath;
}

async function printViaUSBWindows(data: Buffer, printerName?: string): Promise<boolean> {
  try {
    let targetPrinter = printerName?.trim();

    // If no printer name or generic placeholder name, look up default/connected thermal printer
    if (!targetPrinter || targetPrinter.toLowerCase() === 'thermal printer') {
      const dbPrinter = getPrinterConfig();
      if (dbPrinter && dbPrinter.name && dbPrinter.name.toLowerCase() !== 'thermal printer') {
        targetPrinter = dbPrinter.name.trim();
      } else {
        const detected = detectWindowsPrinters();
        // Exclude virtual/document printers (PDF, OneNote, XPS, Fax) so raw spooler never sends ESC/POS data to them
        const physicalPrinters = detected.filter(p => {
          const l = p.name.toLowerCase();
          return !l.includes('pdf') && !l.includes('onenote') && !l.includes('xps') && !l.includes('fax') && !l.includes('document writer') && !l.includes('root print queue');
        });
        const thermalP = physicalPrinters.find(p => p.make !== 'Unknown') ||
                         physicalPrinters.find(p => p.isDefault) ||
                         physicalPrinters[0] ||
                         detected.find(p => p.isDefault) ||
                         detected[0];
        if (thermalP) {
          targetPrinter = thermalP.name.trim();
        }
      }
    }

    if (!targetPrinter) {
      console.error('[Printer] No Windows printer specified or found');
      return false;
    }

    console.log(`[Printer] Printing via Windows raw spooler to: ${targetPrinter}`);
    return await printViaWindowsRawSpooler(data, targetPrinter);
  } catch (err: any) {
    console.error('[Printer] Windows print error:', err.message);
    return false;
  }
}

// ── Persistent Windows Raw Print Worker (~0.1s per slip vs ~2s cold PowerShell) ──
// Compiles RawPrinterHelper C# ONCE per POS session; automatically falls back to
// legacy single-shot spooler on any error or timeout so a slip is NEVER lost!
let persistentPrintProc: ChildProcessWithoutNullStreams | null = null;
let persistentPrintReady = false;
let persistentPrintQueue: Promise<any> = Promise.resolve();
let persistentLineBuf = '';
let activePrintResolver: ((line: string) => void) | null = null;

function ensureWindowsPersistentPrintScript(): string {
  const scriptPath = path.join(os.tmpdir(), 'flo-print-worker-windows.ps1');
  const ps1Script = `$code = @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawPrinterWorkerHelper
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA
    {
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    public static bool SendFileToPrinter(string szPrinterName, string szFileName)
    {
        if (!File.Exists(szFileName)) return false;
        byte[] bytes = File.ReadAllBytes(szFileName);
        if (bytes.Length == 0) return true;

        IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
        Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);

        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA();
        di.pDocName = "Flo POS Document";
        di.pDataType = "RAW";

        bool success = false;
        if (OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero))
        {
            if (StartDocPrinter(hPrinter, 1, di))
            {
                int dwWritten = 0;
                success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out dwWritten);
                EndDocPrinter(hPrinter);
            }
            ClosePrinter(hPrinter);
        }
        Marshal.FreeCoTaskMem(pUnmanagedBytes);
        return success;
    }
}
"@

if (-not ([System.Management.Automation.PSTypeName]'RawPrinterWorkerHelper').Type) {
    Add-Type -TypeDefinition $code -Language CSharp
}
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $parts = $line.Split([char]9, 2)
    if ($parts.Length -eq 2) {
        try {
            $ok = [RawPrinterWorkerHelper]::SendFileToPrinter($parts[0], $parts[1])
            if ($ok) { [Console]::Out.WriteLine("OK") } else { [Console]::Out.WriteLine("FAIL") }
        } catch {
            [Console]::Out.WriteLine("FAIL")
        }
    } else {
        [Console]::Out.WriteLine("FAIL")
    }
    [Console]::Out.Flush()
}
`;
  try {
    fs.writeFileSync(scriptPath, ps1Script, 'utf8');
  } catch (err) {
    console.error('[Printer] Could not write persistent worker script:', err);
  }
  return scriptPath;
}

function resetPersistentPrintWorker() {
  persistentPrintReady = false;
  if (persistentPrintProc) {
    try { persistentPrintProc.kill(); } catch {}
    persistentPrintProc = null;
  }
  if (activePrintResolver) {
    const r = activePrintResolver;
    activePrintResolver = null;
    r('FAIL');
  }
}

function startPersistentPrintWorker(): Promise<boolean> {
  if (persistentPrintProc && persistentPrintReady && !persistentPrintProc.killed) {
    return Promise.resolve(true);
  }
  resetPersistentPrintWorker();

  return new Promise<boolean>((resolve) => {
    try {
      const scriptPath = ensureWindowsPersistentPrintScript();
      const proc = spawn(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      persistentPrintProc = proc;
      persistentLineBuf = '';

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resetPersistentPrintWorker();
          resolve(false);
        }
      }, 6000);

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        persistentLineBuf += chunk;
        let idx: number;
        while ((idx = persistentLineBuf.indexOf('\n')) !== -1) {
          const line = persistentLineBuf.slice(0, idx).trim();
          persistentLineBuf = persistentLineBuf.slice(idx + 1);
          if (!line) continue;
          if (!persistentPrintReady && line === 'READY') {
            persistentPrintReady = true;
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(true);
            }
          } else if (activePrintResolver) {
            const r = activePrintResolver;
            activePrintResolver = null;
            r(line);
          }
        }
      });

      proc.on('exit', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
        resetPersistentPrintWorker();
      });

      proc.on('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
        resetPersistentPrintWorker();
      });
    } catch {
      resetPersistentPrintWorker();
      resolve(false);
    }
  });
}

if (process.platform === 'win32') {
  process.once('exit', () => resetPersistentPrintWorker());
}

async function printViaWindowsRawSpoolerLegacy(tmpFile: string, printerName: string): Promise<boolean> {
  try {
    const scriptPath = ensureWindowsPrintScript();
    const escapedPrinter = printerName.replace(/"/g, '`"');
    const cmd = `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}" -PrinterName "${escapedPrinter}" -FilePath "${tmpFile}"`;

    console.log(`[Printer] Legacy raw spooler to "${printerName}"`);
    const result = execSync(cmd, { encoding: 'utf8', timeout: 15000 }).trim();
    console.log('[Printer] Windows raw print result:', result);
    return result.toLowerCase().includes('true');
  } catch (err: any) {
    console.error('[Printer] Windows raw print error:', err.message);
    return false;
  }
}

async function printViaWindowsRawSpooler(data: Buffer, printerName: string): Promise<boolean> {
  const runJob = async (): Promise<boolean> => {
    const tmpFile = path.join(os.tmpdir(), `flo_print_${Date.now()}_${Math.random().toString(36).substring(7)}.bin`);
    try {
      fs.writeFileSync(tmpFile, data);
      const cleanPrinter = printerName.replace(/[\r\n\t]/g, ' ').trim();

      // Fast path: persistent PowerShell worker (~50-150ms per slip!)
      const workerReady = await startPersistentPrintWorker();
      if (workerReady && persistentPrintProc && persistentPrintProc.stdin.writable) {
        const fastOk = await new Promise<boolean>((resolve) => {
          const jobTimer = setTimeout(() => {
            resetPersistentPrintWorker();
            resolve(false);
          }, 4000);

          activePrintResolver = (line: string) => {
            clearTimeout(jobTimer);
            resolve(line === 'OK');
          };

          try {
            persistentPrintProc!.stdin.write(`${cleanPrinter}\t${tmpFile}\n`);
          } catch {
            clearTimeout(jobTimer);
            resetPersistentPrintWorker();
            resolve(false);
          }
        });

        if (fastOk) {
          console.log(`[Printer] Fast-spooled to "${cleanPrinter}" (${data.length} bytes)`);
          return true;
        }
        console.warn('[Printer] Fast worker returned fail/timeout — auto-falling back to legacy spooler');
      }

      // Guaranteed fallback: proven single-shot PowerShell raw spooler
      return await printViaWindowsRawSpoolerLegacy(tmpFile, cleanPrinter);
    } catch (err: any) {
      console.error('[Printer] Windows raw print error:', err.message);
      return false;
    } finally {
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  };

  // Serialize jobs cleanly so Customer Copy & KOT never collide
  const chained = persistentPrintQueue.then(runJob, runJob);
  persistentPrintQueue = chained.catch(() => {});
  return chained;
}

async function printViaUSBLinux(data: Buffer, printerName?: string): Promise<boolean> {
  const tmpFile = `/tmp/flo_print_${Date.now()}.bin`;

  try {
    fs.writeFileSync(tmpFile, data);

    if (printerName) {
      const cmd = `lp -d "${printerName}" -o raw "${tmpFile}"`;
      execSync(cmd, { encoding: 'utf8' });
    } else {
      const cmd = `lp -o raw "${tmpFile}"`;
      execSync(cmd, { encoding: 'utf8' });
    }

    return true;
  } catch (err: any) {
    console.error('[Printer] Linux print error:', err.message);
    return false;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

export function getPrinterStatus(): { connected: boolean; printer: any } {
  const printer = getPrinterConfig();
  return { connected: !!printer, printer };
}
