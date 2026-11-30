import prisma from '../db';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { authenticateToken, requirePermission } from '../middlewares/authMiddleware';
import { AuditLogger } from '../services/AuditLogger';
import { TenantContext } from '../utils/tenantContext';
import { invalidateTenantCache } from '../middlewares/tenantResolver';
import { cacheService } from '../services/CacheService';
import { whatsAppTemplateService } from '../services/WhatsAppTemplateService';
import { safeFetchMapsUrl } from '../utils/ssrfGuard';
import { QuotaService } from '../services/QuotaService';
import { requireQuota } from '../middlewares/quotaMiddleware';

const router = Router();

// Helper to strictly resolve tenantId from token, header, or async context
const resolveSettingsTenantId = (req: Request): string | undefined => {
  return (req as any).user?.tenantId ||
    (req as any).tenantId ||
    (req.headers['x-tenant-id'] as string) ||
    TenantContext.getTenantId() ||
    undefined;
};

// GET /api/settings/public - Public store branding resolver
router.get('/public', async (req: Request, res: Response) => {
  try {
    const tenantQuery = (req.query.tenant as string) || (req.query.username as string) || (req.query.tenantId as string);
    const tableId = req.query.tableId as string;
    let tenant = null;

    if (tenantQuery) {
      const clean = tenantQuery.trim().toLowerCase();
      tenant = await prisma.tenant.findFirst({
        where: {
          OR: [
            { slug: clean },
            { id: clean },
            { name: { contains: clean, mode: 'insensitive' } },
            { memberships: { some: { user: { username: clean } } } }
          ]
        },
        include: { settings: true }
      });
    }

    if (!tenant && tableId) {
      const numTableId = Number(tableId);
      if (!isNaN(numTableId)) {
        const table = await prisma.table.findUnique({
          where: { id: numTableId },
          include: { tenant: { include: { settings: true } } }
        });
        if (table?.tenant) {
          tenant = table.tenant;
        }
      }
    }

    if (!tenant) {
      const { resolveTenantFromRequest } = require('../middlewares/tenantResolver');
      const resolved = await resolveTenantFromRequest(req);
      if (resolved) {
        tenant = await prisma.tenant.findUnique({
          where: { id: resolved.id },
          include: { settings: true }
        });
      }
    }

    // SECURITY: Jangan pernah query prisma.settings.findFirst tanpa tenant.id (mencegah kebocoran settings tenant pertama)
    const settings = tenant
      ? (tenant.settings?.[0] || await prisma.settings.findFirst({ where: { tenantId: tenant.id } }))
      : null;

    const storeName = settings?.storeName || tenant?.name || 'CodePOS Platform';
    const logoUrl = settings?.logoUrl || tenant?.logoUrl || '/logo.png';

    res.setHeader('Cache-Control', 'public, max-age=180');

    return res.json({
      storeName,
      logoUrl,
      tenantSlug: tenant?.slug || 'platform',
      tenantName: tenant?.name || storeName,
      address: settings?.address || '',
      taxRate: settings?.taxRate ?? 0,
      serviceCharge: settings?.serviceCharge ?? 0,
      includeTax: Boolean(settings?.includeTax),
      enableDrinkCustomization: Boolean(settings?.enableDrinkCustomization),
      primaryColor: settings?.primaryColor || '#4f46e5',
      accentColor: settings?.accentColor || '#f59e0b',
      loginLayout: settings?.loginLayout || 'split_modern',
      loginCoverUrl: settings?.loginCoverUrl || '/assets/images/cafe_login_cover.png',
      loginTagline: settings?.loginTagline || '',
      faviconUrl: settings?.faviconUrl || null,
      hidePlatformBranding: Boolean(settings?.hidePlatformBranding)
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Gagal memuat branding publik' });
  }
});

// Get settings (Tenant Scoped)
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    let tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      const user = (req as any).user;
      if (user?.isPlatformAdmin || user?.role === 'SUPERADMIN') {
        const first = await prisma.tenant.findFirst({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } });
        if (first) tenantId = first.id;
      }
    }
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    let settings = await prisma.settings.findFirst({
      where: { tenantId }
    });

    // If no settings exist yet for this tenant, create dynamic default from tenant profile
    if (!settings) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId }
      });

      const tenantOutlet = await prisma.outlet.findFirst({
        where: { tenantId }
      });

      const bType = tenant?.businessType || 'CAFE';
      const initialStoreName = tenant?.name || (
        bType === 'BENGKEL' ? 'Bengkel Mitra' :
          bType === 'RETAIL' ? 'Toko Mitra' :
            bType === 'LAUNDRY' ? 'Laundry Mitra' :
              bType === 'RENTAL' ? 'Rental Mitra' :
                'Kafe Mitra'
      );

      const initialFooter =
        bType === 'BENGKEL' ? 'Terima kasih atas kepercayaan Anda merawat kendaraan!\nGaransi servis & suku cadang berlaku sesuai ketentuan.' :
          bType === 'RETAIL' ? 'Terima kasih telah berbelanja!\nBarang yang sudah dibeli dapat ditukar sesuai ketentuan.' :
            bType === 'LAUNDRY' ? 'Terima kasih telah mempercayakan cucian Anda!\nHarap periksa cucian Anda saat pengambilan.' :
              bType === 'RENTAL' ? 'Terima kasih atas kepercayaan Anda menyewa busana!\nHarap menjaga keutuhan pakaian & aksesoris.' :
                'Terima kasih atas kunjungan Anda!\nSilakan datang kembali';

      const initialAddress = tenantOutlet?.address || '';
      const initialPhone = tenantOutlet?.phone || '';
      const initialLogo = tenant?.logoUrl || '/logo.png';
      const initialLat = tenantOutlet?.latitude || -6.200000;
      const initialLng = tenantOutlet?.longitude || 106.816666;

      settings = await prisma.settings.create({
        data: {
          tenantId,
          storeName: initialStoreName,
          phone: initialPhone,
          address: initialAddress,
          logoUrl: initialLogo,
          taxRate: 0,
          serviceCharge: 0,
          receiptHeader: initialAddress ? `${initialStoreName}\n${initialAddress}` : initialStoreName,
          receiptFooter: initialFooter,
          storeLatitude: initialLat,
          storeLongitude: initialLng,
          gpsRadiusMeters: 200,
          profitSharingOwnerPercent: 80,
          enableProfitSharing: false,
          profitSharingRamenPercent: 20,
          profitSharingDrinkPercent: 20,
          profitSharingOpexMode: 'BEFORE_SPLIT',
          enableDailyOmzetBonus: false,
          dailyOmzetTiers: null,
        }
      });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessType: true }
    });

    const authUser = (req as any).user || {};
    const roleUpper = String(authUser.role || '').toUpperCase();
    const isAdminOrManager = Boolean(
      authUser.isPlatformAdmin || ['SUPERADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'MANAJER'].includes(roleUpper)
    );

    const payload: Record<string, any> = {
      ...settings,
      taxPercentage: settings.taxRate,
      servicePercentage: settings.serviceCharge,
      businessType: tenant?.businessType || 'CAFE'
    };

    // Masking konfigurasi sensitif bisnis/SDM/infrastruktur bagi role operasional non-admin/non-manager
    if (!isAdminOrManager) {
      const SENSITIVE_SETTINGS_KEYS = [
        'wifiPassword',
        'bankName',
        'accountNumber',
        'accountName',
        'profitSharingOwnerPercent',
        'profitSharingRamenPercent',
        'profitSharingDrinkPercent',
        'profitSharingOpexMode',
        'latePenaltyAmount',
        'alphaPenaltyAmount',
        'zeroLateBonusAmount',
        'dailyOmzetTiers',
        'printerIp',
        'kitchenPrinterIp',
        'barPrinterIp'
      ];
      for (const k of SENSITIVE_SETTINGS_KEYS) {
        delete payload[k];
      }
    }

    res.json(payload);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal mengambil pengaturan toko' });
  }
});

