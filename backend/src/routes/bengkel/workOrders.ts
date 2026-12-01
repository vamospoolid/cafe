import { Router, Response } from 'express';
import prisma from '../../db';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { WANotifService } from '../../services/WANotifService';
import { AuditLogger } from '../../services/AuditLogger';
import { getLocalDateRange, getCustomDateRange } from '../../utils/dateHelper';
import {
  normalizePriceTier,
  resolveBengkelProductPrice,
  resolveBengkelServicePrice,
  userHasAnyPermission,
  isBengkelSupervisor,
  applyWorkOrderCommissions
} from '../../utils/bengkelPricing';

const router = Router();

const VALID_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['ASSIGNED', 'IN_PROGRESS', 'CANCELLED'],
  ASSIGNED: ['IN_PROGRESS', 'DONE', 'CANCELLED'],
  IN_PROGRESS: ['WAITING_PARTS', 'DONE', 'CANCELLED'],
  WAITING_PARTS: ['IN_PROGRESS', 'DONE', 'CANCELLED'],
  DONE: ['PAID', 'IN_PROGRESS'],
  PAID: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: []
};

const IMMUTABLE_SPK_STATUSES = new Set(['PAID', 'DELIVERED', 'CANCELLED']);

function parsePositiveIntQty(raw: any): number | null {
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1 || num > 10000) return null;
  return num;
}

function parseNonNegativeMoney(raw: any): number | null {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num);
}

// Helper SPK Number: SPK-YYYYMM-0001 (atomic with advisory lock inside tx)
async function generateSpkNumber(tenantId: string, tx: any = prisma): Promise<string> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bengkel_spk:${tenantId}`}))`;
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const prefix = `SPK-${ym}-`;

  const last = await tx.workOrder.findFirst({
    where: {
      tenantId,
      spkNumber: { startsWith: prefix }
    },
    orderBy: { spkNumber: 'desc' },
    select: { spkNumber: true }
  });

  let seq = 1;
  if (last?.spkNumber) {
    const parts = last.spkNumber.split('-');
    if (parts.length >= 3) {
      const lastSeq = parseInt(parts[2], 10);
      if (!isNaN(lastSeq)) seq = lastSeq + 1;
    }
  }

  return `${prefix}${String(seq).padStart(4, '0')}`;
}

// Helper Recalculate Totals
async function recalculateWorkOrderTotals(workOrderId: string, tenantId: string, tx: any = prisma) {
  const services = await tx.workOrderService.findMany({ where: { workOrderId, tenantId } });
  const parts = await tx.workOrderPart.findMany({ where: { workOrderId, tenantId } });

  const totalServices = services.reduce((sum: number, s: any) => sum + Number(s.subtotal || 0), 0);
  const totalParts = parts.reduce((sum: number, p: any) => sum + Number(p.subtotal || 0), 0);

  const wo = await tx.workOrder.findFirst({ where: { id: workOrderId, tenantId } });
  const discount = Math.max(0, Number(wo?.discount || 0));
  const taxAmount = Math.max(0, Number(wo?.taxAmount || 0));
  const totalAmount = Math.max(0, totalServices + totalParts - discount + taxAmount);

  return tx.workOrder.update({
    where: { id: workOrderId },
    data: {
      totalServices,
      totalParts,
      totalAmount
    }
  });
}

// Helper Serializer for WorkOrder response to ensure flattened customer & vehicle fields
export function formatWorkOrderResponse(wo: any, includeCostFields = false) {
  if (!wo) return wo;
  const isWalkInPhone = typeof wo.customer?.phone === 'string' && wo.customer.phone.startsWith('WALKIN-');
  const sanitizedParts = Array.isArray(wo.parts)
    ? wo.parts.map((p: any) => {
        if (includeCostFields) return p;
        const { buyPrice: _bp, ...restPart } = p;
        if (restPart.product && typeof restPart.product === 'object') {
          const { buyPrice: _pbp, ...safeProd } = restPart.product;
          return { ...restPart, product: safeProd };
        }
        return restPart;
      })
    : wo.parts;

  return {
    ...wo,
    parts: sanitizedParts,
    customerName: wo.customer?.name || null,
    customerPhone: isWalkInPhone ? null : (wo.customer?.phone || null),
    vehiclePlate: wo.vehiclePlate || wo.vehicle?.plateNumber || null,
    vehicleBrand: wo.vehicleBrand || wo.vehicle?.brand || null,
    vehicleModel: wo.vehicleModel || wo.vehicle?.model || null,
    vehicleType: wo.vehicleType || wo.vehicle?.vehicleType || 'MOTOR',
    currentKm: wo.odometer ?? null
  };
}

// GET /api/bengkel/work-orders
router.get('/', requirePermission(['pos.view', 'bengkel.spk.work']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });

    const { status, vehiclePlate, search, startDate, endDate, date, boardOnly, tzOffset, page, limit } = req.query;
    const takeLimit = Math.min(200, Math.max(1, parseInt(String(limit || '100'), 10) || 100));
    const pageNum = Math.max(1, parseInt(String(page || '1'), 10) || 1);
    const skip = (pageNum - 1) * takeLimit;

    const where: any = { tenantId };

    if (boardOnly === 'true') {
      where.status = { notIn: ['DELIVERED', 'CANCELLED'] };
    } else if (status && typeof status === 'string' && status !== 'ALL' && status !== '') {
      if (status.toUpperCase() === 'PAID') {
        where.status = { in: ['PAID', 'DELIVERED'] };
      } else if (status.toUpperCase() === 'PENDING') {
        where.status = { in: ['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_PARTS', 'DONE'] };
      } else if (status.toUpperCase() === 'VOID' || status.toUpperCase() === 'CANCELLED') {
        where.status = 'CANCELLED';
      } else {
        where.status = status;
      }
    }

    if (vehiclePlate && typeof vehiclePlate === 'string') {
      where.vehiclePlate = { contains: vehiclePlate.trim().toUpperCase() };
    }

    if (search && typeof search === 'string') {
      const q = search.trim();
      where.OR = [
        { spkNumber: { contains: q, mode: 'insensitive' } },
        { vehiclePlate: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { customer: { phone: { contains: q, mode: 'insensitive' } } },
        { services: { some: { mechanicName: { contains: q, mode: 'insensitive' } } } }
      ];
    }

    if (startDate && endDate) {
      const { startUtc, endUtc } = getCustomDateRange(String(startDate), String(endDate), tzOffset as string);
      where.createdAt = { gte: startUtc, lte: endUtc };
    } else if (startDate || date) {
      const targetDate = String(startDate || date);
      const { startUtc, endUtc } = getLocalDateRange(targetDate, tzOffset as string);
      where.createdAt = { gte: startUtc, lte: endUtc };
    }

    const workOrders = await prisma.workOrder.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, phone: true, priceTier: true } },
        services: {
          include: {
            serviceType: true
          }
        },
        parts: {
          include: {
            product: { select: { id: true, name: true, barcode: true, storageLocation: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: takeLimit
    });

    const canSeeCost = isBengkelSupervisor(req.user) || userHasAnyPermission(req.user, ['reports.view', 'products.manage']);
    res.json(workOrders.map((w) => formatWorkOrderResponse(w, canSeeCost)));
  } catch (error) {
    console.error('Error fetching work orders:', error);
    res.status(500).json({ error: 'Gagal memuat daftar SPK' });
  }
});

// GET /api/bengkel/work-orders/:id
router.get('/:id', requirePermission(['pos.view', 'bengkel.spk.work']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;

    const canSeeCost = isBengkelSupervisor(req.user) || userHasAnyPermission(req.user, ['reports.view', 'products.manage']);

    const workOrder = await prisma.workOrder.findFirst({
      where: { id: String(id), tenantId },
      include: {
        customer: true,
        vehicle: true,
        services: {
          include: {
            serviceType: true
          }
        },
        parts: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                barcode: true,
                brand: true,
                vehicleType: true,
                storageLocation: true,
                sellPrice: true,
                sellPriceRetail: true,
                sellPriceMitra: true,
                sellPriceGrosir: true,
                stock: true,
                ...(canSeeCost ? { buyPrice: true } : {})
              }
            }
          }
        },
        returns: {
          include: {
            items: true
          }
        }
      }
    });

    if (!workOrder) {
      return res.status(404).json({ error: 'SPK tidak ditemukan' });
    }

    res.json(formatWorkOrderResponse(workOrder, canSeeCost));
  } catch (error) {
    console.error('Error fetching work order detail:', error);
    res.status(500).json({ error: 'Gagal memuat rincian SPK' });
  }
});

