import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import {
  Car,
  User,
  Wrench,
  Package,
  Trash2,
  Save,
  CreditCard,
  Printer,
  ArrowLeft,
  XCircle,
  Gauge,
  Phone,
  Tag,
  Bike,
  Sparkles,
  FileText,
  CheckCircle2
} from 'lucide-react';
import { usePOS } from '../../context/POSContext';
import { toast, confirmAlert } from '../../utils/alert';
import { WorkOrderReceiptPrinter } from './WorkOrderReceiptPrinter';
import { BengkelCheckoutModal } from './BengkelCheckoutModal';

export const WorkOrderForm: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navState = location.state as {
    vehiclePlate?: string;
    customerName?: string;
    customerPhone?: string;
    priceTier?: string;
    vehicleType?: string;
    services?: any[];
    parts?: any[];
    cartItems?: any[];
  } | undefined;
  const { token, activeShift } = usePOS();
  const isEditing = Boolean(id);

  const [currentWorkOrder, setCurrentWorkOrder] = useState<any | null>(null);
  const [showThermalReceipt, setShowThermalReceipt] = useState<boolean>(false);
  const [navigateToAfterPrint, setNavigateToAfterPrint] = useState<string | null>(null);

  // Form States
  const [spkNumber, setSpkNumber] = useState<string>('');
  const [status, setStatus] = useState<string>('PENDING');
  const [vehiclePlate, setVehiclePlate] = useState<string>('');
  const [vehicleBrand, setVehicleBrand] = useState<string>('');
  const [vehicleModel, setVehicleModel] = useState<string>('');
  const [vehicleType, setVehicleType] = useState<string>('MOTOR');
  const [currentKm, setCurrentKm] = useState<string>('');
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [priceTier, setPriceTier] = useState<string>('UMUM');
  const [complaint, setComplaint] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [hasUnsavedHeaderChanges, setHasUnsavedHeaderChanges] = useState<boolean>(false);

  // Items
  const [services, setServices] = useState<any[]>([]);
  const [parts, setParts] = useState<any[]>([]);

  // Catalogs
  const [availableServices, setAvailableServices] = useState<any[]>([]);
  const [availableProducts, setAvailableProducts] = useState<any[]>([]);
  const [availableMechanics, setAvailableMechanics] = useState<any[]>([]);

  // Payment Modal State
  const [showPayModal, setShowPayModal] = useState<boolean>(false);

  // Custom / Non-Catalog Part Input
  const [showCustomPartInput, setShowCustomPartInput] = useState<boolean>(false);
  const [customPartName, setCustomPartName] = useState<string>('');
  const [customPartPrice, setCustomPartPrice] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(false);
  const [syncingItem, setSyncingItem] = useState<boolean>(false);

  const isImmutable = status === 'PAID' || status === 'DELIVERED' || status === 'CANCELLED';

  // Focus Refs for Keyboard Navigation (Tab / Enter Friendly)
  const plateInputRef = useRef<HTMLInputElement>(null);
  const brandInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);
  const kmInputRef = useRef<HTMLInputElement>(null);
  const customerNameInputRef = useRef<HTMLInputElement>(null);
  const customerPhoneInputRef = useRef<HTMLInputElement>(null);

  const hasFocusedRef = useRef<boolean>(false);

  useEffect(() => {
    if (loading || isImmutable) return;
    const timer = setTimeout(() => {
      if (vehiclePlate.trim()) {
        brandInputRef.current?.focus();
        brandInputRef.current?.select();
        hasFocusedRef.current = true;
      } else if (!hasFocusedRef.current) {
        plateInputRef.current?.focus();
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [id, loading, isImmutable, Boolean(vehiclePlate.trim())]);

  // Helper: Resolve 3-tier price for catalog service & part
  const resolveServiceTierPrice = useCallback((srv: any, tier: string): number => {
    if (tier === 'GROSIR' && srv.priceGrosir != null && srv.priceGrosir > 0) return Number(srv.priceGrosir);
    if (tier === 'MITRA' && srv.priceMitra != null && srv.priceMitra > 0) return Number(srv.priceMitra);
    return Number(srv.priceRetail || 0);
  }, []);

  const resolveProductTierPrice = useCallback((prod: any, tier: string, qty: number): number => {
    const retail = prod.sellPriceRetail != null && prod.sellPriceRetail > 0 ? Number(prod.sellPriceRetail) : Number(prod.sellPrice || 0);
    if ((tier === 'GROSIR' || (prod.minQtyGrosir && prod.minQtyGrosir > 0 && qty >= prod.minQtyGrosir)) && prod.sellPriceGrosir != null && prod.sellPriceGrosir > 0) {
      return Number(prod.sellPriceGrosir);
    }
    if (tier === 'MITRA' && prod.sellPriceMitra != null && prod.sellPriceMitra > 0) {
      return Number(prod.sellPriceMitra);
    }
    return retail;
  }, []);

  // Load Catalogs
  const loadCatalogs = useCallback(async () => {
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };

    fetch('/api/bengkel/service-types', { headers })
      .then(r => r.json())
      .then(data => Array.isArray(data) && setAvailableServices(data))
      .catch(console.error);

    fetch('/api/products', { headers })
      .then(r => r.json())
      .then(data => {
        const prods = Array.isArray(data) ? data : data.products || [];
        setAvailableProducts(prods);
      })
      .catch(console.error);

    fetch('/api/bengkel/mechanics', { headers })
      .then(r => r.json())
      .then(data => {
        if (Array.isArray(data)) {
          const sorted = [...data].sort((a, b) => (b.isPresentToday ? 1 : 0) - (a.isPresentToday ? 1 : 0));
          setAvailableMechanics(sorted);
        }
      })
      .catch(console.error);
  }, [token]);

  useEffect(() => {
    loadCatalogs();
  }, [loadCatalogs]);

  // Load Existing SPK if editing
  const loadExisting = useCallback(async () => {
    if (!id || !token) return;
    try {
      setLoading(true);
      const res = await fetch(`/api/bengkel/work-orders/${id}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setCurrentWorkOrder(data);
        setSpkNumber(data.spkNumber);
        setStatus(data.status);
        setVehiclePlate(data.vehiclePlate || data.vehicle?.plateNumber || '');
        setVehicleBrand(data.vehicleBrand || data.vehicle?.brand || '');
        setVehicleModel(data.vehicleModel || data.vehicle?.model || '');
        setVehicleType(data.vehicleType || data.vehicle?.vehicleType || 'MOTOR');
        setCurrentKm(data.currentKm ? String(data.currentKm) : (data.odometer ? String(data.odometer) : ''));
        setCustomerName(data.customerName || data.customer?.name || '');
        const rawPhone = data.customerPhone || data.customer?.phone || '';
        setCustomerPhone(rawPhone.startsWith('WALKIN-') ? '' : rawPhone);
        setPriceTier(data.priceTier || data.customer?.priceTier || 'UMUM');
        setComplaint(data.complaint || '');
        setNotes(data.notes || '');
        setServices(data.services || []);
        setParts(data.parts || []);
        setHasUnsavedHeaderChanges(false);
      } else {
        toast('Gagal memuat detail SPK', 'error');
      }
    } catch (e) {
      console.error(e);
      toast('Terjadi kesalahan saat memuat SPK', 'error');
    } finally {
      setLoading(false);
    }
  }, [id, token]);

  useEffect(() => {
    if (isEditing) loadExisting();
  }, [isEditing, loadExisting]);

  // Pre-fill from navigation state or URL query param (?plate=...&name=...&phone=...&tier=...)
  useEffect(() => {
    if (isEditing) return;

    if (navState) {
      if (navState.vehiclePlate) setVehiclePlate(navState.vehiclePlate.trim().toUpperCase());
      if (navState.customerName) setCustomerName(navState.customerName.trim());
      if (navState.customerPhone) {
        const rawPhone = navState.customerPhone.trim();
        setCustomerPhone(rawPhone.startsWith('WALKIN-') ? '' : rawPhone);
      }
      if (navState.priceTier) setPriceTier(navState.priceTier);
      if (navState.vehicleType) setVehicleType(navState.vehicleType);

      if (Array.isArray(navState.cartItems) && navState.cartItems.length > 0) {
        const srvItems = navState.cartItems
          .filter(i => i.type === 'SERVICE')
          .map(s => ({
            serviceTypeId: s.serviceTypeId,
            serviceName: s.name,
            qty: s.qty || 1,
            price: s.price,
            subtotal: s.price * (s.qty || 1),
            mechanicId: s.mechanicId || null
          }));
        const prtItems = navState.cartItems
          .filter(i => i.type === 'PART')
          .map(p => ({
            productId: p.productId || null,
            partName: p.name,
            qty: p.qty || 1,
            price: p.price,
            subtotal: p.price * (p.qty || 1)
          }));
        if (srvItems.length > 0) setServices(srvItems);
        if (prtItems.length > 0) setParts(prtItems);
      } else {
        if (Array.isArray(navState.services) && navState.services.length > 0) setServices(navState.services);
        if (Array.isArray(navState.parts) && navState.parts.length > 0) setParts(navState.parts);
      }
    }

    const qPlate = searchParams.get('plate');
    const qName = searchParams.get('name');
    const qPhone = searchParams.get('phone');
    const qTier = searchParams.get('tier');

    if (qPlate) setVehiclePlate(qPlate.trim().toUpperCase());
    if (qName) setCustomerName(qName.trim());
    if (qPhone) {
      const raw = qPhone.trim();
      setCustomerPhone(raw.startsWith('WALKIN-') ? '' : raw);
    }
    if (qTier) setPriceTier(qTier);

    const effectivePlate = (qPlate || navState?.vehiclePlate || '').trim().toUpperCase();
    if (effectivePlate && token) {
      fetch(`/api/bengkel/vehicles/history/${encodeURIComponent(effectivePlate)}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
        .then(r => r.json())
        .then(data => {
          if (data?.vehicle) {
            if (data.vehicle.brand) setVehicleBrand(prev => prev || data.vehicle.brand);
            if (data.vehicle.model) setVehicleModel(prev => prev || data.vehicle.model);
            if (data.vehicle.vehicleType) setVehicleType(prev => prev || data.vehicle.vehicleType);
            if (data.vehicle.customer) {
              if (data.vehicle.customer.name) setCustomerName(prev => prev || data.vehicle.customer.name);
              const rawCustPhone = data.vehicle.customer.phone || '';
              const cleanCustPhone = rawCustPhone.startsWith('WALKIN-') ? '' : rawCustPhone;
              if (cleanCustPhone) setCustomerPhone(prev => prev || cleanCustPhone);
              if (data.vehicle.customer.priceTier) setPriceTier(prev => prev === 'UMUM' ? data.vehicle.customer.priceTier : prev);
            }
          }
        })
        .catch(console.warn);
    }
  }, [isEditing, navState, searchParams, token]);

  // Save header changes in Edit Mode
  const handleSaveHeaderChanges = async (silent = false): Promise<boolean> => {
    if (!isEditing || !id || !token || isImmutable) return true;
    if (!vehiclePlate.trim()) {
      toast('Nomor Plat Kendaraan wajib diisi', 'warning');
      return false;
    }

    try {
      setSyncingItem(true);
      const res = await fetch(`/api/bengkel/work-orders/${id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          vehiclePlate: vehiclePlate.trim().toUpperCase(),
          vehicleBrand,
          vehicleModel,
          vehicleType,
          currentKm: currentKm ? parseInt(currentKm, 10) : null,
          customerName: customerName.trim() || 'Pelanggan Umum',
          customerPhone: customerPhone.trim() || null,
          priceTier,
          complaint,
          notes
        })
      });

      if (res.ok) {
        const updated = await res.json();
        setCurrentWorkOrder(updated);
        if (Array.isArray(updated.services)) setServices(updated.services);
        if (Array.isArray(updated.parts)) setParts(updated.parts);
        setHasUnsavedHeaderChanges(false);
        if (!silent) toast('Perubahan data SPK berhasil disimpan!', 'success');
        return true;
      } else {
        const err = await res.json().catch(() => ({}));
        toast(err.error || 'Gagal menyimpan perubahan SPK', 'error');
        return false;
      }
    } catch (e: any) {
      console.error(e);
      toast(e.message || 'Gagal menghubungi server', 'error');
      return false;
    } finally {
      setSyncingItem(false);
    }
  };

  // Switch Price Tier + recalculate all catalog items (and sync in edit mode)
  const handleChangePriceTier = async (newTier: string) => {
    if (isImmutable || newTier === priceTier) return;
    setPriceTier(newTier);

    if (isEditing && id && token) {
      // Langsung sinkronkan tier baru ke server agar subtotal jasa & part ikut terkalkulasi ulang secara akurat
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ priceTier: newTier })
        });
        if (res.ok) {
          const updated = await res.json();
          setCurrentWorkOrder(updated);
          if (Array.isArray(updated.services)) setServices(updated.services);
          if (Array.isArray(updated.parts)) setParts(updated.parts);
          toast(`Tarif SPK diperbarui ke tier ${newTier}`, 'info');
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal mengubah tier harga SPK', 'error');
        }
      } catch (e) {
        console.error(e);
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    // Create Mode: hitung ulang seluruh harga item katalog di state lokal
    setServices(prev =>
      prev.map(s => {
        if (!s.serviceTypeId) return s;
        const catalogSrv = availableServices.find(a => a.id === s.serviceTypeId);
        if (!catalogSrv) return s;
        const nextPrice = resolveServiceTierPrice(catalogSrv, newTier);
        const qty = s.qty || 1;
        return { ...s, price: nextPrice, subtotal: nextPrice * qty };
      })
    );
    setParts(prev =>
      prev.map(p => {
        if (!p.productId) return p;
        const catalogProd = availableProducts.find(a => a.id === p.productId);
        if (!catalogProd) return p;
        const qty = p.qty || 1;
        const nextPrice = resolveProductTierPrice(catalogProd, newTier, qty);
        return { ...p, price: nextPrice, subtotal: nextPrice * qty };
      })
    );
  };

  // Consistent Payment Modal Launcher (wajib shift aktif + auto-save header jika ada perubahan belum tersimpan)
  const openPaymentModal = async () => {
    if (!activeShift) {
      toast('Silakan buka shift kasir terlebih dahulu sebelum melayani pembayaran.', 'warning');
      return;
    }
    if (isEditing && hasUnsavedHeaderChanges) {
      const ok = await handleSaveHeaderChanges(true);
      if (!ok) return;
    }
    setShowPayModal(true);
  };

  // Keyboard navigation on Enter
  const handlePlateKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handlePlateBlur();
      brandInputRef.current?.focus();
      brandInputRef.current?.select();
    }
  };

  const handleBrandKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      modelInputRef.current?.focus();
      modelInputRef.current?.select();
    }
  };

  const handleSelectQuickBrand = (brand: string) => {
    if (isImmutable) return;
    setVehicleBrand(brand);
    if (isEditing) setHasUnsavedHeaderChanges(true);
    setTimeout(() => {
      modelInputRef.current?.focus();
      modelInputRef.current?.select();
    }, 50);
  };

  const handleModelKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      kmInputRef.current?.focus();
      kmInputRef.current?.select();
    }
  };

  const handleKmKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      customerNameInputRef.current?.focus();
      customerNameInputRef.current?.select();
    }
  };

  const handleCustomerNameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      customerPhoneInputRef.current?.focus();
      customerPhoneInputRef.current?.select();
    }
  };

  const handleCustomerPhoneKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isEditing && !isImmutable) {
        openPaymentModal();
      } else if (!isEditing) {
        handleSave(true);
      }
    }
  };

  // Lookup vehicle if typing plate number
  const handlePlateBlur = async () => {
    if (isEditing || !vehiclePlate.trim() || !token) return;
    try {
      const clean = vehiclePlate.trim().toUpperCase();
      const res = await fetch(`/api/bengkel/vehicles/history/${encodeURIComponent(clean)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        if (data.vehicle && (data.vehicle.id || data.vehicle.brand || data.vehicle.customer || data.vehicle.plateNumber)) {
          if (data.vehicle.brand) setVehicleBrand(data.vehicle.brand);
          if (data.vehicle.model) setVehicleModel(data.vehicle.model || '');
          if (data.vehicle.vehicleType) setVehicleType(data.vehicle.vehicleType || 'MOTOR');
          if (data.vehicle.customer) {
            if (data.vehicle.customer.name) {
              setCustomerName(prev => prev || data.vehicle.customer.name);
            }
            const raw = data.vehicle.customer.phone || '';
            const cleanPhone = raw.startsWith('WALKIN-') ? '' : raw;
            if (cleanPhone) {
              setCustomerPhone(prev => prev || cleanPhone);
            }
            if (data.vehicle.customer.priceTier && data.vehicle.customer.priceTier !== priceTier) {
              handleChangePriceTier(data.vehicle.customer.priceTier);
            }
          }
          toast(`Data kendaraan ${clean} ditemukan dari kunjungan sebelumnya`, 'info');
        }
      }
    } catch (e) {
      console.warn(e);
    }
  };

  // Add Service Item (sinkron langsung ke backend pada mode Edit)
  const handleAddService = async (serviceTypeId: string) => {
    if (isImmutable) return;
    const srv = availableServices.find(s => s.id === serviceTypeId);
    if (!srv) return;

    const price = resolveServiceTierPrice(srv, priceTier);
    const defaultMechId = availableMechanics[0]?.id || null;

    if (isEditing && id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/services`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            serviceTypeId: srv.id,
            serviceName: srv.name,
            qty: 1,
            mechanicId: defaultMechId
          })
        });
        if (res.ok) {
          toast(`Jasa "${srv.name}" ditambahkan ke SPK`, 'success');
          await loadExisting();
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal menambahkan jasa ke SPK', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server saat menambahkan jasa', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    setServices(prev => [
      ...prev,
      {
        serviceTypeId: srv.id,
        serviceName: srv.name,
        qty: 1,
        price,
        subtotal: price,
        mechanicId: defaultMechId
      }
    ]);
  };

  // Update mechanic on a service row
  const handleServiceMechanicChange = async (idx: number, mechId: number | null) => {
    if (isImmutable) return;
    const target = services[idx];
    if (!target) return;

    if (isEditing && id && target.id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/services/${target.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ mechanicId: mechId })
        });
        if (res.ok) {
          await loadExisting();
          toast('Mekanik jasa berhasil diperbarui', 'info');
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal memperbarui mekanik jasa', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    setServices(prev => prev.map((item, i) => i === idx ? { ...item, mechanicId: mechId } : item));
  };

  // Delete Service Item
  const handleDeleteService = async (idx: number) => {
    if (isImmutable) return;
    const target = services[idx];
    if (!target) return;

    if (isEditing && id && target.id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/services/${target.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          toast(`Jasa "${target.serviceName}" dihapus dari SPK`, 'info');
          await loadExisting();
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal menghapus jasa dari SPK', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    setServices(prev => prev.filter((_, i) => i !== idx));
  };

  // Add Part Item (dengan stock guard & sinkron langsung di Edit Mode)
  const handleAddPart = async (productId: number) => {
    if (isImmutable) return;
    const prod = availableProducts.find(p => p.id === productId);
    if (!prod) return;

    if ((prod.stock ?? 0) <= 0) {
      toast(`Stok "${prod.name}" sedang kosong (0). Lakukan kulakan/stok masuk terlebih dahulu.`, 'warning');
      return;
    }

    if (isEditing && id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/parts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            productId: prod.id,
            qty: 1
          })
        });
        if (res.ok) {
          toast(`Sparepart "${prod.name}" ditambahkan ke SPK & stok dipotong`, 'success');
          await Promise.all([loadExisting(), loadCatalogs()]);
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal menambahkan sparepart ke SPK', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server saat menambahkan sparepart', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    // Create Mode: cek stok total yang sudah masuk di keranjang SPK
    const alreadyInForm = parts
      .filter(p => p.productId === prod.id)
      .reduce((sum, p) => sum + (p.qty || 1), 0);
    if (alreadyInForm + 1 > prod.stock) {
      toast(`Stok "${prod.name}" tersisa ${prod.stock} pcs.`, 'warning');
      return;
    }

    const price = resolveProductTierPrice(prod, priceTier, 1);
    setParts(prev => [
      ...prev,
      {
        productId: prod.id,
        partName: prod.name,
        qty: 1,
        price,
        subtotal: price
      }
    ]);
  };

  // Add Custom / Non-Catalog Part
  const handleAddCustomPart = async () => {
    if (isImmutable) return;
    if (!customPartName.trim()) {
      toast('Nama sparepart wajib diisi', 'warning');
      return;
    }
    const price = Math.max(0, parseFloat(customPartPrice) || 0);

    if (isEditing && id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/parts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            productId: null,
            partName: customPartName.trim(),
            qty: 1,
            price
          })
        });
        if (res.ok) {
          toast(`Part manual "${customPartName.trim()}" ditambahkan ke SPK`, 'success');
          setCustomPartName('');
          setCustomPartPrice('');
          setShowCustomPartInput(false);
          await loadExisting();
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal menambahkan part manual', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    setParts(prev => [
      ...prev,
      {
        productId: null,
        partName: customPartName.trim(),
        qty: 1,
        price,
        subtotal: price
      }
    ]);
    setCustomPartName('');
    setCustomPartPrice('');
    setShowCustomPartInput(false);
  };

  // Update Part Qty
  const handleUpdatePartQty = async (idx: number, rawVal: string) => {
    if (isImmutable) return;
    const val = Math.max(1, parseInt(rawVal, 10) || 1);
    const target = parts[idx];
    if (!target || val === target.qty) return;

    if (isEditing && id && target.id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/parts/${target.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ qty: val })
        });
        if (res.ok) {
          await Promise.all([loadExisting(), loadCatalogs()]);
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal memperbarui kuantitas sparepart', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    // Create Mode: cek stok & recalc harga grosir jika melewati minQtyGrosir
    let nextPrice = target.price;
    if (target.productId) {
      const prod = availableProducts.find(p => p.id === target.productId);
      if (prod) {
        if (val > prod.stock) {
          toast(`Stok "${prod.name}" hanya tersisa ${prod.stock} pcs`, 'warning');
          return;
        }
        nextPrice = resolveProductTierPrice(prod, priceTier, val);
      }
    }

    setParts(prev => prev.map((item, i) => i === idx ? { ...item, qty: val, price: nextPrice, subtotal: val * nextPrice } : item));
  };

  // Delete Part Item
  const handleDeletePart = async (idx: number) => {
    if (isImmutable) return;
    const target = parts[idx];
    if (!target) return;

    if (isEditing && id && target.id && token) {
      try {
        setSyncingItem(true);
        const res = await fetch(`/api/bengkel/work-orders/${id}/parts/${target.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          toast(`Sparepart "${target.partName}" dihapus & stok dikembalikan`, 'info');
          await Promise.all([loadExisting(), loadCatalogs()]);
        } else {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Gagal menghapus sparepart', 'error');
        }
      } catch (e) {
        console.error(e);
        toast('Gagal menghubungi server', 'error');
      } finally {
        setSyncingItem(false);
      }
      return;
    }

    setParts(prev => prev.filter((_, i) => i !== idx));
  };

  // Totals Calculation
  const totalServices = services.reduce((sum, s) => sum + (s.subtotal || s.price || 0), 0);
  const totalParts = parts.reduce((sum, p) => sum + (p.subtotal || p.qty * p.price || 0), 0);
  const totalAmount = totalServices + totalParts;

  // Submit / Save New SPK (with optional immediate print)
  const handleSave = async (shouldPrint = true) => {
    if (!vehiclePlate.trim()) {
      toast('Nomor Plat Kendaraan wajib diisi', 'warning');
      return;
    }

    try {
      setLoading(true);
      const payload = {
        vehiclePlate: vehiclePlate.trim().toUpperCase(),
        vehicleBrand,
        vehicleModel,
        vehicleType,
        currentKm: currentKm ? parseInt(currentKm, 10) : null,
        customerName: customerName.trim() || 'Pelanggan Umum',
        customerPhone: customerPhone.trim() || null,
        priceTier,
        complaint,
        notes,
        services,
        parts
      };

      const res = await fetch('/api/bengkel/work-orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const created = await res.json();
        toast(`SPK ${created.spkNumber} berhasil dibuat!`, 'success');
        if (shouldPrint) {
          setCurrentWorkOrder(created);
          setSpkNumber(created.spkNumber);
          setNavigateToAfterPrint('/bengkel/board');
          setShowThermalReceipt(true);
        } else {
          navigate('/bengkel/board');
        }
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal menyimpan SPK', 'error');
      }
    } catch (e: any) {
      console.error(e);
      toast(e.message || 'Gagal menghubungi server', 'error');
    } finally {
      setLoading(false);
    }
  };

  // Cancel SPK (Batalkan SPK & restore stock otomatis via backend)
  const handleCancelWorkOrder = async () => {
    if (!id || !token || isImmutable) return;
    const confirmed = await confirmAlert(
      `Batalkan SPK #${spkNumber}?`,
      'Semua suku cadang yang telah dipotong pada SPK ini akan otomatis dikembalikan ke stok gudang.',
      'Ya, Batalkan SPK'
    );
    if (!confirmed.isConfirmed) return;

    try {
      setLoading(true);
      const res = await fetch(`/api/bengkel/work-orders/${id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          status: 'CANCELLED',
          cancelReason: 'Dibatalkan oleh kasir/pengguna'
        })
      });

      if (res.ok) {
        toast(`SPK ${spkNumber} berhasil dibatalkan dan stok sparepart telah dikembalikan`, 'success');
        setStatus('CANCELLED');
        await Promise.all([loadExisting(), loadCatalogs()]);
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal membatalkan SPK', 'error');
      }
    } catch (e) {
      console.error(e);
      toast('Terjadi kesalahan jaringan saat membatalkan SPK', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-3 sm:p-6 pb-48 sm:pb-20 bg-slate-50 min-h-screen">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4 sm:mb-6">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={() => navigate('/bengkel/board')}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center shrink-0 shadow-sm transition active:scale-95 cursor-pointer"
            title="Kembali ke Antrean SPK"
          >
            <ArrowLeft size={18} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base sm:text-2xl font-black text-slate-900 tracking-tight truncate">
                {isEditing ? `SPK #${spkNumber}` : 'Buat SPK Baru'}
              </h1>
              {isEditing && (
                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${status === 'PAID' || status === 'DELIVERED' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                  status === 'DONE' ? 'bg-indigo-50 text-indigo-700 border-indigo-200' :
                    status === 'IN_PROGRESS' || status === 'ASSIGNED' || status === 'WAITING_PARTS' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                      status === 'CANCELLED' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                        'bg-slate-100 text-slate-600 border-slate-200'
                  }`}>
                  {status}
                </span>
              )}
              {syncingItem && (
                <span className="text-[10px] font-bold text-purple-600 bg-purple-50 px-2 py-0.5 rounded-full border border-purple-200 animate-pulse">
                  Menyinkronkan...
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {isEditing ? `Estimasi Total: Rp ${totalAmount.toLocaleString('id-ID')}` : 'Input data kendaraan, keluhan servis, jasa & sparepart'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {isEditing && (status === 'PAID' || status === 'DELIVERED') && (
            <button
              onClick={() => setShowThermalReceipt(true)}
              className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-black text-white font-bold text-xs sm:text-sm rounded-xl shadow-md transition active:scale-95 cursor-pointer"
            >
              <Printer size={16} className="text-amber-400" />
              <span>Cetak Struk Kasir</span>
            </button>
          )}

          {isEditing && status === 'CANCELLED' && (
            <div className="w-full sm:w-auto flex items-center justify-center gap-2 px-3.5 py-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl font-bold text-xs">
              <XCircle size={15} className="text-rose-600 shrink-0" />
              <span>SPK DIBATALKAN</span>
            </div>
          )}

          {isEditing && !isImmutable && (
            <>
              <button
                type="button"
                onClick={() => handleSaveHeaderChanges(false)}
                disabled={loading || syncingItem}
                className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2.5 font-bold text-xs rounded-xl border transition active:scale-95 cursor-pointer disabled:opacity-50 ${hasUnsavedHeaderChanges
                  ? 'bg-purple-700 hover:bg-purple-800 text-white border-purple-700 shadow-md'
                  : 'bg-white hover:bg-purple-50 text-purple-700 border-purple-200 shadow-xs'
                  }`}
                title="Simpan perubahan informasi kendaraan, pelanggan, keluhan, & tier harga"
              >
                {hasUnsavedHeaderChanges ? <Save size={15} /> : <CheckCircle2 size={15} />}
                <span>{hasUnsavedHeaderChanges ? 'Simpan Perubahan*' : 'Simpan Perubahan'}</span>
              </button>
              <button
                type="button"
                onClick={handleCancelWorkOrder}
                disabled={loading || syncingItem}
                className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs rounded-xl shadow-xs transition active:scale-95 cursor-pointer disabled:opacity-50"
                title="Batalkan SPK ini dan kembalikan stok sparepart"
              >
                <XCircle size={15} className="text-rose-600" />
                <span>Batalkan SPK</span>
              </button>
              <button
                tabIndex={7}
                onClick={openPaymentModal}
                disabled={loading || syncingItem}
                className="flex-2 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs sm:text-sm rounded-xl shadow-md hover:shadow-lg transition active:scale-95 cursor-pointer disabled:opacity-50"
              >
                <CreditCard size={16} />
                <span>Proses Pembayaran</span>
              </button>
            </>
          )}

          {!isEditing && (
            <>
              <button
                type="button"
                onClick={() => handleSave(false)}
                disabled={loading}
                className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-4 py-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs sm:text-sm rounded-xl shadow-xs transition disabled:opacity-50 cursor-pointer active:scale-95"
              >
                <Save size={15} />
                <span>Simpan Saja</span>
              </button>
              <button
                type="button"
                onClick={() => handleSave(true)}
                disabled={loading}
                className="flex-2 sm:flex-none flex items-center justify-center gap-2 px-5 py-2.5 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md transition disabled:opacity-50 cursor-pointer active:scale-95"
              >
                <Printer size={16} />
                <span>Simpan &amp; Cetak SPK</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Data Kendaraan & Customer */}
        <div className="space-y-6">
          {/* Card Kendaraan */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm hover:shadow-md transition-shadow">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5 font-black text-slate-900 text-sm sm:text-base">
                <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                  <Car size={18} />
                </div>
                <span>Data Kendaraan</span>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200/60">
                Wajib Isi Plat
              </span>
            </div>

            <div className="space-y-4">
              {/* License Plate Hero Input */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                    <span>Nomor Plat Kendaraan</span>
                    <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[10px] text-slate-400">Tekan enter / tab untuk auto-cek</span>
                </div>
                <div className="relative flex items-center">
                  <div className="absolute left-3 flex items-center pointer-events-none text-slate-400">
                    <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-slate-900 text-white tracking-wider mr-1">
                      RI
                    </span>
                  </div>
                  <input
                    ref={plateInputRef}
                    tabIndex={1}
                    type="text"
                    disabled={isImmutable}
                    value={vehiclePlate}
                    onChange={(e) => {
                      setVehiclePlate(e.target.value.toUpperCase());
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    onBlur={handlePlateBlur}
                    onKeyDown={handlePlateKeyDown}
                    placeholder="Contoh: B 1234 ABC"
                    className="w-full pl-14 pr-10 py-2.5 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-base sm:text-lg font-black tracking-widest text-slate-900 uppercase placeholder:text-slate-400 placeholder:font-normal placeholder:tracking-normal outline-none transition-all shadow-2xs disabled:opacity-60"
                  />
                  {vehiclePlate.trim() && !isEditing && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={handlePlateBlur}
                      title="Cek Riwayat Kendaraan"
                      className="absolute right-2.5 p-1 rounded-lg hover:bg-slate-200/60 text-purple-600 transition-colors cursor-pointer"
                    >
                      <Sparkles size={16} />
                    </button>
                  )}
                </div>
              </div>

              {/* Jenis Kendaraan */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Jenis Kendaraan
                </label>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200/70">
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={isImmutable}
                    onClick={() => {
                      setVehicleType('MOTOR');
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer disabled:opacity-60 ${vehicleType === 'MOTOR'
                      ? 'bg-purple-700 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                      }`}
                  >
                    <Bike size={15} />
                    <span>Motor</span>
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={isImmutable}
                    onClick={() => {
                      setVehicleType('MOBIL');
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer disabled:opacity-60 ${vehicleType === 'MOBIL'
                      ? 'bg-purple-700 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                      }`}
                  >
                    <Car size={15} />
                    <span>Mobil</span>
                  </button>
                </div>
              </div>

              {/* Merk Kendaraan */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                    <span>Merk Kendaraan</span>
                  </label>
                  <span className="text-[10px] text-slate-400">Tekan enter / tab ke Model</span>
                </div>
                <div className="relative flex items-center">
                  <div className="absolute left-3 pointer-events-none text-slate-400">
                    <Tag size={15} />
                  </div>
                  <input
                    ref={brandInputRef}
                    tabIndex={2}
                    type="text"
                    disabled={isImmutable}
                    value={vehicleBrand}
                    onChange={(e) => {
                      setVehicleBrand(e.target.value);
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    onKeyDown={handleBrandKeyDown}
                    placeholder="Honda / Yamaha"
                    className="w-full pl-9 pr-3 py-2 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition-all shadow-2xs disabled:opacity-60"
                  />
                </div>
                <div className="flex items-center gap-1 mt-1.5 overflow-x-auto pb-0.5 scrollbar-none">
                  {(vehicleType === 'MOBIL'
                    ? ['Toyota', 'Daihatsu', 'Honda', 'Suzuki', 'Mitsubishi', 'Hyundai']
                    : ['Honda', 'Yamaha', 'Suzuki', 'Kawasaki', 'Vespa']
                  ).map(brand => (
                    <button
                      key={brand}
                      type="button"
                      tabIndex={-1}
                      disabled={isImmutable}
                      onClick={() => handleSelectQuickBrand(brand)}
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${vehicleBrand.toLowerCase() === brand.toLowerCase()
                        ? 'bg-purple-100 text-purple-900 border-purple-300 font-bold shadow-xs'
                        : 'bg-slate-100 hover:bg-purple-50 text-slate-600 hover:text-purple-700 border-slate-200'
                        }`}
                    >
                      {brand}
                    </button>
                  ))}
                </div>
              </div>

              {/* Model / Seri */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Model / Seri
                  </label>
                  <span className="text-[10px] text-slate-400">Tekan enter / tab ke Odometer</span>
                </div>
                <div className="relative flex items-center">
                  <div className="absolute left-3 pointer-events-none text-slate-400">
                    <Wrench size={15} />
                  </div>
                  <input
                    ref={modelInputRef}
                    tabIndex={3}
                    type="text"
                    disabled={isImmutable}
                    value={vehicleModel}
                    onChange={(e) => {
                      setVehicleModel(e.target.value);
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    onKeyDown={handleModelKeyDown}
                    placeholder={vehicleType === 'MOBIL' ? 'Avanza / Innova / Brio' : 'Vario 150 / Beat / NMAX'}
                    className="w-full pl-9 pr-3 py-2 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition-all shadow-2xs disabled:opacity-60"
                  />
                </div>
              </div>

              {/* Odometer (KM) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Odometer (KM)
                  </label>
                  <span className="text-[10px] text-slate-400">Tekan enter / tab ke Pelanggan</span>
                </div>
                <div className="relative flex items-center">
                  <div className="absolute left-3 pointer-events-none text-slate-400">
                    <Gauge size={16} />
                  </div>
                  <input
                    ref={kmInputRef}
                    tabIndex={4}
                    type="number"
                    disabled={isImmutable}
                    value={currentKm}
                    onChange={(e) => {
                      setCurrentKm(e.target.value);
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    onKeyDown={handleKmKeyDown}
                    placeholder="15400"
                    className="w-full pl-9 pr-12 py-2 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition-all shadow-2xs disabled:opacity-60"
                  />
                  <span className="absolute right-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    KM
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Card Customer & Price Tier */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm hover:shadow-md transition-shadow">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5 font-black text-slate-900 text-sm sm:text-base">
                <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                  <User size={18} />
                </div>
                <span>Data Pelanggan &amp; Tier</span>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                Opsional
              </span>
            </div>

            <div className="space-y-4">
              {/* Nama Pelanggan */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700">Nama Pelanggan</label>
                  {!isImmutable && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => {
                        setCustomerName('Pelanggan Walk-In');
                        if (isEditing) setHasUnsavedHeaderChanges(true);
                        customerPhoneInputRef.current?.focus();
                        customerPhoneInputRef.current?.select();
                      }}
                      className="text-[10px] font-bold text-purple-700 hover:text-purple-900 hover:underline cursor-pointer"
                    >
                      + Konsumen Umum
                    </button>
                  )}
                </div>
                <div className="relative flex items-center">
                  <div className="absolute left-3 pointer-events-none text-slate-400">
                    <User size={16} />
                  </div>
                  <input
                    ref={customerNameInputRef}
                    tabIndex={5}
                    type="text"
                    disabled={isImmutable}
                    value={customerName}
                    onChange={(e) => {
                      setCustomerName(e.target.value);
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    onKeyDown={handleCustomerNameKeyDown}
                    placeholder="Nama konsumen walk-in atau member"
                    className="w-full pl-9 pr-3 py-2 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition-all shadow-2xs disabled:opacity-60"
                  />
                </div>
              </div>

              {/* Nomor WhatsApp */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Nomor WhatsApp (Notifikasi SPK)
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3 pointer-events-none text-emerald-600 flex items-center gap-1 font-bold text-xs">
                    <Phone size={14} />
                    <span>+62</span>
                  </div>
                  <input
                    ref={customerPhoneInputRef}
                    tabIndex={6}
                    type="text"
                    disabled={isImmutable}
                    value={customerPhone}
                    onChange={(e) => {
                      let val = e.target.value.replace(/\D/g, '');
                      if (val.startsWith('62')) val = '0' + val.slice(2);
                      setCustomerPhone(val);
                      if (isEditing) setHasUnsavedHeaderChanges(true);
                    }}
                    onKeyDown={handleCustomerPhoneKeyDown}
                    placeholder="81234567890"
                    className="w-full pl-16 pr-3 py-2 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition-all shadow-2xs disabled:opacity-60"
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  Untuk update progres servis &amp; kirim nota digital via WA
                </p>
              </div>

              {/* Price Tier Segmented Control */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Price Tier (3-Tier Pricing)
                </label>
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200/70">
                  {[
                    { id: 'UMUM', label: 'UMUM', desc: 'Standar' },
                    { id: 'MITRA', label: 'MITRA', desc: 'Ojol/Mitra' },
                    { id: 'GROSIR', label: 'GROSIR', desc: 'Grosir/Bengkel' }
                  ].map(t => (
                    <button
                      key={t.id}
                      type="button"
                      disabled={isImmutable || syncingItem}
                      onClick={() => handleChangePriceTier(t.id)}
                      className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg transition-all cursor-pointer disabled:opacity-60 ${priceTier === t.id
                        ? 'bg-purple-700 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                        }`}
                    >
                      <span className="text-xs font-black leading-tight">{t.label}</span>
                      <span className={`text-[9px] leading-tight ${priceTier === t.id ? 'text-purple-200' : 'text-slate-400'}`}>
                        {t.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Keluhan & Catatan */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm hover:shadow-md transition-shadow space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5 font-black text-slate-900 text-sm sm:text-base">
                <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                  <FileText size={18} />
                </div>
                <span>Keluhan &amp; Catatan Servis</span>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-bold text-slate-700">Keluhan Konsumen</label>
                <span className="text-[10px] text-slate-400">Pilih cepat:</span>
              </div>

              {!isImmutable && (
                <div className="flex items-center gap-1 mb-2 overflow-x-auto pb-0.5">
                  {[
                    'Ganti Oli & Filter',
                    'Rem Bunyi Decit',
                    'Tarikan Berat',
                    'Servis Berkala',
                    'Mati Total',
                    'Getar di CVT'
                  ].map(tag => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setComplaint(prev => prev ? `${prev}, ${tag}` : tag);
                        if (isEditing) setHasUnsavedHeaderChanges(true);
                      }}
                      className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-100 hover:bg-purple-100 text-slate-600 hover:text-purple-700 border border-slate-200/80 transition-colors whitespace-nowrap cursor-pointer active:scale-95"
                    >
                      +{tag}
                    </button>
                  ))}
                </div>
              )}

              <textarea
                rows={3}
                disabled={isImmutable}
                value={complaint}
                onChange={(e) => {
                  setComplaint(e.target.value);
                  if (isEditing) setHasUnsavedHeaderChanges(true);
                }}
                placeholder="Contoh: Mesin bergetar saat tarikan awal, rem depan bunyi decit..."
                className="w-full p-3 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-medium text-slate-900 placeholder:text-slate-400 outline-none transition-all resize-none shadow-2xs disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Catatan Tambahan Internal
              </label>
              <textarea
                rows={2}
                disabled={isImmutable}
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                  if (isEditing) setHasUnsavedHeaderChanges(true);
                }}
                placeholder="Contoh: Bodi kiri ada baret halus, helm titip di resepsionis..."
                className="w-full p-3 bg-slate-50/70 border border-slate-300 focus:bg-white focus:border-purple-600 focus:ring-4 focus:ring-purple-500/10 rounded-xl text-xs sm:text-sm font-medium text-slate-900 placeholder:text-slate-400 outline-none transition-all resize-none shadow-2xs disabled:opacity-60"
              />
            </div>
          </div>
        </div>

        {/* Right 2 Columns: Jasa & Spareparts */}
        <div className="lg:col-span-2 space-y-6">
          {/* Card Jasa Servis */}
          <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 mb-4 border-b border-slate-100">
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <Wrench size={18} className="text-purple-600 shrink-0" />
                <span className="text-sm sm:text-base">Pekerjaan / Jasa Servis</span>
                <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full font-bold">
                  {services.length} Jasa
                </span>
              </div>

              {!isImmutable && (
                <div className="w-full sm:w-auto">
                  <select
                    disabled={syncingItem}
                    onChange={(e) => {
                      if (e.target.value) {
                        handleAddService(e.target.value);
                        e.target.value = '';
                      }
                    }}
                    className="w-full sm:w-auto px-3 py-2 sm:py-1.5 border border-slate-200 rounded-lg text-xs font-medium focus:ring-2 focus:ring-purple-500 focus:outline-none bg-slate-50/50 disabled:opacity-50"
                  >
                    <option value="">+ Tambah Jasa Katalog...</option>
                    {availableServices.map(s => {
                      const tierPrice = resolveServiceTierPrice(s, priceTier);
                      return (
                        <option key={s.id} value={s.id}>
                          {s.name} (Rp {tierPrice.toLocaleString('id-ID')})
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>

            {services.length === 0 ? (
              <div className="py-8 text-center text-slate-400 text-sm border border-dashed border-slate-200 rounded-lg">
                Belum ada jasa ditambahkan. Pilih dari katalog di atas.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-slate-600 text-xs">
                    <tr>
                      <th className="p-2.5 rounded-l-lg">Nama Jasa</th>
                      <th className="p-2.5">Mekanik yang Mengerjakan</th>
                      <th className="p-2.5 text-right">Biaya (Rp)</th>
                      {!isImmutable && <th className="p-2.5 rounded-r-lg text-center">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {services.map((s, idx) => (
                      <tr key={s.id || idx} className="hover:bg-slate-50/60">
                        <td className="p-2.5 font-medium text-slate-800">{s.serviceName}</td>
                        <td className="p-2.5">
                          <select
                            disabled={isImmutable || syncingItem}
                            value={s.mechanicId || ''}
                            onChange={(e) => {
                              const val = e.target.value ? parseInt(e.target.value, 10) : null;
                              handleServiceMechanicChange(idx, val);
                            }}
                            className="px-2 py-1 border border-slate-200 rounded text-xs focus:ring-1 focus:ring-purple-500 disabled:opacity-60"
                          >
                            <option value="">Pilih Mekanik...</option>
                            {availableMechanics.map(m => (
                              <option key={m.id} value={m.id}>
                                {m.isPresentToday ? '🟢 ' : ''}{m.name} {m.commissionRate != null ? (m.commissionType === 'FLAT' ? `(Rp ${Number(m.commissionRate).toLocaleString('id-ID')}/jasa)` : `(${Math.round(m.commissionRate <= 1 ? m.commissionRate * 100 : m.commissionRate)}% komisi)`) : ''} {m.isPresentToday ? '• Hadir' : ''}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-2.5 text-right font-semibold text-slate-900">
                          Rp {(s.subtotal || s.price).toLocaleString('id-ID')}
                        </td>
                        {!isImmutable && (
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              disabled={syncingItem}
                              onClick={() => handleDeleteService(idx)}
                              className="text-red-500 hover:text-red-700 p-1 disabled:opacity-40 cursor-pointer"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Card Sparepart */}
          <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 mb-4 border-b border-slate-100">
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <Package size={18} className="text-purple-600 shrink-0" />
                <span className="text-sm sm:text-base">Sparepart &amp; Suku Cadang</span>
                <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full font-bold">
                  {parts.length} Part
                </span>
              </div>

              {!isImmutable && (
                <div className="w-full sm:w-auto flex items-center gap-2">
                  <select
                    disabled={syncingItem}
                    onChange={(e) => {
                      if (e.target.value) {
                        handleAddPart(parseInt(e.target.value, 10));
                        e.target.value = '';
                      }
                    }}
                    className="w-full sm:w-auto px-3 py-2 sm:py-1.5 border border-slate-200 rounded-lg text-xs font-medium focus:ring-2 focus:ring-purple-500 focus:outline-none bg-slate-50/50 disabled:opacity-50"
                  >
                    <option value="">+ Dari Katalog Sparepart...</option>
                    {availableProducts.map(p => {
                      const tierPrice = resolveProductTierPrice(p, priceTier, 1);
                      const isEmpty = (p.stock ?? 0) <= 0;
                      return (
                        <option key={p.id} value={p.id} disabled={isEmpty}>
                          {p.name} ({isEmpty ? 'STOK HABIS' : `Stok: ${p.stock}`} | Rp {tierPrice.toLocaleString('id-ID')})
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    disabled={syncingItem}
                    onClick={() => setShowCustomPartInput(v => !v)}
                    className="px-2.5 py-1.5 rounded-lg border border-purple-200 bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs font-bold whitespace-nowrap transition cursor-pointer disabled:opacity-50"
                  >
                    + Part Manual
                  </button>
                </div>
              )}
            </div>

            {showCustomPartInput && !isImmutable && (
              <div className="mb-4 p-3 bg-purple-50/60 border border-purple-200 rounded-xl flex flex-wrap items-center gap-2 animate-fade-in">
                <input
                  type="text"
                  placeholder="Nama Sparepart (misal: Busi Iridium NGK)"
                  value={customPartName}
                  onChange={e => setCustomPartName(e.target.value)}
                  className="flex-1 min-w-[200px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-medium outline-none focus:border-purple-500"
                />
                <div className="relative w-36">
                  <span className="absolute left-2.5 top-1.5 text-xs text-slate-400 font-bold">Rp</span>
                  <input
                    type="number"
                    placeholder="Harga Satuan"
                    value={customPartPrice}
                    onChange={e => setCustomPartPrice(e.target.value)}
                    className="w-full pl-8 pr-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold outline-none focus:border-purple-500"
                  />
                </div>
                <button
                  type="button"
                  disabled={syncingItem}
                  onClick={handleAddCustomPart}
                  className="px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-lg text-xs cursor-pointer shadow-xs disabled:opacity-50"
                >
                  Tambahkan
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomPartInput(false)}
                  className="px-2.5 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer"
                >
                  Batal
                </button>
              </div>
            )}

            {parts.length === 0 ? (
              <div className="py-8 text-center text-slate-400 text-sm border border-dashed border-slate-200 rounded-lg">
                Belum ada sparepart digunakan pada SPK ini.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-slate-600 text-xs">
                    <tr>
                      <th className="p-2.5 rounded-l-lg">Nama Sparepart</th>
                      <th className="p-2.5 text-center">Qty</th>
                      <th className="p-2.5 text-right">Harga Satuan</th>
                      <th className="p-2.5 text-right">Subtotal</th>
                      {!isImmutable && <th className="p-2.5 rounded-r-lg text-center">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {parts.map((p, idx) => (
                      <tr key={p.id || idx} className="hover:bg-slate-50/60">
                        <td className="p-2.5 font-medium text-slate-800">{p.partName}</td>
                        <td className="p-2.5 text-center">
                          <input
                            type="number"
                            min="1"
                            disabled={isImmutable || syncingItem}
                            value={p.qty}
                            onChange={(e) => handleUpdatePartQty(idx, e.target.value)}
                            className="w-16 px-2 py-1 border border-slate-200 rounded text-center text-xs disabled:opacity-60"
                          />
                        </td>
                        <td className="p-2.5 text-right text-slate-600">
                          Rp {p.price.toLocaleString('id-ID')}
                        </td>
                        <td className="p-2.5 text-right font-semibold text-slate-900">
                          Rp {(p.subtotal || p.qty * p.price).toLocaleString('id-ID')}
                        </td>
                        {!isImmutable && (
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              disabled={syncingItem}
                              onClick={() => handleDeletePart(idx)}
                              className="text-red-500 hover:text-red-700 p-1 disabled:opacity-40 cursor-pointer"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Financial Summary Box */}
          <div className="bg-gradient-to-br from-purple-950 via-purple-900 to-indigo-950 text-white p-5 sm:p-7 rounded-2xl shadow-xl border border-purple-800/40 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-5">
            <div className="space-y-1.5">
              <div className="text-purple-300 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                Total Tagihan SPK
              </div>
              <div className="text-3xl sm:text-4xl font-black text-amber-300 tracking-tight">
                Rp {totalAmount.toLocaleString('id-ID')}
              </div>
              <div className="text-xs text-purple-200/90 flex flex-wrap gap-x-3 gap-y-1 pt-0.5">
                <span>Jasa: <b>Rp {totalServices.toLocaleString('id-ID')}</b></span>
                <span>•</span>
                <span>Part: <b>Rp {totalParts.toLocaleString('id-ID')}</b></span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full md:w-auto">
              {isEditing && (status === 'PAID' || status === 'DELIVERED') && (
                <button
                  type="button"
                  onClick={() => setShowThermalReceipt(true)}
                  className="w-full sm:w-auto px-5 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg transition active:scale-95 cursor-pointer"
                >
                  <Printer size={17} className="text-slate-950" />
                  Cetak Struk Kasir
                </button>
              )}

              {isEditing && !isImmutable && (
                <button
                  type="button"
                  disabled={loading || syncingItem}
                  onClick={openPaymentModal}
                  className="w-full sm:w-auto px-6 py-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 text-white font-black text-sm sm:text-base flex items-center justify-center gap-2.5 shadow-xl shadow-emerald-950/40 transition active:scale-95 cursor-pointer disabled:opacity-50"
                >
                  <CreditCard size={19} />
                  <span>Bayar Kasir Sekarang</span>
                </button>
              )}

              {isEditing && (
                <button
                  type="button"
                  onClick={() => setShowThermalReceipt(true)}
                  className="w-full sm:w-auto px-4 py-3 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <Printer size={16} />
                  <span>Struk Thermal</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="h-16 sm:h-8" aria-hidden="true" />

      {/* Modal Pembayaran Kasir Bengkel */}
      {showPayModal && (
        <BengkelCheckoutModal
          isOpen={showPayModal}
          onClose={() => setShowPayModal(false)}
          onSuccess={(completedOrder) => {
            setCurrentWorkOrder(completedOrder);
            setStatus(completedOrder.status || 'PAID');
            setShowPayModal(false);
            setShowThermalReceipt(true);
            loadExisting();
          }}
          subtotal={totalAmount}
          cartItems={[
            ...services.map(s => ({
              id: `srv-${s.id || s.serviceTypeId || s.serviceName}`,
              type: 'SERVICE',
              serviceTypeId: s.serviceTypeId,
              name: s.serviceName,
              price: s.price,
              qty: s.qty || 1,
              mechanicId: s.mechanicId,
              mechanicName: s.mechanicName || availableMechanics.find(m => m.id === s.mechanicId)?.name
            })),
            ...parts.map(p => ({
              id: `part-${p.id || p.productId || p.partName}`,
              type: 'PART',
              productId: p.productId,
              name: p.partName,
              price: p.price,
              qty: p.qty || 1
            }))
          ]}
          vehiclePlate={vehiclePlate || 'UMUM'}
          vehicleBrand={vehicleBrand}
          vehicleModel={vehicleModel}
          currentKm={currentKm}
          customerName={customerName || 'Konsumen Walk-In'}
          customerPhone={customerPhone || ''}
          priceTier={(priceTier as any) || 'UMUM'}
          vehicleType={(vehicleType as any) || 'MOTOR'}
          token={token}
          existingWorkOrderId={id}
          isDirectSale={false}
        />
      )}

      {/* Modal Cetak Struk Thermal */}
      {showThermalReceipt && (currentWorkOrder || (isEditing && id)) && (
        <WorkOrderReceiptPrinter
          workOrder={currentWorkOrder || {
            id,
            spkNumber,
            status,
            vehiclePlate,
            vehicleBrand,
            vehicleModel,
            vehicleType,
            customerName,
            customerPhone,
            services,
            parts,
            totalServices,
            totalParts,
            totalAmount,
            paidAmount: 0,
            createdAt: new Date().toISOString()
          }}
          onClose={() => {
            setShowThermalReceipt(false);
            if (navigateToAfterPrint) {
              const target = navigateToAfterPrint;
              setNavigateToAfterPrint(null);
              navigate(target);
            }
          }}
          autoPrint={true}
        />
      )}
    </div>
  );
};

export default WorkOrderForm;