// Update settings
router.put('/', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const data = req.body;

    // Remove ID if present to avoid updating primary key issues
    const { id, ...updateData } = data;

    // Convert string numbers to float for safety
    if (updateData.taxRate !== undefined) updateData.taxRate = Number(updateData.taxRate);
    if (updateData.serviceCharge !== undefined) updateData.serviceCharge = Number(updateData.serviceCharge);
    if (updateData.loyaltyEarnPerAmount !== undefined) updateData.loyaltyEarnPerAmount = Number(updateData.loyaltyEarnPerAmount);
    if (updateData.loyaltyPointValue !== undefined) updateData.loyaltyPointValue = Number(updateData.loyaltyPointValue);
    if (updateData.loyaltySilverThreshold !== undefined) updateData.loyaltySilverThreshold = Number(updateData.loyaltySilverThreshold);
    if (updateData.loyaltyGoldThreshold !== undefined) updateData.loyaltyGoldThreshold = Number(updateData.loyaltyGoldThreshold);
    if (updateData.loyaltySilverMultiplier !== undefined) updateData.loyaltySilverMultiplier = Number(updateData.loyaltySilverMultiplier);
    if (updateData.loyaltyGoldMultiplier !== undefined) updateData.loyaltyGoldMultiplier = Number(updateData.loyaltyGoldMultiplier);

    if (updateData.ingredientTrackingEnabled !== undefined) updateData.ingredientTrackingEnabled = Boolean(updateData.ingredientTrackingEnabled);
    if (updateData.allowSaleWhenOutOfStock !== undefined) updateData.allowSaleWhenOutOfStock = Boolean(updateData.allowSaleWhenOutOfStock);
    if (updateData.enableKitchenAuditMode !== undefined) updateData.enableKitchenAuditMode = Boolean(updateData.enableKitchenAuditMode);
    if (updateData.enableStaffMealTracking !== undefined) updateData.enableStaffMealTracking = Boolean(updateData.enableStaffMealTracking);
    if (updateData.enableBlindClose !== undefined) updateData.enableBlindClose = Boolean(updateData.enableBlindClose);

    if (updateData.enableKDS !== undefined) updateData.enableKDS = Boolean(updateData.enableKDS);
    if (updateData.autoCompleteKDSOnPay !== undefined) updateData.autoCompleteKDSOnPay = Boolean(updateData.autoCompleteKDSOnPay);
    if (updateData.autoPrintReceipt !== undefined) updateData.autoPrintReceipt = Boolean(updateData.autoPrintReceipt);
    if (updateData.enableTieredPricing !== undefined) updateData.enableTieredPricing = Boolean(updateData.enableTieredPricing);
    if (updateData.autoPrintKitchen !== undefined) updateData.autoPrintKitchen = Boolean(updateData.autoPrintKitchen);
    if (updateData.autoPrintBar !== undefined) updateData.autoPrintBar = Boolean(updateData.autoPrintBar);

    // Konfigurasi Printer Barcode & Label Stiker
    if (updateData.barcodeLabelPreset !== undefined) updateData.barcodeLabelPreset = String(updateData.barcodeLabelPreset);
    if (updateData.barcodeLabelDesign !== undefined) updateData.barcodeLabelDesign = String(updateData.barcodeLabelDesign);
    if (updateData.barcodeLabelShowPrice !== undefined) updateData.barcodeLabelShowPrice = Boolean(updateData.barcodeLabelShowPrice);
    if (updateData.barcodeLabelShowStore !== undefined) updateData.barcodeLabelShowStore = Boolean(updateData.barcodeLabelShowStore);
    if (updateData.barcodeLabelShowBrandRak !== undefined) updateData.barcodeLabelShowBrandRak = Boolean(updateData.barcodeLabelShowBrandRak);
    if (updateData.barcodeLabelPriceTier !== undefined) updateData.barcodeLabelPriceTier = String(updateData.barcodeLabelPriceTier);

    if (updateData.receiptShowCashier !== undefined) updateData.receiptShowCashier = Boolean(updateData.receiptShowCashier);
    if (updateData.receiptShowTable !== undefined) updateData.receiptShowTable = Boolean(updateData.receiptShowTable);

    if (updateData.storeLatitude !== undefined) updateData.storeLatitude = Number(updateData.storeLatitude);
    if (updateData.storeLongitude !== undefined) updateData.storeLongitude = Number(updateData.storeLongitude);
    if (updateData.gpsRadiusMeters !== undefined) updateData.gpsRadiusMeters = Number(updateData.gpsRadiusMeters);
    if (updateData.enableAttendance !== undefined) updateData.enableAttendance = Boolean(updateData.enableAttendance);
    if (updateData.enableGpsValidation !== undefined) updateData.enableGpsValidation = Boolean(updateData.enableGpsValidation);
    if (updateData.enableCameraPhoto !== undefined) updateData.enableCameraPhoto = Boolean(updateData.enableCameraPhoto);
    if (updateData.workShifts !== undefined && typeof updateData.workShifts !== 'string') {
      updateData.workShifts = JSON.stringify(updateData.workShifts);
    }

    // Jam Operasional Outlet & Kontrol Shift Kasir
    if (updateData.operatingHours !== undefined && typeof updateData.operatingHours !== 'string') {
      updateData.operatingHours = JSON.stringify(updateData.operatingHours);
    }
    if (updateData.earlyOpenBufferMinutes !== undefined) updateData.earlyOpenBufferMinutes = Number(updateData.earlyOpenBufferMinutes);
    if (updateData.closingGraceMinutes !== undefined) updateData.closingGraceMinutes = Number(updateData.closingGraceMinutes);
    if (updateData.enforceOperatingHours !== undefined) updateData.enforceOperatingHours = Boolean(updateData.enforceOperatingHours);
    if (updateData.allowOrdersAfterClose !== undefined) updateData.allowOrdersAfterClose = Boolean(updateData.allowOrdersAfterClose);

    // Reward & Punishment Karyawan
    if (updateData.enableZeroLateBonus !== undefined) updateData.enableZeroLateBonus = Boolean(updateData.enableZeroLateBonus);
    if (updateData.zeroLateBonusAmount !== undefined) updateData.zeroLateBonusAmount = Number(updateData.zeroLateBonusAmount);
    if (updateData.zeroLateMinAttendance !== undefined) updateData.zeroLateMinAttendance = Number(updateData.zeroLateMinAttendance);
    if (updateData.zeroLateMaxLateAllowed !== undefined) updateData.zeroLateMaxLateAllowed = Number(updateData.zeroLateMaxLateAllowed);
    if (updateData.enableLatePenalty !== undefined) updateData.enableLatePenalty = Boolean(updateData.enableLatePenalty);
    if (updateData.latePenaltyType !== undefined) updateData.latePenaltyType = String(updateData.latePenaltyType);
    if (updateData.latePenaltyAmount !== undefined) updateData.latePenaltyAmount = Number(updateData.latePenaltyAmount);
    if (updateData.enableAlphaPenalty !== undefined) updateData.enableAlphaPenalty = Boolean(updateData.enableAlphaPenalty);
    if (updateData.alphaPenaltyAmount !== undefined) updateData.alphaPenaltyAmount = Number(updateData.alphaPenaltyAmount);

    // Warehouse & Transfer Pricing
    if (updateData.warehouseTransferPricing !== undefined) updateData.warehouseTransferPricing = String(updateData.warehouseTransferPricing);
    if (updateData.warehouseMarkupPercent !== undefined) updateData.warehouseMarkupPercent = Number(updateData.warehouseMarkupPercent);

    // Konfigurasi Bagi Hasil (Profit Sharing)
    if (updateData.enableProfitSharing !== undefined) updateData.enableProfitSharing = Boolean(updateData.enableProfitSharing);
    if (updateData.profitSharingOwnerPercent !== undefined) updateData.profitSharingOwnerPercent = Number(updateData.profitSharingOwnerPercent);
    if (updateData.profitSharingRamenPercent !== undefined) updateData.profitSharingRamenPercent = Number(updateData.profitSharingRamenPercent);
    if (updateData.profitSharingDrinkPercent !== undefined) updateData.profitSharingDrinkPercent = Number(updateData.profitSharingDrinkPercent);
    if (updateData.profitSharingOpexMode !== undefined) updateData.profitSharingOpexMode = String(updateData.profitSharingOpexMode);

    // Konfigurasi Bonus Omzet Harian
    if (updateData.enableDailyOmzetBonus !== undefined) updateData.enableDailyOmzetBonus = Boolean(updateData.enableDailyOmzetBonus);
    if (updateData.dailyOmzetTiers !== undefined && updateData.dailyOmzetTiers !== null && typeof updateData.dailyOmzetTiers !== 'string') {
      updateData.dailyOmzetTiers = JSON.stringify(updateData.dailyOmzetTiers);
    }

    // Konfigurasi SOP Checklist & Zona Waktu / Mata Uang per Tenant
    if (updateData.sopChecklistConfig !== undefined && updateData.sopChecklistConfig !== null && typeof updateData.sopChecklistConfig !== 'string') {
      updateData.sopChecklistConfig = JSON.stringify(updateData.sopChecklistConfig);
    }
    if (updateData.timezone !== undefined) updateData.timezone = String(updateData.timezone).trim() || 'Asia/Jakarta';
    if (updateData.currency !== undefined) updateData.currency = String(updateData.currency).trim() || 'IDR';

    // Dynamic White-Label Theming & Login Layout Validation (Anti-XSS & Safety)
    const HEX_COLOR_REGEX = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;
    if (updateData.primaryColor !== undefined) {
      const color = String(updateData.primaryColor).trim();
      if (!HEX_COLOR_REGEX.test(color)) {
        return res.status(400).json({ error: 'Format warna primer tidak valid. Gunakan format HEX (misal: #4f46e5).' });
      }
      updateData.primaryColor = color;
    }
    if (updateData.accentColor !== undefined) {
      const color = String(updateData.accentColor).trim();
      if (!HEX_COLOR_REGEX.test(color)) {
        return res.status(400).json({ error: 'Format warna aksen tidak valid. Gunakan format HEX (misal: #f59e0b).' });
      }
      updateData.accentColor = color;
    }
    if (updateData.loginLayout !== undefined) {
      const allowedLayouts = ['split_modern', 'centered_glass', 'minimal_luxe', 'cafe_atmosphere'];
      const layout = String(updateData.loginLayout).trim();
      if (!allowedLayouts.includes(layout)) {
        return res.status(400).json({ error: 'Preset layout login tidak dikenali. Pilihan: split_modern, centered_glass, minimal_luxe, cafe_atmosphere.' });
      }
      updateData.loginLayout = layout;
    }
    if (updateData.loginCoverUrl !== undefined) updateData.loginCoverUrl = String(updateData.loginCoverUrl);
    if (updateData.loginTagline !== undefined) updateData.loginTagline = String(updateData.loginTagline).slice(0, 200);
    if (updateData.faviconUrl !== undefined) updateData.faviconUrl = updateData.faviconUrl ? String(updateData.faviconUrl) : null;
    if (updateData.hidePlatformBranding !== undefined) updateData.hidePlatformBranding = Boolean(updateData.hidePlatformBranding);

    let tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      const user = (req as any).user;
      if (user?.isPlatformAdmin || user?.role === 'SUPERADMIN') {
        const first = await prisma.tenant.findFirst({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } });
        if (first) tenantId = first.id;
      }
    }
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Whitelist scalar fields of Prisma model Settings to prevent crash on non-schema fields (businessType, id, tenantId, etc.)
    const SETTINGS_SCALAR_FIELDS = new Set([
      'storeName', 'phone', 'address', 'logoUrl', 'receiptHeader', 'receiptFooter',
      'receiptPaperSize', 'wifiName', 'wifiPassword', 'receiptShowCashier', 'receiptShowTable',
      'taxRate', 'serviceCharge', 'includeTax', 'bankName', 'accountNumber', 'accountName',
      'qrisUrl', 'qrCodeBaseUrl', 'enableDrinkCustomization', 'loyaltyEnabled', 'loyaltyEarnPerAmount',
      'loyaltyPointValue', 'loyaltySilverThreshold', 'loyaltyGoldThreshold', 'loyaltySilverMultiplier',
      'loyaltyGoldMultiplier', 'loyaltyMaxRedeemPerOrder', 'loyaltyRedeemMinPoints', 'loyaltyMinOrderForEarn',
      'ingredientTrackingEnabled', 'allowSaleWhenOutOfStock', 'enableKitchenAuditMode', 'enableStaffMealTracking',
      'printerIp', 'printerPort', 'windowsPrinterName', 'autoPrintKDS', 'autoPrintReceipt',
      'kitchenPrinterIp', 'kitchenPrinterPort', 'autoPrintKitchen', 'barPrinterIp', 'barPrinterPort',
      'autoPrintBar', 'enableKDS', 'autoCompleteKDSOnPay', 'enableAttendance', 'storeLatitude', 'storeLongitude',
      'gpsRadiusMeters', 'enableGpsValidation', 'enableCameraPhoto', 'googleMapsUrl', 'workShifts', 'enableZeroLateBonus',
      'zeroLateBonusAmount', 'zeroLateMinAttendance', 'zeroLateMaxLateAllowed', 'enableLatePenalty',
      'latePenaltyType', 'latePenaltyAmount', 'enableAlphaPenalty', 'alphaPenaltyAmount',
      'warehouseTransferPricing', 'warehouseMarkupPercent', 'enableProfitSharing',
      'profitSharingOwnerPercent', 'profitSharingRamenPercent', 'profitSharingDrinkPercent',
      'profitSharingOpexMode', 'enableDailyOmzetBonus', 'dailyOmzetTiers', 'operatingHours',
      'earlyOpenBufferMinutes', 'closingGraceMinutes', 'enforceOperatingHours', 'allowOrdersAfterClose',
      'primaryColor', 'accentColor', 'loginLayout', 'loginCoverUrl', 'loginTagline', 'faviconUrl',
      'hidePlatformBranding', 'enableTieredPricing', 'barcodeLabelPreset', 'barcodeLabelDesign',
      'barcodeLabelShowPrice', 'barcodeLabelShowStore', 'barcodeLabelShowBrandRak', 'barcodeLabelPriceTier',
      'sopChecklistConfig', 'timezone', 'currency', 'reservationDpPolicy', 'reservationWindowMinutes'
    ]);

    const sanitizedData: Record<string, any> = {};
    for (const [key, value] of Object.entries(updateData)) {
      if (SETTINGS_SCALAR_FIELDS.has(key)) {
        sanitizedData[key] = value;
      }
    }

    let settings = await prisma.settings.findFirst({
      where: { tenantId }
    });
    const oldSettings = settings ? { ...settings } : null;

    if (settings) {
      settings = await prisma.settings.update({
        where: { id: settings.id },
        data: sanitizedData
      });
    } else {
      settings = await prisma.settings.create({
        data: {
          ...sanitizedData,
          tenantId
        }
      });
    }

    // Audit Log: Settings Update
    await AuditLogger.log({
      action: 'SETTINGS_UPDATE',
      resource: 'SETTINGS',
      resourceId: String(settings.id),
      description: `Memperbarui konfigurasi toko / hardware (${settings.storeName}).`,
      oldValue: oldSettings,
      newValue: sanitizedData,
      severity: 'WARNING'
    }, req);

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessType: true }
    });

    res.json({
      ...settings,
      taxPercentage: settings.taxRate,
      servicePercentage: settings.serviceCharge,
      businessType: tenant?.businessType || 'CAFE'
    });
  } catch (error: any) {
    console.error('Settings update error:', error);
    res.status(500).json({ error: 'Gagal menyimpan pengaturan toko: ' + (error?.message || 'Internal error') });
  }
});

