import React, { useState, useEffect, useContext, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Edit, Trash2, Map, List, LayoutGrid, Armchair, Clock, Users, Coffee, Lock, Play, Scissors, Check, CreditCard, X, Info, RefreshCw, Zap, Sparkles } from 'lucide-react';
import TableModal from './TableModal';
import CheckoutModal from './CheckoutModal';
import OpenShiftModal from './OpenShiftModal';
import SplitBillModal from './SplitBillModal';
import MoveMergeTableModal from './MoveMergeTableModal';
import { POSContext } from '../context/POSContext';
import useSocket from '../hooks/useSocket';

import { toast, confirmAlert, errorAlert } from '../utils/alert';
import { offlineDb } from '../db/offlineDb';

import { formatTableTitle, formatTableBadge } from '../utils/tableUtils';
import { useVertical } from '../context/VerticalContext';
import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  TABLE_CARD_SIZE,
  SNAP_GRID_PX,
  type TablePosition,
  type AlignmentGuide,
  resolveTableZone,
  getSortedZoneList,
  pctToPxX,
  pctToPxY,
  pxToPctX,
  pxToPctY,
  findOverlappingTableIds,
  computeSafeDisplayPositions,
  computeAutoArrangePositions,
  computeDragWithAlignment
} from '../utils/floorPlanLayout';

