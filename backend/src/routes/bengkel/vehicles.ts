import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import prisma from '../../db';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { WANotifService } from '../../services/WANotifService';
import { AuditLogger } from '../../services/AuditLogger';

const router = Router();

const VALID_VEHICLE_TYPES = new Set(['MOTOR', 'MOBIL', 'TRUK', 'ALAT_BERAT', 'LAINNYA']);

const oilReminderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak pengiriman pengingat oli. Silakan tunggu beberapa saat.' }
});

function parseOptionalYear(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  const y = Number(raw);
  if (!Number.isInteger(y) || y < 1900 || y > 2100) {
    return { ok: false };
  }
  return { ok: true, value: y };
}

function normalizeVehicleType(raw: unknown, fallback = 'MOTOR'): string {
  const upper = String(raw || '').trim().toUpperCase();
  return VALID_VEHICLE_TYPES.has(upper) ? upper : fallback;
}

// GET /api/bengkel/vehicles
router.get(
  '/',
  requirePermission(['pos.view', 'bengkel.spk.work', 'crm.view', 'reports.view']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { search, customerId, vehicleType, oilDue } = req.query;

      const where: any = { tenantId };

      if (customerId !== undefined && customerId !== '') {
        const parsedCustId = parseInt(String(customerId), 10);
        if (!Number.isInteger(parsedCustId) || parsedCustId <= 0) {
          return res.status(400).json({ error: 'customerId tidak valid' });
        }
        where.customerId = parsedCustId;
      }

      if (vehicleType && typeof vehicleType === 'string' && vehicleType !== 'ALL') {
        where.vehicleType = String(vehicleType).trim().toUpperCase();
      }

      if (search && typeof search === 'string' && search.trim()) {
        const q = search.trim();
        where.OR = [
          { plateNumber: { contains: q, mode: 'insensitive' } },
          { brand: { contains: q, mode: 'insensitive' } },
          { model: { contains: q, mode: 'insensitive' } },
          { customer: { name: { contains: q, mode: 'insensitive' } } },
          { customer: { phone: { contains: q, mode: 'insensitive' } } }
        ];
      }

      const isOilDueMode = oilDue === 'true' || oilDue === '2MONTHS' || oilDue === '3MONTHS';
      if (isOilDueMode) {
        // Prioritaskan kendaraan yang memiliki riwayat servis non-batal dan paling lama belum servis kembali
        where.workOrders = {
          some: { tenantId, status: { notIn: ['CANCELLED'] } }
        };
      }

      const vehicles = await prisma.vehicle.findMany({
        where,
        include: {
          customer: {
            select: {
              id: true,
              name: true,
              phone: true,
              priceTier: true
            }
          },
          _count: {
            select: { workOrders: true }
          },
          workOrders: {
            where: { tenantId, status: { notIn: ['CANCELLED'] } },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              id: true,
              spkNumber: true,
              status: true,
              createdAt: true,
              odometer: true,
              totalAmount: true,
              parts: {
                select: { partName: true }
              },
              services: {
                select: { serviceName: true }
              }
            }
          }
        },
        orderBy: isOilDueMode ? { updatedAt: 'asc' } : { updatedAt: 'desc' },
        take: isOilDueMode ? 500 : 200
      });

      const now = Date.now();
      const processed = vehicles.map(v => {
        const lastWO = v.workOrders?.[0] || null;
        const lastServiceDate = lastWO ? lastWO.createdAt : null;
        let daysSinceLastService: number | null = null;
        if (lastServiceDate) {
          daysSinceLastService = Math.max(0, Math.floor((now - new Date(lastServiceDate).getTime()) / (1000 * 60 * 60 * 24)));
        }

        // Default interval 2 bulan (60 hari) & 3 bulan (90 hari)
        const isDue2Months = daysSinceLastService !== null && daysSinceLastService >= 60;
        const isDue3Months = daysSinceLastService !== null && daysSinceLastService >= 90;
        const isDueSoon2Months = daysSinceLastService !== null && daysSinceLastService >= 45 && daysSinceLastService < 60;
        const isDueSoon3Months = daysSinceLastService !== null && daysSinceLastService >= 75 && daysSinceLastService < 90;

        let oilStatus: 'OVERDUE' | 'DUE_SOON' | 'SAFE' | 'NO_SERVICE' = 'NO_SERVICE';
        if (daysSinceLastService !== null) {
          if (daysSinceLastService >= 60) oilStatus = 'OVERDUE';
          else if (daysSinceLastService >= 45) oilStatus = 'DUE_SOON';
          else oilStatus = 'SAFE';
        }

        let custPhone = v.customer?.phone || '';
        if (custPhone.startsWith('WALKIN-')) custPhone = '';

        // Find last oil sparepart if any
        const lastOilPart = lastWO?.parts?.find((p: any) => /oli|oil|mpx|castrol|yamalube|shell|motul|federal/i.test(p.partName))?.partName || null;

        return {
          ...v,
          customer: v.customer ? { ...v.customer, phone: custPhone } : null,
          lastService: lastWO ? {
            spkNumber: lastWO.spkNumber,
            date: lastWO.createdAt,
            km: lastWO.odometer || null,
            totalAmount: lastWO.totalAmount,
            oilPart: lastOilPart
          } : null,
          oilReminder: {
            daysSince: daysSinceLastService,
            lastServiceDate,
            status: oilStatus,
            isDue2Months,
            isDue3Months,
            isDueSoon2Months,
            isDueSoon3Months,
            nextDue2Months: lastServiceDate ? new Date(new Date(lastServiceDate).getTime() + 60 * 24 * 60 * 60 * 1000).toISOString() : null,
            nextDue3Months: lastServiceDate ? new Date(new Date(lastServiceDate).getTime() + 90 * 24 * 60 * 60 * 1000).toISOString() : null,
            lastOilPart
          }
        };
      });

      if (oilDue === 'true' || oilDue === '2MONTHS') {
        return res.json(
          processed
            .filter(p => p.oilReminder.isDue2Months || p.oilReminder.isDueSoon2Months)
            .sort((a, b) => (b.oilReminder.daysSince ?? 0) - (a.oilReminder.daysSince ?? 0))
        );
      }
      if (oilDue === '3MONTHS') {
        return res.json(
          processed
            .filter(p => p.oilReminder.isDue3Months || p.oilReminder.isDueSoon3Months)
            .sort((a, b) => (b.oilReminder.daysSince ?? 0) - (a.oilReminder.daysSince ?? 0))
        );
      }

      res.json(processed);
    } catch (error) {
      console.error('Error fetching vehicles:', error);
      res.status(500).json({ error: 'Gagal memuat data kendaraan' });
    }
  }
);