/**
 * POST /api/settings/migrate-vertical
 * Transisi Terpandu Profil Bisnis (Kafe <-> Bengkel <-> Retail)
 * Akses: Hanya role OWNER atau PLATFORM_ADMIN dengan validasi password.
 */
router.post('/migrate-vertical', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    const user = (req as any).user;
    const userId = user?.id;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Konteks sesi atau tenant tidak valid.' });
    }

    // Layer 1: Role check (OWNER or Platform Admin)
    const userRole = (user?.role || '').toUpperCase();
    if (userRole !== 'OWNER' && !user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Akun Owner yang berhak melakukan migrasi jenis bisnis.' });
    }

    const { targetBusinessType, password, migrationStrategy = 'CLEAN_PIVOT' } = req.body;

    if (!['CAFE', 'BENGKEL', 'RETAIL', 'LAUNDRY', 'RENTAL'].includes(targetBusinessType)) {
      return res.status(400).json({ error: 'Jenis bisnis target tidak valid. Pilihan: CAFE, BENGKEL, RETAIL, LAUNDRY, RENTAL.' });
    }

    // Layer 2: Password Challenge
    if (!password) {
      return res.status(400).json({ error: 'Kata sandi akun Owner wajib diisi untuk otorisasi migrasi bisnis.' });
    }

    const currentUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!currentUser) {
      return res.status(404).json({ error: 'Data user tidak ditemukan.' });
    }

    const isMatch = await bcrypt.compare(password, currentUser.passwordHash);
    if (!isMatch && currentUser.pin !== password) {
      return res.status(401).json({ error: 'Kata sandi / PIN otorisasi salah. Migrasi dibatalkan demi keamanan data.' });
    }

    // Cek tenant saat ini
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, name: true, businessType: true }
    });

    if (!tenant) {
      return res.status(404).json({ error: 'Tenant tidak ditemukan.' });
    }

    const currentBusinessType = tenant.businessType || 'CAFE';
    if (currentBusinessType === targetBusinessType) {
      return res.status(400).json({ error: `Bisnis Anda saat ini sudah terdaftar sebagai profil [${targetBusinessType}].` });
    }

    // Eksekusi migrasi transaksional
    const result = await prisma.$transaction(async (tx) => {
      // 1. Update businessType pada tenant
      const updatedTenant = await tx.tenant.update({
        where: { id: tenantId },
        data: { businessType: targetBusinessType }
      });

      // 2. Jika CLEAN_PIVOT, nonaktifkan kategori lama & sediakan starter categories baru
      let newCategoriesCount = 0;
      let newServicesCount = 0;

      if (migrationStrategy === 'CLEAN_PIVOT') {
        // Nonaktifkan kategori lama
        await tx.category.updateMany({
          where: { tenantId },
          data: { isActive: false }
        });

        if (targetBusinessType === 'BENGKEL') {
          // Buat kategori bawaan bengkel
          await tx.category.createMany({
            data: [
              { tenantId, name: 'Oli & Pelumas Mesin', printerTarget: 'NONE' },
              { tenantId, name: 'Suku Cadang Fast Moving', printerTarget: 'NONE' },
              { tenantId, name: 'Ban & Kaki-Kaki', printerTarget: 'NONE' },
              { tenantId, name: 'Aki & Kelistrikan', printerTarget: 'NONE' }
            ]
          });
          newCategoriesCount = 4;

          // Buat jasa servis bawaan bengkel jika belum ada
          const existingServices = await tx.serviceType.count({ where: { tenantId } });
          if (existingServices === 0) {
            await tx.serviceType.createMany({
              data: [
                { tenantId, name: 'Ganti Oli Mesin', priceRetail: 20000, priceMitra: 15000, priceGrosir: 15000, vehicleType: 'ALL', status: 'ACTIVE' },
                { tenantId, name: 'Tune Up Injeksi / Karburator', priceRetail: 65000, priceMitra: 50000, priceGrosir: 45000, vehicleType: 'MOTOR', status: 'ACTIVE' },
                { tenantId, name: 'Servis CVT Lengkap', priceRetail: 65000, priceMitra: 50000, priceGrosir: 50000, vehicleType: 'MOTOR', status: 'ACTIVE' },
                { tenantId, name: 'Ganti Kampas Rem Depan / Belakang', priceRetail: 25000, priceMitra: 20000, priceGrosir: 20000, vehicleType: 'ALL', status: 'ACTIVE' },
                { tenantId, name: 'Servis Ringan + Pengecekan 12 Titik', priceRetail: 50000, priceMitra: 40000, priceGrosir: 35000, vehicleType: 'ALL', status: 'ACTIVE' }
              ]
            });
            newServicesCount = 5;
          }

          // Perbarui footer struk bengkel
          await tx.settings.updateMany({
            where: { tenantId },
            data: {
              receiptHeader: `Selamat Datang di ${tenant.name} (Workshop & Servis)`,
              receiptFooter: 'Garansi servis berlaku 7 hari kerja. Terima kasih!'
            }
          });
        } else if (targetBusinessType === 'CAFE') {
          // Buat kategori bawaan kafe
          await tx.category.createMany({
            data: [
              { tenantId, name: 'Makanan', printerTarget: 'KITCHEN' },
              { tenantId, name: 'Minuman', printerTarget: 'BAR' }
            ]
          });
          newCategoriesCount = 2;

          // Inisialisasi meja bawaan jika belum ada meja
          const existingTables = await tx.table.count({ where: { tenantId } });
          if (existingTables === 0) {
            await tx.table.createMany({
              data: [
                { tenantId, tableNo: '01', name: 'Area Utama', capacity: 4 },
                { tenantId, tableNo: '02', name: 'Area Utama', capacity: 4 },
                { tenantId, tableNo: '03', name: 'Area VIP', capacity: 6 }
              ]
            });
          }

          // Perbarui footer struk kafe
          await tx.settings.updateMany({
            where: { tenantId },
            data: {
              receiptHeader: `Selamat Datang di ${tenant.name}`,
              receiptFooter: 'Terima kasih atas kunjungan Anda!'
            }
          });
        } else if (targetBusinessType === 'RENTAL') {
          // Buat kategori bawaan rental busana
          await tx.category.createMany({
            data: [
              { tenantId, name: 'Baju Bodo Modern', printerTarget: 'NONE' },
              { tenantId, name: 'Baju La\'bu (Hijab)', printerTarget: 'NONE' },
              { tenantId, name: 'Pengantin Glamour', printerTarget: 'NONE' },
              { tenantId, name: 'Jas Tutup Pria', printerTarget: 'NONE' },
              { tenantId, name: 'Aksesoris & Perhiasan Adat', printerTarget: 'NONE' }
            ]
          });
          newCategoriesCount = 5;

          await tx.settings.updateMany({
            where: { tenantId },
            data: {
              receiptHeader: `Butik Penyewaan Busana Adat - ${tenant.name}`,
              receiptFooter: 'Harap mengembalikan busana tepat waktu beserta kelengkapan aksesoris. Terima kasih!'
            }
          });
        }
      }

      return {
        tenant: updatedTenant,
        newCategoriesCount,
        newServicesCount
      };
    });

    // 3. Cache Invalidation
    await invalidateTenantCache(tenantId);
    await cacheService.del(`cache:tenant:businessType:${tenantId}`);

    // 3.5. Adaptasi Otomatis Template WhatsApp CRM ke Vertikal Baru
    try {
      await whatsAppTemplateService.seedDefaultTemplates(tenantId, targetBusinessType);
    } catch (waErr: any) {
      console.warn(`[Settings] Gagal update template WhatsApp saat migrasi vertikal:`, waErr.message);
    }

    // 4. Audit Log
    await AuditLogger.log({
      tenantId,
      action: 'TENANT_VERTICAL_MIGRATION',
      resource: 'SETTINGS',
      resourceId: tenantId,
      description: `Migrasi profil bisnis berhasil dari [${currentBusinessType}] ke [${targetBusinessType}] (Strategi: ${migrationStrategy}).`,
      severity: 'CRITICAL'
    }, req);

    return res.json({
      success: true,
      message: `Profil bisnis berhasil dialihkan ke [${targetBusinessType}]. Antarmuka dan modul kasir kini telah disesuaikan.`,
      previousBusinessType: currentBusinessType,
      currentBusinessType: targetBusinessType,
      newCategoriesCount: result.newCategoriesCount,
      newServicesCount: result.newServicesCount
    });
  } catch (error: any) {
    console.error('Migrate vertical error:', error);
    res.status(500).json({ error: error?.message || 'Gagal memproses migrasi jenis bisnis' });
  }
});