const TableView = () => {
  const navigate = useNavigate();
  const { profile } = useVertical();

  if (!profile.enableTables) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center min-h-[70vh] bg-slate-50/50">
        <div className="w-16 h-16 rounded-3xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center mb-4 shadow-sm">
          <LayoutGrid size={32} />
        </div>
        <h2 className="text-xl font-black text-slate-800">Manajemen Meja Dine-In Tidak Aktif</h2>
        <p className="text-sm text-slate-500 max-w-md mt-2 mb-6 leading-relaxed">
          Bisnis vertikal Anda <strong>({profile.displayName})</strong> menggunakan alur transaksi langsung (Fast Checkout/Retail) tanpa pemesanan meja makan.
        </p>
        <button 
          onClick={() => navigate('/pos')}
          className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-md transition-all active:scale-95 cursor-pointer"
        >
          Buka Kasir POS
        </button>
      </div>
    );
  }

  const [tables, setTables] = useState<any[]>([]);
  const [activeOrders, setActiveOrders] = useState<any[]>([]);
  const [offlinePendingTableIds, setOfflinePendingTableIds] = useState<Set<number>>(new Set());
  const [viewMode, setViewMode] = useState<'grid' | 'map' | 'list'>(() => {
    const saved = localStorage.getItem('codepos_table_view_mode');
    if (saved === 'grid' || saved === 'map' || saved === 'list') return saved;
    return window.innerWidth < 768 ? 'grid' : 'map';
  });

  const handleViewModeChange = (mode: 'grid' | 'map' | 'list') => {
    setViewMode(mode);
    localStorage.setItem('codepos_table_view_mode', mode);
  };
  const [selectedArea, setSelectedArea] = useState<string>('Semua');
  const [loading, setLoading] = useState(true);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedTable, setSelectedTable] = useState<any>(null);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [selectedOrderToPay, setSelectedOrderToPay] = useState<any>(null);
  const [isOpenShiftOpen, setIsOpenShiftOpen] = useState(false);

  // Split bill states
  const [isSplitOpen, setIsSplitOpen] = useState(false);
  const [splitTableId, setSplitTableId] = useState<number | null>(null);
  const [splitTableName, setSplitTableName] = useState('');
  const [splitActiveOrders, setSplitActiveOrders] = useState<any[]>([]);

  const posContext = useContext(POSContext);
  const socket = useSocket();

  const [isEditMode, setIsEditMode] = useState(false);
  const [tempPositions, setTempPositions] = useState<TablePosition[]>([]);
  const [positionHistory, setPositionHistory] = useState<TablePosition[][]>([]);
  const [selectedEditId, setSelectedEditId] = useState<number | null>(null);
  const [activeGuides, setActiveGuides] = useState<AlignmentGuide[]>([]);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [actionTable, setActionTable] = useState<any>(null);
  const [checkedItems, setCheckedItems] = useState<{ [key: string]: boolean }>({});
  const [isMoveMergeOpen, setIsMoveMergeOpen] = useState(false);
  const [moveMergeSourceTable, setMoveMergeSourceTable] = useState<any>(null);
  const [mapZoom, setMapZoom] = useState<number>(() => (typeof window !== 'undefined' && window.innerWidth < 768 ? 0.65 : 0.95));
  
  const toggleItemCheck = (key: string) => {
    setCheckedItems(prev => ({ ...prev, [key]: !prev[key] }));
  };
  
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef({ mouseX: 0, mouseY: 0, pxX: 0, pxY: 0 });

  const safeDisplayMap = React.useMemo(() => computeSafeDisplayPositions(tables), [tables]);
  const editOverlapIds = React.useMemo(
    () => (isEditMode ? findOverlappingTableIds(tempPositions) : new Set<number>()),
    [isEditMode, tempPositions]
  );

  const pushPositionHistory = (snapshot: TablePosition[]) => {
    setPositionHistory((prev) => [...prev.slice(-14), snapshot.map((p) => ({ ...p }))]);
  };

  const handleUndoLayout = () => {
    setPositionHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setTempPositions(last);
      return prev.slice(0, -1);
    });
  };

  const startEditMode = () => {
    setIsEditMode(true);
    setSelectedEditId(null);
    setPositionHistory([]);
    setActiveGuides([]);
    const initial: TablePosition[] = tables.map((t) => {
      const safe = safeDisplayMap.get(t.id);
      return safe ? { ...safe } : { id: t.id, posX: 4, posY: 4 };
    });
    setTempPositions(initial);
  };

  // 1-Klik Rapikan Posisi Otomatis (Per Zona, Grid Rapi, atau Bentuk U)
  const handleAutoArrange = (preset: 'zones' | 'grid' | 'u-shape' = 'zones') => {
    if (!isEditMode) {
      startEditMode();
    } else {
      pushPositionHistory(tempPositions);
    }
    const total = tables.length;
    if (total === 0) return;

    const newPositions = computeAutoArrangePositions(tables, preset);
    setTempPositions(newPositions);
    setActiveGuides([]);
    const label = preset === 'zones' ? 'Per Zona' : preset === 'grid' ? 'Grid' : 'Bentuk U';
    toast(`Posisi meja dirapikan (${label}) tanpa tabrakan! Klik "Simpan Posisi" untuk menyimpan.`, 'success');
  };

  const handleCancelLayout = () => {
    setIsEditMode(false);
    setTempPositions([]);
    setPositionHistory([]);
    setSelectedEditId(null);
    setActiveGuides([]);
  };

  const handleSaveLayout = async () => {
    if (editOverlapIds.size > 0) {
      toast('Masih ada meja yang saling bertumpuk (berwarna merah). Geser atau klik "Susun per Zona" sebelum menyimpan.', 'error');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/tables/layout', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({ layouts: tempPositions })
      });
      if (res.ok) {
        toast('Tata letak meja berhasil disimpan!', 'success');
        setIsEditMode(false);
        setPositionHistory([]);
        setSelectedEditId(null);
        setActiveGuides([]);
        fetchData();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal menyimpan tata letak', 'error');
      }
    } catch (err) {
      console.error(err);
      toast('Terjadi kesalahan koneksi', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleMouseDown = (e: React.MouseEvent, tableId: number) => {
    if (!isEditMode) return;
    e.preventDefault();
    const tablePos = tempPositions.find(p => p.id === tableId);
    if (!tablePos) return;

    pushPositionHistory(tempPositions);
    setSelectedEditId(tableId);
    setDraggedId(tableId);
    dragStart.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      pxX: pctToPxX(tablePos.posX),
      pxY: pctToPxY(tablePos.posY)
    };
  };

  const handleTouchStart = (e: React.TouchEvent, tableId: number) => {
    if (!isEditMode || e.touches.length === 0) return;
    const touch = e.touches[0];
    const tablePos = tempPositions.find(p => p.id === tableId);
    if (!tablePos) return;

    pushPositionHistory(tempPositions);
    setSelectedEditId(tableId);
    setDraggedId(tableId);
    dragStart.current = {
      mouseX: touch.clientX,
      mouseY: touch.clientY,
      pxX: pctToPxX(tablePos.posX),
      pxY: pctToPxY(tablePos.posY)
    };
  };

  const applyZoomedDragDelta = (clientX: number, clientY: number) => {
    if (draggedId === null) return;
    const zoomScale = mapZoom > 0 ? mapZoom : 1;
    const deltaCanvasX = (clientX - dragStart.current.mouseX) / zoomScale;
    const deltaCanvasY = (clientY - dragStart.current.mouseY) / zoomScale;

    const rawPxX = dragStart.current.pxX + deltaCanvasX;
    const rawPxY = dragStart.current.pxY + deltaCanvasY;

    const others = tempPositions.filter((p) => p.id !== draggedId);
    const { posX, posY, guides } = computeDragWithAlignment(rawPxX, rawPxY, others);
    setActiveGuides(guides);
    setTempPositions((prev) => prev.map((p) => (p.id === draggedId ? { ...p, posX, posY } : p)));
  };

  const handleMouseMove = (e: MouseEvent) => {
    applyZoomedDragDelta(e.clientX, e.clientY);
  };

  const handleTouchMove = (e: TouchEvent) => {
    if (draggedId === null || e.touches.length === 0) return;
    e.preventDefault();
    const touch = e.touches[0];
    applyZoomedDragDelta(touch.clientX, touch.clientY);
  };

  const handleMouseUp = () => {
    setDraggedId(null);
    setActiveGuides([]);
  };

  const handleTouchEnd = () => {
    setDraggedId(null);
    setActiveGuides([]);
  };

  useEffect(() => {
    if (draggedId !== null) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      window.addEventListener('touchmove', handleTouchMove, { passive: false });
      window.addEventListener('touchend', handleTouchEnd);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [draggedId, mapZoom, tempPositions]);

  // Keyboard arrow nudge untuk presisi posisi meja terpilih saat Edit Mode
  useEffect(() => {
    if (!isEditMode || selectedEditId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const step = e.shiftKey ? SNAP_GRID_PX * 2 : SNAP_GRID_PX;
      setTempPositions((prev) =>
        prev.map((p) => {
          if (p.id !== selectedEditId) return p;
          let x = pctToPxX(p.posX);
          let y = pctToPxY(p.posY);
          if (e.key === 'ArrowLeft') x -= step;
          if (e.key === 'ArrowRight') x += step;
          if (e.key === 'ArrowUp') y -= step;
          if (e.key === 'ArrowDown') y += step;
          return { ...p, posX: pxToPctX(x), posY: pxToPctY(y) };
        })
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEditMode, selectedEditId]);

  const handleTableClick = (table: any) => {
    if (isEditMode) return;
    setActionTable(table);
  };

  const fetchData = async () => {
    try {
      // Periksa pending orders di database offline lokal
      try {
        const pending = await offlineDb.getPendingOrders();
        const pendingIds = new Set(pending.filter(p => p.tableId).map(p => Number(p.tableId)));
        setOfflinePendingTableIds(pendingIds);
      } catch (dbErr) {
        console.warn('Error reading offlineDb in TableView:', dbErr);
      }

      const [resTables, resOrders] = await Promise.all([
        fetch('/api/tables', { headers: { Authorization: `Bearer ${posContext?.token}` } }),
        fetch('/api/orders?active=true', { headers: { Authorization: `Bearer ${posContext?.token}` } })
      ]);
      if (resTables.ok) {
        setTables(await resTables.json());
      } else {
        const cached = await offlineDb.getCachedTables();
        if (cached && cached.length > 0) setTables(cached);
      }
      if (resOrders.ok) setActiveOrders(await resOrders.json());
    } catch (err) {
      console.warn('Network error or offline mode in TableView, loading from cache:', err);
      try {
        const cached = await offlineDb.getCachedTables();
        if (cached && cached.length > 0) setTables(cached);
      } catch (_) {}
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (posContext?.token) {
      fetchData();
    }
  }, [posContext?.token]);

  useEffect(() => {
    socket.on('order:new', fetchData);
    socket.on('order:void', fetchData);
    socket.on('order:paid', fetchData);
    socket.on('kds:statusChanged', fetchData);

    return () => {
      socket.off('order:new', fetchData);
      socket.off('order:void', fetchData);
      socket.off('order:paid', fetchData);
      socket.off('kds:statusChanged', fetchData);
    };
  }, [socket]);

  const handleDelete = async (id: number) => {
    const confirmResult = await confirmAlert('Konfirmasi', 'Apakah Anda yakin ingin menghapus meja ini?');
    if (!confirmResult.isConfirmed) return;
    try {
      const res = await fetch(`/api/tables/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        fetchData();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal menghapus meja', 'error');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleClearTable = async (tableId: number, tableNo: string) => {
    const confirmResult = await confirmAlert(
      'Kosongkan Meja',
      `Apakah Anda yakin ingin mengosongkan Meja ${tableNo}? Semua pesanan aktif pada meja ini akan ditandai selesai/disajikan.`
    );
    if (!confirmResult.isConfirmed) return;

    try {
      setLoading(true);
      const res = await fetch(`/api/tables/${tableId}/clear`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        }
      });
      if (res.ok) {
        toast(`Meja ${tableNo} berhasil dikosongkan!`, 'success');
        setActionTable(null);
        fetchData();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal mengosongkan meja', 'error');
      }
    } catch (err) {
      console.error(err);
      toast('Terjadi kesalahan koneksi', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleReleaseTable = async (orderIdStr: string | number) => {
    try {
      const ids = String(orderIdStr).split(',').map(id => Number(id.trim())).filter(id => !isNaN(id));
      setLoading(true);
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${posContext?.token}`
      };
      
      await Promise.all(ids.map(id => 
        fetch(`/api/kds/${id}/status`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ kdsStatus: 'Served' })
        })
      ));
      
      toast('Meja berhasil dikosongkan!', 'success');
      fetchData();
    } catch (err) {
      console.error(err);
      toast('Gagal mengosongkan meja.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (data: any) => {
    const isEdit = !!selectedTable;
    const url = isEdit ? `/api/tables/${selectedTable.id}` : '/api/tables';

    try {
      const res = await fetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify(data)
      });
      if (res.ok) {
        setIsModalOpen(false);
        fetchData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const isOrderOnTable = (order: any, tableId: number): boolean => {
    if (order.tableId === tableId) return true;
    if (order.joinedTableIds) {
      try {
        const ids = typeof order.joinedTableIds === 'string' ? JSON.parse(order.joinedTableIds) : order.joinedTableIds;
        if (Array.isArray(ids) && ids.includes(tableId)) return true;
      } catch (e) {}
    }
    return false;
  };

  const getOrderJoinedTableInfo = (order: any) => {
    if (!order) return null;
    const allTableIds: number[] = [];
    if (order.tableId) allTableIds.push(order.tableId);
    if (order.joinedTableIds) {
      try {
        const ids = typeof order.joinedTableIds === 'string' ? JSON.parse(order.joinedTableIds) : order.joinedTableIds;
        if (Array.isArray(ids)) {
          ids.forEach((id: number) => {
            if (!allTableIds.includes(Number(id))) allTableIds.push(Number(id));
          });
        }
      } catch (e) {}
    }
    if (allTableIds.length <= 1) return null;

    const linkedTables = tables.filter(t => allTableIds.includes(t.id));
    const tableNos = linkedTables.map(t => `#${t.tableNo}`).join(' + ');
    const totalCapacity = linkedTables.reduce((sum, t) => sum + (t.capacity || 0), 0);

    return {
      tableCount: allTableIds.length,
      allTableIds,
      displayString: tableNos,
      totalCapacity
    };
  };

  const getTableActiveOrder = (tableId: number) => {
    const tableOrders = activeOrders.filter(o => isOrderOnTable(o, tableId));
    if (tableOrders.length === 0) return null;

    const pendingOrders = tableOrders.filter(o => o.status === 'Pending');

    if (pendingOrders.length > 0) {
      if (pendingOrders.length === 1) {
        const normalizedItems = (pendingOrders[0].items || []).map((item: any) => ({
          ...item,
          product: item.product || { id: item.productId, name: item.product?.name || 'Menu' }
        }));
        return {
          ...pendingOrders[0],
          items: normalizedItems,
          joinedInfo: getOrderJoinedTableInfo(pendingOrders[0])
        };
      }

      // Combine multiple pending orders
      const mergedItemsObj: { [key: number]: any } = {};
      let subtotal = 0;
      let tax = 0;
      let serviceCharge = 0;
      let total = 0;

      pendingOrders.forEach(order => {
        subtotal += order.subtotal;
        tax += order.tax;
        serviceCharge += order.serviceCharge;
        total += order.total;

        (order.items || []).forEach((item: any) => {
          const existing = mergedItemsObj[item.productId];
          if (existing) {
            existing.qty += item.qty;
            existing.subtotal += item.subtotal;
            if (item.notes) {
              existing.notes = existing.notes ? `${existing.notes}, ${item.notes}` : item.notes;
            }
          } else {
            mergedItemsObj[item.productId] = {
              ...item,
              product: item.product || { id: item.productId, name: item.product?.name || 'Menu' }
            };
          }
        });
      });

      const mergedItems = Object.values(mergedItemsObj);
      const commaSeparatedIds = pendingOrders.map(o => o.id).join(',');

      return {
        id: commaSeparatedIds,
        orderNumber: `Combined (${pendingOrders.length} Pesanan)`,
        customerName: pendingOrders[0].customerName,
        customerPhone: pendingOrders[0].customerPhone || '',
        customerId: pendingOrders[0].customerId,
        tableId: pendingOrders[0].tableId,
        joinedTableIds: pendingOrders[0].joinedTableIds,
        joinedInfo: getOrderJoinedTableInfo(pendingOrders[0]),
        subtotal,
        tax,
        serviceCharge,
        total,
        items: mergedItems,
        createdAt: pendingOrders[0].createdAt,
        status: 'Pending',
        kdsStatus: pendingOrders.every(o => o.kdsStatus === 'Served') ? 'Served' : 'Cooking'
      };
    } else {
      const normalizedItems = (tableOrders[0].items || []).map((item: any) => ({
        ...item,
        product: item.product || { id: item.productId, name: item.product?.name || 'Menu' }
      }));
      return {
        ...tableOrders[0],
        status: 'Paid',
        items: normalizedItems,
        joinedInfo: getOrderJoinedTableInfo(tableOrders[0])
      };
    }
  };

  // 3 states: empty | cooking (Pending/Cooking/Ready) | served (Served)
  const getTableStatus = (tableId: number): 'empty' | 'cooking' | 'served' => {
    const tableOrders = activeOrders.filter(o => isOrderOnTable(o, tableId));
    if (tableOrders.length === 0) return 'empty';
    const allServed = tableOrders.every(o => o.kdsStatus === 'Served');
    return allServed ? 'served' : 'cooking';
  };

  const formatCurrency = (val: number) => `Rp ${val.toLocaleString('id-ID')}`;

  const getWaitTime = (createdAt: string) => {
    const mins = Math.floor((new Date().getTime() - new Date(createdAt).getTime()) / 60000);
    return `${mins} mnt`;
  };

  const isShiftRequired = posContext?.user?.role === 'Kasir' || posContext?.user?.role === 'Admin';
  const hasActiveShift = posContext?.activeShift !== null;

  if (isShiftRequired && !hasActiveShift) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-slate-50/50 p-6 text-center min-h-[500px]">
        <div className="max-w-md w-full bg-white p-8 rounded-3xl border border-slate-200/80 shadow-lg flex flex-col items-center">
          <div className="w-16 h-16 rounded-full bg-indigo-50 flex items-center justify-center text-indigo-600 mb-6 border border-indigo-100">
            <Lock size={28} className="animate-pulse" />
          </div>
          <h3 className="text-lg font-bold text-slate-800">Shift Belum Dibuka</h3>
          <p className="text-xs text-slate-400 mt-2 leading-relaxed">
            Untuk mulai melayani transaksi penjualan di kasir, Anda harus membuka shift baru dan memasukkan saldo modal laci awal terlebih dahulu.
          </p>
          <button 
            className="w-full btn btn-primary mt-6 py-3 rounded-xl font-bold text-sm shadow-md hover:scale-[1.02] transition-all flex items-center justify-center gap-2"
            onClick={() => setIsOpenShiftOpen(true)}
          >
            <Play size={16} /> Buka Shift Kasir Sekarang
          </button>
        </div>

        <OpenShiftModal 
          isOpen={isOpenShiftOpen} 
          onClose={() => setIsOpenShiftOpen(false)} 
          onSuccess={() => posContext?.fetchActiveShift()} 
          mode="open" 
        />
      </div>
    );
  }

  // Pengelompokan tab zona ruangan yang rapi (Indoor, VIP, Outdoor, Bar, dll.)
  const areas = getSortedZoneList(tables);

  // Filter tables by currently selected zone tab
  const filteredTables = tables.filter(table => {
    const tableZone = resolveTableZone(table);
    return selectedArea === 'Semua' || tableZone === selectedArea;
  });

  return (
    <div className="p-3 sm:p-6 pb-52 sm:pb-16 w-full flex flex-col gap-3.5 sm:gap-4">
      {/* HEADER / ACTION TOOLBAR */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 shrink-0">
        <div>
          <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 text-slate-800">
            <Armchair className="text-primary" size={24} /> Manajemen Meja & Area
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">Pantau status pesanan, sisa bill meja, dan tata letak secara real-time.</p>
        </div>

        <div className="flex items-center gap-2.5 w-full sm:w-auto justify-between sm:justify-end">
          {/* Segmented View Mode Controls */}
          <div className="flex bg-slate-100 p-1 rounded-2xl border border-slate-200/80 shadow-inner flex-1 sm:flex-initial">
            <button
              type="button"
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                viewMode === 'grid'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              onClick={() => handleViewModeChange('grid')}
              title="Tampilan Grid Kartu Meja"
            >
              <LayoutGrid size={14} /> <span>Grid</span>
            </button>
            <button
              type="button"
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                viewMode === 'map'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              onClick={() => handleViewModeChange('map')}
              title="Tampilan Denah Visual 2D"
            >
              <Map size={14} /> <span>Denah</span>
            </button>
            <button
              type="button"
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                viewMode === 'list'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              onClick={() => handleViewModeChange('list')}
              title="Tampilan Tabel Data"
            >
              <List size={14} /> <span>Tabel</span>
            </button>
          </div>

          {/* Tambah Meja Button */}
          <button 
            type="button"
            className="btn btn-primary shadow-sm hover:shadow-md transition-all py-2 px-3.5 sm:px-4 text-xs font-bold flex items-center justify-center gap-1.5 active:scale-95 whitespace-nowrap rounded-2xl shrink-0" 
            onClick={() => { setSelectedTable(null); setIsModalOpen(true); }}
          >
            <Plus size={16} /> <span>Tambah Meja</span>
          </button>
        </div>
      </div>

      <div className="card flex-initial md:flex-1 flex flex-col p-0 border border-gray-200 shadow-sm rounded-2xl shrink-0 overflow-hidden">
        {isEditMode ? (
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 bg-gradient-to-r from-indigo-50 to-purple-50 border-b border-indigo-200/80 p-3 sm:px-4 sm:py-3 w-full justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-600 animate-ping"></span>
              <span className="text-xs font-bold text-indigo-950">
                Mode Edit Presisi: Geser meja, atau klik meja &amp; pakai panah keyboard (↑↓←→).
              </span>
              {editOverlapIds.size > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-700 border border-rose-300">
                  {editOverlapIds.size} meja bertumpuk!
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end shrink-0">
              {positionHistory.length > 0 && (
                <button
                  type="button"
                  onClick={handleUndoLayout}
                  className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs shadow-sm transition-all cursor-pointer"
                  title="Urungkan perubahan posisi terakhir"
                >
                  Undo
                </button>
              )}
              <button
                type="button"
                className="flex-1 sm:flex-initial px-3 py-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-100 text-indigo-700 font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                onClick={() => handleAutoArrange('zones')}
                title="1-Klik susun meja terkelompok rapi per Zona (Indoor, VIP, Outdoor, Bar)"
              >
                <Sparkles size={13} className="text-indigo-600" />
                <span>Susun per Zona</span>
              </button>
              <button 
                type="button" 
                className="flex-1 sm:flex-initial px-3 py-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-100 text-indigo-700 font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                onClick={() => handleAutoArrange('grid')}
                title="1-Klik ratakan semua meja menjadi baris & kolom rapi"
              >
                <Zap size={13} className="text-amber-500 fill-amber-500" />
                <span>Ratakan Grid</span>
              </button>
              <button 
                type="button" 
                className="flex-1 sm:flex-initial px-3 py-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-100 text-indigo-700 font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                onClick={() => handleAutoArrange('u-shape')}
                title="1-Klik susun meja mengitari tepi ruangan"
              >
                <LayoutGrid size={13} />
                <span>Bentuk U</span>
              </button>
              <button 
                type="button" 
                className="px-3.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs shadow-sm transition-all cursor-pointer" 
                onClick={handleCancelLayout}
              >
                Batal
              </button>
              <button 
                type="button" 
                disabled={editOverlapIds.size > 0}
                className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs shadow-sm transition-all active:scale-95 flex items-center gap-1.5 cursor-pointer" 
                onClick={handleSaveLayout}
              >
                <Check size={14} />
                <span>Simpan Posisi</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col lg:flex-row justify-between lg:items-center gap-2.5 p-3 sm:px-4 sm:py-3 border-b border-gray-200 bg-white">
            {/* Area Classification Tabs (Horizontally scrollable with smooth touch, no scrollbar) */}
            <div 
              className="flex items-center gap-1.5 overflow-x-auto pb-1 max-w-full no-scrollbar flex-1 min-w-0 pr-2"
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            >
              {areas.map(area => {
                const count = tables.filter(t => {
                  const tZone = resolveTableZone(t);
                  return area === 'Semua' || tZone === area;
                }).length;
                const isActive = selectedArea === area;
                return (
                  <button
                    key={area}
                    onClick={() => setSelectedArea(area)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap flex items-center gap-1.5 ${
                      isActive 
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-200' 
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                    }`}
                  >
                    <span>{area}</span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${isActive ? 'bg-indigo-500 text-indigo-50' : 'bg-slate-200 text-slate-500'}`}>{count}</span>
                  </button>
                );
              })}
            </div>

            {/* Status Legends */}
            <div className="flex items-center gap-2 text-[11px] font-semibold shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-slate-100 justify-start lg:justify-end">
              <span className="flex items-center gap-1.5 text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200/70">
                <span className="w-2 h-2 rounded-full bg-emerald-500"></span> Kosong
              </span>
              <span className="flex items-center gap-1.5 text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200/70">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span> Diproses
              </span>
              <span className="flex items-center gap-1.5 text-blue-700 bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200/70">
                <span className="w-2 h-2 rounded-full bg-blue-500"></span> Disajikan
              </span>
            </div>
          </div>
        )}

        {loading ? (
          <div className="p-12 flex flex-col items-center justify-center text-gray-400">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mb-4"></div>
            <p className="font-semibold">Menyinkronkan status meja...</p>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="p-3 sm:p-5 bg-slate-50/70 w-full">
            {filteredTables.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-slate-400 w-full">
                <Armchair size={48} className="text-slate-300 mb-3" />
                <p className="font-semibold text-sm">Tidak ada meja di area "{selectedArea}"</p>
                <p className="text-xs text-slate-400 mt-1">Anda bisa menambahkan meja baru ke area ini dengan tombol di atas.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
                {filteredTables.map(table => {
                  const activeOrder = getTableActiveOrder(table.id);
                  const tableStatus = getTableStatus(table.id);
                  const isOccupied = tableStatus !== 'empty';
                  const isPaid = activeOrder && activeOrder.status === 'Paid';
                  const isServed = tableStatus === 'served';

                  return (
                    <div 
                      key={table.id}
                      className={`rounded-2xl border bg-white p-3.5 sm:p-4 flex flex-col justify-between gap-3 transition-all shadow-sm hover:shadow-md ${
                        !isOccupied 
                          ? 'border-slate-200/90 hover:border-indigo-300' 
                          : isPaid
                          ? 'border-emerald-300 bg-emerald-50/20'
                          : isServed
                          ? 'border-blue-300 bg-blue-50/20'
                          : 'border-amber-300 bg-amber-50/20'
                      }`}
                    >
                      {/* Card Header: Table No, Area, Capacity & Status Badge */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className={`w-11 h-11 rounded-2xl flex flex-col items-center justify-center font-black shadow-inner shrink-0 ${
                            !isOccupied 
                              ? 'bg-slate-100 text-slate-800' 
                              : isPaid 
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' 
                              : isServed 
                              ? 'bg-blue-100 text-blue-800 border border-blue-200' 
                              : 'bg-amber-100 text-amber-800 border border-amber-200'
                          }`}>
                            <span className="text-sm font-black leading-none tracking-tight">{formatTableBadge(table.tableNo)}</span>
                            <span className="text-[9px] font-bold opacity-75 mt-0.5 flex items-center gap-0.5">
                              <Users size={8} />{table.capacity}
                            </span>
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-black text-sm sm:text-base text-slate-900 tracking-tight truncate">
                              {formatTableTitle(table.tableNo)}
                            </h3>
                            <div className="text-[10px] font-semibold text-slate-500 flex items-center gap-1.5 truncate">
                              <span>{table.name || 'Area Umum'}</span>
                              <span>•</span>
                              <span>{table.capacity} Kursi</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {(offlinePendingTableIds.has(Number(table.id)) || Boolean(table.offlineOccupied)) && (
                            <span className="inline-flex items-center gap-1 text-[9px] font-black px-1.5 py-0.5 rounded-full bg-amber-500 text-white shadow-sm animate-pulse">
                              <RefreshCw size={9} className="animate-spin" /> OFFLINE
                            </span>
                          )}
                          {!isOccupied ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <div className="w-1.5 h-1.5 rounded-full bg-emerald-500"></div> KOSONG
                            </span>
                          ) : isPaid ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 shadow-sm">
                              <Check size={11} className="text-emerald-600" /> LUNAS
                            </span>
                          ) : isServed ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                              <div className="w-1.5 h-1.5 rounded-full bg-blue-500"></div> DISAJIKAN
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 animate-pulse">
                              <div className="w-1.5 h-1.5 rounded-full bg-amber-500"></div> DIPROSES
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Card Body: Info Pesanan Aktif / State Kosong */}
                      {isOccupied && activeOrder ? (
                        <div className="space-y-2">
                          {activeOrder.joinedInfo && (
                            <div className="bg-gradient-to-r from-indigo-50 to-blue-50 border border-indigo-200 text-indigo-900 text-[10px] font-bold px-2.5 py-1 rounded-xl flex items-center justify-between shadow-xs animate-in fade-in">
                              <span className="flex items-center gap-1 truncate">
                                <span>🔗</span>
                                <span className="truncate">Tergabung: {activeOrder.joinedInfo.displayString}</span>
                              </span>
                              <span className="bg-indigo-600 text-white text-[9px] font-black px-1.5 py-0.2 rounded-full shrink-0">
                                {activeOrder.joinedInfo.totalCapacity}p
                              </span>
                            </div>
                          )}

                          <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200/80 space-y-1.5">
                            <div className="flex justify-between items-center text-xs">
                              <span className="font-bold text-slate-800 flex items-center gap-1 truncate max-w-[130px]">
                                <Users size={12} className="text-slate-400 shrink-0" />
                                {activeOrder.customerName || 'Tamu Dine-In'}
                              </span>
                              <span className="text-[10px] font-semibold text-slate-400 flex items-center gap-0.5 shrink-0">
                                <Clock size={10} /> {getWaitTime(activeOrder.createdAt)}
                              </span>
                            </div>

                            <div className="flex justify-between items-center pt-1.5 border-t border-slate-200/60">
                              <span className="text-[10px] text-slate-500 font-medium">
                                {activeOrder.items?.length || 0} Menu pesanan
                              </span>
                              <div className="text-right">
                                <span className="text-xs font-black text-indigo-700 tracking-tight">
                                  {formatCurrency(activeOrder.total)}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="py-3 text-center text-slate-400 bg-slate-50/50 rounded-xl border border-dashed border-slate-200">
                          <span className="text-[11px] font-medium text-slate-500">Meja bersih & siap melayani</span>
                        </div>
                      )}

                      {/* Card Actions Footer */}
                      <div className="pt-2 border-t border-slate-100 flex flex-col gap-1.5">
                        {!isOccupied ? (
                          <div className="flex items-center gap-1.5">
                            <button 
                              type="button"
                              onClick={() => navigate(`/pos?tableId=${table.id}`)}
                              className="flex-1 py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm shadow-indigo-200 transition-all active:scale-95"
                            >
                              <Plus size={14} />
                              <span>Buka Pesanan</span>
                            </button>
                            <button 
                              type="button"
                              onClick={() => { setSelectedTable(table); setIsModalOpen(true); }}
                              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors"
                              title="Edit Meja"
                            >
                              <Edit size={14} />
                            </button>
                            <button 
                              type="button"
                              onClick={() => handleDelete(table.id)}
                              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 text-rose-500 transition-colors"
                              title="Hapus Meja"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              {/* Tombol Tambah Menu ke POS */}
                              <button 
                                type="button"
                                onClick={() => navigate(`/pos?tableId=${table.id}`)}
                                className="flex-1 py-2 px-2.5 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center gap-1 transition-all active:scale-95"
                              >
                                <Plus size={13} />
                                <span>+ Menu</span>
                              </button>

                              {/* Tombol Checkout / Kosongkan */}
                              {isPaid ? (
                                <button 
                                  type="button"
                                  onClick={() => handleClearTable(table.id, table.tableNo)}
                                  className="flex-1 py-2 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1 shadow-sm transition-all active:scale-95"
                                >
                                  <Check size={13} />
                                  <span>Kosongkan</span>
                                </button>
                              ) : (
                                <button 
                                  type="button"
                                  onClick={() => { setSelectedOrderToPay(activeOrder); setIsCheckoutOpen(true); }}
                                  className="flex-1 py-2 px-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-1 shadow-md shadow-indigo-200 transition-all active:scale-95"
                                >
                                  <CreditCard size={13} />
                                  <span>Checkout</span>
                                </button>
                              )}
                            </div>

                            {/* Secondary Actions: Detail, Pindah, Split */}
                            <div className="flex items-center justify-between text-[11px] pt-1">
                              <button 
                                type="button"
                                onClick={() => handleTableClick(table)}
                                className="text-indigo-600 hover:text-indigo-800 font-bold flex items-center gap-1"
                              >
                                <span>👁️ Rincian</span>
                              </button>
                              <div className="flex items-center gap-2">
                                <button 
                                  type="button"
                                  onClick={() => {
                                    setMoveMergeSourceTable(table);
                                    setIsMoveMergeOpen(true);
                                  }}
                                  className="text-slate-500 hover:text-slate-800 font-semibold flex items-center gap-0.5"
                                >
                                  <RefreshCw size={11} /> Pindah
                                </button>
                                <button 
                                  type="button"
                                  onClick={() => {
                                    const tableOrders = activeOrders.filter(o => o.tableId === table.id);
                                    setSplitTableId(table.id);
                                    setSplitTableName(`Meja ${table.tableNo}`);
                                    setSplitActiveOrders(tableOrders);
                                    setIsSplitOpen(true);
                                  }}
                                  className="text-slate-500 hover:text-slate-800 font-semibold flex items-center gap-0.5"
                                >
                                  <Scissors size={11} /> Split
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : viewMode === 'list' ? (
          <div className="p-0 bg-white w-full">
            {filteredTables.length === 0 ? (
              <div className="p-12 text-center text-slate-400 font-medium">Belum ada data meja di area ini.</div>
            ) : (
              <>
                {/* ── DESKTOP TABLE VIEW (hidden md:block) ── */}
                <div className="hidden md:block overflow-x-auto w-full">
                  <table className="data-table w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 sticky top-0 shadow-xs text-[11px]">
                      <tr>
                        <th className="px-4 py-3">NOMOR MEJA</th>
                        <th className="px-4 py-3">KAPASITAS</th>
                        <th className="px-4 py-3">STATUS SISTEM</th>
                        <th className="px-4 py-3">KONDISI SAAT INI</th>
                        <th className="px-4 py-3">INFO PESANAN</th>
                        <th className="px-4 py-3 text-right">AKSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {filteredTables.map(table => {
                        const activeOrder = getTableActiveOrder(table.id);
                        return (
                          <tr key={table.id} className="hover:bg-slate-50 transition-colors">
                            <td className="px-6 py-4">
                              <div className="font-black text-xl text-slate-800">{table.tableNo}</div>
                              <div className="text-xs text-muted font-medium">{table.name || 'Tanpa keterangan'}</div>
                            </td>
                            <td className="px-6 py-4">
                              <div className="flex items-center gap-1.5 font-semibold text-slate-600 bg-slate-100 px-3 py-1 rounded-full w-max">
                                <Users size={14} /> {table.capacity} Kursi
                              </div>
                            </td>
                            <td className="px-6 py-4">
                              <span className={`badge ${table.status === 'Aktif' ? 'bg-blue-50 text-blue-700 border border-blue-200' : 'bg-gray-100 text-gray-500 border border-gray-200'}`}>
                                {table.status}
                              </span>
                            </td>
                            <td className="px-6 py-4">
                              {activeOrder ? (
                                <span className={`badge font-bold animate-pulse ${
                                  activeOrder.kdsStatus === 'Served'
                                    ? 'bg-blue-100 text-blue-700 border border-blue-200'
                                    : 'bg-amber-100 text-amber-700 border border-amber-200'
                                }`}>
                                  {activeOrder.kdsStatus === 'Served' ? 'SUDAH DISAJIKAN' : 'DIPROSES'}
                                </span>
                              ) : (
                                <span className="badge bg-emerald-50 text-emerald-600 border border-emerald-100 font-bold">KOSONG</span>
                              )}
                            </td>
                            <td className="px-6 py-4">
                              {activeOrder ? (
                                <div className="flex flex-col gap-1">
                                  <span className="font-bold text-sm text-slate-800">{activeOrder.customerName}</span>
                                  <span className="text-xs font-semibold text-primary">{formatCurrency(activeOrder.total)}</span>
                                  <span className="text-xs text-muted flex items-center gap-1"><Clock size={12} /> Menunggu: {getWaitTime(activeOrder.createdAt)}</span>
                                </div>
                              ) : (
                                <span className="text-sm text-gray-400 italic">-</span>
                              )}
                            </td>
                            <td className="px-6 py-4 text-right">
                              <div className="flex justify-end items-center gap-1.5">
                                <button className="p-2 rounded-xl text-blue-600 bg-blue-50 hover:bg-blue-100 transition-colors cursor-pointer" onClick={() => { setSelectedTable(table); setIsModalOpen(true); }} title="Edit Meja"><Edit size={15} /></button>
                                {activeOrder ? (
                                  <>
                                    <button
                                      className="px-2.5 py-1 rounded-xl text-indigo-700 bg-indigo-50 hover:bg-indigo-100 transition-colors font-bold text-xs flex items-center gap-1 border border-indigo-200 cursor-pointer"
                                      onClick={() => navigate(`/pos?tableId=${table.id}`)}
                                      title="Tambah Pesanan Menu Baru"
                                    >
                                      <Plus size={12} /> Menu
                                    </button>
                                    <button
                                      className="px-2.5 py-1 rounded-xl text-indigo-600 bg-indigo-50 hover:bg-indigo-100 transition-colors font-semibold text-xs flex items-center gap-1 border border-indigo-100 cursor-pointer"
                                      onClick={() => {
                                        setMoveMergeSourceTable(table);
                                        setIsMoveMergeOpen(true);
                                      }}
                                    >
                                      <RefreshCw size={12} /> Pindah
                                    </button>
                                    <button
                                      className="px-2.5 py-1 rounded-xl text-indigo-600 bg-indigo-50 hover:bg-indigo-100 transition-colors font-semibold text-xs flex items-center gap-1 border border-indigo-100 cursor-pointer"
                                      onClick={() => {
                                        const tableOrders = activeOrders.filter(o => o.tableId === table.id);
                                        setSplitTableId(table.id);
                                        setSplitTableName(`Meja ${table.tableNo}`);
                                        setSplitActiveOrders(tableOrders);
                                        setIsSplitOpen(true);
                                      }}
                                    >
                                      <Scissors size={12} /> Split
                                    </button>
                                    {activeOrder.status === 'Paid' ? (
                                      <button className="px-3 py-1 rounded-xl text-white font-bold bg-emerald-600 hover:bg-emerald-700 transition-colors text-xs cursor-pointer shadow-sm" onClick={() => handleClearTable(table.id, table.tableNo)}>Kosongkan</button>
                                    ) : (
                                      <button className="px-3 py-1 rounded-xl text-white font-bold bg-indigo-600 hover:bg-indigo-700 transition-colors text-xs cursor-pointer shadow-sm" onClick={() => { setSelectedOrderToPay(activeOrder); setIsCheckoutOpen(true); }}>Bayar</button>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <button
                                      className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1 shadow-sm shadow-indigo-200 transition-all active:scale-95 cursor-pointer"
                                      onClick={() => navigate(`/pos?tableId=${table.id}`)}
                                      title="Buka Pesanan Kasir untuk Meja Ini"
                                    >
                                      <Plus size={13} className="stroke-[3]" />
                                      <span>Pesan</span>
                                    </button>
                                    <button className="p-2 rounded-xl text-rose-600 bg-rose-50 hover:bg-rose-100 transition-colors cursor-pointer" onClick={() => handleDelete(table.id)} title="Hapus Meja"><Trash2 size={15} /></button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* ── MOBILE CARD LIST (< 768px / md:hidden) ── */}
                <div className="block md:hidden divide-y divide-slate-100 w-full">
                  {filteredTables.map(table => {
                    const activeOrder = getTableActiveOrder(table.id);
                    const tableStatus = getTableStatus(table.id);
                    const isOccupied = tableStatus !== 'empty';
                    const isPaid = activeOrder && activeOrder.status === 'Paid';
                    const isServed = tableStatus === 'served';

                    return (
                      <div key={table.id} className="p-3.5 bg-white hover:bg-slate-50/80 transition-colors flex flex-col gap-2.5">
                        {/* Header: Table No, Area, Capacity & Status Badge */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className={`w-11 h-11 rounded-2xl flex flex-col items-center justify-center font-black shadow-xs shrink-0 ${
                              !isOccupied 
                                ? 'bg-slate-100 text-slate-800 border border-slate-200/80' 
                                : isPaid 
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' 
                                : isServed 
                                ? 'bg-blue-100 text-blue-800 border border-blue-200' 
                                : 'bg-amber-100 text-amber-800 border border-amber-200'
                            }`}>
                              <span className="text-sm font-black leading-none tracking-tight">{formatTableBadge(table.tableNo)}</span>
                              <span className="text-[9px] font-bold opacity-75 mt-0.5 flex items-center gap-0.5">
                                <Users size={8} />{table.capacity}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <h4 className="font-black text-sm text-slate-900 truncate">{formatTableTitle(table.tableNo)}</h4>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600">
                                  {table.name || 'Area Umum'}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 font-medium mt-0.5 flex items-center gap-1">
                                <Users size={12} className="text-slate-400" />
                                <span>Kapasitas {table.capacity} Kursi</span>
                              </div>
                            </div>
                          </div>

                          {/* Status Badge */}
                          <div className="flex items-center gap-1.5 shrink-0">
                            {(offlinePendingTableIds.has(Number(table.id)) || Boolean(table.offlineOccupied)) && (
                              <span className="inline-flex items-center gap-1 text-[9px] font-black px-1.5 py-0.5 rounded-full bg-amber-500 text-white shadow-xs animate-pulse">
                                <RefreshCw size={9} className="animate-spin" /> OFFLINE
                              </span>
                            )}
                            {!isOccupied ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-black px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500"></div> KOSONG
                              </span>
                            ) : isPaid ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-black px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                                <Check size={11} className="text-emerald-600" /> LUNAS
                              </span>
                            ) : isServed ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-black px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                                <div className="w-1.5 h-1.5 rounded-full bg-blue-500"></div> DISAJIKAN
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-black px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 animate-pulse">
                                <div className="w-1.5 h-1.5 rounded-full bg-amber-500"></div> DIPROSES
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Active Order Details or Empty State */}
                        {isOccupied && activeOrder ? (
                          <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200/80 space-y-1.5">
                            <div className="flex justify-between items-center text-xs">
                              <span className="font-bold text-slate-800 flex items-center gap-1 truncate max-w-[150px]">
                                <Users size={12} className="text-slate-400 shrink-0" />
                                {activeOrder.customerName || 'Tamu Dine-In'}
                              </span>
                              <span className="text-[10px] font-semibold text-slate-400 flex items-center gap-1 shrink-0">
                                <Clock size={11} /> {getWaitTime(activeOrder.createdAt)}
                              </span>
                            </div>

                            <div className="flex justify-between items-center pt-1 border-t border-slate-200/60">
                              <span className="text-[11px] text-slate-500 font-medium">
                                {activeOrder.items?.length || 0} Menu dipesan
                              </span>
                              <span className="text-xs font-black text-indigo-700">
                                {formatCurrency(activeOrder.total)}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="py-2 px-3 bg-slate-50/50 rounded-xl border border-dashed border-slate-200 text-center text-[11px] text-slate-400">
                            Meja bersih &amp; siap melayani tamu
                          </div>
                        )}

                        {/* Actions Row */}
                        <div className="flex items-center justify-between pt-1 gap-1.5 flex-wrap">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => { setSelectedTable(table); setIsModalOpen(true); }}
                              className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1 active:scale-95 transition-all cursor-pointer"
                              title="Edit Meja"
                            >
                              <Edit size={13} /> Edit
                            </button>

                            {!isOccupied && (
                              <button
                                type="button"
                                onClick={() => handleDelete(table.id)}
                                className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 transition-colors active:scale-95 cursor-pointer"
                                title="Hapus Meja"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}

                            {isOccupied && (
                              <>
                                <button
                                  type="button"
                                  className="px-2.5 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center gap-1 border border-indigo-100 active:scale-95 transition-all cursor-pointer"
                                  onClick={() => {
                                    setMoveMergeSourceTable(table);
                                    setIsMoveMergeOpen(true);
                                  }}
                                >
                                  <RefreshCw size={12} /> Pindah
                                </button>
                                <button
                                  type="button"
                                  className="px-2.5 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center gap-1 border border-indigo-100 active:scale-95 transition-all cursor-pointer"
                                  onClick={() => {
                                    const tableOrders = activeOrders.filter(o => o.tableId === table.id);
                                    setSplitTableId(table.id);
                                    setSplitTableName(formatTableTitle(table.tableNo));
                                    setSplitActiveOrders(tableOrders);
                                    setIsSplitOpen(true);
                                  }}
                                >
                                  <Scissors size={12} /> Split
                                </button>
                              </>
                            )}
                          </div>

                          {/* Primary action right side */}
                          <div className="flex items-center gap-1.5">
                            {!isOccupied ? (
                              <button
                                type="button"
                                onClick={() => navigate(`/pos?tableId=${table.id}`)}
                                className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1 shadow-sm active:scale-95 transition-all cursor-pointer"
                              >
                                <Plus size={13} /> Buka Pesanan
                              </button>
                            ) : isPaid ? (
                              <button
                                type="button"
                                onClick={() => handleClearTable(table.id, table.tableNo)}
                                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1 shadow-sm active:scale-95 transition-all cursor-pointer"
                              >
                                <Check size={13} /> Kosongkan
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => navigate(`/pos?tableId=${table.id}`)}
                                  className="px-2.5 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center gap-1 active:scale-95 transition-all cursor-pointer"
                                >
                                  <Plus size={13} /> + Menu
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { setSelectedOrderToPay(activeOrder); setIsCheckoutOpen(true); }}
                                  className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1 shadow-md shadow-indigo-200 active:scale-95 transition-all cursor-pointer"
                                >
                                  <CreditCard size={13} /> Bayar
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="p-3 sm:p-5 bg-slate-100/70 flex-1 overflow-y-auto min-h-[600px] relative">
            {filteredTables.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-slate-400 w-full">
                <Armchair size={48} className="text-slate-355 mb-3" />
                <p className="font-semibold text-sm">Tidak ada meja di area "{selectedArea}"</p>
                <p className="text-xs text-slate-400 mt-1">Anda bisa menambahkan meja baru ke area ini dengan tombol di atas.</p>
              </div>
            ) : (
              <>
                {/* Denah Quick Action Bar (Only visible when not in edit mode) */}
                {!isEditMode && (
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 mb-3 bg-white p-2.5 sm:px-4 sm:py-2.5 rounded-2xl border border-slate-200/80 shadow-sm">
                    <div className="flex items-center gap-2 text-xs text-slate-600 font-medium">
                      <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                      <span><strong>Denah Visual 2D:</strong> Geser atau zoom untuk melihat seluruh meja di layar mobile maupun tablet.</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                      <div className="flex items-center bg-slate-100 rounded-xl p-0.5 border border-slate-200 text-xs font-bold">
                        <button
                          type="button"
                          onClick={() => setMapZoom(z => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
                          className="px-2 py-1 rounded-lg hover:bg-white text-slate-700 cursor-pointer"
                          title="Perkecil Denah"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          onClick={() => setMapZoom(1)}
                          className="px-2 py-1 text-[11px] text-slate-600 cursor-pointer"
                          title="Reset Zoom 100%"
                        >
                          {Math.round(mapZoom * 100)}%
                        </button>
                        <button
                          type="button"
                          onClick={() => setMapZoom(z => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                          className="px-2 py-1 rounded-lg hover:bg-white text-slate-700 cursor-pointer"
                          title="Perbesar Denah"
                        >
                          +
                        </button>
                      </div>
                      <button
                        type="button"
                        className="flex-1 sm:flex-initial px-3.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-1.5 active:scale-95"
                        onClick={startEditMode}
                        title="Ubah posisi meja dengan menarik posisi meja di denah"
                      >
                        <Map size={14} className="text-indigo-600" />
                        <span>Atur Posisi Meja</span>
                      </button>
                      <button
                        type="button"
                        className="flex-1 sm:flex-initial px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50/80 hover:bg-indigo-100 text-indigo-700 font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer"
                        onClick={() => handleAutoArrange('zones')}
                        title="1-Klik susun meja per zona tanpa bertumpuk"
                      >
                        <Zap size={13} className="text-amber-500 fill-amber-500" />
                        <span>Rapikan Otomatis</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="w-full overflow-auto rounded-2xl border border-slate-300 shadow-inner bg-slate-100 touch-pan-x touch-pan-y">
                  <div
                    style={{
                      width: `${Math.round(CANVAS_WIDTH * mapZoom)}px`,
                      height: `${Math.round(CANVAS_HEIGHT * mapZoom)}px`,
                      position: 'relative'
                    }}
                  >
                  <div 
                    ref={canvasRef}
                    className="relative bg-slate-150 select-none origin-top-left"
                    style={{
                      width: `${CANVAS_WIDTH}px`,
                      height: `${CANVAS_HEIGHT}px`,
                      backgroundImage: 'radial-gradient(#cbd5e1 1.5px, transparent 1.5px)',
                      backgroundSize: '24px 24px',
                      backgroundPosition: '-12px -12px',
                      backgroundColor: '#f1f5f9',
                      touchAction: isEditMode ? 'none' : 'pan-x pan-y',
                      transform: `scale(${mapZoom})`,
                      transformOrigin: 'top left'
                    }}
                  >
                  {/* Smart Alignment Guides (muncul saat menyeret meja di Edit Mode) */}
                  {isEditMode && activeGuides.map((g, gIdx) =>
                    g.axis === 'x' ? (
                      <div
                        key={`gx-${gIdx}`}
                        className="pointer-events-none absolute top-0 bottom-0 border-l-2 border-dashed border-indigo-500/80 z-40"
                        style={{ left: `${g.px}px` }}
                      />
                    ) : (
                      <div
                        key={`gy-${gIdx}`}
                        className="pointer-events-none absolute left-0 right-0 border-t-2 border-dashed border-indigo-500/80 z-40"
                        style={{ top: `${g.px}px` }}
                      />
                    )
                  )}

                  {filteredTables.map((table) => {
                    const activeOrder = getTableActiveOrder(table.id);
                    const tableStatus = getTableStatus(table.id);
                    const isOccupied = tableStatus !== 'empty';

                    const tempPos = tempPositions.find(p => p.id === table.id);
                    const safePos = safeDisplayMap.get(table.id);
                    const posX = isEditMode && tempPos ? tempPos.posX : (safePos?.posX ?? 4);
                    const posY = isEditMode && tempPos ? tempPos.posY : (safePos?.posY ?? 4);
                    const pxX = pctToPxX(posX);
                    const pxY = pctToPxY(posY);
                    const isOverlapping = isEditMode && editOverlapIds.has(table.id);
                    const isSelectedInEdit = isEditMode && selectedEditId === table.id;

                    const cardStyle = {
                      empty:   'bg-white border-slate-200 text-slate-800 hover:border-indigo-400',
                      cooking: 'bg-amber-500 border-amber-600 text-white shadow-md shadow-amber-500/20',
                      served:  'bg-blue-600 border-blue-700 text-white shadow-md shadow-blue-600/20',
                    }[tableStatus];

                    const isCircle = table.shape === 'circle';
                    const isServed = tableStatus === 'served';
                    const isPaid = activeOrder && activeOrder.status === 'Paid';

                    return (
                      <div
                        key={table.id}
                        onMouseDown={(e) => handleMouseDown(e, table.id)}
                        onTouchStart={(e) => handleTouchStart(e, table.id)}
                        onClick={() => handleTableClick(table)}
                        onDoubleClick={() => !isOccupied && !isEditMode && navigate(`/pos?tableId=${table.id}`)}
                      style={{
                        position: 'absolute',
                        left: `${pxX}px`,
                        top: `${pxY}px`,
                        width: `${TABLE_CARD_SIZE}px`,
                        height: `${TABLE_CARD_SIZE}px`,
                        cursor: isEditMode ? 'move' : 'pointer',
                        zIndex: draggedId === table.id ? 50 : isSelectedInEdit ? 35 : 10,
                        transition: draggedId === table.id ? 'none' : 'left 0.12s ease-out, top 0.12s ease-out',
                        userSelect: 'none'
                      }}
                      className={`flex flex-col items-center justify-between p-2.5 border-2 text-center select-none shadow-sm ${
                        isCircle ? 'rounded-full' : 'rounded-2xl'
                      } ${cardStyle} ${
                        isOverlapping
                          ? '!border-rose-500 ring-4 ring-rose-300/80'
                          : isSelectedInEdit
                          ? 'border-indigo-600 ring-4 ring-indigo-300 scale-105'
                          : isEditMode
                          ? 'hover:scale-105 border-indigo-400 ring-2 ring-indigo-200/70'
                          : 'hover:scale-[1.02] hover:shadow-md'
                      }`}
                    >
                      {isOverlapping && (
                        <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[8px] font-black shadow-sm whitespace-nowrap">
                          Menumpuk
                        </span>
                      )}
                      {/* Nomor Meja & Keterangan */}
                      <div className="w-full px-1">
                        <div className={`font-black text-sm sm:text-base tracking-tight leading-tight truncate mx-auto ${isOccupied ? 'text-white' : 'text-slate-800'}`} title={formatTableTitle(table.tableNo)}>
                          {formatTableTitle(table.tableNo)}
                        </div>
                        <div className={`text-[8px] font-bold opacity-75 truncate max-w-[90px] mx-auto mt-0.5 ${isOccupied ? 'text-white/80' : 'text-slate-500'}`}>
                          {table.name || 'Umum'}
                        </div>
                      </div>
                      
                      {isOccupied ? (
                        <div className="flex flex-col items-center w-full">
                          {/* Nama Pelanggan */}
                          <div className="text-[9px] font-extrabold truncate max-w-[100px] leading-tight mb-0.5">
                            {activeOrder.customerName}
                          </div>
                          
                          {/* Status Badge */}
                          <div className="mb-1">
                            {isPaid ? (
                              <span className="text-[8px] font-black bg-emerald-500 text-white px-1.5 py-0.2 rounded shadow-sm">DIBAYAR</span>
                            ) : isServed ? (
                              <span className="text-[8px] font-black bg-blue-500 text-white px-1.5 py-0.2 rounded shadow-sm">SUDAH SIAP</span>
                            ) : (
                              <span className="text-[8px] font-black bg-amber-500 text-white px-1.5 py-0.2 rounded animate-pulse">MENUNGGU</span>
                            )}
                          </div>
                          
                          {/* Total Bill */}
                          <div className="text-[10px] font-black tracking-wide bg-slate-900/20 px-2 py-0.5 rounded-full">
                            {formatCurrency(activeOrder.total)}
                          </div>
                          
                          {/* Waktu Tunggu */}
                          <div className="text-[8px] font-semibold mt-0.5 opacity-85 flex items-center gap-0.5 justify-center">
                            <Clock size={8} /> {getWaitTime(activeOrder.createdAt)}
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center">
                          <span className="text-[8px] font-black tracking-widest text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                            KOSONG
                          </span>
                          <span className="text-[8px] font-bold text-slate-400 mt-0.5">
                            {table.capacity || 2} Kursi
                          </span>
                          <span className="text-[8px] font-black text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded mt-1 flex items-center gap-0.5 shadow-xs">
                            <Plus size={8} className="stroke-[3]" /> Pesan
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
                  </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <TableModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        initialData={selectedTable}
        onSave={handleSave}
      />

      {selectedOrderToPay && (
        <CheckoutModal 
          isOpen={isCheckoutOpen} 
          onClose={() => { setIsCheckoutOpen(false); setSelectedOrderToPay(null); }} 
          onSuccess={() => {
            setIsCheckoutOpen(false);
            setSelectedOrderToPay(null);
            fetchData();
          }}
          total={selectedOrderToPay.total}
          subtotal={selectedOrderToPay.subtotal}
          tax={selectedOrderToPay.tax}
          serviceCharge={selectedOrderToPay.serviceCharge}
          cart={selectedOrderToPay.items || []}
          customer={{ 
            name: selectedOrderToPay.customerName, 
            phone: selectedOrderToPay.customerPhone, 
            id: selectedOrderToPay.customerId, 
            tableId: selectedOrderToPay.tableId,
            joinedTableIds: selectedOrderToPay.joinedTableIds,
            voucher: selectedOrderToPay.voucher,
            voucherId: selectedOrderToPay.voucherId,
            discount: selectedOrderToPay.discount
          }}
          orderId={selectedOrderToPay.id}
        />
      )}

      {splitTableId !== null && (
        <SplitBillModal
          isOpen={isSplitOpen}
          onClose={() => {
            setIsSplitOpen(false);
            setSplitTableId(null);
          }}
          tableId={splitTableId}
          tableName={splitTableName}
          activeOrders={splitActiveOrders}
          onSplitSuccess={(newOrder) => {
            setIsSplitOpen(false);
            setSplitTableId(null);
            
            const normalizedItems = (newOrder.items || []).map((item: any) => ({
              ...item,
              product: item.product || { id: item.productId, name: 'Menu' }
            }));
            
            setSelectedOrderToPay({
              ...newOrder,
              items: normalizedItems
            });
            setIsCheckoutOpen(true);
          }}
        />
      )}

      {isMoveMergeOpen && moveMergeSourceTable && (
        <MoveMergeTableModal
          isOpen={isMoveMergeOpen}
          onClose={() => {
            setIsMoveMergeOpen(false);
            setMoveMergeSourceTable(null);
          }}
          sourceTable={moveMergeSourceTable}
          tables={tables}
          activeOrders={activeOrders}
          onSuccess={fetchData}
          token={posContext?.token || ''}
        />
      )}

      {/* Modal Detail & Aksi Meja (Action Sheet) */}
      {actionTable && (
        <div className="modal-overlay backdrop-blur-sm bg-slate-900/30">
          <div className="modal-content !rounded-3xl border border-slate-100 shadow-2xl p-0 overflow-hidden" style={{ maxWidth: '460px', width: '92%' }}>
            <div className="px-6 py-5 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
              <div>
                <h2 className="text-lg font-black flex items-center gap-2 text-slate-800">
                  <Armchair className="text-indigo-600" size={20} /> 
                  Detail Meja {actionTable.tableNo}
                </h2>
                <div className="text-[11px] text-slate-400 font-medium mt-0.5">
                  Area {actionTable.name || 'Umum'} • Kapasitas {actionTable.capacity} Kursi
                </div>
              </div>
              <button 
                type="button"
                className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-400 hover:text-slate-600 transition-colors" 
                onClick={() => setActionTable(null)}
              >
                <X size={18} />
              </button>
            </div>
            
            <div className="p-6 space-y-5">
              {/* Status Pesanan */}
              {(() => {
                const activeOrder = getTableActiveOrder(actionTable.id);
                if (activeOrder) {
                  const isPaid = activeOrder.status === 'Paid';
                  const isServed = getTableStatus(actionTable.id) === 'served';
                  
                  return (
                    <div className="space-y-4">
                      {/* Banner Grup Meja Gabung */}
                      {activeOrder.joinedInfo && (
                        <div className="p-3 bg-gradient-to-r from-indigo-50 to-blue-50 border border-indigo-200 rounded-2xl flex items-center justify-between shadow-xs animate-in fade-in">
                          <div className="flex items-center gap-2">
                            <span className="text-xl">🔗</span>
                            <div>
                              <span className="text-[10px] font-extrabold text-indigo-600 uppercase tracking-wider block">Grup Meja Gabung ({activeOrder.joinedInfo.tableCount} Meja)</span>
                              <span className="font-black text-indigo-950 text-sm">
                                {activeOrder.joinedInfo.displayString}
                              </span>
                            </div>
                          </div>
                          <span className="bg-indigo-600 text-white text-xs font-black px-2.5 py-1 rounded-full shadow-sm shrink-0">
                            {activeOrder.joinedInfo.totalCapacity} Pax
                          </span>
                        </div>
                      )}

                      {/* Box Info Pesanan */}
                      <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl space-y-3">
                        <div className="flex justify-between items-center">
                          <div>
                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Pelanggan</span>
                            <span className="font-extrabold text-slate-800 text-base">{activeOrder.customerName}</span>
                          </div>
                          <div className="text-right">
                            {isPaid ? (
                              <span className="text-[10px] font-black px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1 shadow-sm">
                                <Check size={12} className="text-emerald-600" /> LUNAS ({activeOrder.paymentMethod || 'Paid'})
                              </span>
                            ) : (
                              <span className="text-[10px] font-black px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 border border-amber-200 animate-pulse">
                                BELUM BAYAR (BILL)
                              </span>
                            )}
                          </div>
                        </div>
                        
                        <div className="flex justify-between items-center text-xs text-slate-500 font-semibold pt-2 border-t border-slate-200/60">
                          <span className="flex items-center gap-1"><Clock size={12} className="text-slate-400" /> Dipesan: {getWaitTime(activeOrder.createdAt)} yang lalu</span>
                          {activeOrder.orderNumber && (
                            <span className="text-[11px] font-mono text-slate-400">#{activeOrder.orderNumber}</span>
                          )}
                        </div>

                        <div className="flex justify-between items-center text-sm pt-2 border-t border-slate-200/60">
                          <span className="font-bold text-slate-600">Total Transaksi</span>
                          <span className="font-black text-indigo-700 text-base">{formatCurrency(activeOrder.total)}</span>
                        </div>

                        {/* Rincian Menu & Checklist Pengantaran */}
                        {activeOrder.items && activeOrder.items.length > 0 && (
                          <div className="pt-3 border-t border-slate-200/60 space-y-2">
                            <div className="flex justify-between items-center">
                              <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">
                                Daftar Menu yang Dipesan ({activeOrder.items.length} Menu):
                              </span>
                              <span className="text-[10px] text-slate-400 italic">Centang saat disajikan</span>
                            </div>

                            <div className="max-h-[170px] overflow-y-auto space-y-2 pr-1 scrollbar-thin">
                              {activeOrder.items.map((item: any, idx: number) => {
                                const prod = item.product || {};
                                const price = item.price || (prod.sellPrice || 0);
                                const itemKey = `${actionTable.id}-${item.id || idx}-${item.productId}`;
                                const isChecked = !!checkedItems[itemKey];

                                return (
                                  <div 
                                    key={idx} 
                                    onClick={() => toggleItemCheck(itemKey)}
                                    className={`flex items-start gap-2.5 p-2 rounded-xl border transition-all cursor-pointer select-none ${
                                      isChecked 
                                        ? 'bg-emerald-50/70 border-emerald-200 text-slate-400' 
                                        : 'bg-white border-slate-200/80 text-slate-800 hover:border-indigo-300'
                                    }`}
                                  >
                                    <input 
                                      type="checkbox" 
                                      checked={isChecked} 
                                      onChange={() => {}} // Handled by div onClick
                                      className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer" 
                                    />
                                    <div className="flex-1 min-w-0">
                                      <div className={`text-xs font-bold ${isChecked ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                                        {prod.name || 'Menu'}
                                      </div>
                                      {item.notes && (
                                        <div className="text-[10px] text-slate-400 font-medium italic mt-0.5">
                                          * {item.notes}
                                        </div>
                                      )}
                                    </div>
                                    <div className="text-right whitespace-nowrap">
                                      <span className={`text-xs font-bold ${isChecked ? 'text-slate-400' : 'text-indigo-600'}`}>
                                        {item.qty}x
                                      </span>
                                      <div className="text-[10px] font-semibold text-slate-400">
                                        {formatCurrency(price * item.qty)}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Tombol Aksi Tambahan */}
                      <div className="flex gap-2">
                        <button
                          className="flex-1 py-2.5 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-indigo-700 font-bold rounded-xl transition-all text-xs flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                          onClick={() => {
                            navigate(`/pos?tableId=${actionTable.id}`);
                            setActionTable(null);
                          }}
                        >
                          <Plus size={13} className="stroke-[3]" /> + Tambah Menu
                        </button>

                        <button
                          className="flex-1 py-2.5 bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold rounded-xl transition-all text-xs flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                          onClick={() => {
                            const tableOrders = activeOrders.filter(o => o.tableId === actionTable.id);
                            setSplitTableId(actionTable.id);
                            setSplitTableName(`Meja ${actionTable.tableNo}`);
                            setSplitActiveOrders(tableOrders);
                            setIsSplitOpen(true);
                            setActionTable(null);
                          }}
                        >
                          <Scissors size={13} /> Split Bill
                        </button>

                        <button
                          className="flex-1 py-2.5 bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold rounded-xl transition-all text-xs flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                          onClick={() => {
                            setMoveMergeSourceTable(actionTable);
                            setIsMoveMergeOpen(true);
                            setActionTable(null);
                          }}
                        >
                          <RefreshCw size={13} /> Pindah
                        </button>
                      </div>

                      {/* Tombol Utama Status Selesai / Clear Table */}
                      {isPaid ? (
                        <button
                          className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-black rounded-2xl transition-all text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20"
                          onClick={() => handleClearTable(actionTable.id, actionTable.tableNo)}
                        >
                          <Check size={16} className="stroke-[3]" /> Bersihkan / Kosongkan Meja
                        </button>
                      ) : (
                        <div className="flex flex-col gap-2">
                          <button
                            className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white font-black rounded-2xl transition-all text-xs flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/20"
                            onClick={() => {
                              setSelectedOrderToPay(activeOrder);
                              setIsCheckoutOpen(true);
                              setActionTable(null);
                            }}
                          >
                            <CreditCard size={16} /> Bayar Tagihan (F4)
                          </button>
                          <button
                            className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold rounded-xl transition-all text-[11px] flex items-center justify-center gap-1.5"
                            onClick={() => handleClearTable(actionTable.id, actionTable.tableNo)}
                          >
                            <Check size={13} /> Kosongkan Meja Tanpa Bayar
                          </button>
                        </div>
                      )}
                    </div>
                  );
                } else {
                  return (
                    <div className="space-y-3.5">
                      {/* Hero Empty Table Card */}
                      <div className="border border-emerald-150 bg-gradient-to-b from-emerald-50/70 to-emerald-50/30 rounded-2xl p-4 text-center flex flex-col items-center shadow-xs">
                        <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mb-2 shadow-xs">
                          <Armchair size={22} />
                        </div>
                        <span className="text-[11px] font-black text-emerald-700 uppercase tracking-widest bg-emerald-100/90 px-3 py-0.5 rounded-full border border-emerald-200">
                          MEJA KOSONG &bull; SIAP DIGUNAKAN
                        </span>
                        <p className="text-xs text-slate-500 mt-2 font-medium max-w-xs leading-relaxed">
                          Meja <strong>#{actionTable.tableNo}</strong> berkapasitas <strong>{actionTable.capacity || 2} kursi</strong>. Siap melayani pelanggan baru.
                        </p>
                      </div>

                      {/* Tombol Utama Hero: Buka Pesanan Kasir */}
                      <button
                        className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white font-black rounded-2xl transition-all text-xs flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/25 cursor-pointer"
                        onClick={() => {
                          navigate(`/pos?tableId=${actionTable.id}`);
                          setActionTable(null);
                        }}
                      >
                        <Plus size={16} className="stroke-[3]" />
                        <span>Buka Pesanan Kasir di Meja Ini</span>
                      </button>

                      {/* Aksi Tambahan: Link/QR Self Order Tamu */}
                      <button
                        className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 active:scale-[0.99] text-slate-700 font-bold rounded-xl transition-all text-xs flex items-center justify-center gap-2 border border-slate-200/80 cursor-pointer"
                        onClick={() => {
                          const guestUrl = `${window.location.origin}/dinein/table/${actionTable.id}`;
                          if (navigator.clipboard) {
                            navigator.clipboard.writeText(guestUrl).then(() => {
                              toast(`Link Self-Order Meja ${actionTable.tableNo} berhasil disalin! Tamu dapat memesan mandiri via link ini.`, 'success');
                            }).catch(() => {
                              toast(`Link: ${guestUrl}`, 'info');
                            });
                          } else {
                            toast(`Link: ${guestUrl}`, 'info');
                          }
                        }}
                      >
                        <Sparkles size={14} className="text-amber-500" />
                        <span>Salin Link Self-Order Tamu (QR HP)</span>
                      </button>

                      {/* Aksi Admin: Edit & Hapus */}
                      <div className="flex gap-2.5 pt-1 border-t border-slate-150">
                        <button
                          className="flex-1 py-2.5 bg-slate-50 hover:bg-slate-150 text-slate-600 font-bold rounded-xl border border-slate-200 transition-all text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                          onClick={() => {
                            setSelectedTable(actionTable);
                            setIsModalOpen(true);
                            setActionTable(null);
                          }}
                        >
                          <Edit size={13} /> Edit Meja
                        </button>
                        
                        <button
                          className="flex-1 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold rounded-xl border border-rose-150 transition-all text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                          onClick={() => {
                            handleDelete(actionTable.id);
                            setActionTable(null);
                          }}
                        >
                          <Trash2 size={13} /> Hapus Meja
                        </button>
                      </div>
                    </div>
                  );
                }
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TableView;