// POST /api/bengkel/work-orders
router.post('/', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const outletId = (req as any).outletId;
    const canOverridePrice = userHasAnyPermission(req.user, ['pos.discount']);
    const {
      customerId,
      customerName,
      customerPhone,
      vehicleId,
      vehiclePlate,
      vehicleBrand,
      vehicleModel,
      vehicleType,
      currentKm,
      complaint,
      notes,
      priceTier,
      mechanicId,
      services,
      parts
    } = req.body;

    if (!vehiclePlate || !String(vehiclePlate).trim()) {
      return res.status(400).json({ error: 'Nomor plat kendaraan wajib diisi' });
    }

    const cleanPlate = String(vehiclePlate).trim().toUpperCase();
    const effectivePriceTier = normalizePriceTier(priceTier);

    // Pre-validate array payloads before opening DB transaction
    if (Array.isArray(services)) {
      for (const s of services) {
        if (parsePositiveIntQty(s.qty ?? 1) === null) {
          return res.status(400).json({ error: 'Kuantitas jasa harus berupa bilangan bulat minimal 1', code: 'INVALID_QTY' });
        }
        if (s.price !== undefined && parseNonNegativeMoney(s.price) === null) {
          return res.status(400).json({ error: 'Harga jasa tidak valid (tidak boleh negatif)', code: 'INVALID_PRICE' });
        }
      }
    }
    if (Array.isArray(parts)) {
      for (const p of parts) {
        if (parsePositiveIntQty(p.qty ?? 1) === null) {
          return res.status(400).json({ error: 'Kuantitas sparepart harus berupa bilangan bulat minimal 1', code: 'INVALID_QTY' });
        }
        if (p.price !== undefined && parseNonNegativeMoney(p.price) === null) {
          return res.status(400).json({ error: 'Harga sparepart tidak valid (tidak boleh negatif)', code: 'INVALID_PRICE' });
        }
      }
    }

    const createdWorkOrder = await prisma.$transaction(async (tx) => {
      // 1. Resolve or create customer strictly within tenantId
      let finalCustomerId: number | null = null;
      let finalCustomerName = customerName ? String(customerName).trim() : 'Pelanggan Umum';
      let finalCustomerPhone = customerPhone ? String(customerPhone).trim() : null;

      if (customerId !== undefined && customerId !== null && customerId !== '') {
        const parsedCustId = parseInt(String(customerId), 10);
        if (isNaN(parsedCustId)) {
          throw Object.assign(new Error('ID pelanggan tidak valid'), { statusCode: 400 });
        }
        const cust = await tx.customer.findFirst({
          where: { id: parsedCustId, tenantId }
        });
        if (!cust) {
          throw Object.assign(new Error('Pelanggan tidak ditemukan pada bengkel ini'), { statusCode: 404, code: 'FOREIGN_CUSTOMER_REJECTED' });
        }
        finalCustomerId = cust.id;
        if (finalCustomerName && finalCustomerName !== 'Pelanggan Umum' && finalCustomerName !== 'Konsumen Walk-In' && cust.phone?.startsWith('WALKIN-')) {
          await tx.customer.update({
            where: { id: cust.id },
            data: { name: finalCustomerName }
          });
        } else {
          finalCustomerName = cust.name;
        }
        finalCustomerPhone = cust.phone;
      } else if (finalCustomerPhone) {
        const cleanDigits = finalCustomerPhone.replace(/\D/g, '');
        const phoneVariants = [finalCustomerPhone];
        if (cleanDigits.startsWith('62')) {
          phoneVariants.push('0' + cleanDigits.slice(2));
          phoneVariants.push('+' + cleanDigits);
        } else if (cleanDigits.startsWith('0')) {
          phoneVariants.push('+62' + cleanDigits.slice(1));
          phoneVariants.push('62' + cleanDigits.slice(1));
        }

        const existingCust = await tx.customer.findFirst({
          where: {
            tenantId,
            phone: { in: phoneVariants }
          }
        });
        if (existingCust) {
          finalCustomerId = existingCust.id;
          finalCustomerName = existingCust.name;
        } else {
          const newCust = await tx.customer.create({
            data: {
              tenantId,
              name: finalCustomerName,
              phone: finalCustomerPhone,
              priceTier: effectivePriceTier
            }
          });
          finalCustomerId = newCust.id;
        }
      }

      if (!finalCustomerId) {
        const walkInPhone = `WALKIN-${cleanPlate}`;
        let walkInCust = await tx.customer.findFirst({
          where: { tenantId, phone: walkInPhone }
        });
        if (!walkInCust) {
          walkInCust = await tx.customer.create({
            data: {
              tenantId,
              name: finalCustomerName || `Konsumen ${cleanPlate}`,
              phone: walkInPhone,
              priceTier: effectivePriceTier
            }
          });
        } else if (finalCustomerName && finalCustomerName !== 'Pelanggan Umum' && finalCustomerName !== 'Konsumen Walk-In') {
          await tx.customer.update({
            where: { id: walkInCust.id },
            data: { name: finalCustomerName }
          });
        }
        finalCustomerId = walkInCust.id;
      }

      // 2. Validate vehicleId ownership if supplied, else upsert by (tenantId, plateNumber)
      let finalVehicleId: string | null = null;
      if (vehicleId) {
        const ownedVehicle = await tx.vehicle.findFirst({
          where: { id: String(vehicleId), tenantId }
        });
        if (!ownedVehicle) {
          throw Object.assign(new Error('Kendaraan tidak ditemukan pada bengkel ini'), { statusCode: 404, code: 'FOREIGN_VEHICLE_REJECTED' });
        }
        finalVehicleId = ownedVehicle.id;
      } else {
        const vehicleRecord = await tx.vehicle.upsert({
          where: {
            tenantId_plateNumber: {
              tenantId,
              plateNumber: cleanPlate
            }
          },
          update: {
            ...(finalCustomerId && { customerId: finalCustomerId }),
            ...(vehicleBrand && { brand: String(vehicleBrand).trim() }),
            ...(vehicleModel && { model: String(vehicleModel).trim() }),
            ...(vehicleType && { vehicleType })
          },
          create: {
            tenantId,
            customerId: finalCustomerId,
            plateNumber: cleanPlate,
            brand: vehicleBrand ? String(vehicleBrand).trim() : '',
            model: vehicleModel ? String(vehicleModel).trim() : '',
            vehicleType: vehicleType || 'MOTOR'
          }
        });
        finalVehicleId = vehicleRecord.id;
      }

      // 2b. Validate header mechanicId strictly within tenantId (prevent cross-tenant FK injection)
      let headerMechanicId: number | null = null;
      let headerMechanicName: string | null = null;
      if (mechanicId !== undefined && mechanicId !== null && mechanicId !== '') {
        const parsedMechId = parseInt(String(mechanicId), 10);
        if (!Number.isInteger(parsedMechId) || parsedMechId <= 0) {
          throw Object.assign(new Error('ID mekanik tidak valid'), { statusCode: 400 });
        }
        const mechMember = await tx.tenantMembership.findFirst({
          where: { tenantId, userId: parsedMechId, status: 'ACTIVE' },
          include: { user: { select: { id: true, name: true, username: true } } }
        });
        if (!mechMember || !mechMember.user) {
          throw Object.assign(new Error('Mekanik tidak ditemukan pada bengkel ini'), { statusCode: 404, code: 'FOREIGN_MECHANIC_REJECTED' });
        }
        headerMechanicId = mechMember.user.id;
        headerMechanicName = mechMember.user.name || mechMember.user.username;
      }

      // 3. Generate SPK Number atomically inside tx
      const spkNumber = await generateSpkNumber(tenantId, tx);

      // 4. Create WorkOrder Header
      const wo = await tx.workOrder.create({
        data: {
          tenantId,
          outletId: outletId || null,
          spkNumber,
          vehiclePlate: cleanPlate,
          vehicleBrand: vehicleBrand ? String(vehicleBrand).trim() : null,
          vehicleModel: vehicleModel ? String(vehicleModel).trim() : null,
          vehicleType: vehicleType || 'MOTOR',
          vehicleId: finalVehicleId,
          customerId: finalCustomerId,
          mechanicId: headerMechanicId,
          mechanicName: headerMechanicName,
          odometer: currentKm ? (parseInt(String(currentKm), 10) || null) : null,
          complaint: complaint ? String(complaint).trim() : null,
          notes: notes ? String(notes).trim() : null,
          priceTier: effectivePriceTier,
          status: 'PENDING',
          totalServices: 0,
          totalParts: 0,
          totalAmount: 0
        }
      });

      // 5. Add Services with strict tenant ownership & server-authoritative pricing
      let totalServices = 0;
      if (Array.isArray(services) && services.length > 0) {
        for (const s of services) {
          const qty = parsePositiveIntQty(s.qty ?? 1)!;
          let resolvedServiceTypeId: string | null = null;
          let resolvedServiceName = String(s.serviceName || s.name || '').trim();
          let resolvedPrice = parseNonNegativeMoney(s.price ?? 0) ?? 0;

          if (s.serviceTypeId) {
            const st = await tx.serviceType.findFirst({
              where: { id: String(s.serviceTypeId), tenantId, deletedAt: null }
            });
            if (!st) {
              throw Object.assign(new Error('Katalog jasa tidak ditemukan pada bengkel ini'), {
                statusCode: 404,
                code: 'FOREIGN_SERVICE_TYPE_REJECTED'
              });
            }
            resolvedServiceTypeId = st.id;
            resolvedServiceName = resolvedServiceName || st.name;
            const dbPrice = resolveBengkelServicePrice(st, effectivePriceTier);
            resolvedPrice = canOverridePrice && s.price !== undefined && parseNonNegativeMoney(s.price) !== null
              ? parseNonNegativeMoney(s.price)!
              : dbPrice;
          } else if (!resolvedServiceName) {
            throw Object.assign(new Error('Nama jasa wajib diisi'), { statusCode: 400 });
          }

          let verifiedMechanicId: number | null = null;
          let verifiedMechanicName: string | null = null;
          if (s.mechanicId !== undefined && s.mechanicId !== null && s.mechanicId !== '') {
            const mId = parseInt(String(s.mechanicId), 10);
            if (isNaN(mId)) {
              throw Object.assign(new Error('ID mekanik tidak valid'), { statusCode: 400 });
            }
            const membership = await tx.tenantMembership.findFirst({
              where: { userId: mId, tenantId, status: 'ACTIVE' },
              include: { user: { select: { id: true, name: true, status: true } } }
            });
            if (!membership || membership.user?.status !== 'Aktif') {
              throw Object.assign(new Error('Mekanik tidak terdaftar aktif di bengkel ini'), {
                statusCode: 400,
                code: 'FOREIGN_MECHANIC_REJECTED'
              });
            }
            verifiedMechanicId = membership.user.id;
            verifiedMechanicName = membership.user.name;
          }

          const subtotal = Math.round(qty * resolvedPrice);
          totalServices += subtotal;

          await tx.workOrderService.create({
            data: {
              tenantId,
              workOrderId: wo.id,
              serviceTypeId: resolvedServiceTypeId,
              serviceName: resolvedServiceName,
              vehicleType: s.vehicleType || wo.vehicleType || 'MOTOR',
              price: resolvedPrice,
              qty,
              subtotal,
              mechanicId: verifiedMechanicId,
              mechanicName: verifiedMechanicName
            }
          });
        }
      }

      // 6. Add Parts with strict tenant ownership, server 3-tier pricing & atomic stock decrement
      let totalParts = 0;
      if (Array.isArray(parts) && parts.length > 0) {
        for (const p of parts) {
          const qty = parsePositiveIntQty(p.qty ?? 1)!;
          let resolvedProductId: number | null = null;
          let resolvedPartName = String(p.partName || p.name || '').trim();
          let resolvedPartCode: string | null = p.partCode ? String(p.partCode).trim() : null;
          let resolvedPrice = parseNonNegativeMoney(p.price ?? 0) ?? 0;
          let resolvedBuyPrice = 0;

          if (p.productId !== undefined && p.productId !== null && p.productId !== '') {
            const prodId = parseInt(String(p.productId), 10);
            if (isNaN(prodId)) {
              throw Object.assign(new Error('ID produk sparepart tidak valid'), { statusCode: 400 });
            }
            const prod = await tx.product.findFirst({
              where: { id: prodId, tenantId, deletedAt: null }
            });
            if (!prod) {
              throw Object.assign(new Error('Sparepart tidak ditemukan pada katalog bengkel ini'), {
                statusCode: 404,
                code: 'FOREIGN_PRODUCT_REJECTED'
              });
            }
            const deducted = await tx.product.updateMany({
              where: { id: prod.id, tenantId, stock: { gte: qty } },
              data: { stock: { decrement: qty } }
            });
            if (deducted.count === 0) {
              throw Object.assign(
                new Error(`Stok sparepart "${prod.name}" tidak mencukupi (sisa ${prod.stock}, diminta ${qty})`),
                { statusCode: 400, code: 'INSUFFICIENT_STOCK' }
              );
            }
            resolvedProductId = prod.id;
            resolvedPartName = resolvedPartName || prod.name;
            resolvedPartCode = resolvedPartCode || prod.barcode || null;
            resolvedBuyPrice = Math.max(0, Number(prod.buyPrice || 0));
            const dbPrice = resolveBengkelProductPrice(prod, effectivePriceTier, qty);
            resolvedPrice = canOverridePrice && p.price !== undefined && parseNonNegativeMoney(p.price) !== null
              ? parseNonNegativeMoney(p.price)!
              : dbPrice;
          } else if (!resolvedPartName) {
            throw Object.assign(new Error('Nama sparepart wajib diisi'), { statusCode: 400 });
          }

          const subtotal = Math.round(qty * resolvedPrice);
          totalParts += subtotal;

          await tx.workOrderPart.create({
            data: {
              tenantId,
              workOrderId: wo.id,
              productId: resolvedProductId,
              partName: resolvedPartName,
              partCode: resolvedPartCode,
              qty,
              price: resolvedPrice,
              buyPrice: resolvedBuyPrice,
              subtotal,
              stockDeducted: Boolean(resolvedProductId)
            }
          });
        }
      }

      const totalAmount = totalServices + totalParts;
      const updatedWo = await tx.workOrder.update({
        where: { id: wo.id },
        data: {
          totalServices,
          totalParts,
          totalAmount
        },
        include: {
          services: true,
          parts: true,
          customer: true,
          vehicle: true
        }
      });

      return updatedWo;
    });

    req.app.get('io')?.to(`tenant:${tenantId}`).emit('spk:created', {
      workOrderId: createdWorkOrder.id,
      spkNumber: createdWorkOrder.spkNumber,
      status: createdWorkOrder.status
    });

    // Jangan kirim spam WA ke nomor walk-in sintetis (WALKIN-...)
    const custPhone = createdWorkOrder.customer?.phone;
    const custName = createdWorkOrder.customer?.name || 'Pelanggan';
    if (custPhone && !custPhone.startsWith('WALKIN-')) {
      WANotifService.sendSPKReceived({
        tenantId,
        customerName: custName,
        customerPhone: custPhone,
        spkNumber: createdWorkOrder.spkNumber,
        vehiclePlate: createdWorkOrder.vehiclePlate || '',
        vehicleBrand: createdWorkOrder.vehicleBrand || undefined,
        vehicleModel: createdWorkOrder.vehicleModel || undefined,
        complaint: createdWorkOrder.complaint || undefined
      }).then((sent) => {
        if (sent) {
          prisma.workOrder.updateMany({
            where: { id: createdWorkOrder.id, tenantId },
            data: { notifReceivedSent: true }
          }).catch(console.error);
        }
      }).catch(console.error);
    }

    const canSeeCost = isBengkelSupervisor(req.user) || userHasAnyPermission(req.user, ['reports.view', 'products.manage']);
    res.status(201).json(formatWorkOrderResponse(createdWorkOrder, canSeeCost));
  } catch (error: any) {
    console.error('Error creating work order:', error);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ error: error.message || 'Gagal membuat SPK', code: error.code });
  }
});

