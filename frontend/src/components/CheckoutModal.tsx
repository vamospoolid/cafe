import React, { useState, useContext, useEffect } from 'react';
import {
  X, Wallet, QrCode, CreditCard, CheckCircle, Scissors, Tag, User, UserPlus, Check,
  Printer, Utensils, Coffee, Layers, Sparkles, ArrowRight, Banknote, Calendar,
  FileText, ChevronDown, ChevronUp, AlertCircle, ShoppingBag, ShieldCheck,
  MessageCircle, Send, Ticket, ChevronRight, Search, ExternalLink, Truck, Download, MapPin, Clock
} from 'lucide-react';
import { POSContext } from '../context/POSContext';
import { toast } from '../utils/alert';
import { safeOpenExternalUrl } from '../utils/htmlSanitizer';
import { offlineDb } from '../db/offlineDb';
import CustomerModal from './CustomerModal';
import ReceiptPrinter from './ReceiptPrinter';
import SplitPrintModal from './SplitPrintModal';
import LocalQRCode, { downloadLocalQrPng } from './LocalQRCode';
import {
  getSavedBluetoothPrinter,
  printBluetoothReceipt,
  printBluetoothKitchenTicket,
  isKitchenItem,
  isBarItem,
  getActiveOrSavedDevice,
  getActiveWebBluetoothDevice,
  pairWebBluetoothPrinter,
  isWebBluetoothSupported
} from '../utils/printerBluetooth';
import { generateWhatsAppReceiptUrl } from '../utils/receiptFormatter';

interface CheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  total: number;
  subtotal: number;
  tax: number;
  serviceCharge: number;
  cart: any[];
  customer: any;
  orderId?: number | string;
}

