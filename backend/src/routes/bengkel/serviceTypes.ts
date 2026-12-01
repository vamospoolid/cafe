import { Router, Response } from 'express';
import prisma from '../../db';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { AuditLogger } from '../../services/AuditLogger';
import { isBengkelSupervisor } from '../../utils/bengkelPricing';

const router = Router();

const VALID_SERVICE_VEHICLE_TYPES = new Set(['ALL', 'MOTOR', 'MOBIL', 'TRUK', 'ALAT_BERAT', 'LAINNYA']);

function parseNonNegativeFloat(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function parseOptionalPrice(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  const num = parseNonNegativeFloat(raw);
  if (num === null) return { ok: false };
  return { ok: true, value: num };
}

// GET /api/bengkel/service-types
router.get(
  '/',
  requirePermission(['pos.view', 'products.view', 'bengkel.spk.work', 'reports.view']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { vehicleType, search, includeInactive } = req.query;

      const where: any = {
        tenantId,
        deletedAt: null
      };

      if (includeInactive !== 'true') {
        where.isActive = true;
      }

      if (vehicleType && typeof vehicleType === 'string' && vehicleType !== 'ALL') {
        where.vehicleType = { in: [vehicleType.trim().toUpperCase(), 'ALL'] };
      }

      if (search && typeof search === 'string' && search.trim()) {
        where.name = { contains: search.trim(), mode: 'insensitive' };
      }

      const serviceTypes = await prisma.serviceType.findMany({
        where,
        orderBy: { name: 'asc' }
      });

      res.json(serviceTypes);
    } catch (error) {
      console.error('Error fetching service types:', error);
      res.status(500).json({ error: 'Gagal memuat katalog jasa' });
    }
  }
);

// POST /api/bengkel/service-types
router.post(
  '/',
  requirePermission(['products.manage', 'settings.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      if (!isBengkelSupervisor(req)) {
        return res.status(403).json({ error: 'Hanya Owner/Admin/Manager yang dapat menambah master jasa bengkel' });
      }
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { name, description, vehicleType, priceRetail, priceMitra, priceGrosir } = req.body;

      const cleanName = String(name || '').trim();
      if (!cleanName || cleanName.length > 120 || priceRetail == null || priceRetail === '') {
        return res.status(400).json({ error: 'Nama jasa (maks 120 karakter) dan harga retail wajib diisi' });
      }

      const parsedRetail = parseNonNegativeFloat(priceRetail);
      if (parsedRetail === null) {
        return res.status(400).json({ error: 'Harga retail harus berupa angka non-negatif' });
      }
      const parsedMitra = parseOptionalPrice(priceMitra);
      const parsedGrosir = parseOptionalPrice(priceGrosir);
      if (!parsedMitra.ok || !parsedGrosir.ok) {
        return res.status(400).json({ error: 'Harga mitra/grosir harus berupa angka non-negatif' });
      }

      const rawVt = String(vehicleType || 'ALL').trim().toUpperCase();
      const safeVehicleType = VALID_SERVICE_VEHICLE_TYPES.has(rawVt) ? rawVt : 'ALL';

      const newService = await prisma.serviceType.create({
        data: {
          tenantId,
          name: cleanName,
          description: description ? String(description).trim().slice(0, 500) : null,
          vehicleType: safeVehicleType,
          priceRetail: parsedRetail,
          priceMitra: parsedMitra.value,
          priceGrosir: parsedGrosir.value,
          isActive: true
        }
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_SERVICE_TYPE_CREATED',
        resource: 'SERVICE_TYPE',
        resourceId: newService.id,
        description: `Tambah jasa bengkel: ${newService.name}`,
        newValue: { name: newService.name, priceRetail: newService.priceRetail, priceMitra: newService.priceMitra, priceGrosir: newService.priceGrosir }
      }, req);

      res.status(201).json(newService);
    } catch (error) {
      console.error('Error creating service type:', error);
      res.status(500).json({ error: 'Gagal menambahkan jenis jasa' });
    }
  }
);