// ─── POST /api/settings/resolve-maps: Extract Address & Coordinates from Google Maps URL or Lat/Lng ───
router.post('/resolve-maps', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const { url, latitude: inputLat, longitude: inputLon } = req.body;

    let latitude: number | null = inputLat !== undefined && inputLat !== null && !isNaN(Number(inputLat)) ? Number(inputLat) : null;
    let longitude: number | null = inputLon !== undefined && inputLon !== null && !isNaN(Number(inputLon)) ? Number(inputLon) : null;
    let address = '';
    let placeName = '';
    let canonicalUrl = '';

    if (url && typeof url === 'string' && url.trim().length > 0) {
      const trimmedUrl = url.trim();
      let finalUrl = trimmedUrl;
      let htmlContent = '';

      // SSRF Defense: strict Google Maps hostname allowlist, private IP blocking on every redirect hop, 5s timeout
      const fetched = await safeFetchMapsUrl(trimmedUrl, 5);
      finalUrl = fetched.finalUrl || trimmedUrl;
      htmlContent = fetched.htmlContent || '';

      // 1. Extract Coordinates from URL regex patterns
      const coordsMatch1 = finalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
      const coordsMatch2 = finalUrl.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
      const coordsMatch3 = finalUrl.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
      const coordsMatch4 = finalUrl.match(/ll=(-?\d+\.\d+),(-?\d+\.\d+)/);
      const coordsMatch5 = finalUrl.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);

      if (coordsMatch1) {
        latitude = parseFloat(coordsMatch1[1]);
        longitude = parseFloat(coordsMatch1[2]);
      } else if (coordsMatch2) {
        latitude = parseFloat(coordsMatch2[1]);
        longitude = parseFloat(coordsMatch2[2]);
      } else if (coordsMatch3) {
        latitude = parseFloat(coordsMatch3[1]);
        longitude = parseFloat(coordsMatch3[2]);
      } else if (coordsMatch4) {
        latitude = parseFloat(coordsMatch4[1]);
        longitude = parseFloat(coordsMatch4[2]);
      } else if (coordsMatch5) {
        latitude = parseFloat(coordsMatch5[1]);
        longitude = parseFloat(coordsMatch5[2]);
      }

      // 2. Extract Place Name
      const placeMatch = finalUrl.match(/\/maps\/place\/([^/@]+)/);
      if (placeMatch && placeMatch[1]) {
        placeName = decodeURIComponent(placeMatch[1].replace(/\+/g, ' '));
      }

      if (!placeName && htmlContent) {
        const titleMatch = htmlContent.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch && titleMatch[1]) {
          placeName = titleMatch[1].replace(/\s*-\s*Google Maps/i, '').replace(/\s*·\s*Google Maps/i, '').trim();
        }
      }

      // 3. Extract OpenGraph Description (often contains the address on Google Maps)
      if (htmlContent) {
        const ogDescMatch = htmlContent.match(/<meta\s+property=["']og:description["']\s+content=["']([^"']+)["']/i) ||
          htmlContent.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i);
        if (ogDescMatch && ogDescMatch[1]) {
          address = ogDescMatch[1].trim();
        }
      }
    }

    // 4. Reverse Geocoding fallback if coordinates are found and address is minimal or missing
    if (latitude !== null && longitude !== null && (!address || address.length < 5)) {
      try {
        const nominatimUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(String(latitude))}&lon=${encodeURIComponent(String(longitude))}`;
        const geoRes = await fetch(nominatimUrl, {
          signal: AbortSignal.timeout(5000),
          headers: {
            'User-Agent': 'CodePOS-StoreLocator/1.0 (contact@codepos.id)',
            'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8'
          }
        });
        if (geoRes.ok) {
          const geoData: any = await geoRes.json();
          if (geoData?.display_name) {
            address = geoData.display_name;
          }
        }
      } catch (geoErr) {
        console.warn('[Reverse Geocoding] Nominatim lookup failed:', geoErr);
      }
    }

    // Generate Canonical Maps URL
    if (latitude !== null && longitude !== null) {
      canonicalUrl = `https://www.google.com/maps?q=${latitude},${longitude}`;
    }

    if (latitude === null || longitude === null) {
      return res.status(400).json({
        error: 'Tidak dapat menemukan koordinat dari link tersebut. Pastikan link Google Maps valid (contoh: https://maps.app.goo.gl/... atau tautan dari Google Maps).'
      });
    }

    return res.json({
      success: true,
      data: {
        latitude,
        longitude,
        address: address || 'Alamat Lokasi Terdeteksi di Google Maps',
        placeName: placeName || '',
        googleMapsUrl: canonicalUrl
      }
    });
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error('Resolve maps error:', error);
    return res.status(500).json({ error: error?.message || 'Gagal memproses data lokasi Google Maps' });
  }
});