// PATCH /api/bengkel/work-orders/:id (Update header SPK & reprice item katalog bila priceTier berubah)
router.patch('/:id', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;
    const {
      vehiclePlate,
      vehicleBrand,
      vehicleModel,
      vehicleType,
      currentKm,
      odometer,
      customerName,
      customerPhone,
      priceTier,
      complaint,
      notes,
      diagnosis
    } = req.body || {};

    const updatedWorkOrder = await prisma.$transaction(async (tx) => {
      const existing = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId },
        include: {
          services: true,
          parts: true,
          customer: true
        }
      });
      if (!existing) {
        throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      }
      if (IMMUTABLE_SPK_STATUSES.has(existing.status)) {
        throw Object.assign(new Error('SPK yang sudah lunas/selesai/dibatalkan tidak dapat diubah'), {
          statusCode: 400,
          code: 'SPK_IMMUTABLE'
        });
      }

      const nextPlate = vehiclePlate && String(vehiclePlate).trim()
        ? String(vehiclePlate).trim().toUpperCase()
        : existing.vehiclePlate;
      const nextTier = priceTier !== undefined ? normalizePriceTier(priceTier) : normalizePriceTier(existing.priceTier);
      const rawKm = currentKm !== undefined ? currentKm : odometer;
      const nextKm = rawKm !== undefined
        ? (rawKm === null || rawKm === '' ? null : (parseInt(String(rawKm), 10) || null))
        : existing.odometer;

      // Update info pelanggan jika SPK terkait customer di tenant ini
      if (existing.customerId && (customerName !== undefined || customerPhone !== undefined)) {
        const cleanName = customerName ? String(customerName).trim() : undefined;
        const cleanPhone = customerPhone !== undefined ? String(customerPhone || '').trim() : undefined;
        const custUpdate: any = {};
        if (cleanName) custUpdate.name = cleanName;
        if (cleanPhone && !cleanPhone.startsWith('WALKIN-')) {
          const dupPhone = await tx.customer.findFirst({
            where: { tenantId, phone: cleanPhone, id: { not: existing.customerId } }
          });
          if (!dupPhone) custUpdate.phone = cleanPhone;
        }
        if (Object.keys(custUpdate).length > 0) {
          await tx.customer.updateMany({
            where: { id: existing.customerId, tenantId },
            data: custUpdate
          });
        }
      }

      // Sinkronkan profil kendaraan terkait
      if (existing.vehicleId && (vehicleBrand !== undefined || vehicleModel !== undefined || vehicleType !== undefined)) {
        await tx.vehicle.updateMany({
          where: { id: existing.vehicleId, tenantId },
          data: {
            ...(vehicleBrand !== undefined && { brand: String(vehicleBrand || '').trim() }),
            ...(vehicleModel !== undefined && { model: String(vehicleModel || '').trim() }),
            ...(vehicleType !== undefined && { vehicleType: String(vehicleType || 'MOTOR') })
          }
        });
      }

      await tx.workOrder.update({
        where: { id: existing.id },
        data: {
          vehiclePlate: nextPlate,
          ...(vehicleBrand !== undefined && { vehicleBrand: vehicleBrand ? String(vehicleBrand).trim() : null }),
          ...(vehicleModel !== undefined && { vehicleModel: vehicleModel ? String(vehicleModel).trim() : null }),
          ...(vehicleType !== undefined && { vehicleType: String(vehicleType || existing.vehicleType) }),
          odometer: nextKm,
          priceTier: nextTier,
          ...(complaint !== undefined && { complaint: complaint ? String(complaint).trim() : null }),
          ...(notes !== undefined && { notes: notes ? String(notes).trim() : null }),
          ...(diagnosis !== undefined && { diagnosis: diagnosis ? String(diagnosis).trim() : null })
        }
      });

      // Jika priceTier berubah, hitung ulang harga katalog item sesuai tier baru (server-authoritative)
      if (nextTier !== normalizePriceTier(existing.priceTier)) {
        for (const s of existing.services) {
          if (!s.serviceTypeId) continue;
          const st = await tx.serviceType.findFirst({
            where: { id: s.serviceTypeId, tenantId, deletedAt: null }
          });
          if (st) {
            const newPrice = resolveBengkelServicePrice(st, nextTier);
            await tx.workOrderService.updateMany({
              where: { id: s.id, workOrderId: existing.id, tenantId },
              data: { price: newPrice, subtotal: Math.round(newPrice * s.qty) }
            });
          }
        }
        for (const p of existing.parts) {
          if (!p.productId) continue;
          const prod = await tx.product.findFirst({
            where: { id: p.productId, tenantId, deletedAt: null }
          });
          if (prod) {
            const newPrice = resolveBengkelProductPrice(prod, nextTier, p.qty);
            await tx.workOrderPart.updateMany({
              where: { id: p.id, workOrderId: existing.id, tenantId },
              data: { price: newPrice, subtotal: Math.round(newPrice * p.qty) }
            });
          }
        }
        await recalculateWorkOrderTotals(existing.id, tenantId, tx);
      }

      return tx.workOrder.findFirst({
        where: { id: existing.id, tenantId },
        include: {
          customer: true,
          vehicle: true,
          services: { include: { serviceType: true } },
          parts: { include: { product: { select: { id: true, name: true, barcode: true, storageLocation: true, stock: true } } } }
        }
      });
    });

    req.app.get('io')?.to(`tenant:${tenantId}`).emit('spk:status_updated', {
      workOrderId: id,
      updated: true
    });

    const canSeeCost = isBengkelSupervisor(req.user) || userHasAnyPermission(req.user, ['reports.view', 'products.manage']);
    res.json(formatWorkOrderResponse(updatedWorkOrder, canSeeCost));
  } catch (error: any) {
    console.error('Error updating work order header:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memperbarui data SPK', code: error.code });
  }
});

