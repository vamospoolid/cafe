import prisma from '../db';
import { whatsAppManager } from './WhatsAppManager';
import { whatsAppTemplateService } from './WhatsAppTemplateService';
import { featureService } from './FeatureService';
import { signReceiptToken } from '../utils/publicTokens';

export class WhatsAppTriggerService {
  private static instance: WhatsAppTriggerService;

  public static getInstance(): WhatsAppTriggerService {
    if (!WhatsAppTriggerService.instance) {
      WhatsAppTriggerService.instance = new WhatsAppTriggerService();
    }
    return WhatsAppTriggerService.instance;
  }

  /**
   * Helper format Rupiah
   */
  private formatRupiah(amount: number): string {
    return 'Rp ' + Number(amount || 0).toLocaleString('id-ID');
  }

  /**
   * Bangun URL nota digital publik lengkap dengan signed receipt token (?t=...)
   */
  public buildSignedInvoiceUrl(
    tenant: { id: string; slug?: string | null; customDomain?: string | null } | null | undefined,
    kind: 'order' | 'spk',
    docNumber: string
  ): string {
    let appBaseUrl = process.env.PUBLIC_APP_URL || 'https://codenusa.id';
    if (tenant?.customDomain) {
      appBaseUrl = `https://${tenant.customDomain}`;
    } else if (tenant?.slug) {
      appBaseUrl = `https://${tenant.slug}.codenusa.id`;
    }
    const token = tenant?.id ? signReceiptToken(tenant.id, docNumber) : '';
    const suffix = token ? `?t=${encodeURIComponent(token)}` : '';
    return `${appBaseUrl}/invoice/${kind}/${encodeURIComponent(docNumber)}${suffix}`;
  }

  /**
   * Ambil template tenant (auto-seed default vertikal secara idempoten jika belum pernah dibuat)
   */
  private async getOrSeedTemplate(tenantId: string, triggerKey: string, vertical: string) {
    let template = await prisma.whatsAppTemplate.findUnique({
      where: {
        tenantId_triggerKey: { tenantId, triggerKey }
      }
    });
    if (!template) {
      await whatsAppTemplateService.getTemplatesForTenant(tenantId, vertical);
      template = await prisma.whatsAppTemplate.findUnique({
        where: {
          tenantId_triggerKey: { tenantId, triggerKey }
        }
      });
    }
    return template;
  }