// ─── FASE 1: KONFIGURASI MODIFIER MINUMAN & SOP BARISTA PER TENANT ─────────────────────────────

export const CAFE_MODIFIER_TEMPLATE = [
  { name: 'Extra Espresso Shot', category: 'COFFEE', price: 6000, emoji: '☕', defaultIngredientHint: 'Biji Kopi', qtyUsed: 18, unit: 'gram', sortOrder: 1 },
  { name: 'Upgrade Oat Milk', category: 'MILK', price: 8000, emoji: '🥛', defaultIngredientHint: 'Susu Oat', qtyUsed: 150, unit: 'ml', sortOrder: 2 },
  { name: 'Sirup Vanilla / Caramel', category: 'SYRUP', price: 5000, emoji: '🍯', defaultIngredientHint: 'Sirup Vanilla', qtyUsed: 20, unit: 'ml', sortOrder: 3 },
  { name: 'Cheese Foam / Cream', category: 'TOPPING', price: 6000, emoji: '🧀', defaultIngredientHint: 'Cheese Foam', qtyUsed: 30, unit: 'gram', sortOrder: 4 },
  { name: 'Boba / Grass Jelly', category: 'TOPPING', price: 5000, emoji: '🧋', defaultIngredientHint: 'Boba', qtyUsed: 40, unit: 'gram', sortOrder: 5 },
  { name: 'Whipped Cream', category: 'TOPPING', price: 5000, emoji: '🍦', defaultIngredientHint: 'Whipped Cream', qtyUsed: 25, unit: 'gram', sortOrder: 6 },
];

export const VERTICAL_SOP_PRESET_TEMPLATES: Record<string, { opening: string[]; closing: string[]; stock_check: string[] }> = {
  CAFE: {
    opening: [
      'Cek kebersihan area meja makan, kursi & bar',
      'Nyalakan mesin kopi espresso / kompor utama',
      'Periksa kesegaran bahan baku (kaldu, sayur, susu, daging)',
      'Siapkan es batu, air mineral & perlengkapan kemasan takeaway',
      'Pastikan layar KDS dapur & printer struk menyala normal',
    ],
    closing: [
      'Matikan kompor gas, mesin kopi & peralatan listrik utama',
      'Bersihkan grease trap, sink cuci piring & meja kerja',
      'Simpan sisa bahan segar ke chiller/freezer tertutup rapat',
      'Buang sampah dapur & pel lantai area produksi',
      'Kunci gudang bahan baku & pastikan laci kasir telah ditutup',
    ],
    stock_check: [
      'Cek stok bahan utama (mie, beras, kopi, susu segar)',
      'Cek stok kemasan cup, sedotan, paper bag & tisu',
      'Periksa tanggal kedaluwarsa bahan di chiller',
      'Catat bahan yang di bawah batas minimum untuk order gudang',
    ],
  },
  BENGKEL: {
    opening: [
      'Cek kebersihan pit servis, lantai bengkel & ruang tunggu pelanggan',
      'Nyalakan kompresor angin & cek tekanan udara standar',
      'Periksa kelengkapan kunci-kunci (toolset) & bike lift di tiap stall',
      'Siapkan form SPK (Work Order) & cek stok oli / fast-moving part',
    ],
    closing: [
      'Matikan kompresor angin, kuras uap air tangki & cabut saklar utama',
      'Bersihkan tumpahan oli di pit servis & rapikan seluruh kunci ke kabinet',
      'Pastikan kendaraan menginap terkunci aman & kunci kontak disimpan di brankas',
    ],
    stock_check: [
      'Cek stok oli mesin, oli gardan & minyak rem',
      'Cek stok kampas rem, busi, filter udara & ban fast-moving',
    ],
  },
  RETAIL: {
    opening: [
      'Buka rolling door, nyalakan lampu toko & AC/kipas ruangan',
      'Bersihkan rak display, etalase kasir & area pintu masuk',
      'Nyalakan komputer kasir, scanner barcode & printer nota',
    ],
    closing: [
      'Rapikan kembali barang di rak (facing-up) & bersihkan lantai toko',
      'Cek keamanan pintu gudang belakang & matikan lampu etalase',
    ],
    stock_check: [
      'Cek stok barang sembako / fast-moving di rak depan',
      'Periksa barang mendekati tanggal kedaluwarsa (FEFO)',
    ],
  },
  LAUNDRY: {
    opening: [
      'Nyalakan mesin cuci, mesin pengering (dryer) & setrika uap boiler',
      'Cek ketersediaan deterjen cair, softener, parfum & plastik packing',
      'Bersihkan filter serat (lint trap) pada seluruh mesin dryer',
    ],
    closing: [
      'Matikan keran air utama, katup gas dryer/boiler & cabut listrik mesin',
      'Pastikan tidak ada pakaian pelanggan tertinggal di dalam tabung mesin',
    ],
    stock_check: [
      'Cek stok deterjen, pelembut, parfum laundry & anti-noda',
      'Cek stok plastik kemasan berbagai ukuran, hanger & lakban',
    ],
  },
};