// PATCH /api/bengkel/work-orders/:id/status
router.patch('/:id/status', requirePermission(['bengkel.spk.work', 'pos.create', 'pos.void']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;
    const { status, mechanicNotes, cancelReason } = req.body;

    if (!status || typeof status !== 'string') {
      return res.status(400).json({ error: 'Status tujuan wajib diisi' });
    }

    if (status === 'PAID') {
      return res.status(400).json({
        error: 'Status Lunas (PAID) tidak dapat diubah secara manual. Silakan proses melalui pembayaran POS Kasir atau pelunasan Invoice B2B.'
      });
    }

    // Pembatalan SPK membutuhkan izin void / supervisor
    if (status === 'CANCELLED' && !userHasAnyPermission(req.user, ['pos.void'])) {
      return res.status(403).json({
        error: 'Akses Ditolak: Hanya Owner/Manager atau staf berizin Void yang dapat membatalkan SPK.',
        code: 'FORBIDDEN_VOID'
      });
    }

    const { updated, prevCustomer, prevNotifDoneSent } = await prisma.$transaction(async (tx) => {
      const existing = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId },
        include: {
          services: true,
          parts: true,
          customer: true
        }
      });

      if (!existing) {
        throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      }

      const currentStatus = existing.status;
      const allowed = VALID_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(status)) {
        throw Object.assign(
          new Error(`Transisi status tidak valid: dari ${currentStatus} ke ${status}. Status yang diizinkan: [${allowed.join(', ')}]`),
          { statusCode: 400, code: 'INVALID_STATUS_TRANSITION' }
        );
      }

      if (status === 'CANCELLED') {
        const activeInvoiceItem = await tx.workOrderInvoiceItem.findFirst({
          where: {
            workOrderId: existing.id,
            invoice: {
              tenantId,
              status: { notIn: ['VOID'] }
            }
          },
          include: {
            invoice: { select: { invoiceNumber: true, status: true } }
          }
        });

        if (activeInvoiceItem) {
          throw Object.assign(
            new Error(`SPK ${existing.spkNumber} tidak dapat dibatalkan karena sudah terdaftar pada Invoice B2B ${activeInvoiceItem.invoice.invoiceNumber} (Status: ${activeInvoiceItem.invoice.status}). Silakan batalkan (VOID) invoice tersebut terlebih dahulu.`),
            { statusCode: 400 }
          );
        }
      }

      // Atomic status transition claim (anti-TOCTOU race!)
      const claimed = await tx.workOrder.updateMany({
        where: { id: existing.id, tenantId, status: currentStatus },
        data: {
          status,
          ...(status === 'IN_PROGRESS' && !existing.startedAt ? { startedAt: new Date() } : {}),
          ...(status === 'DONE' && !existing.completedAt ? { completedAt: new Date() } : {}),
          ...(status === 'DELIVERED' && !existing.deliveredAt ? { deliveredAt: new Date() } : {}),
          ...(status === 'CANCELLED' ? { cancelledAt: new Date(), cancelReason: cancelReason ? String(cancelReason).trim() : null } : {}),
          ...(mechanicNotes !== undefined ? { diagnosis: String(mechanicNotes) } : {})
        }
      });

      if (claimed.count === 0) {
        throw Object.assign(new Error('Status SPK telah berubah secara bersamaan. Silakan muat ulang.'), {
          statusCode: 409,
          code: 'CONCURRENT_STATUS_CONFLICT'
        });
      }

      if (status === 'CANCELLED') {
        const partsToRestore = await tx.workOrderPart.findMany({
          where: { workOrderId: existing.id, tenantId, stockDeducted: true }
        });

        for (const p of partsToRestore) {
          if (p.productId) {
            const marked = await tx.workOrderPart.updateMany({
              where: { id: p.id, tenantId, stockDeducted: true },
              data: { stockDeducted: false }
            });
            if (marked.count > 0) {
              await tx.product.updateMany({
                where: { id: p.productId, tenantId },
                data: { stock: { increment: p.qty } }
              });
            }
          }
        }

        if (currentStatus === 'PAID') {
          await applyWorkOrderCommissions(tx, tenantId, existing, -1);
        }
      }

      const fresh = await tx.workOrder.findFirst({
        where: { id: existing.id, tenantId },
        include: {
          services: true,
          parts: true,
          customer: true
        }
      });

      return {
        updated: fresh!,
        prevCustomer: existing.customer,
        prevNotifDoneSent: existing.notifDoneSent
      };
    });

    if (status === 'CANCELLED') {
      AuditLogger.log({
        tenantId,
        action: 'SPK_CANCELLED',
        resource: 'WORK_ORDER',
        resourceId: updated.spkNumber,
        description: `SPK ${updated.spkNumber} dibatalkan oleh ${req.user?.username || 'staff'}. Alasan: ${cancelReason || '-'}`,
        severity: 'WARNING'
      }, req).catch(() => {});
    }

    req.app.get('io')?.to(`tenant:${tenantId}`).emit('spk:status_updated', {
      workOrderId: updated.id,
      spkNumber: updated.spkNumber,
      status: updated.status
    });

    const existingCustPhone = prevCustomer?.phone;
    const existingCustName = prevCustomer?.name || 'Pelanggan';
    if (status === 'DONE' && existingCustPhone && !existingCustPhone.startsWith('WALKIN-') && !prevNotifDoneSent) {
      WANotifService.sendSPKDone({
        tenantId,
        customerName: existingCustName,
        customerPhone: existingCustPhone,
        spkNumber: updated.spkNumber,
        vehiclePlate: updated.vehiclePlate || '',
        totalAmount: updated.totalAmount
      }).then((sent) => {
        if (sent) {
          prisma.workOrder.updateMany({
            where: { id: updated.id, tenantId },
            data: { notifDoneSent: true }
          }).catch(console.error);
        }
      }).catch(console.error);
    }

    const canSeeCost = isBengkelSupervisor(req.user) || userHasAnyPermission(req.user, ['reports.view', 'products.manage']);
    res.json(formatWorkOrderResponse(updated, canSeeCost));
  } catch (error: any) {
    console.error('Error updating SPK status:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal mengubah status SPK', code: error.code });
  }
});

