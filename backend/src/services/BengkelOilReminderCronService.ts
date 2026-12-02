import prisma from '../db';
import { featureService } from './FeatureService';
import { whatsAppTriggerService } from './WhatsAppTriggerService';

const OIL_DUE_DAYS_MIN = 60;      // Mulai diingatkan >= 60 hari (2 bulan) sejak servis terakhir
const OIL_DUE_DAYS_MAX = 180;     // Jangan spam data kendaraan yang sudah sangat lama (>6 bulan)
const COOLDOWN_DAYS = 45;         // Anti-spam: maksimal 1x pengingat per kendaraan dalam 45 hari
const MAX_PER_TENANT_RUN = 20;    // Batas aman anti-ban per tenant per siklus

export class BengkelOilReminderCronService {
  private static instance: BengkelOilReminderCronService;
  private isRunning = false;

  public static getInstance(): BengkelOilReminderCronService {
    if (!BengkelOilReminderCronService.instance) {
      BengkelOilReminderCronService.instance = new BengkelOilReminderCronService();
    }
    return BengkelOilReminderCronService.instance;
  }

  /**
   * Pastikan pengingat otomatis hanya dikirim pada jam operasional wajar (08:00 - 18:59 WIB)
   */
  private isWithinBusinessHoursWib(now = new Date()): boolean {
    const wibHour = new Date(now.getTime() + 7 * 60 * 60 * 1000).getUTCHours();
    return wibHour >= 8 && wibHour <= 18;
  }

  public async runOilReminderCycle(options?: { forceOutsideBusinessHours?: boolean }): Promise<{
    tenantsScanned: number;
    remindersSent: number;
    skippedOutsideHours?: boolean;
  }> {
    if (this.isRunning) {
      return { tenantsScanned: 0, remindersSent: 0 };
    }

    const now = new Date();
    if (!options?.forceOutsideBusinessHours && !this.isWithinBusinessHoursWib(now)) {
      return { tenantsScanned: 0, remindersSent: 0, skippedOutsideHours: true };
    }

    this.isRunning = true;
    let tenantsScanned = 0;
    let remindersSent = 0;

    try {
      // Cari seluruh tenant BENGKEL aktif/trial yang WA Gateway-nya CONNECTED & autoSendReminder aktif
      const eligibleConfigs = await prisma.tenantWhatsAppConfig.findMany({
        where: {
          status: 'CONNECTED',
          autoSendReminder: true,
          tenant: {
            businessType: 'BENGKEL',
            status: { in: ['ACTIVE', 'TRIAL'] }
          }
        },
        select: {
          tenantId: true
        }
      });

      const minDueCutoff = new Date(now.getTime() - OIL_DUE_DAYS_MIN * 24 * 60 * 60 * 1000);
      const maxDueCutoff = new Date(now.getTime() - OIL_DUE_DAYS_MAX * 24 * 60 * 60 * 1000);
      const cooldownCutoff = new Date(now.getTime() - COOLDOWN_DAYS * 24 * 60 * 60 * 1000);

      for (const cfg of eligibleConfigs) {
        const tenantId = cfg.tenantId;
        const hasFeature = await featureService.isEnabled(tenantId, 'crm.whatsapp');
        if (!hasFeature) continue;

        // Pastikan template OIL_REMINDER tidak dinonaktifkan manual oleh owner
        const tpl = await prisma.whatsAppTemplate.findUnique({
          where: { tenantId_triggerKey: { tenantId, triggerKey: 'OIL_REMINDER' } },
          select: { isActive: true }
        });
        if (tpl && !tpl.isActive) continue;

        tenantsScanned++;

        // Ambil kendaraan bengkel ini beserta SPK terakhir (non-CANCELLED)
        const vehicles = await prisma.vehicle.findMany({
          where: {
            tenantId,
            customer: { isNot: null }
          },
          include: {
            customer: { select: { name: true, phone: true } },
            workOrders: {
              where: { tenantId, status: { notIn: ['CANCELLED'] } },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true }
            }
          },
          take: 500
        });

        // Ambil log pengingat oli 45 hari terakhir untuk tenant ini (idempoten / anti-spam)
        const recentLogs = await prisma.whatsAppLog.findMany({
          where: {
            tenantId,
            triggerKey: { in: ['OIL_REMINDER', 'BENGKEL_OIL_REMINDER'] },
            createdAt: { gte: cooldownCutoff }
          },
          select: { referenceId: true }
        });
        const recentlyNotifiedPlates = new Set(
          recentLogs.map(l => String(l.referenceId || '').trim().toUpperCase()).filter(Boolean)
        );

        let sentForTenant = 0;

        for (const v of vehicles) {
          if (sentForTenant >= MAX_PER_TENANT_RUN) break;

          const phone = String(v.customer?.phone || '').trim();
          if (!phone || phone.startsWith('WALKIN-')) continue;

          const lastWo = v.workOrders?.[0];
          if (!lastWo) continue;

          const lastServiceDate = new Date(lastWo.createdAt);
          if (lastServiceDate > minDueCutoff || lastServiceDate < maxDueCutoff) continue;

          const plateUpper = String(v.plateNumber || '').trim().toUpperCase();
          if (!plateUpper || recentlyNotifiedPlates.has(plateUpper)) continue;

          const res = await whatsAppTriggerService.triggerOilReminder({
            tenantId,
            customerName: v.customer?.name || 'Pelanggan',
            customerPhone: phone,
            vehiclePlate: plateUpper,
            vehicleBrand: v.brand || undefined,
            vehicleModel: v.model || undefined,
            lastServiceDate: lastServiceDate.toISOString(),
            intervalMonths: 2
          });

          if (res.sent) {
            recentlyNotifiedPlates.add(plateUpper);
            sentForTenant++;
            remindersSent++;
          }
        }
      }

      if (remindersSent > 0) {
        console.log(`[BengkelOilReminderCron] Terkirim ${remindersSent} pengingat ganti oli otomatis pada ${tenantsScanned} bengkel.`);
      }

      return { tenantsScanned, remindersSent };
    } catch (err) {
      console.error('[BengkelOilReminderCron Error]', err);
      return { tenantsScanned, remindersSent };
    } finally {
      this.isRunning = false;
    }
  }
}

export const bengkelOilReminderCronService = BengkelOilReminderCronService.getInstance();