// Public: Ambil daftar modifier aktif untuk QR Self-Order (DineInView)
router.get('/modifiers/public', async (req: Request, res: Response) => {
  try {
    let tenantId = (req.headers['x-tenant-id'] as string) || (req.query?.tenantId as string);
    const tenantSlug = req.query?.tenantSlug as string;
    const tableId = req.query?.tableId as string;

    if (!tenantId && tenantSlug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
      if (tenant) tenantId = tenant.id;
    }

    if (tableId) {
      const numId = Number(tableId);
      const table = !isNaN(numId)
        ? await prisma.table.findFirst({ where: { id: numId, deletedAt: null }, select: { tenantId: true } })
        : null;
      if (!table) {
        return res.status(404).json({ error: 'Meja tidak ditemukan' });
      }
      if (tenantId && table.tenantId && table.tenantId !== tenantId) {
        return res.status(404).json({ error: 'Meja tidak ditemukan pada restoran ini' });
      }
      if (table.tenantId) {
        tenantId = tenantId || table.tenantId;
      }
    }

    if (!tenantId) {
      return res.json([]);
    }

    const modifiers = await prisma.drinkModifier.findMany({
      where: { tenantId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
    });

    return res.json(modifiers);
  } catch (error) {
    console.error('[Settings] GET /modifiers/public error:', error);
    return res.status(500).json({ error: 'Gagal mengambil daftar modifier minuman' });
  }
});

// Authenticated: Ambil daftar modifier milik tenant (aktif maupun nonaktif)
router.get('/modifiers', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const activeOnly = req.query.activeOnly === 'true';
    const modifiers = await prisma.drinkModifier.findMany({
      where: {
        tenantId,
        ...(activeOnly ? { isActive: true } : {})
      },
      include: {
        ingredient: {
          select: { id: true, name: true, unit: true, stock: true }
        }
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
    });

    return res.json(modifiers);
  } catch (error) {
    console.error('[Settings] GET /modifiers error:', error);
    return res.status(500).json({ error: 'Gagal mengambil konfigurasi modifier minuman' });
  }
});

// Authenticated: Tambah modifier baru per tenant
router.post('/modifiers', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { name, category, price, emoji, ingredientId, qtyUsed, unit, isActive, sortOrder } = req.body;
    if (!name || String(name).trim().length === 0) {
      return res.status(400).json({ error: 'Nama modifier wajib diisi' });
    }

    let validIngredientId: number | null = null;
    let resolvedUnit = unit ? String(unit).trim() : 'gram';
    if (ingredientId !== undefined && ingredientId !== null && ingredientId !== '') {
      const ing = await prisma.ingredient.findFirst({
        where: { id: Number(ingredientId), tenantId, deletedAt: null }
      });
      if (!ing) {
        return res.status(404).json({ error: 'Bahan baku yang dipilih tidak ditemukan pada tenant ini' });
      }
      validIngredientId = ing.id;
      if (!unit) resolvedUnit = ing.unit;
    }

    const created = await prisma.drinkModifier.create({
      data: {
        tenantId,
        name: String(name).trim(),
        category: category ? String(category).trim().toUpperCase() : 'TOPPING',
        price: Math.max(0, Number(price) || 0),
        emoji: emoji ? String(emoji).trim() : '☕',
        ingredientId: validIngredientId,
        qtyUsed: Math.max(0, Number(qtyUsed) || 0),
        unit: resolvedUnit,
        isActive: isActive !== undefined ? Boolean(isActive) : true,
        sortOrder: Number(sortOrder) || 0
      },
      include: {
        ingredient: { select: { id: true, name: true, unit: true, stock: true } }
      }
    });

    return res.status(201).json(created);
  } catch (error) {
    console.error('[Settings] POST /modifiers error:', error);
    return res.status(500).json({ error: 'Gagal membuat modifier minuman' });
  }
});

// Authenticated: Update modifier milik tenant
router.put('/modifiers/:id', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const modId = Number(req.params.id);
    const existing = await prisma.drinkModifier.findFirst({
      where: { id: modId, tenantId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Modifier tidak ditemukan pada tenant ini' });
    }

    const { name, category, price, emoji, ingredientId, qtyUsed, unit, isActive, sortOrder } = req.body;
    let validIngredientId: number | null = existing.ingredientId;
    let resolvedUnit = unit !== undefined ? String(unit).trim() : existing.unit;

    if (ingredientId !== undefined) {
      if (ingredientId === null || ingredientId === '') {
        validIngredientId = null;
      } else {
        const ing = await prisma.ingredient.findFirst({
          where: { id: Number(ingredientId), tenantId, deletedAt: null }
        });
        if (!ing) {
          return res.status(404).json({ error: 'Bahan baku yang dipilih tidak ditemukan pada tenant ini' });
        }
        validIngredientId = ing.id;
        if (!unit) resolvedUnit = ing.unit;
      }
    }

    const updated = await prisma.drinkModifier.update({
      where: { id: existing.id },
      data: {
        ...(name !== undefined ? { name: String(name).trim() } : {}),
        ...(category !== undefined ? { category: String(category).trim().toUpperCase() } : {}),
        ...(price !== undefined ? { price: Math.max(0, Number(price) || 0) } : {}),
        ...(emoji !== undefined ? { emoji: String(emoji).trim() } : {}),
        ingredientId: validIngredientId,
        ...(qtyUsed !== undefined ? { qtyUsed: Math.max(0, Number(qtyUsed) || 0) } : {}),
        unit: resolvedUnit,
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
        ...(sortOrder !== undefined ? { sortOrder: Number(sortOrder) || 0 } : {})
      },
      include: {
        ingredient: { select: { id: true, name: true, unit: true, stock: true } }
      }
    });

    return res.json(updated);
  } catch (error) {
    console.error('[Settings] PUT /modifiers/:id error:', error);
    return res.status(500).json({ error: 'Gagal memperbarui modifier minuman' });
  }
});

// Authenticated: Hapus modifier milik tenant
router.delete('/modifiers/:id', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const modId = Number(req.params.id);
    const existing = await prisma.drinkModifier.findFirst({
      where: { id: modId, tenantId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Modifier tidak ditemukan pada tenant ini' });
    }

    await prisma.drinkModifier.delete({ where: { id: existing.id } });
    return res.json({ success: true, message: 'Modifier berhasil dihapus' });
  } catch (error) {
    console.error('[Settings] DELETE /modifiers/:id error:', error);
    return res.status(500).json({ error: 'Gagal menghapus modifier minuman' });
  }
});

// Authenticated: Clone template preset modifier kafe ke tenant (opsional / tidak dipaksakan)
router.post('/modifiers/clone-preset', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const existingModifiers = await prisma.drinkModifier.findMany({ where: { tenantId } });
    const existingNames = new Set(existingModifiers.map(m => m.name.toLowerCase()));

    const tenantIngredients = await prisma.ingredient.findMany({
      where: { tenantId, deletedAt: null }
    });

    const createdList = [];
    for (const tpl of CAFE_MODIFIER_TEMPLATE) {
      if (existingNames.has(tpl.name.toLowerCase())) continue;

      // Cari bahan baku milik tenant yang namanya relevan saat proses clone awal (hanya untuk menghubungkan ID awal)
      const matchedIng = tenantIngredients.find(ing =>
        ing.name.toLowerCase().includes(tpl.defaultIngredientHint.toLowerCase())
      );

      const created = await prisma.drinkModifier.create({
        data: {
          tenantId,
          name: tpl.name,
          category: tpl.category,
          price: tpl.price,
          emoji: tpl.emoji,
          ingredientId: matchedIng ? matchedIng.id : null,
          qtyUsed: tpl.qtyUsed,
          unit: matchedIng ? matchedIng.unit : tpl.unit,
          isActive: true,
          sortOrder: tpl.sortOrder
        },
        include: {
          ingredient: { select: { id: true, name: true, unit: true, stock: true } }
        }
      });
      createdList.push(created);
    }

    const allModifiers = await prisma.drinkModifier.findMany({
      where: { tenantId },
      include: {
        ingredient: { select: { id: true, name: true, unit: true, stock: true } }
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
    });

    return res.json({
      success: true,
      clonedCount: createdList.length,
      modifiers: allModifiers
    });
  } catch (error) {
    console.error('[Settings] POST /modifiers/clone-preset error:', error);
    return res.status(500).json({ error: 'Gagal memuat template modifier minuman' });
  }
});