// POST /api/bengkel/work-orders/:id/parts (Add part to existing SPK)
router.post('/:id/parts', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;
    const { productId, partName, partCode, qty, unitPrice, price } = req.body;
    const canOverridePrice = userHasAnyPermission(req.user, ['pos.discount']);

    const parsedQty = parsePositiveIntQty(qty ?? 1);
    if (parsedQty === null) {
      return res.status(400).json({ error: 'Kuantitas sparepart harus bilangan bulat minimal 1', code: 'INVALID_QTY' });
    }
    const rawSuppliedPrice = unitPrice !== undefined ? unitPrice : price;
    if (rawSuppliedPrice !== undefined && parseNonNegativeMoney(rawSuppliedPrice) === null) {
      return res.status(400).json({ error: 'Harga sparepart tidak valid (tidak boleh negatif)', code: 'INVALID_PRICE' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId }
      });

      if (!existing) {
        throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      }
      if (IMMUTABLE_SPK_STATUSES.has(existing.status)) {
        throw Object.assign(new Error('Tidak dapat menambah sparepart pada SPK yang sudah selesai atau dibatalkan'), { statusCode: 400 });
      }

      const tier = normalizePriceTier(existing.priceTier);
      let resolvedProductId: number | null = null;
      let resolvedPartName = partName ? String(partName).trim() : '';
      let resolvedPartCode = partCode ? String(partCode).trim() : null;
      let resolvedPrice = parseNonNegativeMoney(rawSuppliedPrice ?? 0) ?? 0;
      let resolvedBuyPrice = 0;

      if (productId !== undefined && productId !== null && productId !== '') {
        const prodId = parseInt(String(productId), 10);
        if (isNaN(prodId)) {
          throw Object.assign(new Error('ID produk sparepart tidak valid'), { statusCode: 400 });
        }
        const prod = await tx.product.findFirst({
          where: { id: prodId, tenantId, deletedAt: null }
        });
        if (!prod) {
          throw Object.assign(new Error('Sparepart tidak ditemukan pada katalog bengkel ini'), {
            statusCode: 404,
            code: 'FOREIGN_PRODUCT_REJECTED'
          });
        }
        const deducted = await tx.product.updateMany({
          where: { id: prod.id, tenantId, stock: { gte: parsedQty } },
          data: { stock: { decrement: parsedQty } }
        });
        if (deducted.count === 0) {
          throw Object.assign(new Error(`Stok sparepart "${prod.name}" tidak mencukupi (sisa ${prod.stock})`), {
            statusCode: 400,
            code: 'INSUFFICIENT_STOCK'
          });
        }
        resolvedProductId = prod.id;
        resolvedPartName = resolvedPartName || prod.name;
        resolvedPartCode = resolvedPartCode || prod.barcode || null;
        resolvedBuyPrice = Math.max(0, Number(prod.buyPrice || 0));
        const dbPrice = resolveBengkelProductPrice(prod, tier, parsedQty);
        resolvedPrice = canOverridePrice && rawSuppliedPrice !== undefined && parseNonNegativeMoney(rawSuppliedPrice) !== null
          ? parseNonNegativeMoney(rawSuppliedPrice)!
          : dbPrice;
      } else if (!resolvedPartName) {
        throw Object.assign(new Error('Nama sparepart wajib diisi'), { statusCode: 400 });
      }

      const part = await tx.workOrderPart.create({
        data: {
          tenantId,
          workOrderId: existing.id,
          productId: resolvedProductId,
          partName: resolvedPartName,
          partCode: resolvedPartCode,
          qty: parsedQty,
          price: resolvedPrice,
          buyPrice: resolvedBuyPrice,
          subtotal: Math.round(parsedQty * resolvedPrice),
          stockDeducted: Boolean(resolvedProductId)
        }
      });

      await recalculateWorkOrderTotals(existing.id, tenantId, tx);
      return part;
    });

    res.status(201).json(result);
  } catch (error: any) {
    console.error('Error adding part to SPK:', error);
    res.status(error.statusCode || 400).json({ error: error.message || 'Gagal menambahkan sparepart', code: error.code });
  }
});

// PATCH /api/bengkel/work-orders/:id/parts/:partId (Update qty sparepart SPK dengan penyesuaian stok atomik)
router.patch('/:id/parts/:partId', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id, partId } = req.params;
    const parsedQty = parsePositiveIntQty(req.body?.qty);
    if (parsedQty === null) {
      return res.status(400).json({ error: 'Kuantitas sparepart harus bilangan bulat minimal 1', code: 'INVALID_QTY' });
    }

    const updatedPart = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wo_part:${tenantId}:${String(id)}`}))`;

      const wo = await tx.workOrder.findFirst({ where: { id: String(id), tenantId } });
      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (IMMUTABLE_SPK_STATUSES.has(wo.status)) {
        throw Object.assign(new Error('Tidak dapat mengubah sparepart pada SPK yang sudah lunas/selesai/dibatalkan'), {
          statusCode: 400,
          code: 'SPK_IMMUTABLE'
        });
      }

      const part = await tx.workOrderPart.findFirst({
        where: { id: String(partId), workOrderId: wo.id, tenantId }
      });
      if (!part) throw Object.assign(new Error('Sparepart tidak ditemukan pada SPK ini'), { statusCode: 404 });

      const delta = parsedQty - part.qty;
      let resolvedPrice = part.price;

      if (part.productId && part.stockDeducted && delta !== 0) {
        if (delta > 0) {
          const dec = await tx.product.updateMany({
            where: { id: part.productId, tenantId, stock: { gte: delta } },
            data: { stock: { decrement: delta } }
          });
          if (dec.count === 0) {
            throw Object.assign(new Error(`Stok sparepart "${part.partName}" tidak mencukupi untuk penambahan +${delta}`), {
              statusCode: 400,
              code: 'INSUFFICIENT_STOCK'
            });
          }
        } else {
          await tx.product.updateMany({
            where: { id: part.productId, tenantId },
            data: { stock: { increment: Math.abs(delta) } }
          });
        }

        // Recalculate tier price bila qty melewati minQtyGrosir
        const prod = await tx.product.findFirst({ where: { id: part.productId, tenantId } });
        if (prod) {
          resolvedPrice = resolveBengkelProductPrice(prod, normalizePriceTier(wo.priceTier), parsedQty);
        }
      }

      const nextPart = await tx.workOrderPart.update({
        where: { id: part.id },
        data: {
          qty: parsedQty,
          price: resolvedPrice,
          subtotal: Math.round(parsedQty * resolvedPrice)
        }
      });

      await recalculateWorkOrderTotals(wo.id, tenantId, tx);
      return nextPart;
    });

    res.json(updatedPart);
  } catch (error: any) {
    console.error('Error updating SPK part qty:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memperbarui kuantitas sparepart', code: error.code });
  }
});

// DELETE /api/bengkel/work-orders/:id/parts/:partId (Remove part from SPK & restore stock)
router.delete('/:id/parts/:partId', requirePermission(['pos.void', 'pos.create']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id, partId } = req.params;

    await prisma.$transaction(async (tx) => {
      const wo = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId }
      });
      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (IMMUTABLE_SPK_STATUSES.has(wo.status)) {
        throw Object.assign(new Error('Tidak dapat menghapus sparepart pada SPK yang sudah lunas/selesai/dibatalkan. Gunakan alur Retur.'), {
          statusCode: 400,
          code: 'SPK_IMMUTABLE'
        });
      }

      const part = await tx.workOrderPart.findFirst({
        where: { id: String(partId), workOrderId: wo.id, tenantId }
      });
      if (!part) throw Object.assign(new Error('Sparepart tidak ditemukan pada SPK ini'), { statusCode: 404 });

      // Atomic delete claim (anti double-restock race)
      const deleted = await tx.workOrderPart.deleteMany({
        where: { id: part.id, workOrderId: wo.id, tenantId }
      });
      if (deleted.count === 0) {
        throw Object.assign(new Error('Sparepart sudah dihapus sebelumnya'), { statusCode: 409 });
      }

      if (part.stockDeducted && part.productId) {
        await tx.product.updateMany({
          where: { id: part.productId, tenantId },
          data: { stock: { increment: part.qty } }
        });
      }

      await recalculateWorkOrderTotals(wo.id, tenantId, tx);
    });

    res.json({ success: true, message: 'Sparepart berhasil dihapus dan stok dikembalikan' });
  } catch (error: any) {
    console.error('Error removing part:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal menghapus sparepart', code: error.code });
  }
});

// POST /api/bengkel/work-orders/:id/services (Add service to existing SPK)
router.post('/:id/services', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;
    const { serviceTypeId, serviceName, price, qty, mechanicId } = req.body;
    const canOverridePrice = userHasAnyPermission(req.user, ['pos.discount']);

    const parsedQty = parsePositiveIntQty(qty ?? 1);
    if (parsedQty === null) {
      return res.status(400).json({ error: 'Kuantitas jasa harus bilangan bulat minimal 1', code: 'INVALID_QTY' });
    }
    if (price !== undefined && parseNonNegativeMoney(price) === null) {
      return res.status(400).json({ error: 'Harga jasa tidak valid (tidak boleh negatif)', code: 'INVALID_PRICE' });
    }

    const srv = await prisma.$transaction(async (tx) => {
      const wo = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId }
      });
      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (IMMUTABLE_SPK_STATUSES.has(wo.status)) {
        throw Object.assign(new Error('Tidak dapat menambah jasa pada SPK yang sudah lunas/selesai/dibatalkan'), {
          statusCode: 400,
          code: 'SPK_IMMUTABLE'
        });
      }

      const tier = normalizePriceTier(wo.priceTier);
      let verifiedServiceTypeId: string | null = null;
      let resolvedServiceName = serviceName ? String(serviceName).trim() : '';
      let resolvedPrice = parseNonNegativeMoney(price ?? 0) ?? 0;

      if (serviceTypeId) {
        const st = await tx.serviceType.findFirst({
          where: { id: String(serviceTypeId), tenantId, deletedAt: null }
        });
        if (!st) {
          throw Object.assign(new Error('Katalog jasa tidak ditemukan pada bengkel ini'), {
            statusCode: 404,
            code: 'FOREIGN_SERVICE_TYPE_REJECTED'
          });
        }
        verifiedServiceTypeId = st.id;
        resolvedServiceName = resolvedServiceName || st.name;
        const dbPrice = resolveBengkelServicePrice(st, tier);
        resolvedPrice = canOverridePrice && price !== undefined && parseNonNegativeMoney(price) !== null
          ? parseNonNegativeMoney(price)!
          : dbPrice;
      } else if (!resolvedServiceName) {
        throw Object.assign(new Error('Nama jasa wajib diisi'), { statusCode: 400 });
      }

      let verifiedMechanicId: number | null = null;
      let verifiedMechanicName: string | null = null;
      if (mechanicId !== undefined && mechanicId !== null && mechanicId !== '') {
        const mIdNum = parseInt(String(mechanicId), 10);
        if (isNaN(mIdNum)) throw Object.assign(new Error('ID mekanik tidak valid'), { statusCode: 400 });
        const membership = await tx.tenantMembership.findFirst({
          where: { userId: mIdNum, tenantId, status: 'ACTIVE' },
          include: { user: { select: { id: true, name: true, status: true } } }
        });
        if (!membership || membership.user?.status !== 'Aktif') {
          throw Object.assign(new Error('Mekanik tidak terdaftar aktif di bengkel ini'), {
            statusCode: 400,
            code: 'FOREIGN_MECHANIC_REJECTED'
          });
        }
        verifiedMechanicId = membership.user.id;
        verifiedMechanicName = membership.user.name;
      }

      const created = await tx.workOrderService.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          serviceTypeId: verifiedServiceTypeId,
          serviceName: resolvedServiceName,
          vehicleType: wo.vehicleType || 'MOTOR',
          price: resolvedPrice,
          qty: parsedQty,
          subtotal: Math.round(parsedQty * resolvedPrice),
          mechanicId: verifiedMechanicId,
          mechanicName: verifiedMechanicName
        }
      });
      await recalculateWorkOrderTotals(wo.id, tenantId, tx);
      return created;
    });

    res.status(201).json(srv);
  } catch (error: any) {
    console.error('Error adding service:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal menambahkan jasa', code: error.code });
  }
});