  /**
   * 1. Trigger Kirim Struk Digital (e-Receipt) saat Transaksi Kasir Lunas (Kafe / Retail)
   */
  public async triggerOrderReceipt(orderId: number, tenantId: string): Promise<void> {
    try {
      if (!tenantId || !orderId) return;
      if (!(await featureService.isEnabled(tenantId, 'crm.whatsapp'))) return;

      const config = await prisma.tenantWhatsAppConfig.findUnique({
        where: { tenantId }
      });
      if (!config || !config.autoSendReceipt || config.status !== 'CONNECTED') {
        return;
      }

      const order = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          items: { include: { product: true } },
          customer: true,
          tenant: true
        }
      });

      if (!order) return;

      const recipientPhone = order.customerPhone || order.customer?.phone;
      if (!recipientPhone || recipientPhone.startsWith('WALKIN-')) return;

      const template = await this.getOrSeedTemplate(tenantId, 'RECEIPT', order.tenant?.businessType || 'CAFE');
      if (!template || !template.isActive) return;

      const itemsList = order.items
        .map((it) => `• ${it.product?.name || 'Item'} x${it.qty} = ${this.formatRupiah(it.subtotal)}`)
        .join('\n');

      const invoiceUrl = this.buildSignedInvoiceUrl(order.tenant as any, 'order', order.orderNumber);

      const messageBody = whatsAppTemplateService.interpolate(template.templateBody, {
        storeName: order.tenant?.name || 'Toko Kami',
        customerName: order.customerName || order.customer?.name || 'Pelanggan',
        customerPhone: recipientPhone,
        orderNumber: order.orderNumber,
        orderDate: new Date(order.createdAt).toLocaleDateString('id-ID'),
        orderItems: itemsList,
        totalAmount: this.formatRupiah(order.total),
        paymentMethod: order.paymentMethod || 'Tunai',
        invoiceUrl
      });

      await whatsAppManager.sendMessage(tenantId, recipientPhone, messageBody, {
        triggerKey: 'RECEIPT',
        recipientName: order.customerName || order.customer?.name || undefined,
        referenceId: order.orderNumber
      });
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim e-Receipt order #${orderId}:`, err.message);
    }
  }

  /**
   * 2. Trigger Konfirmasi Reservasi Meja (Kafe)
   */
  public async triggerReservationConfirmation(reservationId: number, tenantId: string): Promise<void> {
    try {
      if (!tenantId || !reservationId) return;
      if (!(await featureService.isEnabled(tenantId, 'crm.whatsapp'))) return;

      const config = await prisma.tenantWhatsAppConfig.findUnique({
        where: { tenantId }
      });
      if (!config || !config.autoSendReminder || config.status !== 'CONNECTED') {
        return;
      }

      const resv = await prisma.reservation.findUnique({
        where: { id: reservationId },
        include: { table: true, tenant: true }
      });

      if (!resv || !resv.phone) return;

      const template = await this.getOrSeedTemplate(tenantId, 'RESERVATION_CONFIRM', 'CAFE');
      if (!template || !template.isActive) return;

      const messageBody = whatsAppTemplateService.interpolate(template.templateBody, {
        storeName: resv.tenant?.name || 'Kafe Kami',
        customerName: resv.customerName,
        customerPhone: resv.phone,
        tableName: resv.table?.name || resv.table?.tableNo || 'Meja Khusus',
        reservationDate: resv.date,
        reservationTime: resv.time,
        pax: resv.guests || 1
      });

      await whatsAppManager.sendMessage(tenantId, resv.phone, messageBody, {
        triggerKey: 'RESERVATION_CONFIRM',
        recipientName: resv.customerName,
        referenceId: `RESV-${reservationId}`
      });
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim konfirmasi reservasi #${reservationId}:`, err.message);
    }
  }

  /**
   * 3. Trigger SPK Dibuat (Bengkel) — Memakai template SPK_CREATED milik tenant & menghormati switch autoSendReminder
   */
  public async triggerWorkOrderCreated(workOrderId: string, tenantId: string): Promise<boolean> {
    try {
      if (!tenantId || !workOrderId) return false;
      if (!(await featureService.isEnabled(tenantId, 'crm.whatsapp'))) return false;

      const config = await prisma.tenantWhatsAppConfig.findUnique({
        where: { tenantId }
      });
      if (!config || !config.autoSendReminder || config.status !== 'CONNECTED') {
        return false;
      }

      const wo = await prisma.workOrder.findFirst({
        where: { id: workOrderId, tenantId },
        include: {
          customer: true,
          tenant: true,
          services: true
        }
      });

      const recipientPhone = wo?.customer?.phone;
      if (!wo || !recipientPhone || recipientPhone.startsWith('WALKIN-')) return false;

      const template = await this.getOrSeedTemplate(tenantId, 'SPK_CREATED', 'BENGKEL');
      if (!template || !template.isActive) return false;

      const mechanicNames = Array.from(new Set(wo.services.map(s => s.mechanicName).filter(Boolean))).join(', ') || 'Tim Mekanik';
      const vehicleDesc = [wo.vehicleBrand, wo.vehicleModel].filter(Boolean).join(' ') || 'Kendaraan';

      const messageBody = whatsAppTemplateService.interpolate(template.templateBody, {
        storeName: wo.tenant?.name || 'Bengkel Kami',
        customerName: wo.customer?.name || 'Pelanggan',
        customerPhone: recipientPhone,
        workOrderNumber: wo.spkNumber,
        orderNumber: wo.spkNumber,
        vehiclePlate: wo.vehiclePlate || '-',
        vehicleModel: vehicleDesc,
        mechanicName: mechanicNames,
        complaint: wo.complaint || 'Servis berkala / pemeriksaan'
      });

      const result = await whatsAppManager.sendMessage(tenantId, recipientPhone, messageBody, {
        triggerKey: 'SPK_CREATED',
        recipientName: wo.customer?.name || undefined,
        referenceId: wo.spkNumber
      });

      if (result.success) {
        await prisma.workOrder.updateMany({
          where: { id: wo.id, tenantId },
          data: { notifReceivedSent: true }
        }).catch(() => {});
        return true;
      }
      return false;
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim SPK created #${workOrderId}:`, err.message);
      return false;
    }
  }

  /**
   * 4. Trigger Unit Bengkel Selesai (Bengkel) — Memakai template SPK_DONE + signed {invoiceUrl} & switch autoSendReminder
   */
  public async triggerWorkOrderDone(workOrderId: string, tenantId: string): Promise<boolean> {
    try {
      if (!tenantId || !workOrderId) return false;
      if (!(await featureService.isEnabled(tenantId, 'crm.whatsapp'))) return false;

      const config = await prisma.tenantWhatsAppConfig.findUnique({
        where: { tenantId }
      });
      if (!config || !config.autoSendReminder || config.status !== 'CONNECTED') {
        return false;
      }

      const wo = await prisma.workOrder.findFirst({
        where: { id: workOrderId, tenantId },
        include: {
          customer: true,
          tenant: true
        }
      });

      const recipientPhone = wo?.customer?.phone;
      if (!wo || !recipientPhone || recipientPhone.startsWith('WALKIN-')) return false;

      const template = await this.getOrSeedTemplate(tenantId, 'SPK_DONE', 'BENGKEL');
      if (!template || !template.isActive) return false;

      const invoiceUrl = this.buildSignedInvoiceUrl(wo.tenant as any, 'spk', wo.spkNumber);
      const vehicleDesc = [wo.vehicleBrand, wo.vehicleModel].filter(Boolean).join(' ') || 'Kendaraan';

      const messageBody = whatsAppTemplateService.interpolate(template.templateBody, {
        storeName: wo.tenant?.name || 'Bengkel Kami',
        customerName: wo.customer?.name || 'Pelanggan',
        customerPhone: recipientPhone,
        workOrderNumber: wo.spkNumber,
        orderNumber: wo.spkNumber,
        vehiclePlate: wo.vehiclePlate || '-',
        vehicleModel: vehicleDesc,
        totalAmount: this.formatRupiah(wo.totalAmount),
        invoiceUrl
      });

      const result = await whatsAppManager.sendMessage(tenantId, recipientPhone, messageBody, {
        triggerKey: 'SPK_DONE',
        recipientName: wo.customer?.name || undefined,
        referenceId: wo.spkNumber
      });

      if (result.success) {
        await prisma.workOrder.updateMany({
          where: { id: wo.id, tenantId },
          data: { notifDoneSent: true }
        }).catch(() => {});
        return true;
      }
      return false;
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim SPK done #${workOrderId}:`, err.message);
      return false;
    }
  }

  /**
   * 5. Trigger Struk Digital & Garansi Servis saat SPK Dibayar (Bengkel) — Menghormati switch autoSendReceipt
   */
  public async triggerWorkOrderPaid(workOrderId: string, tenantId: string, paymentMethod?: string): Promise<boolean> {
    try {
      if (!tenantId || !workOrderId) return false;
      if (!(await featureService.isEnabled(tenantId, 'crm.whatsapp'))) return false;

      const config = await prisma.tenantWhatsAppConfig.findUnique({
        where: { tenantId }
      });
      if (!config || !config.autoSendReceipt || config.status !== 'CONNECTED') {
        return false;
      }

      const [wo, settings] = await Promise.all([
        prisma.workOrder.findFirst({
          where: { id: workOrderId, tenantId },
          include: {
            customer: true,
            tenant: true,
            services: true,
            parts: true
          }
        }),
        prisma.settings.findFirst({
          where: { tenantId },
          select: { storeName: true, receiptFooter: true }
        })
      ]);

      const recipientPhone = wo?.customer?.phone;
      if (!wo || !recipientPhone || recipientPhone.startsWith('WALKIN-')) return false;

      const template = await this.getOrSeedTemplate(tenantId, 'SPK_PAID', 'BENGKEL');
      if (!template || !template.isActive) return false;

      const itemLines: string[] = [];
      for (const s of wo.services || []) {
        itemLines.push(`• [Jasa] ${s.serviceName} x${s.qty} = ${this.formatRupiah(s.subtotal)}`);
      }
      for (const p of wo.parts || []) {
        itemLines.push(`• [Part] ${p.partName} x${p.qty} = ${this.formatRupiah(p.subtotal)}`);
      }

      const invoiceUrl = this.buildSignedInvoiceUrl(wo.tenant as any, 'spk', wo.spkNumber);
      const vehicleDesc = [wo.vehicleBrand, wo.vehicleModel].filter(Boolean).join(' ') || 'Kendaraan';
      const warrantyNote = settings?.receiptFooter?.trim() || 'Garansi servis berlaku 7 hari kerja dengan membawa nota ini.';

      const messageBody = whatsAppTemplateService.interpolate(template.templateBody, {
        storeName: settings?.storeName || wo.tenant?.name || 'Bengkel Kami',
        customerName: wo.customer?.name || 'Pelanggan',
        customerPhone: recipientPhone,
        workOrderNumber: wo.spkNumber,
        orderNumber: wo.spkNumber,
        vehiclePlate: wo.vehiclePlate || '-',
        vehicleModel: vehicleDesc,
        orderItems: itemLines.length > 0 ? itemLines.join('\n') : '• Servis / Pembelian Sparepart',
        totalAmount: this.formatRupiah(wo.totalAmount),
        paymentMethod: paymentMethod || 'Tunai',
        warrantyNote,
        invoiceUrl
      });

      const result = await whatsAppManager.sendMessage(tenantId, recipientPhone, messageBody, {
        triggerKey: 'SPK_PAID',
        recipientName: wo.customer?.name || undefined,
        referenceId: wo.spkNumber
      });

      return result.success;
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim SPK paid e-Receipt #${workOrderId}:`, err.message);
      return false;
    }
  }

  /**
   * 6. Trigger Pengingat Ganti Oli (Bengkel) — Memakai template OIL_REMINDER milik tenant + fallback wa.me
   */
  public async triggerOilReminder(payload: {
    tenantId: string;
    customerName: string;
    customerPhone: string;
    vehiclePlate: string;
    vehicleBrand?: string;
    vehicleModel?: string;
    lastServiceDate: string;
    intervalMonths?: number;
    customMessage?: string;
  }): Promise<{ sent: boolean; message: string }> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: payload.tenantId },
      select: { name: true }
    });
    const settings = await prisma.settings.findFirst({
      where: { tenantId: payload.tenantId },
      select: { storeName: true }
    });

    const bengkelName = settings?.storeName || tenant?.name || 'Bengkel Kami';
    const vehicleDesc = [payload.vehicleBrand, payload.vehicleModel].filter(Boolean).join(' ') || 'Kendaraan';
    const intervalMonths = payload.intervalMonths || 2;
    const formattedLastDate = new Date(payload.lastServiceDate).toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });

    let finalMessage = payload.customMessage ? String(payload.customMessage).trim().slice(0, 1500) : '';

    if (!finalMessage) {
      const template = await this.getOrSeedTemplate(payload.tenantId, 'OIL_REMINDER', 'BENGKEL');
      if (template) {
        finalMessage = whatsAppTemplateService.interpolate(template.templateBody, {
          storeName: bengkelName,
          customerName: payload.customerName,
          customerPhone: payload.customerPhone,
          vehiclePlate: payload.vehiclePlate,
          vehicleModel: vehicleDesc,
          lastServiceDate: formattedLastDate,
          intervalMonths
        });
      } else {
        finalMessage =
          `Halo Bpk/Ibu *${payload.customerName}*, salam dari *${bengkelName}*! 🛠️\n\n` +
          `Kendaraan Anda *${vehicleDesc}* (${payload.vehiclePlate}) sudah waktunya *Ganti Oli & Servis Berkala*.\n` +
          `• Servis Terakhir: *${formattedLastDate}*\n` +
          `• Rekomendasi Rutin: setiap *${intervalMonths} Bulan*\n\n` +
          `Yuk mampir ke *${bengkelName}* agar performa mesin tetap prima!`;
      }
    }

    try {
      const hasWaFeature = await featureService.isEnabled(payload.tenantId, 'crm.whatsapp');
      if (!hasWaFeature) {
        return { sent: false, message: finalMessage };
      }
      const waStatus = await whatsAppManager.getTenantStatus(payload.tenantId);
      if (waStatus.status !== 'CONNECTED') {
        return { sent: false, message: finalMessage };
      }

      const result = await whatsAppManager.sendMessage(payload.tenantId, payload.customerPhone, finalMessage, {
        triggerKey: 'OIL_REMINDER',
        recipientName: payload.customerName,
        referenceId: payload.vehiclePlate
      });
      return { sent: result.success, message: finalMessage };
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim OIL_REMINDER (${payload.vehiclePlate}):`, err.message);
      return { sent: false, message: finalMessage };
    }
  }

  /**
   * 7. Trigger Tagihan Invoice B2B / Fleet (Bengkel) — Memakai template B2B_INVOICE milik tenant + fallback wa.me
   */
  public async triggerB2BInvoice(
    invoiceId: string,
    tenantId: string,
    overridePhone?: string
  ): Promise<{
    sent: boolean;
    message: string;
    phone: string;
    cleanPhone: string;
    waLink: string;
    invoiceNumber: string;
  }> {
    const [invoice, settings, tenant] = await Promise.all([
      prisma.workOrderInvoice.findFirst({
        where: { id: invoiceId, tenantId },
        include: {
          customer: true,
          workOrders: {
            include: {
              workOrder: {
                select: { spkNumber: true, vehiclePlate: true, totalAmount: true }
              }
            }
          }
        }
      }),
      prisma.settings.findFirst({
        where: { tenantId },
        select: { storeName: true }
      }),
      prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true }
      })
    ]);

    if (!invoice) {
      throw Object.assign(new Error('Invoice B2B tidak ditemukan'), { statusCode: 404 });
    }
    if (invoice.status === 'VOID') {
      throw Object.assign(new Error('Invoice berstatus VOID tidak dapat dikirim via WhatsApp'), { statusCode: 400 });
    }

    let rawPhone = String(overridePhone || invoice.customer?.phone || '').trim();
    if (rawPhone.startsWith('WALKIN-')) rawPhone = '';
    const cleanPhone = whatsAppManager.normalizePhone(rawPhone);
    if (!cleanPhone || cleanPhone.length < 9 || cleanPhone.length > 15) {
      throw Object.assign(new Error('Nomor WhatsApp PIC / pelanggan belum diisi atau tidak valid'), { statusCode: 400 });
    }

    const storeName = settings?.storeName || tenant?.name || 'Bengkel Kami';
    const dueDateStr = invoice.dueDate
      ? new Date(invoice.dueDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })
      : 'Sesuai kesepakatan';

    const spkList = (invoice.workOrders || [])
      .map((it) => {
        const wo = it.workOrder;
        const plate = wo?.vehiclePlate ? ` (${wo.vehiclePlate})` : '';
        return `• ${wo?.spkNumber || 'SPK'}${plate} — ${this.formatRupiah(wo?.totalAmount || 0)}`;
      })
      .join('\n') || '• Sesuai rincian invoice terlampir';

    const template = await this.getOrSeedTemplate(tenantId, 'B2B_INVOICE', 'BENGKEL');
    const messageBody = template
      ? whatsAppTemplateService.interpolate(template.templateBody, {
          storeName,
          customerName: invoice.billingName || invoice.customer?.name || 'Pelanggan Korporat',
          customerPhone: rawPhone,
          invoiceNumber: invoice.invoiceNumber,
          orderNumber: invoice.invoiceNumber,
          totalAmount: this.formatRupiah(invoice.totalAmount),
          dueDate: dueDateStr,
          spkList
        })
      : `Yth. *${invoice.billingName}*,\nTagihan Invoice *#${invoice.invoiceNumber}* dari *${storeName}* sebesar *${this.formatRupiah(invoice.totalAmount)}* (Jatuh tempo: ${dueDateStr}).\n\nRincian SPK:\n${spkList}`;

    const waLink = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(messageBody)}`;

    let sent = false;
    try {
      const hasWaFeature = await featureService.isEnabled(tenantId, 'crm.whatsapp');
      if (hasWaFeature) {
        const waStatus = await whatsAppManager.getTenantStatus(tenantId);
        if (waStatus.status === 'CONNECTED') {
          const result = await whatsAppManager.sendMessage(tenantId, cleanPhone, messageBody, {
            triggerKey: 'B2B_INVOICE',
            recipientName: invoice.billingName,
            referenceId: invoice.invoiceNumber
          });
          sent = result.success;
        }
      }
    } catch (err: any) {
      console.warn(`[WhatsAppTrigger] Gagal kirim B2B_INVOICE (${invoice.invoiceNumber}):`, err.message);
    }

    return {
      sent,
      message: messageBody,
      phone: rawPhone,
      cleanPhone,
      waLink,
      invoiceNumber: invoice.invoiceNumber
    };
  }
}

export const whatsAppTriggerService = WhatsAppTriggerService.getInstance();