// Authenticated: Ambil konfigurasi SOP Checklist per tenant
router.get('/sop-templates', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const settings = await prisma.settings.findFirst({ where: { tenantId } });
    if (settings?.sopChecklistConfig) {
      try {
        const parsed = JSON.parse(settings.sopChecklistConfig);
        if (parsed && typeof parsed === 'object') {
          return res.json({
            configured: true,
            templates: {
              opening: Array.isArray(parsed.opening) ? parsed.opening : [],
              closing: Array.isArray(parsed.closing) ? parsed.closing : [],
              stock_check: Array.isArray(parsed.stock_check) ? parsed.stock_check : []
            }
          });
        }
      } catch (_) { }
    }

    return res.json({
      configured: false,
      templates: {
        opening: [],
        closing: [],
        stock_check: []
      }
    });
  } catch (error) {
    console.error('[Settings] GET /sop-templates error:', error);
    return res.status(500).json({ error: 'Gagal mengambil konfigurasi SOP Checklist' });
  }
});

// Authenticated: Simpan konfigurasi SOP Checklist per tenant
router.put('/sop-templates', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { opening, closing, stock_check } = req.body;
    const sanitized = {
      opening: Array.isArray(opening) ? opening.map((s: any) => String(s).trim()).filter(Boolean) : [],
      closing: Array.isArray(closing) ? closing.map((s: any) => String(s).trim()).filter(Boolean) : [],
      stock_check: Array.isArray(stock_check) ? stock_check.map((s: any) => String(s).trim()).filter(Boolean) : []
    };

    let settings = await prisma.settings.findFirst({ where: { tenantId } });
    if (settings) {
      settings = await prisma.settings.update({
        where: { id: settings.id },
        data: { sopChecklistConfig: JSON.stringify(sanitized) }
      });
    } else {
      settings = await prisma.settings.create({
        data: {
          tenantId,
          sopChecklistConfig: JSON.stringify(sanitized)
        }
      });
    }

    return res.json({
      configured: true,
      templates: sanitized
    });
  } catch (error) {
    console.error('[Settings] PUT /sop-templates error:', error);
    return res.status(500).json({ error: 'Gagal menyimpan konfigurasi SOP Checklist' });
  }
});

// Authenticated: Clone preset awal SOP Checklist sesuai vertikal tenant
router.post('/sop-templates/clone-preset', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessType: true }
    });
    const bType = (tenant?.businessType || 'CAFE').toUpperCase();
    const preset = VERTICAL_SOP_PRESET_TEMPLATES[bType] || VERTICAL_SOP_PRESET_TEMPLATES.CAFE;

    let settings = await prisma.settings.findFirst({ where: { tenantId } });
    if (settings) {
      settings = await prisma.settings.update({
        where: { id: settings.id },
        data: { sopChecklistConfig: JSON.stringify(preset) }
      });
    } else {
      settings = await prisma.settings.create({
        data: {
          tenantId,
          sopChecklistConfig: JSON.stringify(preset)
        }
      });
    }

    return res.json({
      configured: true,
      businessType: bType,
      templates: preset
    });
  } catch (error) {
    console.error('[Settings] POST /sop-templates/clone-preset error:', error);
    return res.status(500).json({ error: 'Gagal memuat preset SOP Checklist' });
  }
});

// ─── FASE 3: Checklist Onboarding Mandiri & Setup Wizard Cafe ─────────────────

// GET /api/settings/onboarding-status — Cek progres kesiapan operasional mandiri (0-100%)
router.get('/onboarding-status', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const [
      settings,
      categoriesCount,
      productsCount,
      tablesCount,
      ingredientsCount,
      modifiersCount,
      staffCount
    ] = await Promise.all([
      prisma.settings.findFirst({ where: { tenantId } }),
      prisma.category.count({ where: { tenantId, deletedAt: null } }),
      prisma.product.count({ where: { tenantId, deletedAt: null } }),
      prisma.table.count({ where: { tenantId, deletedAt: null } }),
      prisma.ingredient.count({ where: { tenantId, deletedAt: null } }),
      prisma.drinkModifier.count({ where: { tenantId } }),
      prisma.tenantMembership.count({ where: { tenantId, status: 'ACTIVE' } })
    ]);

    const checklist = [
      {
        id: 'profile_tax',
        title: 'Profil Kafe, Zona Waktu & Pajak',
        description: 'Atur nama kafe, zona waktu (WIB/WITA/WIT), mata uang, serta tarif Pajak PB1 & Service Charge.',
        tooltip: 'Tarif pajak dan service charge ini otomatis diterapkan di Kasir POS maupun QR Meja pelanggan.',
        completed: Boolean(settings && settings.storeName && settings.timezone && settings.currency),
        actionUrl: '/settings?tab=profile'
      },
      {
        id: 'menu_catalog',
        title: 'Kategori & Daftar Menu',
        description: 'Tambahkan kategori (Makanan ke Dapur, Minuman ke Bar) beserta produk menu kafe Anda.',
        tooltip: 'Anda bisa menambah manual, memilih Starter Template Kafe, atau mengimpor dari file CSV/Excel.',
        completed: categoriesCount > 0 && productsCount > 0,
        stats: { categoriesCount, productsCount },
        actionUrl: '/products'
      },
      {
        id: 'tables_qr',
        title: 'Denah Meja & QR Self-Order',
        description: 'Siapkan nomor meja untuk layanan Dine-In dan cetak kode QR pemesanan mandiri per meja.',
        tooltip: 'Setiap meja memiliki kode QR unik yang terhubung langsung ke layar Bar & Dapur (KDS).',
        completed: tablesCount > 0,
        stats: { tablesCount },
        actionUrl: '/tables'
      },
      {
        id: 'ingredients_modifiers',
        title: 'Bahan Baku & Modifier Minuman',
        description: 'Atur stok bahan baku (kopi, susu, sirup) dan hubungkan add-on berbayar (Extra Shot, Oat Milk).',
        tooltip: 'Saat pelanggan memesan menu atau tambahan topping, stok bahan baku otomatis terpotong sesuai takaran.',
        completed: ingredientsCount > 0 || modifiersCount > 0,
        stats: { ingredientsCount, modifiersCount },
        actionUrl: '/ingredients'
      },
      {
        id: 'staff_roles',
        title: 'Akun Staf & Hak Akses (RBAC)',
        description: 'Undang Kasir, Barista/Dapur, atau Manajer menggunakan tautan undangan atau kode OTP.',
        tooltip: 'Setiap peran memiliki batasan izin di server (misalnya Kasir tidak dapat mengubah harga menu atau HPP).',
        completed: staffCount > 1,
        stats: { staffCount },
        actionUrl: '/users'
      },
      {
        id: 'printer_receipt',
        title: 'Struk Kasir & Target Omzet',
        description: 'Sesuaikan teks header/footer struk thermal dan target omzet harian di Dashboard.',
        tooltip: 'Target omzet harian membantu memantau pencapaian penjualan kafe secara real-time.',
        completed: Boolean(settings && settings.receiptHeader),
        actionUrl: '/settings?tab=receipt'
      }
    ];

    const completedSteps = checklist.filter(c => c.completed).length;
    const progressPercent = Math.round((completedSteps / checklist.length) * 100);

    return res.json({
      success: true,
      tenantId,
      completedSteps,
      totalSteps: checklist.length,
      progressPercent,
      isReadyForLive: productsCount > 0 && tablesCount > 0,
      checklist
    });
  } catch (error: any) {
    console.error('[Settings] GET /onboarding-status error:', error);
    return res.status(500).json({ error: 'Gagal memuat status onboarding kafe' });
  }
});