// PATCH /api/bengkel/work-orders/:id/services/:serviceId (Update mekanik atau qty jasa SPK)
router.patch('/:id/services/:serviceId', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id, serviceId } = req.params;
    const { mechanicId, qty } = req.body || {};

    const updatedSvc = await prisma.$transaction(async (tx) => {
      const wo = await tx.workOrder.findFirst({ where: { id: String(id), tenantId } });
      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (IMMUTABLE_SPK_STATUSES.has(wo.status)) {
        throw Object.assign(new Error('Tidak dapat mengubah jasa pada SPK yang sudah lunas/selesai/dibatalkan'), {
          statusCode: 400,
          code: 'SPK_IMMUTABLE'
        });
      }

      const svc = await tx.workOrderService.findFirst({
        where: { id: String(serviceId), workOrderId: wo.id, tenantId }
      });
      if (!svc) throw Object.assign(new Error('Jasa tidak ditemukan pada SPK ini'), { statusCode: 404 });

      const updateData: any = {};
      if (mechanicId !== undefined) {
        if (mechanicId === null || mechanicId === '') {
          updateData.mechanicId = null;
          updateData.mechanicName = null;
        } else {
          const parsedMechId = parseInt(String(mechanicId), 10);
          const mechMember = await tx.tenantMembership.findFirst({
            where: { tenantId, userId: parsedMechId, status: 'ACTIVE' },
            include: { user: { select: { id: true, name: true, username: true } } }
          });
          if (!mechMember || !mechMember.user) {
            throw Object.assign(new Error('Mekanik tidak ditemukan pada bengkel ini'), {
              statusCode: 404,
              code: 'FOREIGN_MECHANIC_REJECTED'
            });
          }
          updateData.mechanicId = mechMember.user.id;
          updateData.mechanicName = mechMember.user.name || mechMember.user.username;
        }
      }

      if (qty !== undefined) {
        const parsedQty = parsePositiveIntQty(qty);
        if (parsedQty === null) {
          throw Object.assign(new Error('Kuantitas jasa harus bilangan bulat minimal 1'), { statusCode: 400 });
        }
        updateData.qty = parsedQty;
        updateData.subtotal = Math.round(parsedQty * svc.price);
      }

      const saved = await tx.workOrderService.update({
        where: { id: svc.id },
        data: updateData
      });
      await recalculateWorkOrderTotals(wo.id, tenantId, tx);
      return saved;
    });

    res.json(updatedSvc);
  } catch (error: any) {
    console.error('Error updating SPK service:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memperbarui jasa SPK', code: error.code });
  }
});

// DELETE /api/bengkel/work-orders/:id/services/:serviceId
router.delete('/:id/services/:serviceId', requirePermission(['pos.void', 'pos.create']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id, serviceId } = req.params;

    await prisma.$transaction(async (tx) => {
      const wo = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId }
      });
      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (IMMUTABLE_SPK_STATUSES.has(wo.status)) {
        throw Object.assign(new Error('Tidak dapat menghapus jasa pada SPK yang sudah lunas/selesai/dibatalkan'), {
          statusCode: 400,
          code: 'SPK_IMMUTABLE'
        });
      }

      const deleted = await tx.workOrderService.deleteMany({
        where: { id: String(serviceId), workOrderId: wo.id, tenantId }
      });
      if (deleted.count === 0) {
        throw Object.assign(new Error('Jasa tidak ditemukan pada SPK ini'), { statusCode: 404 });
      }
      await recalculateWorkOrderTotals(wo.id, tenantId, tx);
    });

    res.json({ success: true, message: 'Jasa berhasil dihapus dari SPK' });
  } catch (error: any) {
    console.error('Error removing service:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal menghapus jasa', code: error.code });
  }
});