// POST /api/bengkel/vehicles
router.post(
  '/',
  requirePermission(['pos.create', 'crm.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { customerId, plateNumber, brand, model, vehicleType, year, color, notes } = req.body;

      if (!plateNumber || !String(plateNumber).trim()) {
        return res.status(400).json({ error: 'Nomor plat kendaraan wajib diisi' });
      }

      const cleanPlate = String(plateNumber).trim().toUpperCase().slice(0, 32);
      const parsedYear = parseOptionalYear(year);
      if (!parsedYear.ok) {
        return res.status(400).json({ error: 'Tahun kendaraan tidak valid (harus angka 1900-2100)' });
      }

      // Strict customer ownership verification — reject foreign tenant customerId
      let verifiedCustomerId: number | null = null;
      if (customerId !== undefined && customerId !== null && customerId !== '') {
        const custIdNum = parseInt(String(customerId), 10);
        if (!Number.isInteger(custIdNum) || custIdNum <= 0) {
          return res.status(400).json({ error: 'ID pelanggan tidak valid' });
        }
        const cust = await prisma.customer.findFirst({
          where: { id: custIdNum, tenantId }
        });
        if (!cust) {
          return res.status(404).json({ error: 'Pelanggan tidak ditemukan pada bengkel ini' });
        }
        verifiedCustomerId = cust.id;
      }

      const safeVehicleType = normalizeVehicleType(vehicleType, 'MOTOR');

      // Upsert vehicle strictly scoped by (tenantId, plateNumber)
      const vehicle = await prisma.vehicle.upsert({
        where: {
          tenantId_plateNumber: {
            tenantId,
            plateNumber: cleanPlate
          }
        },
        update: {
          ...(verifiedCustomerId !== null && { customerId: verifiedCustomerId }),
          ...(brand !== undefined && { brand: String(brand || '').trim() }),
          ...(model !== undefined && { model: String(model || '').trim() }),
          ...(vehicleType !== undefined && { vehicleType: safeVehicleType }),
          ...(year !== undefined && { year: parsedYear.value }),
          ...(color !== undefined && { color: color ? String(color).trim() : null }),
          ...(notes !== undefined && { notes: notes ? String(notes).trim() : null })
        },
        create: {
          tenantId,
          customerId: verifiedCustomerId,
          plateNumber: cleanPlate,
          brand: brand ? String(brand).trim() : '',
          model: model ? String(model).trim() : '',
          vehicleType: safeVehicleType,
          year: parsedYear.value,
          color: color ? String(color).trim() : null,
          notes: notes ? String(notes).trim() : null
        },
        include: {
          customer: true
        }
      });

      res.status(201).json(vehicle);
    } catch (error) {
      console.error('Error saving vehicle:', error);
      res.status(500).json({ error: 'Gagal menyimpan data kendaraan' });
    }
  }
);