// PATCH /api/bengkel/service-types/:id
router.patch(
  '/:id',
  requirePermission(['products.manage', 'settings.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      if (!isBengkelSupervisor(req)) {
        return res.status(403).json({ error: 'Hanya Owner/Admin/Manager yang dapat mengubah master jasa bengkel' });
      }
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { id } = req.params;
      const { name, description, vehicleType, priceRetail, priceMitra, priceGrosir, isActive } = req.body;

      // Double validate ownership
      const existing = await prisma.serviceType.findFirst({
        where: { id: String(id), tenantId, deletedAt: null }
      });

      if (!existing) {
        return res.status(404).json({ error: 'Data jasa tidak ditemukan' });
      }

      const updateData: any = {};
      if (name !== undefined) {
        const cleanName = String(name || '').trim();
        if (!cleanName || cleanName.length > 120) {
          return res.status(400).json({ error: 'Nama jasa wajib diisi (maks 120 karakter)' });
        }
        updateData.name = cleanName;
      }
      if (description !== undefined) {
        updateData.description = description ? String(description).trim().slice(0, 500) : null;
      }
      if (vehicleType !== undefined) {
        const rawVt = String(vehicleType || 'ALL').trim().toUpperCase();
        updateData.vehicleType = VALID_SERVICE_VEHICLE_TYPES.has(rawVt) ? rawVt : existing.vehicleType;
      }
      if (priceRetail !== undefined) {
        const parsedRetail = parseNonNegativeFloat(priceRetail);
        if (parsedRetail === null) {
          return res.status(400).json({ error: 'Harga retail harus berupa angka non-negatif' });
        }
        updateData.priceRetail = parsedRetail;
      }
      if (priceMitra !== undefined) {
        const parsedMitra = parseOptionalPrice(priceMitra);
        if (!parsedMitra.ok) {
          return res.status(400).json({ error: 'Harga mitra harus berupa angka non-negatif' });
        }
        updateData.priceMitra = parsedMitra.value;
      }
      if (priceGrosir !== undefined) {
        const parsedGrosir = parseOptionalPrice(priceGrosir);
        if (!parsedGrosir.ok) {
          return res.status(400).json({ error: 'Harga grosir harus berupa angka non-negatif' });
        }
        updateData.priceGrosir = parsedGrosir.value;
      }
      if (isActive !== undefined) {
        updateData.isActive = Boolean(isActive);
      }

      const updated = await prisma.serviceType.update({
        where: { id: existing.id },
        data: updateData
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_SERVICE_TYPE_UPDATED',
        resource: 'SERVICE_TYPE',
        resourceId: updated.id,
        description: `Ubah jasa bengkel: ${updated.name}`,
        oldValue: { name: existing.name, priceRetail: existing.priceRetail, isActive: existing.isActive },
        newValue: { name: updated.name, priceRetail: updated.priceRetail, isActive: updated.isActive }
      }, req);

      res.json(updated);
    } catch (error) {
      console.error('Error updating service type:', error);
      res.status(500).json({ error: 'Gagal memperbarui data jasa' });
    }
  }
);

// DELETE /api/bengkel/service-types/:id (Soft delete)
router.delete(
  '/:id',
  requirePermission(['products.manage', 'settings.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      if (!isBengkelSupervisor(req)) {
        return res.status(403).json({ error: 'Hanya Owner/Admin/Manager yang dapat menghapus master jasa bengkel' });
      }
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }
      const { id } = req.params;

      // Double validate ownership
      const existing = await prisma.serviceType.findFirst({
        where: { id: String(id), tenantId, deletedAt: null }
      });

      if (!existing) {
        return res.status(404).json({ error: 'Data jasa tidak ditemukan' });
      }

      await prisma.serviceType.update({
        where: { id: existing.id },
        data: {
          isActive: false,
          deletedAt: new Date()
        }
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_SERVICE_TYPE_DELETED',
        resource: 'SERVICE_TYPE',
        resourceId: existing.id,
        description: `Nonaktifkan jasa bengkel: ${existing.name}`,
        oldValue: { name: existing.name, priceRetail: existing.priceRetail },
        severity: 'WARNING'
      }, req);

      res.json({ success: true, message: 'Jasa berhasil dinonaktifkan' });
    } catch (error) {
      console.error('Error deleting service type:', error);
      res.status(500).json({ error: 'Gagal menghapus data jasa' });
    }
  }
);

export default router;