// POST /api/bengkel/work-orders/:id/pay (Payment processing — Atomic anti-TOCTOU & PIUTANG-safe)
router.post('/:id/pay', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const currentUserId = Number(req.user?.id);
    if (!currentUserId) return res.status(401).json({ error: 'Sesi pengguna tidak valid' });

    const { id } = req.params;
    const {
      paymentMethod = 'TUNAI',
      paidAmount,
      discountAmount,
      discount,
      voucherCode,
      voucherId,
      dueDate,
      debtNotes,
      isDirectSale,
      splitCash,
      splitNonCash,
      splitNonCashMethod,
      vehicleBrand,
      vehicleModel,
      currentKm,
      vehicleType
    } = req.body;

    // Strict tenant-scoped Shift check (no fail-open spread!)
    const activeShift = await prisma.shift.findFirst({
      where: {
        status: { in: ['Open', 'OPEN'] },
        tenantId
      }
    });

    if (!activeShift) {
      return res.status(400).json({
        error: 'Shift kasir belum dibuka. Harap buka shift kasir dan masukkan modal awal laci terlebih dahulu sebelum melayani pembayaran.',
        shiftRequired: true
      });
    }

    const pmUpper = String(paymentMethod || 'TUNAI').trim().toUpperCase();
    const isSplit = pmUpper === 'SPLIT';
    const isPiutang = pmUpper === 'PIUTANG' || pmUpper === 'TEMPO' || pmUpper === 'BON';
    const isCash = pmUpper === 'TUNAI' || pmUpper === 'CASH';

    const result = await prisma.$transaction(async (tx) => {
      const wo = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId },
        include: {
          services: true,
          parts: true,
          customer: true
        }
      });

      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (wo.status === 'CANCELLED') {
        throw Object.assign(new Error('SPK yang sudah dibatalkan tidak dapat dibayar'), { statusCode: 400, code: 'SPK_CANCELLED' });
      }
      if (wo.status === 'PAID' || wo.status === 'DELIVERED') {
        throw Object.assign(new Error('SPK ini sudah dibayar sebelumnya'), { statusCode: 409, code: 'SPK_ALREADY_PAID' });
      }

      const grossSubtotal = Math.max(0, Number(wo.totalServices || 0) + Number(wo.totalParts || 0));

      // Validate & compute voucher discount server-side if supplied
      let voucherDiscount = 0;
      let appliedVoucherId: number | null = null;
      if (voucherCode || voucherId) {
        const now = new Date();
        const vWhere: any = { tenantId, status: 'Aktif' };
        if (voucherId) vWhere.id = parseInt(String(voucherId), 10);
        else vWhere.code = String(voucherCode).trim().toUpperCase();

        const voucher = await tx.voucher.findFirst({ where: vWhere });
        if (!voucher) {
          throw Object.assign(new Error('Voucher tidak ditemukan atau tidak aktif pada bengkel ini'), { statusCode: 400, code: 'INVALID_VOUCHER' });
        }
        if (voucher.validFrom && now < new Date(voucher.validFrom)) {
          throw Object.assign(new Error('Voucher belum berlaku'), { statusCode: 400, code: 'VOUCHER_NOT_STARTED' });
        }
        if (voucher.validUntil && now > new Date(voucher.validUntil)) {
          throw Object.assign(new Error('Voucher sudah kedaluwarsa'), { statusCode: 400, code: 'VOUCHER_EXPIRED' });
        }
        if (voucher.minSpend && grossSubtotal < voucher.minSpend) {
          throw Object.assign(new Error(`Minimal belanja voucher Rp ${voucher.minSpend.toLocaleString('id-ID')}`), { statusCode: 400, code: 'VOUCHER_MIN_SPEND' });
        }
        if (voucher.maxUsage && voucher.usedCount >= voucher.maxUsage) {
          throw Object.assign(new Error('Kuota pemakaian voucher sudah habis'), { statusCode: 400, code: 'VOUCHER_EXHAUSTED' });
        }

        // Atomic voucher usage increment
        const vClaim = await tx.voucher.updateMany({
          where: {
            id: voucher.id,
            tenantId,
            status: 'Aktif',
            ...(voucher.maxUsage ? { usedCount: { lt: voucher.maxUsage } } : {})
          },
          data: { usedCount: { increment: 1 } }
        });
        if (vClaim.count === 0) {
          throw Object.assign(new Error('Kuota voucher baru saja habis'), { statusCode: 409, code: 'VOUCHER_EXHAUSTED' });
        }

        appliedVoucherId = voucher.id;
        voucherDiscount = voucher.type === 'PERCENT'
          ? Math.round(grossSubtotal * Math.min(100, Math.max(0, voucher.amount)) / 100)
          : Math.round(Math.max(0, voucher.amount));
      }

      // Validate manual discount (requires pos.discount permission if > 0)
      const rawDiscountInput = discountAmount !== undefined && discountAmount !== null
        ? discountAmount
        : (discount !== undefined && discount !== null ? discount : null);

      let manualDiscount = 0;
      if (rawDiscountInput !== null) {
        const parsedInput = Number(rawDiscountInput);
        if (!Number.isFinite(parsedInput) || parsedInput < 0) {
          throw Object.assign(new Error('Diskon tidak boleh negatif atau tidak valid'), { statusCode: 400, code: 'INVALID_DISCOUNT' });
        }
        // If voucher was passed alongside total combined discount, separate manual excess
        manualDiscount = appliedVoucherId
          ? Math.max(0, Math.round(parsedInput) - voucherDiscount)
          : Math.round(parsedInput);
      } else {
        manualDiscount = Math.max(0, Number(wo.discount || 0));
      }

      if (manualDiscount > 0 && !userHasAnyPermission(req.user, ['pos.discount'])) {
        throw Object.assign(new Error('Akses Ditolak: Anda tidak memiliki izin memberikan diskon manual.'), {
          statusCode: 403,
          code: 'FORBIDDEN_DISCOUNT'
        });
      }

      const totalDiscount = Math.min(grossSubtotal, manualDiscount + voucherDiscount);
      const taxAmount = Math.max(0, Number(wo.taxAmount || 0));
      const effectiveTotal = Math.max(0, grossSubtotal - totalDiscount + taxAmount);

      // Parse paid portions cleanly — NEVER use `paidAmount || effectiveTotal` (JS falsy 0 bug!)
      let actualCashPortion = 0;
      let actualNonCashPortion = 0;
      let actualTotalPaid = 0;

      if (isSplit) {
        const sc = Number(splitCash ?? 0);
        const snc = Number(splitNonCash ?? 0);
        if (!Number.isFinite(sc) || sc < 0 || !Number.isFinite(snc) || snc < 0) {
          throw Object.assign(new Error('Nominal split tunai/non-tunai tidak boleh negatif'), { statusCode: 400 });
        }
        actualCashPortion = Math.min(Math.round(sc), effectiveTotal);
        actualNonCashPortion = Math.min(Math.round(snc), Math.max(0, effectiveTotal - actualCashPortion));
        actualTotalPaid = actualCashPortion + actualNonCashPortion;
      } else if (isPiutang) {
        const dpVal = paidAmount !== undefined && paidAmount !== null && paidAmount !== '' ? Number(paidAmount) : 0;
        if (!Number.isFinite(dpVal) || dpVal < 0) {
          throw Object.assign(new Error('Nominal DP piutang tidak boleh negatif'), { statusCode: 400 });
        }
        actualCashPortion = Math.min(Math.round(dpVal), effectiveTotal);
        actualTotalPaid = actualCashPortion;
      } else if (isCash) {
        const rawPaid = paidAmount !== undefined && paidAmount !== null && paidAmount !== ''
          ? Number(paidAmount)
          : effectiveTotal;
        if (!Number.isFinite(rawPaid) || rawPaid < 0) {
          throw Object.assign(new Error('Nominal pembayaran tunai tidak valid'), { statusCode: 400 });
        }
        actualCashPortion = Math.min(Math.round(rawPaid), effectiveTotal);
        actualTotalPaid = actualCashPortion;
      } else {
        const rawPaid = paidAmount !== undefined && paidAmount !== null && paidAmount !== ''
          ? Number(paidAmount)
          : effectiveTotal;
        if (!Number.isFinite(rawPaid) || rawPaid < 0) {
          throw Object.assign(new Error('Nominal pembayaran non-tunai tidak valid'), { statusCode: 400 });
        }
        actualNonCashPortion = Math.min(Math.round(rawPaid), effectiveTotal);
        actualTotalPaid = actualNonCashPortion;
      }

      // 1. ATOMIC anti-TOCTOU claim BEFORE crediting commission / Debt / CashFlow!
      const targetStatus = isDirectSale ? 'DELIVERED' : 'PAID';
      const claimed = await tx.workOrder.updateMany({
        where: {
          id: wo.id,
          tenantId,
          status: { notIn: ['PAID', 'DELIVERED', 'CANCELLED'] }
        },
        data: {
          discount: totalDiscount,
          totalAmount: effectiveTotal,
          paidAmount: Math.min(actualTotalPaid, effectiveTotal),
          status: targetStatus,
          ...(vehicleBrand ? { vehicleBrand: String(vehicleBrand).trim() } : {}),
          ...(vehicleModel ? { vehicleModel: String(vehicleModel).trim() } : {}),
          ...(vehicleType ? { vehicleType } : {}),
          ...(currentKm != null && currentKm !== '' ? { odometer: parseInt(String(currentKm), 10) || null } : {}),
          ...(isDirectSale ? { deliveredAt: new Date() } : {})
        }
      });

      if (claimed.count === 0) {
        throw Object.assign(new Error('SPK ini sudah diproses atau dibatalkan oleh transaksi lain'), {
          statusCode: 409,
          code: 'SPK_CONCURRENT_PAY'
        });
      }

      // 2. Record Debt (Piutang) if actualTotalPaid < effectiveTotal
      let createdDebt: any = null;
      if (actualTotalPaid < effectiveTotal) {
        if (!wo.customerId) {
          throw Object.assign(new Error('Data pelanggan wajib tersedia untuk pembayaran Piutang / Tempo'), { statusCode: 400 });
        }
        if (wo.customer?.isCreditBlocked) {
          throw Object.assign(new Error('Pelanggan ini sedang diblokir fasilitas kredit/piutangnya'), { statusCode: 400, code: 'CREDIT_BLOCKED' });
        }
        const remainingDebt = effectiveTotal - actualTotalPaid;
        const parsedDue = dueDate && !isNaN(new Date(dueDate).getTime())
          ? new Date(dueDate)
          : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
        createdDebt = await tx.debt.create({
          data: {
            tenantId,
            customerId: wo.customerId,
            workOrderId: wo.id,
            amount: remainingDebt,
            remaining: remainingDebt,
            status: 'Belum Lunas',
            notes: debtNotes
              ? String(debtNotes).trim()
              : `Sisa pembayaran SPK ${wo.spkNumber} (${wo.vehiclePlate})`,
            dueDate: parsedDue
          }
        });
      }

      // 3. Credit mechanic commissions respecting BengkelConfig, FLAT/PERCENT, and net discount
      await applyWorkOrderCommissions(
        tx,
        tenantId,
        {
          totalServices: wo.totalServices,
          totalParts: wo.totalParts,
          discount: totalDiscount,
          services: wo.services
        },
        1
      );

      // 4. Record Cash Inflow ONLY for money actually collected (> 0)
      if (isSplit) {
        if (actualCashPortion > 0) {
          await tx.cashFlow.create({
            data: {
              tenantId,
              outletId: wo.outletId || undefined,
              type: 'Pemasukan',
              category: 'PENJUALAN_SPK - Tunai',
              cashPocket: 'LACI_KASIR',
              status: 'APPROVED',
              amount: actualCashPortion,
              description: `Pembayaran Split (Tunai) SPK ${wo.spkNumber} (${wo.vehiclePlate || 'Umum'})`,
              userId: currentUserId,
              date: new Date()
            }
          });
        }
        if (actualNonCashPortion > 0) {
          const nonCashLabel = splitNonCashMethod || 'Non-Tunai';
          await tx.cashFlow.create({
            data: {
              tenantId,
              outletId: wo.outletId || undefined,
              type: 'Pemasukan',
              category: `PENJUALAN_SPK - Non-Tunai (${nonCashLabel})`,
              cashPocket: 'BANK_ACCOUNT',
              status: 'APPROVED',
              amount: actualNonCashPortion,
              description: `Pembayaran Split (${nonCashLabel}) SPK ${wo.spkNumber} (${wo.vehiclePlate || 'Umum'})`,
              userId: currentUserId,
              date: new Date()
            }
          });
        }
      } else if (actualTotalPaid > 0) {
        const cashEntry = isCash || isPiutang;
        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId: wo.outletId || undefined,
            type: 'Pemasukan',
            category: cashEntry ? 'PENJUALAN_SPK - Tunai' : `PENJUALAN_SPK - Non-Tunai (${pmUpper})`,
            cashPocket: cashEntry ? 'LACI_KASIR' : 'BANK_ACCOUNT',
            status: 'APPROVED',
            amount: actualTotalPaid,
            description: isPiutang
              ? `DP Tunai Piutang SPK ${wo.spkNumber} (${wo.vehiclePlate || 'Umum'})`
              : `Pembayaran SPK ${wo.spkNumber} (${wo.vehiclePlate || 'Umum'}) - ${pmUpper}`,
            userId: currentUserId,
            date: new Date()
          }
        });
      }

      // 5. Update Vehicle Master Record if exists
      const effectivePlate = wo.vehiclePlate?.trim().toUpperCase();
      if (effectivePlate && (vehicleBrand || vehicleModel || vehicleType)) {
        await tx.vehicle.updateMany({
          where: { plateNumber: effectivePlate, tenantId },
          data: {
            ...(vehicleBrand ? { brand: String(vehicleBrand).trim() } : {}),
            ...(vehicleModel ? { model: String(vehicleModel).trim() } : {}),
            ...(vehicleType ? { vehicleType } : {})
          }
        });
      }

      const fresh = await tx.workOrder.findFirst({
        where: { id: wo.id, tenantId },
        include: { services: true, parts: true, customer: true, vehicle: true }
      });

      return { workOrder: fresh!, debt: createdDebt };
    });

    AuditLogger.log({
      tenantId,
      action: 'SPK_PAID',
      resource: 'WORK_ORDER',
      resourceId: result.workOrder.spkNumber,
      description: `Pembayaran SPK ${result.workOrder.spkNumber} (${pmUpper}): Total Rp ${result.workOrder.totalAmount}, Dibayar Rp ${result.workOrder.paidAmount}, Diskon Rp ${result.workOrder.discount}`,
      severity: 'INFO'
    }, req).catch(() => {});

    req.app.get('io')?.to(`tenant:${tenantId}`).emit('spk:status_updated', {
      workOrderId: result.workOrder.id,
      spkNumber: result.workOrder.spkNumber,
      status: result.workOrder.status
    });

    const canSeeCost = isBengkelSupervisor(req.user) || userHasAnyPermission(req.user, ['reports.view', 'products.manage']);
    res.json({
      success: true,
      message: result.debt
        ? 'SPK dicatat sebagai Piutang / Tempo dan masuk buku piutang pelanggan'
        : 'Pembayaran SPK berhasil diproses',
      workOrder: formatWorkOrderResponse(result.workOrder, canSeeCost),
      debt: result.debt
    });
  } catch (error: any) {
    console.error('Error processing SPK payment:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memproses pembayaran SPK', code: error.code });
  }
});