const CheckoutModal: React.FC<CheckoutModalProps> = ({
  isOpen, onClose, onSuccess, total, subtotal, tax, serviceCharge, cart, customer, orderId
}) => {
  const [paymentMethod, setPaymentMethod] = useState<'tunai' | 'qris' | 'cod' | 'kartu' | 'split' | 'piutang'>('tunai');
  const [cashGiven, setCashGiven] = useState<number>(0);
  const [manualDiscount, setManualDiscount] = useState<number>(0);
  const [splitCash, setSplitCash]         = useState<number>(0);
  const [qrisPayMode, setQrisPayMode]     = useState<'NOW' | 'SEND_LINK'>('NOW');
  const [editableDeliveryFee, setEditableDeliveryFee] = useState<number>(Number(customer?.deliveryFee) || 0);
  const [editableCourierType, setEditableCourierType] = useState<'INTERNAL' | 'EXTERNAL'>(
    customer?.courierType === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL'
  );
  const [posQrisData, setPosQrisData]     = useState<any | null>(null);
  const [posQrisLoading, setPosQrisLoading] = useState<boolean>(false);
  const [midtransLoading, setMidtransLoading] = useState<boolean>(false);
  const [dueDate, setDueDate]             = useState<string>(() => {
    const date = new Date();
    date.setDate(date.getDate() + 14); // default 14 hari
    return date.toISOString().slice(0, 10);
  });
  const [debtNotes, setDebtNotes] = useState<string>('');
  const [isSuccess, setIsSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showItemsList, setShowItemsList] = useState(false);
  const [showNumpad, setShowNumpad] = useState(false);

  // Voucher Promo State
  const [voucherCode, setVoucherCode] = useState<string>('');
  const [appliedVoucher, setAppliedVoucher] = useState<any | null>(null);
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [isVoucherPickerOpen, setIsVoucherPickerOpen] = useState(false);
  const [availableVouchers, setAvailableVouchers] = useState<any[]>([]);
  const [fetchingVouchers, setFetchingVouchers] = useState(false);
  const [voucherSearchQuery, setVoucherSearchQuery] = useState('');

  // Points Redemption State
  const [redeemPoints, setRedeemPoints] = useState<boolean>(false);

  const posContext = useContext(POSContext);
  const [createdOrderId, setCreatedOrderId] = useState<number | null>(null);
  const [printLoading, setPrintLoading] = useState(false);
  const [printOrderData, setPrintOrderData] = useState<any | null>(null);
  const [forceBrowserPrint, setForceBrowserPrint] = useState(false);

  const [currentCustomer, setCurrentCustomer] = useState<any>(customer || null);
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [showSplitPrintModal, setShowSplitPrintModal] = useState(false);
  const [fetchedFullOrder, setFetchedFullOrder] = useState<any | null>(null);
  const [offlineOrderSnapshot, setOfflineOrderSnapshot] = useState<any | null>(null);
  const [createdOrderObj, setCreatedOrderObj] = useState<any | null>(null);
  const [waPhone, setWaPhone] = useState<string>(customer?.phone || '');

  const fmt = (val: number) => `Rp ${Math.round(val || 0).toLocaleString('id-ID')}`;

  const loyaltyPointValue = posContext?.settings?.loyaltyPointValue || 100;
  const customerPoints = currentCustomer?.points || 0;
  const maxPointDiscount = customerPoints * loyaltyPointValue;

  const voucherDiscount = appliedVoucher ? (appliedVoucher.discountAmount || 0) : 0;
  const pointsDiscount = redeemPoints
    ? Math.min(maxPointDiscount, Math.max(0, subtotal - voucherDiscount - manualDiscount))
    : (currentCustomer?.discountAmount || 0);

  const isDelivery = customer?.orderType === 'Delivery';
  const totalDiscount = manualDiscount + voucherDiscount + pointsDiscount;
  const deliveryFee = isDelivery ? Math.max(0, Number(editableDeliveryFee) || 0) : 0;
  const finalTotal = Math.max(0, subtotal - totalDiscount + tax + serviceCharge + deliveryFee);

  // Sinkronisasi deliveryFee & courierType setiap kali modal dibuka
  useEffect(() => {
    if (isOpen) {
      setEditableDeliveryFee(Number(customer?.deliveryFee) || 0);
      setEditableCourierType(customer?.courierType === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL');
      setQrisPayMode('NOW');
      if (customer?.orderType !== 'Delivery' && paymentMethod === 'cod') {
        setPaymentMethod('tunai');
      }
    }
  }, [isOpen, customer?.deliveryFee, customer?.courierType, customer?.orderType]);

  // Generate Dual QRIS (EMVCo Dinamis + status Midtrans) otomatis saat tab QRIS dibuka atau nominal berubah
  useEffect(() => {
    if (!isOpen || paymentMethod !== 'qris' || finalTotal <= 0 || !posContext?.token) return;
    let active = true;
    const timer = setTimeout(async () => {
      setPosQrisLoading(true);
      try {
        const res = await fetch('/api/payments/pos/generate-qris', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${posContext.token}`
          },
          body: JSON.stringify(orderId ? { orderId } : { amount: finalTotal })
        });
        const json = await res.json();
        if (active && res.ok && json.qrisDynamicString) {
          setPosQrisData(json);
        }
      } catch (err) {
        console.warn('[POS Dynamic QRIS warning]:', err);
      } finally {
        if (active) setPosQrisLoading(false);
      }
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isOpen, paymentMethod, finalTotal, orderId, posContext?.token]);

  const handleOpenMidtransSnap = async (targetOrderId: number) => {
    if (!posContext?.token || midtransLoading) return;
    setMidtransLoading(true);
    try {
      const res = await fetch('/api/payments/pos/charge-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify({ orderId: targetOrderId })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat link Midtrans QRIS');
      if (json.snapRedirectUrl) {
        safeOpenExternalUrl(json.snapRedirectUrl);
        toast('Halaman pembayaran Midtrans dibuka!', 'success');
      } else {
        toast('Transaksi Midtrans dibuat.', 'info');
      }
    } catch (err: any) {
      toast(err.message || 'Gagal membuka Midtrans Snap', 'error');
    } finally {
      setMidtransLoading(false);
    }
  };

  const handleSendWhatsAppReceipt = () => {
    if (!waPhone.trim()) {
      toast('Masukkan nomor WhatsApp terlebih dahulu', 'warning');
      return;
    }

    const isUnpaidOrder = createdOrderObj
      ? createdOrderObj.status !== 'Paid'
      : (paymentMethod === 'cod' || (paymentMethod === 'qris' && isDelivery && qrisPayMode === 'SEND_LINK'));

    const orderData = {
      ...(createdOrderObj || offlineOrderSnapshot || {}),
      orderNumber: createdOrderObj?.orderNumber || offlineOrderSnapshot?.orderNumber || (createdOrderId ? `ORD-${createdOrderId}` : 'ORD-LOKAL'),
      customerName: createdOrderObj?.customerName || currentCustomer?.name || 'Pelanggan Umum',
      customerPhone: waPhone,
      orderType: createdOrderObj?.orderType || customer?.orderType || (customer?.tableId ? 'Dine In' : 'Take Away'),
      deliveryAddress: createdOrderObj?.deliveryAddress || customer?.deliveryAddress,
      deliveryNotes: createdOrderObj?.deliveryNotes || customer?.deliveryNotes,
      deliveryFee: createdOrderObj?.deliveryFee ?? deliveryFee,
      courierType: createdOrderObj?.courierType || editableCourierType,
      courierName: createdOrderObj?.courierName || customer?.courierName,
      trackingCode: createdOrderObj?.trackingCode,
      items: (createdOrderObj?.items || cart).map((i: any) => ({
        name: i.product?.name || i.name,
        qty: i.qty,
        price: Number(i.price ?? i.product?.sellPrice ?? i.product?.price ?? 0),
        notes: i.notes
      })),
      subtotal: createdOrderObj?.subtotal ?? subtotal,
      discount: createdOrderObj?.discount ?? totalDiscount,
      voucherCode: appliedVoucher ? appliedVoucher.voucher?.code : undefined,
      voucherDiscount: voucherDiscount > 0 ? voucherDiscount : undefined,
      tax: createdOrderObj?.tax ?? tax,
      serviceCharge: createdOrderObj?.serviceCharge ?? serviceCharge,
      total: createdOrderObj?.total ?? finalTotal,
      paymentMethod: createdOrderObj?.paymentMethod || (paymentMethod === 'cod' ? 'COD (Bayar di Tempat)' : paymentMethod === 'qris' && isUnpaidOrder ? 'QRIS (Menunggu Pembayaran)' : paymentMethod),
      isPaid: !isUnpaidOrder
    };

    const url = generateWhatsAppReceiptUrl(waPhone, orderData, posContext?.settings);
    safeOpenExternalUrl(url);
    toast('Tautan nota WhatsApp dibuka!', 'success');
  };

  const fetchAvailableVouchers = async () => {
    if (!posContext?.token) return;
    setFetchingVouchers(true);
    try {
      const res = await fetch('/api/vouchers?status=Aktif', {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setAvailableVouchers(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error('Failed to fetch available vouchers:', err);
    } finally {
      setFetchingVouchers(false);
    }
  };

  useEffect(() => {
    if (isOpen && posContext?.token) {
      fetchAvailableVouchers();
    }
  }, [isOpen, posContext?.token]);

  useEffect(() => {
    setCurrentCustomer(customer || null);
    if (customer?.phone) {
      setWaPhone(customer.phone);
    }
    if (customer?.pointsUsed && customer.pointsUsed > 0) {
      setRedeemPoints(true);
    }
    if (customer?.voucher && !appliedVoucher) {
      const v = customer.voucher;
      let calculatedDiscount = 0;
      if (v.type === 'PERCENT') {
        calculatedDiscount = (subtotal * v.amount) / 100;
        if (v.maxDiscount) calculatedDiscount = Math.min(calculatedDiscount, v.maxDiscount);
      } else {
        calculatedDiscount = Math.min(v.amount, subtotal);
      }
      setAppliedVoucher({
        valid: true,
        voucher: v,
        discountAmount: customer.discount || calculatedDiscount
      });
      setVoucherCode(v.code);
    }
  }, [customer]);

  const parentDiscount = customer?.discountAmount || 0;
  const currentDiscount = currentCustomer?.discountAmount || 0;

  const handleApplyVoucher = async (overrideCode?: string) => {
    const codeToValidate = (overrideCode || voucherCode).trim().toUpperCase();
    if (!codeToValidate) {
      toast('Masukkan kode voucher terlebih dahulu', 'warning');
      return;
    }
    setVoucherLoading(true);
    try {
      const res = await fetch('/api/vouchers/validate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({
          code: codeToValidate,
          subtotal
        })
      });
      const data = await res.json();
      if (!res.ok || !data.valid) {
        throw new Error(data.message || 'Kode voucher tidak valid');
      }
      setAppliedVoucher(data);
      setVoucherCode(data.voucher.code);
      setIsVoucherPickerOpen(false);
      toast(`✅ Voucher "${data.voucher.code}" berhasil diterapkan! Hemat ${fmt(data.discountAmount)}`, 'success');
    } catch (err: any) {
      toast(err.message || 'Gagal menerapkan voucher', 'error');
    } finally {
      setVoucherLoading(false);
    }
  };

  const handleRemoveVoucher = () => {
    setAppliedVoucher(null);
    setVoucherCode('');
    toast('Voucher dibatalkan', 'info');
  };

  // Initialize cashGiven with exact total when opening or changing method
  useEffect(() => {
    if (isOpen && paymentMethod === 'tunai' && cashGiven === 0) {
      setCashGiven(finalTotal);
    }
  }, [isOpen, finalTotal, paymentMethod]);

  if (!isOpen) return null;

  const change = cashGiven - finalTotal;
  const nonCash = Math.max(0, finalTotal - splitCash);
  const isPayable =
    paymentMethod === 'tunai' ? cashGiven >= finalTotal
      : paymentMethod === 'split' ? splitCash > 0 && splitCash < finalTotal
        : paymentMethod === 'piutang' ? !!currentCustomer?.id
          : true;

  // Smart quick preset amounts calculation
  const getSmartPresets = (target: number) => {
    if (target <= 0) return [0];
    const list: number[] = [target];
    if (target % 10000 !== 0) list.push(Math.ceil(target / 10000) * 10000);
    if (target % 50000 !== 0) list.push(Math.ceil(target / 50000) * 50000);
    if (target % 100000 !== 0) list.push(Math.ceil(target / 100000) * 100000);
    [50000, 100000, 150000, 200000, 500000].forEach(v => {
      if (v > target) list.push(v);
    });
    return Array.from(new Set(list)).sort((a, b) => a - b).slice(0, 4);
  };

  const quickAmounts = getSmartPresets(finalTotal);

  const handleBrowserPrint = async (id: number) => {
    setPrintLoading(true);
    try {
      const orderRes = await fetch(`/api/orders/${id}`, {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (!orderRes.ok) throw new Error('Gagal mengambil detail order untuk cetak browser');
      const orderData = await orderRes.json();

      if (!orderData.table && customer) {
        orderData.tableName = customer.tableName || orderData.tableName;
        orderData.tableId = customer.tableId || orderData.tableId;
        orderData.orderType = customer.orderType || orderData.orderType;
      }

      setForceBrowserPrint(true);
      setPrintOrderData(orderData);
    } catch (err: any) {
      toast(err.message || 'Gagal menyiapkan cetak browser', 'error');
    } finally {
      setPrintLoading(false);
    }
  };

  const handleDirectPrint = async (id: number) => {
    const savedBt = getSavedBluetoothPrinter('cashier');
    if (savedBt) {
      setPrintLoading(true);
      try {
        // Cek koneksi Web Bluetooth sebelum fetch selagi user gesture aktif
        if (isWebBluetoothSupported() && (localStorage.getItem('bluetooth_cashier_printer_type') === 'WEB_BLUETOOTH' || savedBt.type === 'WEB_BLUETOOTH')) {
          let dev = await getActiveOrSavedDevice('cashier');
          if (!dev) {
            try {
              toast('Menyambungkan printer Bluetooth Kasir...', 'info');
              await pairWebBluetoothPrinter('cashier');
            } catch (pairErr: any) {
              console.warn('[Printer] Auto-reconnect Web Bluetooth Kasir memerlukan interaksi pengguna:', pairErr.message);
              toast('Silakan klik tombol "Cetak Struk Kasir" untuk menyambungkan printer', 'info');
              return;
            }
          }
        }

        const orderRes = await fetch(`/api/orders/${id}`, {
          headers: { Authorization: `Bearer ${posContext?.token}` }
        });
        if (!orderRes.ok) throw new Error('Gagal mengambil detail order untuk cetak Bluetooth');
        const orderData = await orderRes.json();

        if (!orderData.table && customer) {
          orderData.tableName = customer.tableName || orderData.tableName;
          orderData.tableId = customer.tableId || orderData.tableId;
          orderData.orderType = customer.orderType || orderData.orderType;
        }

        await printBluetoothReceipt(orderData, {
          name: posContext?.settings?.storeName || 'KAFE & RESTORAN',
          address: posContext?.settings?.address || '',
          phone: posContext?.settings?.phone || '',
          footer: posContext?.settings?.receiptFooter || 'Terima kasih atas kunjungan Anda!'
        });
        toast('Struk berhasil dicetak via Bluetooth!', 'success');
      } catch (err: any) {
        console.warn('[CheckoutModal] Bluetooth print error:', err);
        toast(`⚠️ ${err.message || 'Gagal cetak via Bluetooth'}. Menyiapkan dialog cetak Windows / PDF...`, 'warning');
        // Auto-fallback langsung ke cetak dialog browser Windows agar kasir tidak terhenti!
        await handleBrowserPrint(id);
      } finally {
        setPrintLoading(false);
      }
      return;
    }

    // ELECTRON RAW PRINT
    if ((window as any).electronPOS?.isElectron) {
      setPrintLoading(true);
      try {
        const orderRes = await fetch(`/api/orders/${id}`, {
          headers: { Authorization: `Bearer ${posContext?.token}` }
        });
        if (!orderRes.ok) throw new Error('Gagal mengambil detail order');
        const orderData = await orderRes.json();

        const result = await (window as any).electronPOS.printer.printReceipt(
          orderData,
          posContext?.settings
        );

        if (result.success) {
          toast('Struk berhasil dicetak!', 'success');
        } else {
          toast(`Gagal cetak: ${result.message}`, 'error');
        }
      } catch (err: any) {
        toast(err.message || 'Gagal cetak via Electron', 'error');
      } finally {
        setPrintLoading(false);
      }
      return;
    }

    if (!posContext?.settings?.printerIp) {
      setPrintLoading(true);
      try {
        const orderRes = await fetch(`/api/orders/${id}`, {
          headers: { Authorization: `Bearer ${posContext?.token}` }
        });
        if (!orderRes.ok) throw new Error('Gagal mengambil detail order');
        const orderData = await orderRes.json();
        setPrintOrderData(orderData);
      } catch (err: any) {
        toast(err.message || 'Gagal menyiapkan cetak browser', 'error');
      } finally {
        setPrintLoading(false);
      }
      return;
    }

    setPrintLoading(true);
    try {
      const res = await fetch('/api/printer/receipt', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({ orderId: id })
      });
      const data = await res.json();
      if (res.ok) {
        toast('Struk berhasil dicetak langsung ke printer!', 'success');
      } else {
        toast(data.error || 'Gagal mencetak struk', 'error');
      }
    } catch (err: any) {
      toast(err.message || 'Terjadi kesalahan jaringan ke printer', 'error');
    } finally {
      setPrintLoading(false);
    }
  };

  const handleOpenSplitPrint = async (id: number) => {
    try {
      const res = await fetch(`/api/orders/${id}`, {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setFetchedFullOrder(data);
        setShowSplitPrintModal(true);
      }
    } catch (e) {
      toast('Gagal mengambil rincian pesanan untuk cetak', 'error');
    }
  };

  const handlePrintSpecificTarget = async (id: number, target: 'kitchen' | 'bar') => {
    const isKitchen = target === 'kitchen';
    const role: 'kitchen' | 'cashier' = isKitchen ? 'kitchen' : 'cashier';
    const savedKitchen = getSavedBluetoothPrinter('kitchen');
    const savedCashier = getSavedBluetoothPrinter('cashier');
    const savedBt = (isKitchen && savedKitchen) ? savedKitchen : savedCashier;
    const effectiveRole: 'kitchen' | 'cashier' = (isKitchen && savedKitchen) ? 'kitchen' : 'cashier';
    try {
      setPrintLoading(true);
      // 1. Ambil detail pesanan
      const orderRes = await fetch(`/api/orders/${id}`, {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (!orderRes.ok) throw new Error('Gagal mengambil rincian pesanan untuk cetak tiket');
      const orderData = await orderRes.json();

      if (!orderData.table && customer) {
        orderData.tableName = customer.tableName || orderData.tableName;
        orderData.tableId = customer.tableId || orderData.tableId;
        orderData.orderType = customer.orderType || orderData.orderType;
      }

      // 2. Validasi apakah order memiliki menu untuk stasiun ini (Dapur/Bar)
      const allItems = orderData.items || [];
      const filterFn = target === 'kitchen' ? isKitchenItem : isBarItem;
      const matchingItems = allItems.filter(filterFn);

      if (matchingItems.length === 0) {
        toast(`Pesanan ini tidak memiliki menu ${target === 'kitchen' ? 'makanan untuk Tiket Dapur' : 'minuman untuk Tiket Bar'}.`, 'warning');
        return;
      }

      // 3. Prioritaskan cetak langsung via Bluetooth Thermal jika terhubung
      if (savedBt) {
        if (isWebBluetoothSupported() && (savedBt.type === 'WEB_BLUETOOTH' || localStorage.getItem(`bluetooth_${effectiveRole}_printer_type`) === 'WEB_BLUETOOTH')) {
          let dev = await getActiveOrSavedDevice(effectiveRole);
          if (!dev) {
            try {
              toast(`Menyambungkan printer Bluetooth ${effectiveRole === 'kitchen' ? 'Dapur' : 'Kasir'}...`, 'info');
              await pairWebBluetoothPrinter(effectiveRole);
            } catch (pairErr: any) {
              console.warn('[Printer] Auto-reconnect Web Bluetooth tiket memerlukan interaksi pengguna:', pairErr.message);
              toast('Silakan sambungkan printer Bluetooth terlebih dahulu', 'info');
              return;
            }
          }
        }

        await printBluetoothKitchenTicket(orderData, target, {
          storeName: posContext?.settings?.storeName,
          paperWidth: (localStorage.getItem('printer_paper_width') as any) || '58mm'
        });

        toast(`Tiket ${target === 'kitchen' ? 'Dapur (Makanan)' : 'Bar (Minuman)'} berhasil dicetak via Bluetooth!`, 'success');
        return;
      }

      // 4. Kirim ke backend network printer jika tidak menggunakan Bluetooth
      const res = await fetch(`/api/printer/${target}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({ orderId: id })
      });
      if (res.ok) {
        toast(`Tiket pesanan ${target === 'kitchen' ? 'Dapur (Makanan)' : 'Bar (Minuman)'} berhasil dicetak!`, 'success');
      } else {
        await handleOpenSplitPrint(id);
      }
    } catch (e: any) {
      console.warn('Gagal cetak tiket:', e.message);
      if (savedBt) {
        toast(e.message || 'Gagal mencetak tiket via Bluetooth', 'warning');
      } else {
        await handleOpenSplitPrint(id);
      }
    } finally {
      setPrintLoading(false);
    }
  };

  const handleCheckout = async () => {
    setLoading(true);
    const isDeferredDeliveryPay = !orderId && (
      paymentMethod === 'cod' ||
      (paymentMethod === 'qris' && isDelivery && qrisPayMode === 'SEND_LINK')
    );
    const pmString =
      paymentMethod === 'tunai'  ? 'Cash'
      : paymentMethod === 'cod'  ? 'COD'
      : paymentMethod === 'qris' ? (isDeferredDeliveryPay ? 'QRIS_PENDING' : 'QRIS')
      : paymentMethod === 'split' ? `Split (Tunai ${fmt(splitCash)} + Non-Tunai ${fmt(nonCash)})`
      : paymentMethod === 'piutang' ? 'Piutang'
      : 'Card';

    const pointsToRedeem = redeemPoints
      ? Math.ceil(pointsDiscount / loyaltyPointValue)
      : (currentCustomer?.pointsUsed || 0);

    // Handler Mode Offline
    if (!navigator.onLine || !posContext?.isOnline) {
      try {
        const offlineId = 'off-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);

        // Simpan transaksi offline terisolasi tenantId + cashierId di Dexie offlineDb
        await offlineDb.queueOfflineOrder({
          offlineId,
          orderNumber: offlineId.toUpperCase(),
          tableId: customer?.tableId || undefined,
          tableName: customer?.tableName || undefined,
          customerName: currentCustomer?.name || 'Pelanggan Umum',
          customerPhone: currentCustomer?.phone || undefined,
          items: cart.map((item: any) => ({
            productId: item.product.id,
            productName: item.product.name,
            quantity: item.qty,
            price: item.price ?? item.product.sellPrice ?? item.product.price ?? 0,
            cost: item.product.cost ?? item.product.buyPrice ?? 0,
            notes: item.notes || '',
            selectedVariants: item.selectedAddons || []
          })),
          subtotal,
          discount: totalDiscount,
          tax,
          service: serviceCharge,
          total: finalTotal,
          paymentMethod: paymentMethod === 'tunai' ? 'CASH' : paymentMethod === 'qris' ? 'QRIS_MANUAL' : 'DEBIT',
          cashAmountPaid: paymentMethod === 'tunai' ? (cashGiven || finalTotal) : undefined,
          cashChange: paymentMethod === 'tunai' ? Math.max(0, (cashGiven || finalTotal) - finalTotal) : undefined,
          clientTimestamp: new Date().toISOString(),
          tenantId: posContext?.user?.tenantId,
          cashierId: posContext?.user?.id ? String(posContext.user.id) : undefined,
          cashierName: posContext?.user?.name || posContext?.user?.username
        });

        // Potong stok lokal secara optimistik di Dexie IndexedDB
        await offlineDb.deductLocalCachedStock(cart.map((item: any) => ({
          productId: item.product.id,
          quantity: item.qty
        })), posContext?.user?.tenantId);

        if (posContext?.refreshOfflineQueueCount) {
          await posContext.refreshOfflineQueueCount();
        }

        setCreatedOrderId(null);
        setIsSuccess(true);
        toast('Transaksi berhasil disimpan secara offline di memori tablet!', 'warning');
      } catch (err: any) {
        toast(err.message || 'Gagal menyimpan transaksi offline', 'error');
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      let res: Response;
      if (orderId) {
        res = await fetch(`/api/orders/${orderId}/payment`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${posContext?.token}` },
          body: JSON.stringify({
            paymentMethod: pmString,
            discount: totalDiscount,
            total: finalTotal,
            customerId: currentCustomer?.id || null,
            customerName: currentCustomer?.name,
            customerPhone: currentCustomer?.phone,
            voucherId: appliedVoucher?.voucher?.id || null,
            pointsUsed: pointsToRedeem,
            dueDate: paymentMethod === 'piutang' ? dueDate : undefined,
            debtNotes: paymentMethod === 'piutang' ? debtNotes : undefined
          }),
        });
      } else {
        res = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${posContext?.token}` },
          body: JSON.stringify({
            customerName: currentCustomer?.name || 'Pelanggan Umum',
            customerPhone: currentCustomer?.phone || '',
            customerId: currentCustomer?.id || null,
            orderType: customer?.orderType || (customer?.tableId ? 'Dine In' : 'Take Away'),
            deliveryAddress: customer?.deliveryAddress || undefined,
            deliveryNotes: customer?.deliveryNotes || undefined,
            deliveryFee: isDelivery ? deliveryFee : 0,
            courierType: isDelivery ? editableCourierType : undefined,
            courierName: customer?.courierName || undefined,
            courierPhone: customer?.courierPhone || undefined,
            tableName: customer?.tableName || undefined,
            tableId: customer?.tableId || null,
            joinedTableIds: customer?.joinedTableIds || undefined,
            items: cart.map((item: any) => ({
              productId: item.product.id,
              qty: item.qty,
              price: item.price ?? item.product.sellPrice ?? item.product.price ?? 0,
              notes: item.notes || '',
              selectedAddons: item.selectedAddons || []
            })),
            subtotal,
            discount: totalDiscount,
            voucherId: appliedVoucher?.voucher?.id || null,
            pointsUsed: pointsToRedeem,
            tax, serviceCharge, total: finalTotal, paymentMethod: pmString, isPaid: !isDeferredDeliveryPay,
            dueDate: paymentMethod === 'piutang' ? dueDate : undefined,
            debtNotes: paymentMethod === 'piutang' ? debtNotes : undefined
          }),
        });
      }
      if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Gagal checkout'); }
      const data = await res.json();

      const createdOrder = data.order || (data.orders && data.orders[0]) || data.orderItem?.order;
      if (createdOrder) setCreatedOrderObj(createdOrder);
      if (createdOrder) {
        setCreatedOrderId(createdOrder.id);

        if (posContext?.settings?.autoPrintReceipt) {
          handleDirectPrint(createdOrder.id);
        }
        if (posContext?.settings?.autoPrintKitchen) {
          handlePrintSpecificTarget(createdOrder.id, 'kitchen');
        }
        if (posContext?.settings?.autoPrintBar) {
          handlePrintSpecificTarget(createdOrder.id, 'bar');
        }
      }

      setIsSuccess(true);
    } catch (err: any) {
      // Jika fetch online gagal karena koneksi internet putus di tengah request, fallback otomatis ke mode offline
      const isNetworkDrop = !navigator.onLine || !posContext?.isOnline ||
        err.message?.includes('Failed to fetch') ||
        err.message?.includes('NetworkError') ||
        err.name === 'TypeError';

      if (isNetworkDrop) {
        console.warn('Koneksi terputus saat request online, beralih ke penyimpanan offline lokal:', err);
        try {
          const offlineId = 'off-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
          await offlineDb.queueOfflineOrder({
            offlineId,
            orderNumber: offlineId.toUpperCase(),
            tableId: customer?.tableId || undefined,
            tableName: customer?.tableName || undefined,
            customerName: currentCustomer?.name || 'Pelanggan Umum',
            customerPhone: currentCustomer?.phone || undefined,
            items: cart.map((item: any) => ({
              productId: item.product.id,
              productName: item.product.name,
              quantity: item.qty,
              price: item.price ?? item.product.sellPrice ?? item.product.price ?? 0,
              notes: item.notes || '',
              selectedVariants: item.selectedAddons || []
            })),
            subtotal,
            discount: totalDiscount,
            tax,
            service: serviceCharge,
            total: finalTotal,
            paymentMethod: paymentMethod === 'tunai' ? 'CASH' : paymentMethod === 'qris' ? 'QRIS_MANUAL' : 'DEBIT',
            clientTimestamp: new Date().toISOString(),
            tenantId: posContext?.user?.tenantId,
            cashierId: posContext?.user?.id ? String(posContext.user.id) : undefined,
            cashierName: posContext?.user?.name || posContext?.user?.username
          });

          if (posContext?.refreshOfflineQueueCount) {
            await posContext.refreshOfflineQueueCount();
          }

          setCreatedOrderId(null);
          setIsSuccess(true);
          toast('⚠️ Koneksi internet terputus! Transaksi dialihkan & disimpan aman secara offline.', 'warning');
          return;
        } catch (offlineErr: any) {
          console.error('Fallback offline gagal:', offlineErr);
        }
      }

      toast(err.message || 'Gagal memproses pesanan.', 'error');
      setLoading(false);
      if (err.message && err.message.toLowerCase().includes('shift')) {
        posContext?.fetchActiveShift();
        onClose();
      }
    }
  };

  // SUCCESS STATE VIEW
  if (isSuccess) {
    const isOrderPendingDelivery = createdOrderObj?.status === 'Pending' || paymentMethod === 'cod' || (paymentMethod === 'qris' && isDelivery && qrisPayMode === 'SEND_LINK');
    return (
      <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
        <div className="bg-white rounded-3xl p-7 text-center max-w-md w-full shadow-2xl border border-slate-100 animate-scale-up max-h-[92vh] overflow-y-auto">
          <div className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 ring-8 ${
            isOrderPendingDelivery ? 'bg-amber-50 ring-amber-50/50' : 'bg-emerald-50 ring-emerald-50/50'
          }`}>
            {isOrderPendingDelivery ? (
              <Truck size={36} className="text-amber-600" />
            ) : (
              <CheckCircle size={40} className="text-emerald-500 animate-bounce" />
            )}
          </div>
          <h2 className="text-xl font-black text-slate-900 mb-1 tracking-tight">
            {paymentMethod === 'cod'
              ? 'Pesanan Delivery COD Tercatat!'
              : isOrderPendingDelivery
              ? 'Tagihan QRIS Delivery Dibuat!'
              : 'Pembayaran Sukses!'}
          </h2>
          <p className="text-slate-500 text-xs mb-4">
            {isOrderPendingDelivery
              ? 'Pesanan masuk dapur & antrean pengantaran. Kas laci baru bertambah setelah pelunasan.'
              : 'Transaksi berhasil dicatat ke sistem POS.'}
          </p>

          {isOrderPendingDelivery && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 mb-4 text-left">
              <div className="flex items-center justify-between text-xs font-black text-amber-900">
                <span>{paymentMethod === 'cod' ? 'TAGIHAN COD (BELUM LUNAS)' : 'MENUNGGU BAYAR QRIS'}</span>
                <span className="text-base">{fmt(createdOrderObj?.total ?? finalTotal)}</span>
              </div>
              {deliveryFee > 0 && (
                <div className="text-[11px] text-amber-700 mt-1">
                  Termasuk Ongkir {fmt(deliveryFee)} ({editableCourierType === 'EXTERNAL' ? 'Titipan Kurir Eksternal' : 'Kurir Internal'})
                </div>
              )}
              {posQrisData?.isMidtransEnabled && createdOrderId && (
                <button
                  type="button"
                  onClick={() => handleOpenMidtransSnap(createdOrderId)}
                  disabled={midtransLoading}
                  className="mt-2.5 w-full py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition"
                >
                  <QrCode size={14} /> {midtransLoading ? 'Membuat Link Midtrans...' : 'Buka Midtrans Dynamic QRIS'}
                </button>
              )}
            </div>
          )}

          {/* Change pill if cash */}
          {paymentMethod === 'tunai' && change > 0 && (
            <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-4 mb-5 text-emerald-800">
              <span className="text-xs uppercase font-bold tracking-wider block text-emerald-600 mb-0.5">Kembalian Pelanggan</span>
              <span className="text-2xl font-black">{fmt(change)}</span>
            </div>
          )}

          <div className="flex flex-col gap-2.5">
            {createdOrderId && (
              <>
                {createdOrderObj?.trackingCode && (
                  <div className="bg-gradient-to-r from-indigo-50 to-purple-50 border border-indigo-200 rounded-2xl p-4 text-left shadow-sm">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-[10px] font-black text-indigo-600 uppercase tracking-wider block">Pelacakan Live Pelanggan</span>
                        <span className="text-sm font-mono font-black text-indigo-950">{createdOrderObj.trackingCode}</span>
                      </div>
                      <span className="text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-indigo-600 text-white shadow-sm">
                        {createdOrderObj.orderType || 'Delivery'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 mt-3">
                      <button
                        type="button"
                        onClick={() => safeOpenExternalUrl(`/track/${createdOrderObj.trackingCode}`)}
                        className="py-2.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-md active:scale-[0.98]"
                      >
                        <ExternalLink size={14} /> Buka Lacak
                      </button>
                      <button
                        type="button"
                        onClick={handleSendWhatsAppReceipt}
                        className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-md active:scale-[0.98]"
                      >
                        <MessageCircle size={14} /> Kirim WA
                      </button>
                    </div>
                  </div>
                )}
                <button
                  onClick={() => handleDirectPrint(createdOrderId)}
                  disabled={printLoading}
                  className="w-full py-3 px-4 font-bold rounded-xl flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm shadow-md transition-all active:scale-[0.98]"
                >
                  <Printer size={18} />
                  <span>{printLoading ? 'Mencetak...' : 'Cetak Struk Kasir (Bluetooth)'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleBrowserPrint(createdOrderId)}
                  disabled={printLoading}
                  className="w-full py-2.5 px-3 font-semibold rounded-xl flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs transition-all active:scale-[0.98] border border-slate-200"
                  title="Cetak via dialog printer Windows / browser (cocok untuk USB, default Windows, PDF, atau jika Bluetooth bermasalah)"
                >
                  <FileText size={15} />
                  <span>Cetak via Dialog Windows / PDF</span>
                </button>

                {(getSavedBluetoothPrinter('cashier') || getSavedBluetoothPrinter('kitchen')) && (
                  <div className="flex flex-col gap-1 text-[11px] text-slate-500 bg-slate-50 p-2 rounded-xl border border-slate-200">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 font-medium">
                        <span className={`w-2 h-2 rounded-full ${getActiveWebBluetoothDevice('cashier')?.gatt?.connected ? 'bg-emerald-500' : 'bg-indigo-400 animate-pulse'}`} />
                        Kasir: <strong className="text-slate-700">{getSavedBluetoothPrinter('cashier')?.name || 'Belum diatur'}</strong>
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {getActiveWebBluetoothDevice('cashier')?.gatt?.connected ? 'Terhubung' : 'Siap Cetak'}
                      </span>
                    </div>
                    {getSavedBluetoothPrinter('kitchen') && (
                      <div className="flex items-center justify-between border-t border-slate-100 pt-1">
                        <span className="flex items-center gap-1.5 font-medium">
                          <span className={`w-2 h-2 rounded-full ${getActiveWebBluetoothDevice('kitchen')?.gatt?.connected ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'}`} />
                          Dapur: <strong className="text-slate-700">{getSavedBluetoothPrinter('kitchen')?.name}</strong>
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {getActiveWebBluetoothDevice('kitchen')?.gatt?.connected ? 'Terhubung' : 'Siap Cetak'}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => handlePrintSpecificTarget(createdOrderId, 'kitchen')}
                    disabled={printLoading}
                    className="py-2.5 px-3 font-semibold rounded-xl flex items-center justify-center gap-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/80 text-xs transition-all"
                  >
                    <Utensils size={15} />
                    <span>Tiket Dapur</span>
                  </button>
                  <button
                    onClick={() => handlePrintSpecificTarget(createdOrderId, 'bar')}
                    disabled={printLoading}
                    className="py-2.5 px-3 font-semibold rounded-xl flex items-center justify-center gap-2 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/80 text-xs transition-all"
                  >
                    <Coffee size={15} />
                    <span>Tiket Bar</span>
                  </button>
                </div>

                <button
                  onClick={() => handleOpenSplitPrint(createdOrderId)}
                  className="w-full py-2.5 px-3 font-semibold rounded-xl flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs transition-all"
                >
                  <Layers size={15} />
                  <span>Pusat Multi-Print & Potong Tiket</span>
                </button>
              </>
            )}

            <button
              onClick={() => {
                setIsSuccess(false);
                setCreatedOrderId(null);
                setLoading(false);
                onSuccess();
                onClose();
              }}
              className="w-full py-3 px-4 font-bold rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm shadow-lg mt-2 transition-all active:scale-[0.98]"
            >
              Selesai & Transaksi Baru
            </button>
          </div>
        </div>

        {printOrderData && (
          <ReceiptPrinter
            order={printOrderData}
            storeSettings={posContext?.settings}
            forceBrowser={forceBrowserPrint}
            onClose={() => {
              setPrintOrderData(null);
              setForceBrowserPrint(false);
            }}
          />
        )}

        {showSplitPrintModal && fetchedFullOrder && (
          <SplitPrintModal
            order={fetchedFullOrder}
            isOpen={showSplitPrintModal}
            onClose={() => {
              setShowSplitPrintModal(false);
              setFetchedFullOrder(null);
            }}
          />
        )}
      </div>
    );
  }

  const paymentTabs = [
    { key: 'tunai', label: 'Tunai', icon: Banknote, color: 'text-emerald-600' },
    { key: 'qris', label: 'QRIS', icon: QrCode, color: 'text-indigo-600' },
    ...(isDelivery && !orderId ? [{ key: 'cod', label: 'COD', icon: Truck, color: 'text-amber-600' }] : []),
    { key: 'kartu', label: 'Kartu', icon: CreditCard, color: 'text-blue-600' },
    { key: 'split', label: 'Split', icon: Scissors, color: 'text-amber-600' },
    { key: 'piutang', label: 'Piutang', icon: User, color: 'text-purple-600' },
  ];

  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6 bg-slate-950/70 backdrop-blur-md animate-fade-in overflow-y-auto">
      <div
        className="bg-white rounded-[28px] shadow-2xl border border-slate-100 w-full max-w-4xl flex flex-col md:flex-row overflow-hidden my-auto"
        style={{ animation: 'modalIn 0.25s cubic-bezier(0.16, 1, 0.3, 1)' }}
      >
        {/* ================= LEFT COLUMN: ORDER HERO & BREAKDOWN ================= */}
        <div className="w-full md:w-[42%] bg-slate-50/90 border-b md:border-b-0 md:border-r border-slate-200/80 p-5 md:p-6 flex flex-col justify-between">
          <div className="flex flex-col gap-4">
            {/* Header / Table tag */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-indigo-100 text-indigo-700">
                  <ShoppingBag size={13} />
                  {orderId ? `Order #${orderId}` : (customer?.tableId ? `Meja ${customer.tableId}` : 'Pesanan Baru')}
                </span>
                <span className="text-xs font-semibold text-slate-400">
                  {cart?.length || 0} Item
                </span>
              </div>
              <button
                onClick={() => setShowItemsList(!showItemsList)}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 flex items-center gap-1 md:hidden"
              >
                <span>{showItemsList ? 'Sembunyikan' : 'Rincian'}</span>
                {showItemsList ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            </div>

            {/* HERO TOTAL TAGIHAN */}
            <div className="bg-gradient-to-br from-indigo-900 via-indigo-950 to-slate-900 text-white p-5 rounded-2xl shadow-lg relative overflow-hidden">
              <div className="absolute top-0 right-0 -mr-6 -mt-6 w-24 h-24 bg-indigo-500/10 rounded-full blur-xl pointer-events-none" />
              <div className="text-indigo-200/80 text-xs font-bold uppercase tracking-wider mb-1 flex items-center gap-1.5">
                <Sparkles size={13} className="text-amber-300" />
                <span>Total Pembayaran</span>
              </div>
              <div className="text-3xl font-black tracking-tight text-white">
                {fmt(finalTotal)}
              </div>
            </div>

            {/* Accordion / Item list (Hanya list item yang disembunyikan di mobile agar hemat tempat) */}
            <div className={`flex flex-col gap-2 ${showItemsList ? 'block' : 'hidden md:flex'}`}>
              <div className="max-h-32 overflow-y-auto pr-1 space-y-1.5 scrollbar-thin">
                {cart && cart.map((item: any, idx: number) => {
                  const prod = item.product || item;
                  const price = item.price ?? prod.sellPrice ?? prod.price ?? 0;
                  return (
                    <div key={idx} className="flex justify-between items-start text-xs py-1 border-b border-slate-200/60 last:border-none">
                      <div className="flex-1 pr-2">
                        <div className="font-semibold text-slate-800 line-clamp-1">{prod.name}</div>
                        {item.notes && <div className="text-[10px] text-slate-400 italic">*{item.notes}</div>}
                      </div>
                      <div className="text-right whitespace-nowrap">
                        <span className="text-slate-400 mr-1.5">{item.qty}x</span>
                        <span className="font-bold text-slate-700">{fmt(price * item.qty)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Subtotal, Tax, Discounts Details (Selalu tampil di mobile & desktop) */}
            <div className="pt-2 border-t border-slate-200/80 text-xs space-y-1.5">
              <div className="flex justify-between text-slate-500">
                <span>Subtotal ({cart?.length || 0} item)</span>
                <span className="font-semibold text-slate-700">{fmt(subtotal)}</span>
              </div>
              {tax > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>PPN (Pajak)</span>
                  <span className="font-semibold text-slate-700">+{fmt(tax)}</span>
                </div>
              )}
              {serviceCharge > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Service Charge</span>
                  <span className="font-semibold text-slate-700">+{fmt(serviceCharge)}</span>
                </div>
              )}
              {isDelivery && (
                <div className="bg-indigo-50/80 border border-indigo-200/80 rounded-xl p-2 space-y-1.5 mt-1">
                  <div className="flex items-center justify-between text-indigo-900">
                    <span className="font-bold flex items-center gap-1">
                      <Truck size={12} className="text-indigo-600" />
                      Ongkir ({editableCourierType === 'EXTERNAL' ? 'Titipan Kurir' : 'Internal'})
                    </span>
                    {!orderId ? (
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] text-slate-400">Rp</span>
                        <input
                          type="number"
                          min={0}
                          value={editableDeliveryFee || ''}
                          onChange={(e) => setEditableDeliveryFee(Math.max(0, Number(e.target.value) || 0))}
                          className="w-20 px-1.5 py-0.5 bg-white border border-indigo-300 rounded text-right font-black text-indigo-800 outline-none"
                        />
                      </div>
                    ) : (
                      <span className="font-bold text-indigo-700">+{fmt(deliveryFee)}</span>
                    )}
                  </div>
                  {customer?.deliveryAddress && (
                    <div className="text-[10px] text-slate-600 flex items-start gap-1 leading-snug">
                      <MapPin size={10} className="text-indigo-500 mt-0.5 shrink-0" />
                      <span className="line-clamp-2">{customer.deliveryAddress}{customer?.courierName ? ` • Kurir: ${customer.courierName}` : ''}</span>
                    </div>
                  )}
                </div>
              )}
              {voucherDiscount > 0 && (
                <div className="flex justify-between text-indigo-700 font-bold bg-indigo-50/70 px-2 py-1 rounded-lg border border-indigo-100">
                  <span className="flex items-center gap-1.5">
                    <Ticket size={12} className="text-indigo-600" /> Voucher ({appliedVoucher?.voucher?.code})
                  </span>
                  <span>-{fmt(voucherDiscount)}</span>
                </div>
              )}
              {pointsDiscount > 0 && (
                <div className="flex justify-between text-emerald-700 font-bold bg-emerald-50/70 px-2 py-1 rounded-lg border border-emerald-100">
                  <span className="flex items-center gap-1.5">
                    <Sparkles size={12} className="text-emerald-600" /> Poin Member
                  </span>
                  <span>-{fmt(pointsDiscount)}</span>
                </div>
              )}
              {manualDiscount > 0 && (
                <div className="flex justify-between text-rose-600 font-semibold px-2 py-0.5">
                  <span>Diskon Khusus</span>
                  <span>-{fmt(manualDiscount)}</span>
                </div>
              )}
            </div>

            {/* VOUCHER / KUPON PROMO INPUT (Prominen & Selalu Terlihat) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1">
                  <Ticket size={12} className="text-indigo-600" /> Kupon Promo &amp; Voucher
                </span>
                {availableVouchers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      fetchAvailableVouchers();
                      setIsVoucherPickerOpen(true);
                    }}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 hover:underline cursor-pointer"
                  >
                    <Tag size={11} />
                    <span>Pilih Kupon ({availableVouchers.length})</span>
                    <ChevronRight size={11} />
                  </button>
                )}
              </div>

              {appliedVoucher ? (
                <div className="bg-gradient-to-r from-indigo-50/90 to-indigo-100/60 border border-indigo-200/90 rounded-xl p-2.5 flex items-center justify-between shadow-sm">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                      <Ticket size={16} />
                    </div>
                    <div>
                      <div className="text-xs font-black text-indigo-950 flex items-center gap-1.5">
                        <span className="font-mono bg-white px-1.5 py-0.2 rounded border border-indigo-200">
                          {appliedVoucher.voucher.code}
                        </span>
                        <span className="text-[11px] font-extrabold text-emerald-600">(-{fmt(voucherDiscount)})</span>
                      </div>
                      <div className="text-[10px] text-indigo-700 font-medium line-clamp-1 mt-0.5">
                        {appliedVoucher.voucher.description || (appliedVoucher.voucher.type === 'PERCENT' ? `Diskon ${appliedVoucher.voucher.amount}%` : `Diskon ${fmt(appliedVoucher.voucher.amount)}`)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveVoucher}
                    className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-white transition-colors cursor-pointer"
                    title="Hapus voucher"
                  >
                    <X size={15} />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl p-1.5 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100 shadow-sm transition-all">
                  <Ticket size={14} className="text-slate-400 ml-1 shrink-0" />
                  <input
                    type="text"
                    placeholder="KODE VOUCHER / PROMO"
                    value={voucherCode}
                    onChange={e => setVoucherCode(e.target.value.toUpperCase())}
                    onKeyDown={e => e.key === 'Enter' && handleApplyVoucher()}
                    className="w-full text-xs font-bold text-slate-800 placeholder:text-slate-400 placeholder:font-normal outline-none bg-transparent uppercase tracking-wider"
                  />
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={voucherLoading || !voucherCode.trim()}
                      onClick={() => handleApplyVoucher()}
                      className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 text-white disabled:text-slate-400 text-xs font-bold rounded-lg transition-colors cursor-pointer"
                    >
                      {voucherLoading ? 'Cek...' : 'Pakai'}
                    </button>
                    {availableVouchers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          fetchAvailableVouchers();
                          setIsVoucherPickerOpen(true);
                        }}
                        className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                        title="Lihat semua kupon promo aktif"
                      >
                        <Tag size={12} />
                        <span className="hidden sm:inline">Pilih</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Quick Manual Discount Input */}
            <div className="bg-white border border-slate-200 rounded-xl p-2 flex items-center gap-2 shadow-sm">
              <Tag size={14} className="text-slate-400 shrink-0" />
              <span className="text-xs font-medium text-slate-500 shrink-0">Diskon Manual:</span>
              <input
                type="number"
                placeholder="0"
                max={Math.max(0, subtotal - voucherDiscount - pointsDiscount)}
                value={manualDiscount || ''}
                onChange={e => {
                  const maxAllowed = Math.max(0, subtotal - voucherDiscount - pointsDiscount);
                  const val = Number(e.target.value) || 0;
                  setManualDiscount(Math.max(0, Math.min(val, maxAllowed)));
                }}
                className="w-full text-right font-bold text-xs text-rose-600 outline-none bg-transparent"
              />
            </div>
          </div>

          {/* Member Loyalty / Guest Card */}
          {posContext?.settings?.loyaltyEnabled !== false && (
            <div className="mt-4 pt-3 border-t border-slate-200/80">
              {currentCustomer?.id ? (
                <div className="bg-emerald-50/90 border border-emerald-200 rounded-xl p-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center font-black text-xs">
                      {currentCustomer.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-emerald-900 leading-tight flex items-center gap-1">
                        <span>{currentCustomer.name}</span>
                        <ShieldCheck size={12} className="text-emerald-600" />
                        <span className="text-[9px] font-extrabold px-1.5 py-0.2 rounded bg-emerald-200 text-emerald-800 uppercase">
                          {currentCustomer.tier || 'Member'}
                        </span>
                      </div>
                      <div className="text-[10px] text-emerald-700">
                        {currentCustomer.points || 0} Poin Tersedia
                        {currentCustomer.discountAmount > 0 && ` • Hemat ${fmt(currentCustomer.discountAmount)}`}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsCustomerModalOpen(true)}
                    className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-white border border-emerald-200 px-2 py-1 rounded-lg shadow-sm"
                  >
                    Ganti
                  </button>
                </div>
              ) : currentCustomer?.name && currentCustomer?.name !== 'Pelanggan Umum' ? (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center font-black text-xs">
                      {currentCustomer.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-800 leading-tight flex items-center gap-1">
                        <span>{currentCustomer.name}</span>
                        <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-slate-200 text-slate-600">Tamu</span>
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {currentCustomer.phone || 'Non-Member'}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsCustomerModalOpen(true)}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 bg-white border border-slate-200 px-2 py-1 rounded-lg shadow-sm"
                  >
                    Ubah / Member
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setIsCustomerModalOpen(true)}
                  className="w-full py-2 px-3 rounded-xl border border-dashed border-slate-300 hover:border-indigo-400 bg-white hover:bg-indigo-50/50 text-slate-600 hover:text-indigo-600 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all"
                >
                  <UserPlus size={14} />
                  <span>Pilih Pelanggan / Member & Poin</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* ================= RIGHT COLUMN: PAYMENT SELECTION & INPUTS ================= */}
        <div className="flex-1 p-5 md:p-6 flex flex-col justify-between bg-white">
          <div>
            {/* Top Modal Bar: Title & Close Button */}
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-base text-slate-800 flex items-center gap-2">
                <span>Pilih Metode Pembayaran</span>
              </h3>
              <button
                onClick={onClose}
                disabled={loading}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* PAYMENT METHOD SELECTOR TABS */}
            <div className={`grid ${paymentTabs.length === 6 ? 'grid-cols-6' : 'grid-cols-5'} gap-1.5 p-1 bg-slate-100/90 rounded-2xl mb-5`}>
              {paymentTabs.map(tab => {
                const IconComponent = tab.icon;
                const isSelected = paymentMethod === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      posContext?.triggerHaptic(15);
                      setPaymentMethod(tab.key as any);
                    }}
                    className={`py-2.5 px-1 rounded-xl flex flex-col items-center justify-center gap-1 font-bold text-xs transition-all relative ${isSelected
                      ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-black/5 scale-[1.02]'
                      : 'text-slate-500 hover:text-slate-800 hover:bg-white/50'
                      }`}
                  >
                    <IconComponent size={18} className={isSelected ? 'text-indigo-600' : 'text-slate-400'} />
                    <span className="text-[11px] tracking-tight">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* TAB CONTENT: TUNAI (CASH) */}
            {paymentMethod === 'tunai' && (
              <div className="space-y-4 animate-fade-in">
                {/* 1. FAST TENDER CHIPS (1-TAP SELECTION) */}
                <div>
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-400 mb-2">
                    <span>Pilihan Cepat Uang Diterima</span>
                    <span className="text-[11px] text-indigo-600 font-medium">1-Tap Langsung Hitung</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {quickAmounts.map(amt => {
                      const isSelected = cashGiven === amt;
                      const returnVal = amt - finalTotal;
                      const isExact = amt === finalTotal;

                      return (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => {
                            posContext?.triggerHaptic(20);
                            setCashGiven(amt);
                          }}
                          className={`p-3 rounded-xl border text-left transition-all relative flex flex-col justify-between ${isSelected
                            ? 'bg-indigo-50/90 border-indigo-500 ring-2 ring-indigo-500/20 shadow-sm'
                            : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/50'
                            }`}
                        >
                          <div className={`text-xs font-black ${isSelected ? 'text-indigo-900' : 'text-slate-800'}`}>
                            {isExact ? '⚡ Uang Pas' : fmt(amt)}
                          </div>
                          <div className={`text-[10px] mt-1 font-medium ${isExact ? 'text-slate-500' : (returnVal >= 0 ? 'text-emerald-600 font-semibold' : 'text-slate-400')}`}>
                            {isExact ? 'Pas (Rp 0)' : `Kembali ${fmt(returnVal)}`}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. CUSTOM AMOUNT INPUT BAR */}
                <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80">
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-600">Nominal Tunai Manual</label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setShowNumpad(!showNumpad)}
                        className="text-[11px] font-semibold text-indigo-600 hover:underline px-1.5 py-0.5"
                      >
                        {showNumpad ? 'Sembunyikan Keypad' : 'Tampilkan Keypad'}
                      </button>
                      {cashGiven > 0 && (
                        <button
                          type="button"
                          onClick={() => setCashGiven(0)}
                          className="text-[11px] font-semibold text-slate-400 hover:text-rose-600 px-1.5 py-0.5"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="relative flex items-center">
                    <span className="absolute left-3.5 text-base font-bold text-slate-400">Rp</span>
                    <input
                      type="number"
                      value={cashGiven || ''}
                      onChange={e => setCashGiven(Math.max(0, Number(e.target.value)))}
                      placeholder="0"
                      className="w-full pl-11 pr-4 py-2.5 bg-white border border-slate-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 rounded-xl text-xl font-black text-slate-900 text-right outline-none transition-all"
                    />
                  </div>

                  {/* Quick Add Pills */}
                  <div className="flex items-center gap-1.5 mt-2 overflow-x-auto pb-0.5">
                    {[10000, 20000, 50000, 100000].map(addVal => (
                      <button
                        key={addVal}
                        type="button"
                        onClick={() => {
                          posContext?.triggerHaptic(15);
                          setCashGiven((prev) => (prev || 0) + addVal);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-[11px] font-bold text-slate-600 hover:text-indigo-600 whitespace-nowrap shadow-2xl transition-all"
                      >
                        +{addVal / 1000}k
                      </button>
                    ))}
                  </div>

                  {/* Optional Compact Touch Numpad */}
                  {showNumpad && (
                    <div className="grid grid-cols-4 gap-1.5 mt-3 pt-3 border-t border-slate-200/80 animate-fade-in">
                      {['1', '2', '3', '000', '4', '5', '6', '0', '7', '8', '9', '⌫'].map((k) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            posContext?.triggerHaptic(15);
                            if (k === '⌫') {
                              const s = cashGiven.toString();
                              setCashGiven(s.length > 1 ? Number(s.slice(0, -1)) : 0);
                            } else if (k === '000') {
                              if (cashGiven > 0) setCashGiven(Number(cashGiven.toString() + '000'));
                            } else {
                              const s = cashGiven > 0 ? cashGiven.toString() : '';
                              setCashGiven(Number(s + k));
                            }
                          }}
                          className="py-2 bg-white hover:bg-slate-100 rounded-lg border border-slate-200 font-bold text-sm text-slate-700 shadow-sm active:scale-95 transition-all"
                        >
                          {k}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* 3. DYNAMIC CHANGE BADGE */}
                <div className={`p-3.5 rounded-2xl flex items-center justify-between transition-all ${change >= 0
                  ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-900'
                  : 'bg-rose-50 border border-rose-200 text-rose-900'
                  }`}>
                  <div className="flex items-center gap-2">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center ${change >= 0 ? 'bg-emerald-500 text-white' : 'bg-rose-500 text-white'}`}>
                      {change >= 0 ? <Check size={16} /> : <AlertCircle size={16} />}
                    </div>
                    <div>
                      <span className="text-[11px] font-bold block uppercase tracking-wider opacity-80">
                        {change >= 0 ? 'Kembalian' : 'Kekurangan Bayar'}
                      </span>
                      <span className="text-lg font-black leading-none">
                        {change >= 0 ? fmt(change) : fmt(Math.abs(change))}
                      </span>
                    </div>
                  </div>
                  {change === 0 && (
                    <span className="text-xs font-bold text-emerald-700 bg-emerald-100/80 px-2.5 py-1 rounded-full">
                      Uang Pas ✨
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* TAB CONTENT: QRIS (DUAL ENGINE: EMVCo DYNAMIC QRIS + MIDTRANS) */}
            {paymentMethod === 'qris' && (
              <div className="flex flex-col items-center justify-center p-4 text-center bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3 animate-fade-in">
                {isDelivery && !orderId && (
                  <div className="w-full grid grid-cols-2 gap-1.5 bg-white p-1 rounded-xl border border-slate-200 text-xs">
                    <button
                      type="button"
                      onClick={() => setQrisPayMode('NOW')}
                      className={`py-1.5 px-2 rounded-lg font-bold transition ${
                        qrisPayMode === 'NOW' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      Sudah Dibayar (Lunas)
                    </button>
                    <button
                      type="button"
                      onClick={() => setQrisPayMode('SEND_LINK')}
                      className={`py-1.5 px-2 rounded-lg font-bold transition ${
                        qrisPayMode === 'SEND_LINK' ? 'bg-amber-500 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      Kirim Tagihan QRIS (WA)
                    </button>
                  </div>
                )}

                <div className="p-3 bg-white rounded-2xl shadow-sm border border-slate-200 flex flex-col items-center">
                  {posQrisLoading ? (
                    <div className="w-44 h-44 flex items-center justify-center text-slate-400 text-xs">
                      Menyiapkan QRIS Dinamis...
                    </div>
                  ) : posQrisData?.qrisDynamicString ? (
                    <LocalQRCode value={posQrisData.qrisDynamicString} size={220} className="w-44 h-44 object-contain" />
                  ) : (
                    <QrCode size={130} className="text-indigo-600" />
                  )}
                  <div className="mt-2 flex items-center gap-1.5">
                    <span className="text-xs font-black text-slate-900">{fmt(finalTotal)}</span>
                    {deliveryFee > 0 && (
                      <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">
                        incl. Ongkir {fmt(deliveryFee)}
                      </span>
                    )}
                  </div>
                </div>

                {posQrisData && (
                  <div className="w-full space-y-1.5">
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                        posQrisData.hasCustomQris
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          : 'bg-amber-50 border-amber-200 text-amber-800'
                      }`}>
                        {posQrisData.hasCustomQris ? 'QRIS Dinamis Merchant (0% Fee)' : 'Mode Preview QRIS (Atur di Pengaturan → Pembayaran)'}
                      </span>
                      {posQrisData.isMidtransEnabled && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 border border-indigo-200 text-indigo-700">
                          Midtrans Aktif
                        </span>
                      )}
                    </div>
                    {posQrisData.qrisDynamicString && (
                      <button
                        type="button"
                        onClick={() => downloadLocalQrPng(posQrisData.qrisDynamicString, `QRIS-${finalTotal}.png`, 480)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 text-xs font-bold text-indigo-700 transition"
                      >
                        <Download size={13} /> Simpan Gambar QRIS (Kirim ke WA)
                      </button>
                    )}
                  </div>
                )}

                {isDelivery && qrisPayMode === 'SEND_LINK' && (
                  <div className="w-full p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 text-left">
                    Order dibuat berstatus <strong>Menunggu Pembayaran QRIS</strong> (tidak menambah laci kasir). Setelah konfirmasi, kirim tautan lacak &amp; QRIS langsung ke WA pelanggan.
                  </div>
                )}
              </div>
            )}

            {/* TAB CONTENT: COD (BAYAR SAAT BARANG DITERIMA) */}
            {paymentMethod === 'cod' && (
              <div className="space-y-3 bg-amber-50/70 p-4 rounded-2xl border border-amber-200 animate-fade-in">
                <div className="flex items-start gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm">
                    <Truck size={20} />
                  </div>
                  <div>
                    <h4 className="font-black text-amber-950 text-sm">COD — Bayar Saat Barang Diterima</h4>
                    <p className="text-xs text-amber-800/90 mt-0.5 leading-relaxed">
                      Pesanan langsung masuk dapur/KDS &amp; stok terpotong. Uang <strong>belum masuk kas laci shift</strong> hingga kurir menyetor atau pelanggan scan QRIS di pintu rumah.
                    </p>
                  </div>
                </div>

                <div className="bg-white rounded-xl p-3 border border-amber-200/80 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Total Tagih ke Pelanggan</span>
                    <span className="font-black text-slate-900 text-sm">{fmt(finalTotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Omzet Menu Kafe</span>
                    <span className="font-bold text-slate-700">{fmt(Math.max(0, finalTotal - deliveryFee))}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Ongkir ({editableCourierType === 'EXTERNAL' ? 'Titipan Kurir Eksternal' : 'Kurir Internal'})</span>
                    <span className="font-bold text-indigo-700">{fmt(deliveryFee)}</span>
                  </div>
                  {editableCourierType === 'EXTERNAL' && deliveryFee > 0 && (
                    <div className="pt-1.5 border-t border-slate-100 flex justify-between text-emerald-700 font-bold">
                      <span>Wajib Setor Kurir ke Kasir</span>
                      <span>{fmt(Math.max(0, finalTotal - deliveryFee))}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 text-[11px] font-semibold text-amber-900 bg-white/80 p-2.5 rounded-xl border border-amber-200/70">
                  <Clock size={14} className="text-amber-600 shrink-0" />
                  <span>Struk COD &amp; QR Code bayar di tempat dapat langsung dicetak setelah konfirmasi, dan ongkir masih bisa disesuaikan sebelum lunas.</span>
                </div>
              </div>
            )}

            {/* TAB CONTENT: KARTU (EDC) */}
            {paymentMethod === 'kartu' && (
              <div className="flex flex-col items-center justify-center p-6 text-center bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3 animate-fade-in">
                <div className="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600">
                  <CreditCard size={32} />
                </div>
                <div>
                  <h4 className="font-bold text-slate-900 text-sm">Mesin EDC Debit & Kredit</h4>
                  <p className="text-xs text-slate-500 max-w-xs mt-0.5">
                    Gesek atau Tap kartu pelanggan pada mesin EDC kasir untuk tagihan senilai <strong className="text-slate-800">{fmt(finalTotal)}</strong>.
                  </p>
                </div>
              </div>
            )}

            {/* TAB CONTENT: SPLIT */}
            {paymentMethod === 'split' && (
              <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80 animate-fade-in">
                <div className="flex items-center gap-2 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 p-2.5 rounded-xl">
                  <Scissors size={15} className="shrink-0 text-amber-600" />
                  <span>Bagi pembayaran antara Tunai dan Non-Tunai (QRIS/EDC)</span>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Nominal Tunai</label>
                  <div className="relative flex items-center">
                    <span className="absolute left-3 text-sm font-bold text-slate-400">Rp</span>
                    <input
                      type="number"
                      value={splitCash || ''}
                      onChange={e => setSplitCash(Math.max(0, Number(e.target.value)))}
                      placeholder="0"
                      className="w-full pl-10 pr-3 py-2 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-base font-bold text-right outline-none"
                    />
                  </div>
                </div>

                <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3 flex justify-between items-center">
                  <span className="text-xs font-semibold text-indigo-900">Sisa Non-Tunai (QRIS/Kartu):</span>
                  <span className="text-base font-black text-indigo-700">{fmt(nonCash)}</span>
                </div>
              </div>
            )}

            {/* TAB CONTENT: PIUTANG */}
            {paymentMethod === 'piutang' && (
              <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80 animate-fade-in">
                {!currentCustomer?.id ? (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 font-semibold flex items-center gap-2">
                    <AlertCircle size={16} className="shrink-0 text-rose-500" />
                    <span>Pilih data pelanggan/member terlebih dahulu di panel kiri untuk mencatat piutang!</span>
                  </div>
                ) : (
                  <div className="p-2.5 bg-purple-50 border border-purple-200 rounded-xl text-xs text-purple-900 font-semibold flex items-center gap-2">
                    <User size={15} className="text-purple-600" />
                    <span>Piutang atas nama: <strong>{currentCustomer.name}</strong></span>
                  </div>
                )}

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Jatuh Tempo Pembayaran</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={e => setDueDate(e.target.value)}
                    disabled={!currentCustomer?.id}
                    className="w-full p-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold outline-none"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Catatan Piutang</label>
                  <textarea
                    rows={2}
                    value={debtNotes}
                    onChange={e => setDebtNotes(e.target.value)}
                    placeholder="Contoh: Tagihan kantor / pelunasan akhir bulan"
                    disabled={!currentCustomer?.id}
                    className="w-full p-2 bg-white border border-slate-300 rounded-xl text-xs outline-none resize-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* CONFIRMATION CHECKOUT BUTTON */}
          <div className="mt-5 pt-3 border-t border-slate-100">
            <button
              onClick={handleCheckout}
              disabled={!isPayable || loading}
              className={`w-full py-3.5 px-5 rounded-2xl font-black text-sm flex items-center justify-center gap-2 shadow-lg transition-all active:scale-[0.98] ${isPayable && !loading
                ? 'bg-gradient-to-r from-indigo-600 via-indigo-700 to-indigo-800 text-white hover:shadow-indigo-500/25 hover:from-indigo-500 hover:to-indigo-700 cursor-pointer'
                : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                }`}
            >
              {loading ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  <span>Memproses Pembayaran...</span>
                </>
              ) : (
                <>
                  {paymentMethod === 'cod' ? <Truck size={18} /> : <Check size={18} />}
                  <span>
                    {paymentMethod === 'cod'
                      ? `Buat Pesanan Delivery COD (${fmt(finalTotal)})`
                      : paymentMethod === 'qris' && isDelivery && !orderId && qrisPayMode === 'SEND_LINK'
                      ? `Buat Tagihan QRIS Delivery (${fmt(finalTotal)})`
                      : `Konfirmasi Pembayaran (${fmt(finalTotal)})`}
                  </span>
                  <ArrowRight size={16} className="opacity-70" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <CustomerModal
        isOpen={isCustomerModalOpen}
        onClose={() => setIsCustomerModalOpen(false)}
        onSelect={(selected) => setCurrentCustomer(selected)}
      />

      {printOrderData && (
        <ReceiptPrinter
          order={printOrderData}
          storeSettings={posContext?.settings}
          onClose={() => setPrintOrderData(null)}
        />
      )}

      {/* ================= MODAL VOUCHER PICKER ================= */}
      {isVoucherPickerOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 md:p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh] animate-scale-up">
            {/* Header */}
            <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/80">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-200">
                  <Ticket size={20} />
                </div>
                <div>
                  <h4 className="font-extrabold text-sm sm:text-base text-slate-900 leading-tight">Pilih Kupon Promo</h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">Terapkan diskon kupon aktif ke pesanan kasir ini</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsVoucherPickerOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* Subtotal reminder & Search */}
            <div className="p-4 border-b border-slate-100 bg-white space-y-3">
              <div className="flex items-center justify-between text-xs bg-indigo-50/70 p-2.5 rounded-xl border border-indigo-100">
                <span className="font-medium text-indigo-900">Subtotal Belanja Saat Ini:</span>
                <span className="font-black text-indigo-700 text-sm">{fmt(subtotal)}</span>
              </div>
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="Cari kode kupon promo..."
                  value={voucherSearchQuery}
                  onChange={e => setVoucherSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-3 py-2 text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-400 uppercase tracking-wider"
                />
              </div>
            </div>

            {/* List of Vouchers */}
            <div className="p-4 overflow-y-auto space-y-2.5 flex-1 scrollbar-thin">
              {fetchingVouchers ? (
                <div className="p-8 text-center text-xs text-slate-400 font-medium">Memuat daftar kupon...</div>
              ) : availableVouchers.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
                    <Ticket size={24} />
                  </div>
                  <div className="font-bold text-xs text-slate-700">Belum Ada Kupon Aktif</div>
                  <p className="text-[11px] text-slate-400">Buat kupon promo baru di menu CRM &gt; Kupon &amp; Voucher Promo.</p>
                </div>
              ) : (
                availableVouchers
                  .filter(v => {
                    if (v.status !== 'Aktif') return false;
                    if (!voucherSearchQuery.trim()) return true;
                    const q = voucherSearchQuery.toUpperCase();
                    return v.code.toUpperCase().includes(q) || (v.description && v.description.toUpperCase().includes(q));
                  })
                  .map(v => {
                    const isEligible = subtotal >= (v.minSpend || 0);
                    const isCurrentlyApplied = appliedVoucher?.voucher?.id === v.id;
                    const diffToSpend = Math.max(0, (v.minSpend || 0) - subtotal);
                    const isQuotaExhausted = v.maxUsage && v.usedCount >= v.maxUsage;

                    return (
                      <div
                        key={v.id}
                        className={`p-3.5 rounded-2xl border transition-all ${isCurrentlyApplied
                          ? 'bg-indigo-50/80 border-indigo-400 ring-2 ring-indigo-200 shadow-sm'
                          : isEligible && !isQuotaExhausted
                            ? 'bg-white hover:bg-slate-50/80 border-slate-200/90 shadow-sm'
                            : 'bg-slate-50/60 border-slate-200/60 opacity-70'
                          }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-black text-xs px-2 py-0.5 rounded-lg bg-indigo-100 text-indigo-800 border border-indigo-200">
                                {v.code}
                              </span>
                              <span className="font-extrabold text-xs text-emerald-600">
                                {v.type === 'PERCENT' ? `Diskon ${v.amount}%` : `Diskon ${fmt(v.amount)}`}
                              </span>
                              {v.maxDiscount && v.type === 'PERCENT' && (
                                <span className="text-[10px] text-slate-400 font-medium">
                                  (Maks {fmt(v.maxDiscount)})
                                </span>
                              )}
                            </div>
                            {v.description && (
                              <p className="text-[11px] text-slate-600 line-clamp-2 mt-0.5">{v.description}</p>
                            )}
                          </div>

                          <div className="shrink-0 text-right">
                            {isCurrentlyApplied ? (
                              <span className="text-[11px] font-black text-indigo-700 bg-indigo-100/80 px-2 py-1 rounded-lg flex items-center gap-1 border border-indigo-200">
                                <Check size={12} /> Digunakan
                              </span>
                            ) : isQuotaExhausted ? (
                              <span className="text-[10px] font-bold text-slate-400 bg-slate-200/80 px-2 py-1 rounded-lg">
                                Kuota Habis
                              </span>
                            ) : isEligible ? (
                              <button
                                type="button"
                                disabled={voucherLoading}
                                onClick={() => handleApplyVoucher(v.code)}
                                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl shadow-sm hover:shadow transition-all active:scale-95 flex items-center gap-1 cursor-pointer"
                              >
                                <span>Pakai</span>
                                <ArrowRight size={12} />
                              </button>
                            ) : (
                              <span className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded-lg block">
                                Kurang {fmt(diffToSpend)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Rules / Limits Footer */}
                        <div className="mt-2.5 pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between text-[10px] text-slate-400 gap-2">
                          <span className="font-semibold text-slate-500">
                            Min. Belanja: {fmt(v.minSpend || 0)}
                          </span>
                          {v.maxUsage && (
                            <span className="font-medium text-slate-500">
                              Sisa Kuota: {Math.max(0, v.maxUsage - (v.usedCount || 0))}x
                            </span>
                          )}
                          {v.validUntil && (
                            <span className="font-medium text-slate-400">
                              Berlaku s/d: {new Date(v.validUntil).toLocaleDateString('id-ID')}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>

            {/* Footer */}
            <div className="p-3 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setIsVoucherPickerOpen(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200/60 rounded-xl transition-colors cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CheckoutModal;