// POST /api/settings/setup-wizard — Wizard Setup Mandiri Kafe (Idempoten, Aman Diulang, & Terproteksi Kuota Produk)
router.post(
  '/setup-wizard',
  authenticateToken,
  requirePermission('settings.manage'),
  (req: Request, res: Response, next) => {
    if (Array.isArray(req.body?.products) && req.body.products.length > 0) {
      return requireQuota('product')(req as any, res, next);
    }
    return next();
  },
  async (req: Request, res: Response) => {
  try {
    const tenantId = resolveSettingsTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const {
      profile,
      categories,
      ingredients,
      products,
      tables,
      cloneDefaultModifiers,
      cloneDefaultSop
    } = req.body || {};

    // Validasi batas kuota produk total untuk bulk creation via setup-wizard
    const authUser = (req as any).user;
    if (Array.isArray(products) && products.length > 0 && !authUser?.isPlatformAdmin) {
      if (products.length > 500) {
        return res.status(400).json({ error: 'Maksimal 500 produk per eksekusi Setup Wizard.', code: 'SETUP_WIZARD_LIMIT_EXCEEDED' });
      }
      const usage = await QuotaService.getInstance().getUsageAndLimits(tenantId);
      const maxProducts = usage.quotas.products.max;
      const existingNames = new Set(
        (await prisma.product.findMany({ where: { tenantId, deletedAt: null }, select: { name: true } }))
          .map(p => p.name.toLowerCase())
      );
      const netNewCount = products.filter((p: any) => {
        const n = String(p?.name || '').trim().toLowerCase();
        return n && !existingNames.has(n);
      }).length;
      if (maxProducts > 0 && usage.quotas.products.used + netNewCount > maxProducts) {
        return res.status(403).json({
          error: `Penambahan ${netNewCount} produk baru melebihi kuota maksimal paket Anda (${maxProducts} produk, terpakai ${usage.quotas.products.used}).`,
          code: 'QUOTA_EXCEEDED'
        });
      }
    }

    const summary = await prisma.$transaction(async (tx) => {
      // 1. Update Settings Profil, Pajak, Zona Waktu, Struk
      let settings = await tx.settings.findFirst({ where: { tenantId } });
      if (profile && typeof profile === 'object') {
        const updateData: any = {};
        if (profile.storeName !== undefined) updateData.storeName = String(profile.storeName).trim();
        if (profile.address !== undefined) updateData.address = String(profile.address).trim();
        if (profile.phone !== undefined) updateData.phone = String(profile.phone).trim();
        if (profile.timezone !== undefined) updateData.timezone = String(profile.timezone).trim();
        if (profile.currency !== undefined) updateData.currency = String(profile.currency).trim().toUpperCase();
        if (profile.taxPercentage !== undefined || profile.taxRate !== undefined) {
          updateData.taxRate = Math.max(0, Number(profile.taxPercentage ?? profile.taxRate) || 0);
        }
        if (profile.servicePercentage !== undefined || profile.serviceCharge !== undefined) {
          updateData.serviceCharge = Math.max(0, Number(profile.servicePercentage ?? profile.serviceCharge) || 0);
        }
        if (profile.includeTax !== undefined) updateData.includeTax = Boolean(profile.includeTax);
        if (profile.receiptHeader !== undefined) updateData.receiptHeader = String(profile.receiptHeader);
        if (profile.receiptFooter !== undefined) updateData.receiptFooter = String(profile.receiptFooter);
        if (profile.dailyRevenueTarget !== undefined && Number(profile.dailyRevenueTarget) > 0) {
          const targetAmt = Math.round(Number(profile.dailyRevenueTarget));
          updateData.enableDailyOmzetBonus = true;
          updateData.dailyOmzetTiers = JSON.stringify([
            { target: targetAmt, bonus: 15000, label: 'Target Harian Tercapai' }
          ]);
        }

        if (settings) {
          settings = await tx.settings.update({
            where: { id: settings.id },
            data: updateData
          });
        } else {
          settings = await tx.settings.create({
            data: {
              tenantId,
              ...updateData
            }
          });
        }
      }

      // 2. Kategori Idempoten
      const catMap = new Map<string, number>();
      let createdCategories = 0;
      if (Array.isArray(categories)) {
        for (const c of categories) {
          const cName = String(c.name || '').trim();
          if (!cName) continue;
          const stationTarget = String(c.stationTarget || c.printerTarget || 'KITCHEN').toUpperCase() === 'BAR' ? 'BAR' : 'KITCHEN';
          let existingCat = await tx.category.findFirst({
            where: { tenantId, name: cName, parentId: null, deletedAt: null }
          });
          if (!existingCat) {
            existingCat = await tx.category.create({
              data: {
                tenantId,
                name: cName,
                printerTarget: stationTarget,
                stationTarget
              }
            });
            createdCategories++;
          }
          catMap.set(cName.toLowerCase(), existingCat.id);
        }
      }

      // 3. Bahan Baku Idempoten
      const ingMap = new Map<string, number>();
      let createdIngredients = 0;
      if (Array.isArray(ingredients)) {
        for (const ing of ingredients) {
          const iName = String(ing.name || '').trim();
          if (!iName) continue;
          let existingIng = await tx.ingredient.findFirst({
            where: { tenantId, name: iName, deletedAt: null }
          });
          if (!existingIng) {
            existingIng = await tx.ingredient.create({
              data: {
                tenantId,
                name: iName,
                category: String(ing.category || 'FOOD').toUpperCase(),
                unit: String(ing.unit || 'gram'),
                stock: Math.max(0, Number(ing.stock) || 0),
                minStock: Math.max(0, Number(ing.minStock) || 0),
                buyPrice: Math.max(0, Number(ing.buyPrice) || 0)
              }
            });
            createdIngredients++;
          }
          ingMap.set(iName.toLowerCase(), existingIng.id);
        }
      }

      // 4. Produk Menu Idempoten
      let createdProducts = 0;
      if (Array.isArray(products)) {
        for (const p of products) {
          const pName = String(p.name || '').trim();
          if (!pName) continue;
          const cName = String(p.categoryName || p.category || 'Minuman').trim();
          let categoryId = catMap.get(cName.toLowerCase());
          if (!categoryId) {
            let cat = await tx.category.findFirst({
              where: { tenantId, name: cName, parentId: null, deletedAt: null }
            });
            if (!cat) {
              const st = cName.toLowerCase().includes('minum') || cName.toLowerCase().includes('kopi') ? 'BAR' : 'KITCHEN';
              cat = await tx.category.create({
                data: { tenantId, name: cName, printerTarget: st, stationTarget: st }
              });
              createdCategories++;
            }
            categoryId = cat.id;
            catMap.set(cName.toLowerCase(), categoryId);
          }

          let existingProd = await tx.product.findFirst({
            where: { tenantId, name: pName, deletedAt: null }
          });
          if (!existingProd) {
            existingProd = await tx.product.create({
              data: {
                tenantId,
                name: pName,
                categoryId,
                sellPrice: Math.max(0, Number(p.sellPrice ?? p.price) || 0),
                sellPriceRetail: Math.max(0, Number(p.sellPrice ?? p.price) || 0),
                buyPrice: Math.max(0, Number(p.buyPrice) || 0),
                stock: Math.max(0, Number(p.stock ?? 100)),
                status: 'Aktif'
              }
            });
            createdProducts++;
          }
        }
      }

      // 5. Meja & QR Idempoten
      let createdTables = 0;
      if (Array.isArray(tables)) {
        for (const t of tables) {
          const tNo = String(t.tableNo || '').trim();
          if (!tNo) continue;
          const existingTable = await tx.table.findFirst({
            where: { tenantId, tableNo: tNo, deletedAt: null }
          });
          if (!existingTable) {
            await tx.table.create({
              data: {
                tenantId,
                tableNo: tNo,
                name: String(t.name || `Meja ${tNo}`),
                capacity: Math.max(1, Number(t.capacity) || 4),
                status: 'AVAILABLE'
              }
            });
            createdTables++;
          }
        }
      }

      // 6. Opsional: Clone preset modifier & SOP jika diminta
      let clonedModifiers = 0;
      if (cloneDefaultModifiers) {
        const existingMods = await tx.drinkModifier.findMany({ where: { tenantId } });
        const existingModNames = new Set(existingMods.map(m => m.name.toLowerCase()));
        for (const tpl of CAFE_MODIFIER_TEMPLATE) {
          if (!existingModNames.has(tpl.name.toLowerCase())) {
            await tx.drinkModifier.create({
              data: {
                tenantId,
                name: tpl.name,
                category: tpl.category,
                price: tpl.price,
                emoji: tpl.emoji,
                qtyUsed: tpl.qtyUsed,
                unit: tpl.unit,
                isActive: true,
                sortOrder: tpl.sortOrder
              }
            });
            clonedModifiers++;
          }
        }
      }

      if (cloneDefaultSop && settings && !settings.sopChecklistConfig) {
        await tx.settings.update({
          where: { id: settings.id },
          data: { sopChecklistConfig: JSON.stringify(VERTICAL_SOP_PRESET_TEMPLATES.CAFE) }
        });
      }

      return {
        createdCategories,
        createdIngredients,
        createdProducts,
        createdTables,
        clonedModifiers
      };
    });

    return res.json({
      success: true,
      message: 'Konfigurasi Wizard Kafe berhasil disimpan secara aman dan idempoten.',
      summary
    });
  } catch (error: any) {
    console.error('[Settings] POST /setup-wizard error:', error);
    return res.status(500).json({ error: error.message || 'Gagal menjalankan wizard setup kafe' });
  }
});

export default router;