// PATCH /api/bengkel/vehicles/:id
router.patch(
  '/:id',
  requirePermission(['pos.create', 'crm.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { id } = req.params;
      const { customerId, plateNumber, brand, model, vehicleType, year, color, notes } = req.body;

      // Double validate ownership
      const existing = await prisma.vehicle.findFirst({
        where: { id: String(id), tenantId }
      });

      if (!existing) {
        return res.status(404).json({ error: 'Kendaraan tidak ditemukan' });
      }

      const parsedYear = parseOptionalYear(year);
      if (year !== undefined && !parsedYear.ok) {
        return res.status(400).json({ error: 'Tahun kendaraan tidak valid (harus angka 1900-2100)' });
      }

      let verifiedCustomerId = existing.customerId;
      if (customerId !== undefined) {
        if (customerId === null || customerId === '') {
          verifiedCustomerId = null;
        } else {
          const custIdNum = parseInt(String(customerId), 10);
          if (!Number.isInteger(custIdNum) || custIdNum <= 0) {
            return res.status(400).json({ error: 'ID pelanggan tidak valid' });
          }
          const cust = await prisma.customer.findFirst({
            where: { id: custIdNum, tenantId }
          });
          if (!cust) {
            return res.status(404).json({ error: 'Pelanggan tidak ditemukan pada bengkel ini' });
          }
          verifiedCustomerId = cust.id;
        }
      }

      const updated = await prisma.vehicle.update({
        where: { id: existing.id },
        data: {
          customerId: verifiedCustomerId,
          ...(plateNumber && { plateNumber: String(plateNumber).trim().toUpperCase().slice(0, 32) }),
          ...(brand !== undefined && { brand: String(brand || '').trim() }),
          ...(model !== undefined && { model: String(model || '').trim() }),
          ...(vehicleType !== undefined && { vehicleType: normalizeVehicleType(vehicleType, existing.vehicleType) }),
          ...(year !== undefined && { year: parsedYear.ok ? parsedYear.value : existing.year }),
          ...(color !== undefined && { color: color ? String(color).trim() : null }),
          ...(notes !== undefined && { notes: notes ? String(notes).trim() : null })
        },
        include: {
          customer: true
        }
      });

      res.json(updated);
    } catch (error: any) {
      if (error?.code === 'P2002') {
        return res.status(409).json({ error: 'Nomor plat kendaraan sudah terdaftar pada bengkel ini' });
      }
      console.error('Error updating vehicle:', error);
      res.status(500).json({ error: 'Gagal memperbarui data kendaraan' });
    }
  }
);