// POST /api/bengkel/work-orders/clear-paid
router.post('/clear-paid', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const result = await prisma.workOrder.updateMany({
      where: {
        tenantId,
        status: 'PAID'
      },
      data: {
        status: 'DELIVERED',
        deliveredAt: new Date()
      }
    });

    req.app.get('io')?.to(`tenant:${tenantId}`).emit('spk:status_updated', { clearedPaid: true });

    res.json({ success: true, count: result.count });
  } catch (error: any) {
    console.error('Error clearing paid SPK:', error);
    res.status(500).json({ error: error.message || 'Gagal membersihkan SPK' });
  }
});

// POST /api/bengkel/work-orders/:id/return-parts (Retur Parsial — Atomic anti-TOCTOU & anti-duplikat)
router.post('/:id/return-parts', requirePermission(['pos.refund', 'pos.void']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const currentUserId = Number(req.user?.id);
    if (!currentUserId) return res.status(401).json({ error: 'Sesi pengguna tidak valid' });

    const { id } = req.params;
    const { parts, reason, refundMethod } = req.body || {};

    if (!Array.isArray(parts) || parts.length === 0) {
      return res.status(400).json({ error: 'Pilih minimal satu suku cadang yang ingin diretur' });
    }

    // Deduplicate & aggregate quantities per partId to prevent duplicate-item double-restock in a single request
    const aggregatedMap = new Map<string, { partId: string; qty: number; condition: 'GOOD' | 'DAMAGED' }>();
    for (const item of parts) {
      const partId = String(item?.partId || '').trim();
      const parsedQty = parsePositiveIntQty(item?.qty ?? 1);
      if (!partId || parsedQty === null) {
        return res.status(400).json({ error: 'ID suku cadang & kuantitas retur (>= 1) tidak valid', code: 'INVALID_RETURN_ITEM' });
      }
      const cond: 'GOOD' | 'DAMAGED' = item?.condition === 'DAMAGED' ? 'DAMAGED' : 'GOOD';
      const prev = aggregatedMap.get(partId);
      if (prev) {
        prev.qty += parsedQty;
        if (cond === 'DAMAGED') prev.condition = 'DAMAGED';
      } else {
        aggregatedMap.set(partId, { partId, qty: parsedQty, condition: cond });
      }
    }
    const normalizedParts = Array.from(aggregatedMap.values());

    const result = await prisma.$transaction(async (tx) => {
      // Serialize concurrent return requests for the same WorkOrder
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wo_return:${tenantId}:${String(id)}`}))`;

      const wo = await tx.workOrder.findFirst({
        where: { id: String(id), tenantId },
        include: { parts: true }
      });

      if (!wo) throw Object.assign(new Error('SPK tidak ditemukan'), { statusCode: 404 });
      if (wo.status === 'CANCELLED') {
        throw Object.assign(new Error('SPK ini sudah dibatalkan sebelumnya'), { statusCode: 400 });
      }

      let totalRefund = 0;
      const returnItemsData: any[] = [];

      for (const item of normalizedParts) {
        const existingPart = wo.parts.find((p) => p.id === item.partId);
        if (!existingPart) {
          throw Object.assign(new Error(`Suku cadang dengan ID ${item.partId} tidak ditemukan pada SPK ini`), { statusCode: 404 });
        }
        if (item.qty > existingPart.qty) {
          throw Object.assign(
            new Error(`Kuantitas retur (${item.qty}) melebihi kuantitas tersisa pada SPK (${existingPart.qty}) untuk ${existingPart.partName}`),
            { statusCode: 400, code: 'RETURN_QTY_EXCEEDED' }
          );
        }

        const partSubtotal = Math.round(existingPart.price * item.qty);
        totalRefund += partSubtotal;
        const isRestored = item.condition === 'GOOD' && Boolean(existingPart.productId) && Boolean(existingPart.stockDeducted);

        if (isRestored && existingPart.productId) {
          await tx.product.updateMany({
            where: { id: existingPart.productId, tenantId },
            data: { stock: { increment: item.qty } }
          });
        }

        returnItemsData.push({
          tenantId,
          partName: existingPart.partName,
          productId: existingPart.productId,
          qty: item.qty,
          unitPrice: existingPart.price,
          subtotal: partSubtotal,
          stockRestored: isRestored
        });

        if (item.qty >= existingPart.qty) {
          await tx.workOrderPart.deleteMany({
            where: { id: existingPart.id, workOrderId: wo.id, tenantId }
          });
        } else {
          const newQty = existingPart.qty - item.qty;
          await tx.workOrderPart.updateMany({
            where: { id: existingPart.id, workOrderId: wo.id, tenantId },
            data: {
              qty: newQty,
              subtotal: Math.round(newQty * existingPart.price)
            }
          });
        }
      }

      const woReturn = await tx.workOrderReturn.create({
        data: {
          tenantId,
          workOrderId: wo.id,
          type: 'PART_RETURN_STOCK',
          reason: reason ? String(reason).trim() : 'Retur Suku Cadang Konsumen',
          handledBy: currentUserId,
          refundAmount: totalRefund,
          items: {
            create: returnItemsData
          }
        },
        include: { items: true }
      });

      const updatedWo = await recalculateWorkOrderTotals(wo.id, tenantId, tx);

      const rmUpper = String(refundMethod || '').toUpperCase();
      if (wo.paidAmount > 0 && (rmUpper === 'CASH' || rmUpper === 'TUNAI' || rmUpper === 'TRANSFER' || rmUpper === 'BANK_TRANSFER') && totalRefund > 0) {
        const effectiveRefund = Math.min(totalRefund, wo.paidAmount);
        await tx.workOrder.updateMany({
          where: { id: wo.id, tenantId },
          data: {
            paidAmount: Math.max(0, wo.paidAmount - effectiveRefund)
          }
        });

        const isCashRefund = rmUpper === 'CASH' || rmUpper === 'TUNAI';
        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId: wo.outletId || null,
            userId: currentUserId,
            type: 'Pengeluaran',
            category: 'Refund Retur Penjualan',
            cashPocket: isCashRefund ? 'LACI_KASIR' : 'BANK_ACCOUNT',
            status: 'APPROVED',
            amount: effectiveRefund,
            description: `Refund ${isCashRefund ? 'tunai' : 'transfer'} retur sparepart SPK #${wo.spkNumber} (${woReturn.items.map((i) => i.partName).join(', ')})`,
            date: new Date()
          }
        });
      }

      return { updatedWo, woReturn };
    });

    AuditLogger.log({
      tenantId,
      action: 'SPK_PART_RETURN',
      resource: 'WORK_ORDER',
      resourceId: result.updatedWo.spkNumber,
      description: `Retur ${normalizedParts.length} item suku cadang SPK ${result.updatedWo.spkNumber}, refund Rp ${result.woReturn.refundAmount}`,
      severity: 'WARNING'
    }, req).catch(() => {});

    res.json({
      success: true,
      message: 'Retur suku cadang berhasil diproses. Stok telah dikembalikan ke inventori bengkel.',
      data: result
    });
  } catch (error: any) {
    console.error('Error returning work order parts:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memproses retur suku cadang', code: error.code });
  }
});

export default router;