// GET /api/bengkel/vehicles/history/:plate (Riwayat servis per plat nomor)
router.get(
  '/history/:plate',
  requirePermission(['pos.view', 'bengkel.spk.work', 'crm.view', 'reports.view']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const cleanPlate = decodeURIComponent(String(req.params.plate)).trim().toUpperCase();

      const vehicle = await prisma.vehicle.findFirst({
        where: { tenantId, plateNumber: cleanPlate },
        include: {
          customer: {
            select: { id: true, name: true, phone: true, priceTier: true }
          }
        }
      });

      const workOrders = await prisma.workOrder.findMany({
        where: {
          tenantId,
          vehiclePlate: cleanPlate
        },
        include: {
          customer: {
            select: { id: true, name: true, phone: true, priceTier: true }
          },
          services: {
            include: {
              serviceType: true
            }
          },
          parts: {
            include: {
              product: { select: { id: true, name: true, barcode: true } }
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      });

      let resolvedVehicle: any = vehicle ? { ...vehicle } : null;
      const latestWO = workOrders.length > 0 ? workOrders[0] : null;

      if (!resolvedVehicle) {
        resolvedVehicle = {
          id: null,
          plateNumber: cleanPlate,
          brand: latestWO?.vehicleBrand || '',
          model: latestWO?.vehicleModel || '',
          vehicleType: latestWO?.vehicleType || 'MOTOR',
          customer: latestWO?.customer || null
        };
      } else {
        if (!resolvedVehicle.brand && latestWO?.vehicleBrand) {
          resolvedVehicle.brand = latestWO.vehicleBrand;
        }
        if (!resolvedVehicle.model && latestWO?.vehicleModel) {
          resolvedVehicle.model = latestWO.vehicleModel;
        }
        if (!resolvedVehicle.customer && latestWO?.customer) {
          resolvedVehicle.customer = latestWO.customer;
        }
      }

      if (resolvedVehicle?.customer?.phone && resolvedVehicle.customer.phone.startsWith('WALKIN-')) {
        resolvedVehicle.customer.phone = '';
      }

      // Compute oil reminder for selected vehicle history (ignore CANCELLED SPK)
      const latestValidWO = workOrders.find((w) => w.status !== 'CANCELLED') || null;
      const lastServiceDate = latestValidWO ? latestValidWO.createdAt : null;
      let daysSinceLastService: number | null = null;
      if (lastServiceDate) {
        daysSinceLastService = Math.max(0, Math.floor((Date.now() - new Date(lastServiceDate).getTime()) / (1000 * 60 * 60 * 24)));
      }

      let oilStatus: 'OVERDUE' | 'DUE_SOON' | 'SAFE' | 'NO_SERVICE' = 'NO_SERVICE';
      if (daysSinceLastService !== null) {
        if (daysSinceLastService >= 60) oilStatus = 'OVERDUE';
        else if (daysSinceLastService >= 45) oilStatus = 'DUE_SOON';
        else oilStatus = 'SAFE';
      }

      const oilPartItem = latestValidWO?.parts?.find((p: any) => /oli|oil|mpx|castrol|yamalube|shell|motul|federal/i.test(p.product?.name || p.partName));
      const lastOilPart = oilPartItem ? (oilPartItem.product?.name || oilPartItem.partName || null) : null;

      if (resolvedVehicle) {
        resolvedVehicle.oilReminder = {
          daysSince: daysSinceLastService,
          lastServiceDate,
          status: oilStatus,
          isDue2Months: daysSinceLastService !== null && daysSinceLastService >= 60,
          isDue3Months: daysSinceLastService !== null && daysSinceLastService >= 90,
          isDueSoon2Months: daysSinceLastService !== null && daysSinceLastService >= 45 && daysSinceLastService < 60,
          isDueSoon3Months: daysSinceLastService !== null && daysSinceLastService >= 75 && daysSinceLastService < 90,
          nextDue2Months: lastServiceDate ? new Date(new Date(lastServiceDate).getTime() + 60 * 24 * 60 * 60 * 1000).toISOString() : null,
          nextDue3Months: lastServiceDate ? new Date(new Date(lastServiceDate).getTime() + 90 * 24 * 60 * 60 * 1000).toISOString() : null,
          lastOilPart
        };
      }

      res.json({
        vehicle: resolvedVehicle,
        totalVisits: workOrders.length,
        history: workOrders
      });
    } catch (error) {
      console.error('Error fetching vehicle history:', error);
      res.status(500).json({ error: 'Gagal memuat riwayat servis kendaraan' });
    }
  }
);

// POST /api/bengkel/vehicles/send-oil-reminder (Kirim pengingat ganti oli ke WA)
router.post(
  '/send-oil-reminder',
  requirePermission(['pos.create', 'crm.manage']),
  oilReminderLimiter,
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { vehiclePlate, intervalMonths = 2, customerName, customerPhone, customMessage } = req.body;

      if (!vehiclePlate || !String(vehiclePlate).trim()) {
        return res.status(400).json({ error: 'Plat nomor kendaraan wajib diisi' });
      }

      const parsedInterval = Number(intervalMonths);
      if (!Number.isFinite(parsedInterval) || parsedInterval < 1 || parsedInterval > 24) {
        return res.status(400).json({ error: 'Interval servis tidak valid (1-24 bulan)' });
      }

      const cleanPlate = String(vehiclePlate).trim().toUpperCase();

      // Cari kendaraan atau riwayat SPK strictly di tenant aktif (cegah WA spam relay ke plat/nomor acak)
      const [vehicle, fallbackWO] = await Promise.all([
        prisma.vehicle.findFirst({
          where: { tenantId, plateNumber: cleanPlate },
          include: {
            customer: true,
            workOrders: {
              where: { tenantId, status: { notIn: ['CANCELLED'] } },
              orderBy: { createdAt: 'desc' },
              take: 1
            }
          }
        }),
        prisma.workOrder.findFirst({
          where: { tenantId, vehiclePlate: cleanPlate, status: { notIn: ['CANCELLED'] } },
          include: { customer: true },
          orderBy: { createdAt: 'desc' }
        })
      ]);

      if (!vehicle && !fallbackWO) {
        return res.status(404).json({ error: 'Kendaraan dengan plat nomor tersebut tidak ditemukan pada bengkel ini' });
      }

      const resolvedCustomer = vehicle?.customer || fallbackWO?.customer || null;
      const finalCustName = String(resolvedCustomer?.name || customerName || 'Pelanggan').trim();

      // Utamakan nomor terdaftar di tenant; hanya gunakan input manual bila customer di DB belum punya nomor valid
      let dbPhone = String(resolvedCustomer?.phone || '').trim();
      if (dbPhone.startsWith('WALKIN-')) dbPhone = '';
      let manualPhone = String(customerPhone || '').trim();
      if (manualPhone.startsWith('WALKIN-')) manualPhone = '';

      const finalCustPhone = dbPhone || manualPhone;
      let cleanDigits = finalCustPhone.replace(/[^0-9]/g, '');
      if (cleanDigits.startsWith('0')) cleanDigits = '62' + cleanDigits.slice(1);

      if (!cleanDigits || cleanDigits.length < 9 || cleanDigits.length > 15) {
        return res.status(400).json({ error: 'Nomor WhatsApp pelanggan tidak tersedia atau tidak valid' });
      }

      const lastWO = vehicle?.workOrders?.[0] || fallbackWO || null;
      const lastDate = lastWO ? lastWO.createdAt.toISOString() : new Date().toISOString();

      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true }
      });
      const bengkelName = tenant?.name || 'Bengkel Kami';
      const vehicleBrand = vehicle?.brand || fallbackWO?.vehicleBrand || '';
      const vehicleModel = vehicle?.model || fallbackWO?.vehicleModel || '';
      const vehicleDesc = [vehicleBrand, vehicleModel].filter(Boolean).join(' ');

      const formattedLastDate = new Date(lastDate).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      });

      const defaultMsg = `Halo Kak *${finalCustName}*, salam dari *${bengkelName}*! 🙏\n\n` +
        `Kami ingin menginfokan bahwa kendaraan Anda dengan Plat Nomor *${cleanPlate}*${vehicleDesc ? ` (${vehicleDesc})` : ''} sudah waktunya untuk *Ganti Oli & Servis Berkala* nih. 🛵💨\n\n` +
        `📋 *Catatan Servis Sebelumnya*:\n` +
        `• Servis Terakhir: *${formattedLastDate}*\n` +
        `• Rekomendasi Siklus: Rutin setiap *${parsedInterval} Bulan*\n\n` +
        `Ganti oli tepat waktu menjaga performa mesin tetap prima, tarikan enteng, dan konsumsi bensin lebih hemat.\n\n` +
        `Yuk mampir ke *${bengkelName}* untuk servis dan ganti oli berkualitas! Kakak bisa balas pesan ini untuk reservasi antrean ya. Terima kasih! 🙏`;

      const finalMsg = customMessage ? String(customMessage).trim().slice(0, 1000) : defaultMsg;
      const waLink = `https://wa.me/${cleanDigits}?text=${encodeURIComponent(finalMsg)}`;

      const gatewayResult = await WANotifService.sendOilReminder({
        tenantId,
        customerName: finalCustName,
        customerPhone: finalCustPhone,
        vehiclePlate: cleanPlate,
        vehicleBrand,
        vehicleModel,
        lastServiceDate: lastDate,
        intervalMonths: parsedInterval,
        customMessage: finalMsg
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_OIL_REMINDER_SENT',
        resource: 'VEHICLE',
        resourceId: vehicle?.id || cleanPlate,
        description: `Pengingat ganti oli WA untuk ${cleanPlate} (siklus ${parsedInterval} bulan)`,
        newValue: { plateNumber: cleanPlate, intervalMonths: parsedInterval, gatewaySent: gatewayResult.success }
      }, req);

      res.json({
        success: true,
        message: finalMsg,
        phone: finalCustPhone,
        cleanPhone: cleanDigits,
        waLink,
        gatewaySent: gatewayResult.success
      });
    } catch (error: any) {
      console.error('Error sending oil reminder:', error);
      res.status(500).json({ error: error.message || 'Gagal mengirim pengingat ganti oli' });
    }
  }
);

export default router;
