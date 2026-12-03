import prisma from '../db';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { authenticateToken, AuthRequest, requireRole } from '../middlewares/authMiddleware';
import { AuditLogger } from '../services/AuditLogger';
import { invalidateTenantCache } from '../middlewares/tenantResolver';
import { setEphemeralJson, getEphemeralJson, deleteEphemeralKey, hasEphemeralKey } from '../lib/ephemeralStore';
import { getJwtSecret } from '../utils/jwtSecret';
import { QuotaService } from '../services/QuotaService';

const router = Router();

const RESTORE_ROW_LIMITS: Record<string, number> = {
  categories: 5000,
  suppliers: 5000,
  ingredients: 5000,
  products: 5000,
  recipeItems: 20000,
  tables: 1000,
  customers: 10000,
  reservations: 20000,
  orders: 50000,
  orderItems: 150000,
  cashFlows: 50000,
  shifts: 10000,
  attendances: 50000,
  debts: 20000,
  debtPayments: 50000,
  workOrders: 20000,
  deliveryOrders: 20000,
  laundryOrders: 20000
};

function computeSnapshotSignature(sourceTenantId: string, exportedAt: string, data: any): { dataHash: string; signature: string } {
  const dataHash = crypto.createHash('sha256').update(JSON.stringify(data || {})).digest('hex');
  const signature = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${sourceTenantId}:${exportedAt}:${dataHash}`)
    .digest('hex');
  return { dataHash, signature };
}

function verifySnapshotSignature(backupPayload: any): { valid: boolean; reason?: string } {
  const metadata = backupPayload?.metadata;
  const data = backupPayload?.data;
  if (!metadata || typeof metadata !== 'object' || !data || typeof data !== 'object') {
    return { valid: false, reason: 'Metadata atau struktur data backup tidak valid.' };
  }
  const sourceTenantId = metadata.sourceTenantId || (metadata.scope?.startsWith('TENANT_') ? metadata.scope.replace('TENANT_', '') : null);
  const exportedAt = metadata.exportedAt;
  const providedSig = String(metadata.signature || '').trim();
  if (!sourceTenantId || !exportedAt || !providedSig) {
    return { valid: false, reason: 'Tanda tangan digital (signature), sourceTenantId, atau exportedAt wajib ada pada berkas backup.' };
  }
  const { dataHash, signature: expectedSig } = computeSnapshotSignature(String(sourceTenantId), String(exportedAt), data);
  if (metadata.dataHash && String(metadata.dataHash) !== dataHash) {
    return { valid: false, reason: 'Checksum dataHash tidak cocok — isi berkas backup telah dimodifikasi.' };
  }
  if (!/^[0-9a-f]{64}$/i.test(providedSig)) {
    return { valid: false, reason: 'Format tanda tangan HMAC-SHA256 tidak valid.' };
  }
  const providedBuf = Buffer.from(providedSig, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: 'Tanda tangan digital HMAC-SHA256 berkas backup tidak valid atau isi berkas telah dimanipulasi.' };
  }
  return { valid: true };
}

function validateRestoreRowLimits(data: any): string | null {
  for (const [key, maxRows] of Object.entries(RESTORE_ROW_LIMITS)) {
    if (Array.isArray(data?.[key]) && data[key].length > maxRows) {
      return `Jumlah baris "${key}" (${data[key].length}) melebihi batas maksimal pemulihan (${maxRows}).`;
    }
  }
  return null;
}

export interface StarterTemplate {
  id: string;
  name: string;
  badge: string;
  description: string;
  icon: string;
  businessType?: 'CAFE' | 'BENGKEL' | 'RETAIL' | 'LAUNDRY' | string;
  categories: {
    name: string;
    printerTarget: string;
    subCategories?: string[];
  }[];
  ingredients: {
    name: string;
    category: 'FOOD' | 'DRINK' | 'PACKAGING' | 'OTHER' | string;
    unit: string;
    stock: number;
    minStock: number;
    buyPrice: number;
  }[];
  products: {
    name: string;
    categoryName: string;
    sellPrice: number;
    buyPrice: number;
    stock: number;
    recipes?: {
      ingredientName: string;
      qtyPerServing: number;
    }[];
  }[];
  serviceTypes?: {
    name: string;
    priceRetail: number;
    priceMitra: number;
    priceGrosir: number;
    vehicleType: string;
  }[];
  tables?: {
    tableNo: string;
    name: string;
    capacity: number;
  }[];
}

export const STARTER_TEMPLATES: Record<string, StarterTemplate> = {
  COFFEE_SHOP: {
    id: 'COFFEE_SHOP',
    name: 'Coffee Shop & Cafe',
    badge: 'Populer',
    description: 'Template lengkap untuk kedai kopi & kafe modern, dilengkapi komposisi resep espresso, susu, sirup, dan aneka pastry.',
    icon: 'Coffee',
    categories: [
      { name: 'Coffee (Hot/Iced)', printerTarget: 'BAR', subCategories: ['Espresso Based', 'Manual Brew', 'Signature Cold'] },
      { name: 'Non-Coffee', printerTarget: 'BAR', subCategories: ['Matcha Series', 'Chocolate', 'Artisan Tea'] },
      { name: 'Pastry & Bakery', printerTarget: 'KITCHEN', subCategories: ['Croissant', 'Cake Slice', 'Toast'] },
      { name: 'Light Meals', printerTarget: 'KITCHEN', subCategories: ['Finger Food', 'Sandwich'] }
    ],
    ingredients: [
      { name: 'Biji Kopi House Blend (Arabica-Robusta)', category: 'DRINK', unit: 'gram', stock: 5000, minStock: 1000, buyPrice: 180 },
      { name: 'Susu Fresh Milk UHT 1L', category: 'DRINK', unit: 'ml', stock: 20000, minStock: 4000, buyPrice: 19 },
      { name: 'Sirup Vanilla Monin', category: 'DRINK', unit: 'ml', stock: 1500, minStock: 250, buyPrice: 150 },
      { name: 'Sirup Salted Caramel Monin', category: 'DRINK', unit: 'ml', stock: 1500, minStock: 250, buyPrice: 150 },
      { name: 'Bubuk Matcha Premium Uji', category: 'DRINK', unit: 'gram', stock: 1000, minStock: 200, buyPrice: 350 },
      { name: 'Bubuk Dark Chocolate Belgia', category: 'DRINK', unit: 'gram', stock: 1000, minStock: 200, buyPrice: 200 },
      { name: 'Cup Dingin 16oz + Lid Dome', category: 'PACKAGING', unit: 'buah', stock: 300, minStock: 50, buyPrice: 750 },
      { name: 'Cup Panas 8oz + Lid Flat', category: 'PACKAGING', unit: 'buah', stock: 200, minStock: 50, buyPrice: 650 },
      { name: 'Croissant Butter Mentah (Dough)', category: 'FOOD', unit: 'buah', stock: 40, minStock: 10, buyPrice: 8500 }
    ],
    products: [
      {
        name: 'Espresso Single Shot',
        categoryName: 'Coffee (Hot/Iced)',
        sellPrice: 18000,
        buyPrice: 3600,
        stock: 50,
        recipes: [
          { ingredientName: 'Biji Kopi House Blend (Arabica-Robusta)', qtyPerServing: 18 }
        ]
      },
      {
        name: 'Americano / Long Black (Iced)',
        categoryName: 'Coffee (Hot/Iced)',
        sellPrice: 24000,
        buyPrice: 4350,
        stock: 50,
        recipes: [
          { ingredientName: 'Biji Kopi House Blend (Arabica-Robusta)', qtyPerServing: 18 },
          { ingredientName: 'Cup Dingin 16oz + Lid Dome', qtyPerServing: 1 }
        ]
      },
      {
        name: 'Caffe Latte (Iced)',
        categoryName: 'Coffee (Hot/Iced)',
        sellPrice: 30000,
        buyPrice: 7200,
        stock: 50,
        recipes: [
          { ingredientName: 'Biji Kopi House Blend (Arabica-Robusta)', qtyPerServing: 18 },
          { ingredientName: 'Susu Fresh Milk UHT 1L', qtyPerServing: 150 },
          { ingredientName: 'Cup Dingin 16oz + Lid Dome', qtyPerServing: 1 }
        ]
      },
      {
        name: 'Salted Caramel Macchiato',
        categoryName: 'Coffee (Hot/Iced)',
        sellPrice: 35000,
        buyPrice: 9450,
        stock: 40,
        recipes: [
          { ingredientName: 'Biji Kopi House Blend (Arabica-Robusta)', qtyPerServing: 18 },
          { ingredientName: 'Susu Fresh Milk UHT 1L', qtyPerServing: 150 },
          { ingredientName: 'Sirup Salted Caramel Monin', qtyPerServing: 15 },
          { ingredientName: 'Cup Dingin 16oz + Lid Dome', qtyPerServing: 1 }
        ]
      },
      {
        name: 'Kyoto Matcha Latte (Iced)',
        categoryName: 'Non-Coffee',
        sellPrice: 32000,
        buyPrice: 10600,
        stock: 35,
        recipes: [
          { ingredientName: 'Bubuk Matcha Premium Uji', qtyPerServing: 20 },
          { ingredientName: 'Susu Fresh Milk UHT 1L', qtyPerServing: 150 },
          { ingredientName: 'Cup Dingin 16oz + Lid Dome', qtyPerServing: 1 }
        ]
      },
      {
        name: 'Signature Belgian Chocolate (Iced)',
        categoryName: 'Non-Coffee',
        sellPrice: 32000,
        buyPrice: 8600,
        stock: 35,
        recipes: [
          { ingredientName: 'Bubuk Dark Chocolate Belgia', qtyPerServing: 25 },
          { ingredientName: 'Susu Fresh Milk UHT 1L', qtyPerServing: 150 },
          { ingredientName: 'Cup Dingin 16oz + Lid Dome', qtyPerServing: 1 }
        ]
      },
      {
        name: 'Butter Croissant Fresh Baked',
        categoryName: 'Pastry & Bakery',
        sellPrice: 28000,
        buyPrice: 8500,
        stock: 25,
        recipes: [
          { ingredientName: 'Croissant Butter Mentah (Dough)', qtyPerServing: 1 }
        ]
      }
    ],
    tables: [
      { tableNo: 'T01', name: 'Area Indoor 1', capacity: 2 },
      { tableNo: 'T02', name: 'Area Indoor 2', capacity: 2 },
      { tableNo: 'T03', name: 'Area Sofa Indoor', capacity: 4 },
      { tableNo: 'T04', name: 'Bar Counter Seat', capacity: 1 },
      { tableNo: 'O01', name: 'Outdoor Smoking 1', capacity: 4 },
      { tableNo: 'O02', name: 'Outdoor Smoking 2', capacity: 4 }
    ]
  },

  RESTAURANT_FNB: {
    id: 'RESTAURANT_FNB',
    name: 'Restoran & Kuliner F&B',
    badge: 'Lengkap',
    description: 'Template ideal untuk restoran makanan, bistro, warung makan, dan rumah makan dengan menu makanan utama, minuman, dan bahan baku dapur.',
    icon: 'UtensilsCrossed',
    categories: [
      { name: 'Makanan Utama', printerTarget: 'KITCHEN', subCategories: ['Nasi & Ayam', 'Mie & Pasta', 'Steak & Grill'] },
      { name: 'Cemilan & Appetizer', printerTarget: 'KITCHEN', subCategories: ['Gorengan', 'Soup & Salad'] },
      { name: 'Minuman Dingin & Hangat', printerTarget: 'BAR', subCategories: ['Aneka Teh', 'Jus Buah Segar', 'Kopi'] },
      { name: 'Menu Tambahan / Extra', printerTarget: 'KITCHEN', subCategories: ['Nasi Putih', 'Sambal', 'Telur'] }
    ],
    ingredients: [
      { name: 'Beras Pandan Wangi Super', category: 'FOOD', unit: 'gram', stock: 25000, minStock: 5000, buyPrice: 16 },
      { name: 'Daging Ayam Fillet Segar', category: 'FOOD', unit: 'gram', stock: 10000, minStock: 2000, buyPrice: 48 },
      { name: 'Telur Ayam Negeri', category: 'FOOD', unit: 'buah', stock: 120, minStock: 30, buyPrice: 2000 },
      { name: 'Minyak Goreng Sawit 2L', category: 'FOOD', unit: 'ml', stock: 10000, minStock: 2000, buyPrice: 18 },
      { name: 'Bumbu Racik Nasi Goreng Spesial', category: 'FOOD', unit: 'gram', stock: 2000, minStock: 300, buyPrice: 40 },
      { name: 'Kentang Beku French Fries 2kg', category: 'FOOD', unit: 'gram', stock: 6000, minStock: 1000, buyPrice: 35 },
      { name: 'Teh Celup Melati Jumbo', category: 'DRINK', unit: 'buah', stock: 100, minStock: 20, buyPrice: 1500 },
      { name: 'Gula Pasir Kristal Putih', category: 'DRINK', unit: 'gram', stock: 5000, minStock: 1000, buyPrice: 17 }
    ],
    products: [
      {
        name: 'Nasi Goreng Spesial + Telur Ceplok',
        categoryName: 'Makanan Utama',
        sellPrice: 32000,
        buyPrice: 9800,
        stock: 50,
        recipes: [
          { ingredientName: 'Beras Pandan Wangi Super', qtyPerServing: 150 },
          { ingredientName: 'Daging Ayam Fillet Segar', qtyPerServing: 50 },
          { ingredientName: 'Telur Ayam Negeri', qtyPerServing: 1 },
          { ingredientName: 'Minyak Goreng Sawit 2L', qtyPerServing: 30 },
          { ingredientName: 'Bumbu Racik Nasi Goreng Spesial', qtyPerServing: 25 }
        ]
      },
      {
        name: 'Ayam Bakar Madu Gurih + Nasi',
        categoryName: 'Makanan Utama',
        sellPrice: 38000,
        buyPrice: 13500,
        stock: 40,
        recipes: [
          { ingredientName: 'Beras Pandan Wangi Super', qtyPerServing: 150 },
          { ingredientName: 'Daging Ayam Fillet Segar', qtyPerServing: 180 }
        ]
      },
      {
        name: 'Crispy French Fries Mayo',
        categoryName: 'Cemilan & Appetizer',
        sellPrice: 22000,
        buyPrice: 6200,
        stock: 45,
        recipes: [
          { ingredientName: 'Kentang Beku French Fries 2kg', qtyPerServing: 150 },
          { ingredientName: 'Minyak Goreng Sawit 2L', qtyPerServing: 50 }
        ]
      },
      {
        name: 'Es Teh Manis Segar',
        categoryName: 'Minuman Dingin & Hangat',
        sellPrice: 8000,
        buyPrice: 1200,
        stock: 100,
        recipes: [
          { ingredientName: 'Teh Celup Melati Jumbo', qtyPerServing: 1 },
          { ingredientName: 'Gula Pasir Kristal Putih', qtyPerServing: 25 }
        ]
      }
    ],
    tables: [
      { tableNo: 'M01', name: 'Meja 1 (Keluarga)', capacity: 4 },
      { tableNo: 'M02', name: 'Meja 2 (Keluarga)', capacity: 4 },
      { tableNo: 'M03', name: 'Meja 3 (Pasangan)', capacity: 2 },
      { tableNo: 'M04', name: 'Meja 4 (Pasangan)', capacity: 2 },
      { tableNo: 'VIP1', name: 'Ruang VIP Acara', capacity: 10 }
    ]
  },

  BAKERY_PASTRY: {
    id: 'BAKERY_PASTRY',
    name: 'Bakery & Cake House',
    badge: 'Manis & Roti',
    description: 'Template dirancang khusus toko roti, kue basah, pastry & tart dengan kategori kemasan dan stok bahan mentah.',
    icon: 'Cake',
    categories: [
      { name: 'Fresh Bread & Roti Manis', printerTarget: 'KITCHEN', subCategories: ['Roti Tawar', 'Roti Isi'] },
      { name: 'Artisan Pastry & Danishes', printerTarget: 'KITCHEN', subCategories: ['Croissant', 'Danish'] },
      { name: 'Slice Cake & Tart', printerTarget: 'KITCHEN', subCategories: ['Cheesecake', 'Chocolate Cake'] },
      { name: 'Beverages to Go', printerTarget: 'BAR', subCategories: ['Coffee', 'Milk Tea'] }
    ],
    ingredients: [
      { name: 'Tepung Terigu Protein Tinggi Cakra', category: 'FOOD', unit: 'gram', stock: 25000, minStock: 5000, buyPrice: 14 },
      { name: 'Butter Anchor Salted', category: 'FOOD', unit: 'gram', stock: 5000, minStock: 1000, buyPrice: 120 },
      { name: 'Ragi Instan Saf-Instant', category: 'FOOD', unit: 'gram', stock: 1000, minStock: 200, buyPrice: 90 },
      { name: 'Dark Compound Chocolate Melt', category: 'FOOD', unit: 'gram', stock: 5000, minStock: 1000, buyPrice: 65 },
      { name: 'Cream Cheese Anchor', category: 'FOOD', unit: 'gram', stock: 3000, minStock: 500, buyPrice: 140 },
      { name: 'Box Cake Kraft Premium', category: 'PACKAGING', unit: 'buah', stock: 150, minStock: 30, buyPrice: 2500 }
    ],
    products: [
      {
        name: 'Classic Roti Tawar Gandum',
        categoryName: 'Fresh Bread & Roti Manis',
        sellPrice: 24000,
        buyPrice: 8500,
        stock: 30,
        recipes: [
          { ingredientName: 'Tepung Terigu Protein Tinggi Cakra', qtyPerServing: 350 },
          { ingredientName: 'Butter Anchor Salted', qtyPerServing: 30 },
          { ingredientName: 'Ragi Instan Saf-Instant', qtyPerServing: 5 }
        ]
      },
      {
        name: 'Choco Lava Soft Bread',
        categoryName: 'Fresh Bread & Roti Manis',
        sellPrice: 14000,
        buyPrice: 4800,
        stock: 40,
        recipes: [
          { ingredientName: 'Tepung Terigu Protein Tinggi Cakra', qtyPerServing: 100 },
          { ingredientName: 'Dark Compound Chocolate Melt', qtyPerServing: 40 },
          { ingredientName: 'Butter Anchor Salted', qtyPerServing: 15 }
        ]
      },
      {
        name: 'New York Cheesecake Slice',
        categoryName: 'Slice Cake & Tart',
        sellPrice: 38000,
        buyPrice: 14200,
        stock: 20,
        recipes: [
          { ingredientName: 'Cream Cheese Anchor', qtyPerServing: 90 },
          { ingredientName: 'Butter Anchor Salted', qtyPerServing: 20 }
        ]
      }
    ]
  },
  BENGKEL_MOTOR_UMUM: {
    id: 'BENGKEL_MOTOR_UMUM',
    name: 'Bengkel Motor Umum & Servis',
    badge: 'Rekomendasi Otomotif',
    description: 'Template lengkap untuk bengkel motor harian: kategori oli mesin, ban, aki, kampas rem, serta tarif standar servis injeksi & karbu.',
    icon: 'Wrench',
    businessType: 'BENGKEL',
    categories: [
      { name: 'Oli & Pelumas Mesin', printerTarget: 'NONE', subCategories: ['Oli Matic', 'Oli Manual / Bebek', 'Oli Gardan & Minyak Rem'] },
      { name: 'Suku Cadang Fast-Moving', printerTarget: 'NONE', subCategories: ['Kampas Rem', 'Busi & Pengapian', 'Filter Udara & CVT', 'Rantai & Gir'] },
      { name: 'Ban & Kaki-Kaki', printerTarget: 'NONE', subCategories: ['Ban Luar Tubeless', 'Ban Dalam', 'Bearing Roda & Shockbreaker'] },
      { name: 'Aki & Kelistrikan', printerTarget: 'NONE', subCategories: ['Aki Kering (Maintenance Free)', 'Bohlam & Sekring'] }
    ],
    ingredients: [],
    products: [
      { name: 'Oli Mesin Matic 10W-30 0.8L', categoryName: 'Oli & Pelumas Mesin', sellPrice: 55000, buyPrice: 42000, stock: 24 },
      { name: 'Oli Mesin Bebek / Sport 10W-40 1L', categoryName: 'Oli & Pelumas Mesin', sellPrice: 65000, buyPrice: 49000, stock: 18 },
      { name: 'Oli Gardan Matic 120ml', categoryName: 'Oli & Pelumas Mesin', sellPrice: 18000, buyPrice: 12000, stock: 30 },
      { name: 'Kampas Rem Depan Cakram Honda/Yamaha', categoryName: 'Suku Cadang Fast-Moving', sellPrice: 45000, buyPrice: 30000, stock: 15 },
      { name: 'Kampas Rem Belakang Tromol Matic', categoryName: 'Suku Cadang Fast-Moving', sellPrice: 40000, buyPrice: 26000, stock: 15 },
      { name: 'Busi Standar U24EPR9 / CPR9EA', categoryName: 'Suku Cadang Fast-Moving', sellPrice: 25000, buyPrice: 16000, stock: 20 },
      { name: 'Ban Luar Tubeless 90/90-14 Matic', categoryName: 'Ban & Kaki-Kaki', sellPrice: 215000, buyPrice: 168000, stock: 6 },
      { name: 'Ban Luar Tubeless 80/90-14 Depan', categoryName: 'Ban & Kaki-Kaki', sellPrice: 185000, buyPrice: 142000, stock: 6 },
      { name: 'Aki Kering GTZ5S 12V 3.5Ah', categoryName: 'Aki & Kelistrikan', sellPrice: 220000, buyPrice: 175000, stock: 4 }
    ],
    serviceTypes: [
      { name: 'Ganti Oli Mesin & Cek Tekanan Angin', priceRetail: 15000, priceMitra: 10000, priceGrosir: 10000, vehicleType: 'MOTOR' },
      { name: 'Servis Ringan + Pengecekan 12 Titik', priceRetail: 50000, priceMitra: 40000, priceGrosir: 35000, vehicleType: 'MOTOR' },
      { name: 'Servis CVT Lengkap & Pembersihan Roller', priceRetail: 65000, priceMitra: 50000, priceGrosir: 45000, vehicleType: 'MOTOR' },
      { name: 'Tune Up Injeksi / Throttle Body Clean', priceRetail: 65000, priceMitra: 50000, priceGrosir: 50000, vehicleType: 'MOTOR' },
      { name: 'Ganti Kampas Rem Depan / Belakang', priceRetail: 25000, priceMitra: 20000, priceGrosir: 20000, vehicleType: 'MOTOR' }
    ]
  },
  BENGKEL_MOBIL_DAN_AC: {
    id: 'BENGKEL_MOBIL_DAN_AC',
    name: 'Bengkel Mobil & Servis AC',
    badge: 'Spesialis Roda 4',
    description: 'Template untuk bengkel mobil: oli mesin, filter oli, freon AC, flushing rem, tune-up mesin injeksi dan balancing roda.',
    icon: 'Car',
    businessType: 'BENGKEL',
    categories: [
      { name: 'Oli Mesin & Transmisi Mobil', printerTarget: 'NONE', subCategories: ['Oli Bensin 5W-30 / 10W-40', 'Oli Diesel / Commonrail', 'Oli ATF Matic / Manual'] },
      { name: 'Filter & Suku Cadang Mesin', printerTarget: 'NONE', subCategories: ['Filter Oli', 'Filter Udara Mesin', 'Busi Iridium'] },
      { name: 'Komponen AC & Freon', printerTarget: 'NONE', subCategories: ['Freon R134a', 'Filter Kabin / AC', 'Ekstra Fan & Relay'] },
      { name: 'Sistem Pengereman & Cairan', printerTarget: 'NONE', subCategories: ['Minyak Rem DOT4', 'Brake Cleaner Spray', 'Kampas Rem Mobil'] }
    ],
    ingredients: [],
    products: [
      { name: 'Oli Mesin Bensin Full Synthetic 5W-30 4L', categoryName: 'Oli Mesin & Transmisi Mobil', sellPrice: 420000, buyPrice: 320000, stock: 8 },
      { name: 'Filter Oli Mesin Avanza/Xenia/Rush', categoryName: 'Filter & Suku Cadang Mesin', sellPrice: 45000, buyPrice: 28000, stock: 12 },
      { name: 'Filter Kabin AC Karbon', categoryName: 'Komponen AC & Freon', sellPrice: 85000, buyPrice: 55000, stock: 10 },
      { name: 'Brake Cleaner Aerosol 500ml', categoryName: 'Sistem Pengereman & Cairan', sellPrice: 50000, buyPrice: 32000, stock: 15 },
      { name: 'Minyak Rem DOT-4 Prestone 300ml', categoryName: 'Sistem Pengereman & Cairan', sellPrice: 40000, buyPrice: 26000, stock: 10 }
    ],
    serviceTypes: [
      { name: 'Jasa Ganti Oli Mesin + Cek 20 Titik', priceRetail: 50000, priceMitra: 40000, priceGrosir: 35000, vehicleType: 'MOBIL' },
      { name: 'Tune Up Mesin 4 Silinder + Carbon Clean', priceRetail: 350000, priceMitra: 280000, priceGrosir: 250000, vehicleType: 'MOBIL' },
      { name: 'Servis Ringan AC & Fogging Anti-Bakteri', priceRetail: 200000, priceMitra: 160000, priceGrosir: 150000, vehicleType: 'MOBIL' },
      { name: 'Kuras & Bleeding Minyak Rem 4 Roda', priceRetail: 120000, priceMitra: 95000, priceGrosir: 90000, vehicleType: 'MOBIL' }
    ]
  },
  LAUNDRY_KILOAN_SATUAN: {
    id: 'LAUNDRY_KILOAN_SATUAN',
    name: 'Laundry Kiloan & Satuan Komplit',
    badge: 'Populer',
    description: 'Template siap pakai untuk usaha laundry kiloan, satuan, bedcover, dan sepatu dengan bahan baku deterjen, softener, dan varian parfum.',
    icon: 'Shirt',
    businessType: 'LAUNDRY',
    categories: [
      { name: 'Cuci Kiloan Reguler', printerTarget: 'NONE', subCategories: ['Cuci Kering Setrika', 'Cuci Lipat Kering', 'Setrika Saja'] },
      { name: 'Cuci Kilat & Express', printerTarget: 'NONE', subCategories: ['Kilat 24 Jam', 'Super Express 6 Jam'] },
      { name: 'Cuci Satuan & Bedcover', printerTarget: 'NONE', subCategories: ['Bedcover & Selimut', 'Jas & Gaun', 'Gorden & Karpet'] },
      { name: 'Perawatan Khusus & Sepatu', printerTarget: 'NONE', subCategories: ['Sepatu Sneakers', 'Tas Kulit / Ransel', 'Boneka'] }
    ],
    ingredients: [
      { name: 'Deterjen Cair Konsentrat Super', category: 'OTHER', unit: 'liter', stock: 50, minStock: 10, buyPrice: 12000 },
      { name: 'Pewangi Parfum Sakura', category: 'OTHER', unit: 'liter', stock: 20, minStock: 5, buyPrice: 28000 },
      { name: 'Pewangi Parfum Akasia', category: 'OTHER', unit: 'liter', stock: 20, minStock: 5, buyPrice: 28000 },
      { name: 'Softener / Pelembut Blue Fresh', category: 'OTHER', unit: 'liter', stock: 30, minStock: 5, buyPrice: 15000 },
      { name: 'Plastik Jinjing HD Size L', category: 'PACKAGING', unit: 'pack', stock: 50, minStock: 10, buyPrice: 18000 },
      { name: 'Hanger Plastik Hitam', category: 'PACKAGING', unit: 'buah', stock: 200, minStock: 30, buyPrice: 1200 }
    ],
    products: [
      { name: 'Cuci Kering Setrika (Reguler)', categoryName: 'Cuci Kiloan Reguler', sellPrice: 7000, buyPrice: 2000, stock: 999 },
      { name: 'Cuci Lipat Kering (Non Setrika)', categoryName: 'Cuci Kiloan Reguler', sellPrice: 5000, buyPrice: 1500, stock: 999 },
      { name: 'Setrika Rapi Saja', categoryName: 'Cuci Kiloan Reguler', sellPrice: 4500, buyPrice: 1200, stock: 999 },
      { name: 'Cuci Kering Setrika (Kilat 24 Jam)', categoryName: 'Cuci Kilat & Express', sellPrice: 10000, buyPrice: 2500, stock: 999 },
      { name: 'Cuci Express 6 Jam', categoryName: 'Cuci Kilat & Express', sellPrice: 15000, buyPrice: 3500, stock: 999 },
      { name: 'Bedcover King Size', categoryName: 'Cuci Satuan & Bedcover', sellPrice: 25000, buyPrice: 6000, stock: 999 },
      { name: 'Bedcover Single Size', categoryName: 'Cuci Satuan & Bedcover', sellPrice: 20000, buyPrice: 5000, stock: 999 },
      { name: 'Jas Pria / Blazer', categoryName: 'Cuci Satuan & Bedcover', sellPrice: 30000, buyPrice: 7000, stock: 999 },
      { name: 'Cuci Bersih Sepatu Sneakers', categoryName: 'Perawatan Khusus & Sepatu', sellPrice: 35000, buyPrice: 8000, stock: 999 }
    ],
    tables: [
      { tableNo: 'RAK-A1', name: 'Rak A1 (Cucian Siap Ambil)', capacity: 1 },
      { tableNo: 'RAK-A2', name: 'Rak A2 (Cucian Siap Ambil)', capacity: 1 },
      { tableNo: 'RAK-B1', name: 'Rak B1 (Cucian Siap Ambil)', capacity: 1 },
      { tableNo: 'RAK-B2', name: 'Rak B2 (Cucian Siap Ambil)', capacity: 1 },
      { tableNo: 'HANGER-01', name: 'Gantungan Jas & Bedcover', capacity: 1 }
    ]
  }
};

/**
 * GET /api/tenant-reset/templates
 * Mengambil daftar seluruh starter templates industri yang tersedia
 */
router.get('/templates', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    let businessType = 'CAFE';
    if (tenantId) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { businessType: true }
      });
      if (tenant?.businessType) businessType = tenant.businessType;
    }

    // Filter template agar fokus pada profil bisnis tenant (Muki Ramen / Cafe hanya melihat template F&B)
    const list = Object.values(STARTER_TEMPLATES)
      .filter(t => (t.businessType || 'CAFE') === businessType)
      .map(t => ({
        id: t.id,
        name: t.name,
        badge: t.badge,
        description: t.description,
        icon: t.icon,
        businessType: t.businessType || 'CAFE',
        categoriesCount: t.categories.length,
        ingredientsCount: t.ingredients.length,
        productsCount: t.products.length,
        servicesCount: t.serviceTypes ? t.serviceTypes.length : 0,
        tablesCount: t.tables ? t.tables.length : 0
      }));
    res.json(list);
  } catch (error: any) {
    res.status(500).json({ error: 'Gagal memuat template usaha' });
  }
});

// Helper: Multi-Layer Security Verification (Wajib Kata Sandi Akun via bcrypt, TANPA PIN-only bypass!)
async function verifyUserSecurityCredentials(userId: number, password: string): Promise<boolean> {
  if (!password || typeof password !== 'string') return false;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.passwordHash) return false;
  return await bcrypt.compare(password, user.passwordHash);
}

/**
 * POST /api/tenant-reset/transactions
 * Reset Riwayat Transaksi Saja (Simulasi Uji Coba Pre-Launch Kasir)
 * Menghapus: Orders, OrderItems, KitchenChecklist, CashFlows, Shifts, Attendances, Debts, DebtPayments
 * Mempertahankan: Kategori, Produk, Resep, Bahan Baku, Meja, Supplier
 */
router.post('/transactions', authenticateToken, requireRole('SUPERADMIN', 'OWNER', 'ADMIN', 'Admin'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.id;
    const { confirmation, password } = req.body;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.' });
    }

    // Layer 1: Role check (Only OWNER, ADMIN or Platform Admin)
    const userRole = (req.user?.role || '').toUpperCase();
    if (!['ADMIN', 'OWNER'].includes(userRole) && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Owner / Admin Toko yang berhak mereset data transaksi.' });
    }

    // Layer 2: Exact Confirmation Text Challenge
    if (confirmation !== 'RESET-TRANSAKSI') {
      return res.status(400).json({ 
        error: 'Teks konfirmasi salah. Harap ketik "RESET-TRANSAKSI" dengan huruf kapital untuk menyetujui.' 
      });
    }

    // Layer 3: Strict Password Challenge (tanpa PIN-only)
    if (!password) {
      return res.status(400).json({ error: 'Kata sandi akun otorisasi wajib diisi demi keamanan data.' });
    }
    const isAuthValid = await verifyUserSecurityCredentials(userId, password);
    if (!isAuthValid) {
      return res.status(401).json({ error: 'Kata sandi otorisasi salah. Tindakan reset dibatalkan demi keamanan.' });
    }

    const tenantCondition = { tenantId };

    // Execute atomic deletion of transaction-related entities
    const stats = await prisma.$transaction(async (tx) => {
      // 1. Get all order IDs belonging to this tenant
      const orders = await tx.order.findMany({
        where: tenantCondition,
        select: { id: true }
      });
      const orderIds = orders.map(o => o.id);

      // Delete Order Items & Payments
      let deletedOrderItems = 0;
      if (orderIds.length > 0) {
        const itemRes = await tx.orderItem.deleteMany({
          where: { orderId: { in: orderIds } }
        });
        deletedOrderItems = itemRes.count;

        await tx.paymentTransaction.deleteMany({
          where: { orderId: { in: orderIds } }
        });
      }

      // Delete Orders
      const deletedOrders = await tx.order.deleteMany({ where: tenantCondition });

      // Delete Cashflow, Shifts, Attendance
      const deletedCashFlows = await tx.cashFlow.deleteMany({ where: tenantCondition });
      const deletedShifts = await tx.shift.deleteMany({ where: tenantCondition });
      const deletedAttendances = await tx.attendance.deleteMany({ where: tenantCondition });
      const deletedReservations = await tx.reservation.deleteMany({ where: tenantCondition });

      // Delete Debts & Payments
      await tx.debtPayment.deleteMany({ where: tenantCondition });
      await tx.debt.deleteMany({ where: tenantCondition });

      // Delete Kitchen Checklists & Handovers
      await tx.kitchenChecklist.deleteMany({ where: tenantCondition });
      await tx.shiftHandover.deleteMany({ where: tenantCondition });

      // Reset ingredient stock logs that are from production / sales
      await tx.ingredientLog.deleteMany({
        where: {
          tenantId,
          type: { in: ['Produksi', 'Penjualan', 'Loss', 'Rusak'] }
        }
      });

      // Bengkel vertical transactions deletion
      await tx.commissionPayout.deleteMany({ where: tenantCondition });
      await tx.workOrderInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.workOrderInvoice.deleteMany({ where: tenantCondition });
      await tx.workOrderReturnItem.deleteMany({ where: { return: { tenantId } } });
      await tx.workOrderReturn.deleteMany({ where: tenantCondition });
      await tx.workOrderPart.deleteMany({ where: tenantCondition });
      await tx.workOrderService.deleteMany({ where: tenantCondition });
      const deletedWorkOrders = await tx.workOrder.deleteMany({ where: tenantCondition });
      await tx.partRequest.deleteMany({ where: tenantCondition });
      await tx.supplierInvoicePayment.deleteMany({ where: tenantCondition });
      await tx.supplierInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.supplierInvoice.deleteMany({ where: tenantCondition });

      // Retail vertical transactions deletion
      await tx.deliveryOrderItem.deleteMany({ where: { deliveryOrder: { tenantId } } });
      const deletedDeliveryOrders = await tx.deliveryOrder.deleteMany({ where: tenantCondition });

      // Laundry vertical transactions deletion
      await tx.laundryOrderItem.deleteMany({ where: { order: { tenantId } } });
      const deletedLaundryOrders = await tx.laundryOrder.deleteMany({ where: tenantCondition });

      // Reset akumulasi komisi (pending & paid) pada profil mekanik secara simetris
      await tx.mechanicProfile.updateMany({
        where: tenantCondition,
        data: { pendingCommission: 0, paidCommission: 0 }
      });

      return {
        ordersCount: deletedOrders.count,
        orderItemsCount: deletedOrderItems,
        cashFlowsCount: deletedCashFlows.count,
        shiftsCount: deletedShifts.count,
        attendancesCount: deletedAttendances.count,
        reservationsCount: deletedReservations.count,
        workOrdersCount: deletedWorkOrders.count,
        deliveryOrdersCount: deletedDeliveryOrders.count,
        laundryOrdersCount: deletedLaundryOrders.count
      };
    });

    await AuditLogger.log({
      tenantId,
      action: 'TRANSACTION_RESET',
      resource: 'SETTINGS',
      description: `Reset transaksi simulasi berhasil: ${stats.ordersCount} pesanan, ${stats.workOrdersCount || 0} SPK, ${stats.cashFlowsCount} catatan kas, ${stats.shiftsCount} shift dibersihkan.`,
      severity: 'CRITICAL'
    }, req);

    res.json({
      success: true,
      message: 'Riwayat transaksi simulasi berhasil dibersihkan. Master data produk & layanan tetap aman.',
      stats
    });
  } catch (error: any) {
    console.error('[Tenant Reset Transactions Error]', error);
    res.status(500).json({ error: error?.message || 'Gagal mereset transaksi tenant' });
  }
});

/**
 * POST /api/tenant-reset/full
 * Factory Reset Total (Clean Slate / Blank Canvas)
 * Menghapus: Seluruh Produk, Resep, Bahan Baku, Kategori, Meja, Supplier, dan Transaksi khusus tenant aktif.
 */
router.post('/full', authenticateToken, requireRole('SUPERADMIN', 'OWNER'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.id;
    const { confirmation, password } = req.body;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.' });
    }

    // Layer 1: Strict Role check (Only OWNER or Platform Admin)
    const userRole = (req.user?.role || '').toUpperCase();
    if (userRole !== 'OWNER' && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Akun Owner yang berhak melakukan Factory Reset total.' });
    }

    // Layer 2: Exact Confirmation Text Challenge
    if (confirmation !== 'RESET-TOTAL') {
      return res.status(400).json({ 
        error: 'Teks konfirmasi salah. Harap ketik "RESET-TOTAL" dengan huruf kapital untuk menyetujui.' 
      });
    }

    // Layer 3: Password Challenge (Strict Password Required)
    if (!password) {
      return res.status(400).json({ error: 'Kata sandi akun Owner wajib diisi untuk konfirmasi Factory Reset.' });
    }
    const isAuthValid = await verifyUserSecurityCredentials(userId, password);
    if (!isAuthValid) {
      return res.status(401).json({ error: 'Kata sandi akun Owner tidak cocok. Tindakan Factory Reset dibatalkan demi keamanan data.' });
    }

    const tenantCondition = { tenantId };

    // Execute atomic factory reset for tenant
    const stats = await prisma.$transaction(async (tx) => {
      // 1. Transaction records (Kafe + Bengkel)
      const orders = await tx.order.findMany({ where: tenantCondition, select: { id: true } });
      const orderIds = orders.map(o => o.id);
      if (orderIds.length > 0) {
        await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
        await tx.paymentTransaction.deleteMany({ where: { orderId: { in: orderIds } } });
      }
      await tx.order.deleteMany({ where: tenantCondition });
      await tx.cashFlow.deleteMany({ where: tenantCondition });
      await tx.shift.deleteMany({ where: tenantCondition });
      await tx.attendance.deleteMany({ where: tenantCondition });
      await tx.reservation.deleteMany({ where: tenantCondition });
      await tx.debtPayment.deleteMany({ where: tenantCondition });
      await tx.debt.deleteMany({ where: tenantCondition });
      await tx.kitchenChecklist.deleteMany({ where: tenantCondition });
      await tx.shiftHandover.deleteMany({ where: tenantCondition });

      // Bengkel vertical transactions deletion
      await tx.commissionPayout.deleteMany({ where: tenantCondition });
      await tx.workOrderInvoice.deleteMany({ where: tenantCondition });
      await tx.workOrderReturnItem.deleteMany({ where: { return: { tenantId } } });
      await tx.workOrderReturn.deleteMany({ where: tenantCondition });
      await tx.workOrderPart.deleteMany({ where: tenantCondition });
      await tx.workOrderService.deleteMany({ where: tenantCondition });
      const deletedWorkOrders = await tx.workOrder.deleteMany({ where: tenantCondition });

      // Retail vertical transactions deletion
      await tx.deliveryOrderItem.deleteMany({ where: { deliveryOrder: { tenantId } } });
      const deletedDeliveryOrders = await tx.deliveryOrder.deleteMany({ where: tenantCondition });

      // Laundry vertical transactions deletion
      await tx.laundryOrderItem.deleteMany({ where: { order: { tenantId } } });
      const deletedLaundryOrders = await tx.laundryOrder.deleteMany({ where: tenantCondition });

      // Bengkel master entities deletion (before products/categories)
      const deletedVehicles = await tx.vehicle.deleteMany({ where: tenantCondition });
      const deletedServiceTypes = await tx.serviceType.deleteMany({ where: tenantCondition });
      const deletedMechanics = await tx.mechanicProfile.deleteMany({ where: tenantCondition });
      await tx.partRequest.deleteMany({ where: tenantCondition });
      await tx.supplierInvoicePayment.deleteMany({ where: tenantCondition });
      await tx.supplierInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.supplierInvoice.deleteMany({ where: tenantCondition });

      // Retail master entities deletion
      await tx.productUOM.deleteMany({ where: tenantCondition });
      await tx.productPriceTier.deleteMany({ where: tenantCondition });

      // 2. Inventory & Purchase Orders
      await tx.wasteLog.deleteMany({ where: tenantCondition });
      await tx.ingredientLog.deleteMany({ where: tenantCondition });
      await tx.warehouseInboundItem.deleteMany({ where: { ingredient: { tenantId } } });
      await tx.warehouseRequisitionItem.deleteMany({ where: { ingredient: { tenantId } } });
      await tx.warehouseSaleItem.deleteMany({ where: { ingredient: { tenantId } } });
      
      const pos = await tx.purchaseOrder.findMany({ where: tenantCondition, select: { id: true } });
      const poIds = pos.map(p => p.id);
      if (poIds.length > 0) {
        await tx.purchaseOrderItem.deleteMany({ where: { poId: { in: poIds } } });
      }
      await tx.purchaseOrder.deleteMany({ where: tenantCondition });

      // 3. Catalog (Recipes, Products, Categories, Ingredients, Tables, Suppliers)
      const deletedRecipes = await tx.recipeItem.deleteMany({ where: { product: { tenantId } } });
      const deletedProducts = await tx.product.deleteMany({ where: tenantCondition });
      const deletedCategories = await tx.category.deleteMany({ where: tenantCondition });
      const deletedIngredients = await tx.ingredient.deleteMany({ where: tenantCondition });
      const deletedTables = await tx.table.deleteMany({ where: tenantCondition });
      const deletedSuppliers = await tx.supplier.deleteMany({ where: tenantCondition });

      return {
        productsCount: deletedProducts.count,
        categoriesCount: deletedCategories.count,
        ingredientsCount: deletedIngredients.count,
        recipesCount: deletedRecipes.count,
        tablesCount: deletedTables.count,
        suppliersCount: deletedSuppliers.count,
        workOrdersCount: deletedWorkOrders.count,
        vehiclesCount: deletedVehicles.count,
        serviceTypesCount: deletedServiceTypes.count,
        mechanicsCount: deletedMechanics.count
      };
    });

    await AuditLogger.log({
      tenantId,
      action: 'TENANT_FACTORY_RESET',
      resource: 'SETTINGS',
      description: `Factory Reset total berhasil: Semua produk (${stats.productsCount}), bahan baku (${stats.ingredientsCount}), kategori, dan data SPK (${stats.workOrdersCount || 0}) dikosongkan.`,
      severity: 'CRITICAL'
    }, req);

    res.json({
      success: true,
      message: 'Factory Reset berhasil! Ruang kerja tenant kini bersih 100% kembali ke kondisi awal.',
      stats
    });
  } catch (error: any) {
    console.error('[Tenant Factory Reset Error]', error);
    res.status(500).json({ error: error?.message || 'Gagal melakukan Factory Reset tenant' });
  }
});

/**
 * POST /api/tenant-reset/apply-template
 * Menerapkan Preset Starter Template (Coffee Shop / Resto F&B / Bakery)
 * Mengisi Kategori, Bahan Baku, Produk & Resep, serta Meja standar langsung untuk tenant aktif.
 */
router.post('/apply-template', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.id;
    const { templateId, wipeExistingFirst = false, password } = req.body;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.' });
    }

    const template = STARTER_TEMPLATES[templateId];
    if (!template) {
      return res.status(400).json({ 
        error: `Template "${templateId}" tidak ditemukan. Pilihan: ${Object.keys(STARTER_TEMPLATES).join(', ')}` 
      });
    }

    const userRole = (req.user?.role || '').toUpperCase();
    if (!['ADMIN', 'OWNER', 'MANAGER'].includes(userRole) && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Owner / Admin Toko yang berhak mengimpor template usaha.' });
    }

    // Blokir penggantian businessType lintas vertikal lewat apply-template!
    const currentTenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessType: true }
    });
    const currentVertical = (currentTenant?.businessType || 'CAFE').toUpperCase();
    const templateVertical = (template.businessType || 'CAFE').toUpperCase();
    if (templateVertical !== currentVertical) {
      return res.status(400).json({
        error: `Template "${template.name}" (${templateVertical}) tidak sesuai dengan jenis usaha tenant saat ini (${currentVertical}). Gunakan fitur Migrasi Vertikal resmi untuk berpindah tipe usaha.`,
        code: 'TEMPLATE_VERTICAL_MISMATCH'
      });
    }

    // If wipe is requested, verify strict password (no PIN-only)
    if (wipeExistingFirst) {
      if (!password) {
        return res.status(400).json({ error: 'Kata sandi akun wajib diisi jika Anda memilih untuk mengosongkan katalog lama.' });
      }
      const isAuthValid = await verifyUserSecurityCredentials(userId, password);
      if (!isAuthValid) {
        return res.status(401).json({ error: 'Kata sandi otorisasi salah. Penggantian template dibatalkan.' });
      }
    }

    const createdStats = await prisma.$transaction(async (tx) => {
      // 1. Opsional: Bersihkan katalog lama jika dicentang (FK-safe child -> parent order)
      if (wipeExistingFirst) {
        await tx.recipeItem.deleteMany({ where: { product: { tenantId } } });
        await tx.wasteLog.deleteMany({ where: { product: { tenantId } } });
        await tx.ingredientLog.deleteMany({ where: { tenantId } });
        await tx.purchaseOrderItem.updateMany({ where: { product: { tenantId } }, data: { productId: null } });

        // Bersihkan relasi Bengkel & Retail yang merujuk Product/ServiceType agar tidak crash P2003
        await tx.workOrderPart.updateMany({ where: { tenantId }, data: { productId: null } });
        await tx.workOrderService.updateMany({ where: { tenantId }, data: { serviceTypeId: null } });
        await tx.partRequest.updateMany({ where: { tenantId }, data: { productId: null } });
        await tx.supplierInvoicePayment.deleteMany({ where: { tenantId } });
        await tx.supplierInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
        await tx.supplierInvoice.deleteMany({ where: { tenantId } });
        await tx.productUOM.deleteMany({ where: { tenantId } });
        await tx.productPriceTier.deleteMany({ where: { tenantId } });
        await tx.serviceType.deleteMany({ where: { tenantId } });

        await tx.product.deleteMany({ where: { tenantId } });
        await tx.category.deleteMany({ where: { tenantId } });
        await tx.ingredient.deleteMany({ where: { tenantId } });
      }

      // 2. Buat Kategori & Sub-kategori secara Idempoten (cek nama pada tenantId agar aman diulang)
      const categoryMap = new Map<string, number>();
      let createdCategoriesCount = 0;
      for (const cat of template.categories) {
        const stationTarget = cat.printerTarget === 'BAR' ? 'BAR' : cat.printerTarget === 'NONE' ? 'NONE' : 'KITCHEN';
        let parentCat = await tx.category.findFirst({
          where: { tenantId, name: cat.name, parentId: null, deletedAt: null }
        });
        if (!parentCat) {
          parentCat = await tx.category.create({
            data: {
              tenantId,
              name: cat.name,
              printerTarget: cat.printerTarget || 'KITCHEN',
              stationTarget
            }
          });
          createdCategoriesCount++;
        }
        categoryMap.set(cat.name, parentCat.id);

        if (cat.subCategories && cat.subCategories.length > 0) {
          for (const sub of cat.subCategories) {
            let subCat = await tx.category.findFirst({
              where: { tenantId, name: sub, parentId: parentCat.id, deletedAt: null }
            });
            if (!subCat) {
              subCat = await tx.category.create({
                data: {
                  tenantId,
                  name: sub,
                  parentId: parentCat.id,
                  printerTarget: cat.printerTarget || 'KITCHEN',
                  stationTarget
                }
              });
              createdCategoriesCount++;
            }
            categoryMap.set(`${cat.name} > ${sub}`, subCat.id);
          }
        }
      }

      // 3. Buat Bahan Baku (Ingredients) secara Idempoten
      const ingredientMap = new Map<string, number>();
      let createdIngredientsCount = 0;
      for (const ing of template.ingredients) {
        let existingIng = await tx.ingredient.findFirst({
          where: { tenantId, name: ing.name, deletedAt: null }
        });
        if (!existingIng) {
          existingIng = await tx.ingredient.create({
            data: {
              tenantId,
              name: ing.name,
              category: ing.category,
              unit: ing.unit,
              stock: ing.stock,
              minStock: ing.minStock,
              buyPrice: ing.buyPrice
            }
          });
          createdIngredientsCount++;

          // Catat stok awal ke IngredientLog hanya saat pertama kali dibuat
          if (ing.stock > 0) {
            await tx.ingredientLog.create({
              data: {
                tenantId,
                ingredientId: existingIng.id,
                change: ing.stock,
                type: 'Restock',
                description: `[Starter Template] Saldo stok awal ${template.name}`
              }
            });
          }
        }
        ingredientMap.set(ing.name, existingIng.id);
      }

      // 4. Buat Produk & Resep secara Idempoten
      let createdProductsCount = 0;
      let skippedProductsCount = 0;
      for (const prod of template.products) {
        const categoryId = categoryMap.get(prod.categoryName) || Array.from(categoryMap.values())[0];

        let targetProd = await tx.product.findFirst({
          where: { tenantId, name: prod.name, deletedAt: null }
        });

        if (!targetProd) {
          targetProd = await tx.product.create({
            data: {
              tenantId,
              name: prod.name,
              categoryId,
              sellPrice: prod.sellPrice,
              buyPrice: prod.buyPrice,
              stock: prod.stock,
              status: 'Aktif'
            }
          });
          createdProductsCount++;
        } else {
          skippedProductsCount++;
        }

        if (prod.recipes && prod.recipes.length > 0) {
          for (const r of prod.recipes) {
            const ingId = ingredientMap.get(r.ingredientName);
            if (ingId) {
              const existingRecipe = await tx.recipeItem.findFirst({
                where: {
                  productId: targetProd.id,
                  ingredientId: ingId
                }
              });
              if (!existingRecipe) {
                await tx.recipeItem.create({
                  data: {
                    productId: targetProd.id,
                    ingredientId: ingId,
                    qtyPerServing: r.qtyPerServing
                  }
                });
              }
            }
          }
        }
      }

      // 5. Buat Meja secara Idempoten per tableNo
      let createdTablesCount = 0;
      if (template.tables && template.tables.length > 0) {
        for (const tbl of template.tables) {
          const existingTable = await tx.table.findFirst({
            where: { tenantId, tableNo: tbl.tableNo, deletedAt: null }
          });
          if (!existingTable) {
            await tx.table.create({
              data: {
                tenantId,
                tableNo: tbl.tableNo,
                name: tbl.name,
                capacity: tbl.capacity,
                status: 'AVAILABLE'
              }
            });
            createdTablesCount++;
          }
        }
      }

      // 6. Buat Tarif Jasa Servis Bengkel secara Idempoten (jika template memilikinya)
      let createdServicesCount = 0;
      if (template.serviceTypes && template.serviceTypes.length > 0) {
        for (const st of template.serviceTypes) {
          const existingSt = await tx.serviceType.findFirst({
            where: { tenantId, name: st.name, deletedAt: null }
          });
          if (!existingSt) {
            await tx.serviceType.create({
              data: {
                tenantId,
                name: st.name,
                priceRetail: st.priceRetail,
                priceMitra: st.priceMitra,
                priceGrosir: st.priceGrosir,
                vehicleType: st.vehicleType || 'ALL',
                isActive: true
              }
            });
            createdServicesCount++;
          }
        }
      }

      return {
        categoriesCount: createdCategoriesCount,
        totalCategoriesMapped: categoryMap.size,
        ingredientsCount: createdIngredientsCount,
        totalIngredientsMapped: ingredientMap.size,
        productsCount: createdProductsCount,
        skippedProductsCount,
        servicesCount: createdServicesCount,
        tablesCount: createdTablesCount,
        businessType: currentVertical
      };
    });

    await AuditLogger.log({
      tenantId,
      action: 'STARTER_TEMPLATE_APPLIED',
      resource: 'SETTINGS',
      description: `Starter Template "${template.name}" berhasil diterapkan (${createdStats.productsCount} produk, ${createdStats.ingredientsCount} bahan baku).`,
      severity: 'INFO'
    }, req);

    res.json({
      success: true,
      message: `Template "${template.name}" berhasil diterapkan ke toko Anda!`,
      stats: createdStats
    });
  } catch (error: any) {
    console.error('[Tenant Apply Template Error]', error);
    res.status(500).json({ error: error?.message || 'Gagal menerapkan template usaha' });
  }
});

// TTL 24 jam Redis-backed safety cache for pre-restore emergency snapshots
const PRE_RESTORE_SNAPSHOT_TTL = 24 * 60 * 60;
const getSnapshotKey = (tenantId: string) => `tenant:pre-restore:${tenantId}`;

/**
 * Helper: Generate complete JSON snapshot of current tenant state
 */
async function captureTenantStateSnapshot(tenantId: string) {
  const whereTenant = { tenantId };

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { businessType: true }
  });
  const businessType = tenant?.businessType || 'CAFE';

  const [
    categories, products, tables, reservations, customers, pointLogs,
    orders, orderItems, cashFlows, attendances, settings, shifts, suppliers,
    ingredients, recipeItems, ingredientLogs, purchaseOrders,
    debts, debtPayments, leaveRequests, shiftHandovers, kitchenChecklists,
    // Bengkel
    workOrders, workOrderParts, workOrderServices, workOrderInvoices, workOrderInvoiceItems,
    workOrderReturns, workOrderReturnItems,
    vehicles, serviceTypes, mechanicProfiles, commissionPayouts, partRequests,
    supplierInvoices, supplierInvoiceItems, supplierInvoicePayments,
    // Retail
    productUoms, productPriceTiers, deliveryOrders, deliveryOrderItems,
    // Laundry
    laundryOrders, laundryOrderItems
  ] = await Promise.all([
    prisma.category.findMany({ where: whereTenant }),
    prisma.product.findMany({ where: whereTenant }),
    prisma.table.findMany({ where: whereTenant }),
    prisma.reservation.findMany({ where: whereTenant }),
    prisma.customer.findMany({ where: whereTenant }),
    prisma.pointLog.findMany({ where: whereTenant }),
    prisma.order.findMany({ where: whereTenant }),
    prisma.orderItem.findMany({ where: { order: { tenantId } } }),
    prisma.cashFlow.findMany({ where: whereTenant }),
    prisma.attendance.findMany({ where: whereTenant }),
    prisma.settings.findMany({ where: whereTenant }),
    prisma.shift.findMany({ where: whereTenant }),
    prisma.supplier.findMany({ where: whereTenant }),
    prisma.ingredient.findMany({ where: whereTenant }),
    prisma.recipeItem.findMany({ where: { product: { tenantId } } }),
    prisma.ingredientLog.findMany({ where: whereTenant }),
    prisma.purchaseOrder.findMany({ where: whereTenant }),
    prisma.debt.findMany({ where: whereTenant }),
    prisma.debtPayment.findMany({ where: whereTenant }),
    prisma.leaveRequest.findMany({ where: whereTenant }),
    prisma.shiftHandover.findMany({ where: whereTenant }),
    prisma.kitchenChecklist.findMany({ where: whereTenant }),
    // Bengkel
    prisma.workOrder.findMany({ where: whereTenant }),
    prisma.workOrderPart.findMany({ where: whereTenant }),
    prisma.workOrderService.findMany({ where: whereTenant }),
    prisma.workOrderInvoice.findMany({ where: whereTenant }),
    prisma.workOrderInvoiceItem.findMany({ where: { invoice: { tenantId } } }),
    prisma.workOrderReturn.findMany({ where: whereTenant }),
    prisma.workOrderReturnItem.findMany({ where: { return: { tenantId } } }),
    prisma.vehicle.findMany({ where: whereTenant }),
    prisma.serviceType.findMany({ where: whereTenant }),
    prisma.mechanicProfile.findMany({ where: whereTenant }),
    prisma.commissionPayout.findMany({ where: whereTenant }),
    prisma.partRequest.findMany({ where: whereTenant }),
    prisma.supplierInvoice.findMany({ where: whereTenant }),
    prisma.supplierInvoiceItem.findMany({ where: { invoice: { tenantId } } }),
    prisma.supplierInvoicePayment.findMany({ where: whereTenant }),
    // Retail
    prisma.productUOM.findMany({ where: whereTenant }),
    prisma.productPriceTier.findMany({ where: whereTenant }),
    prisma.deliveryOrder.findMany({ where: whereTenant }),
    prisma.deliveryOrderItem.findMany({ where: { deliveryOrder: { tenantId } } }),
    // Laundry
    prisma.laundryOrder.findMany({ where: whereTenant }),
    prisma.laundryOrderItem.findMany({ where: { order: { tenantId } } })
  ]);

  const snapshotData = {
    categories, products, tables, reservations, customers, pointLogs,
    orders, orderItems, cashFlows, attendances, settings, shifts, suppliers,
    ingredients, recipeItems, ingredientLogs, purchaseOrders,
    debts, debtPayments, leaveRequests, shiftHandovers, kitchenChecklists,
    // Bengkel
    workOrders, workOrderParts, workOrderServices, workOrderInvoices, workOrderInvoiceItems,
    workOrderReturns, workOrderReturnItems,
    vehicles, serviceTypes, mechanicProfiles, commissionPayouts, partRequests,
    supplierInvoices, supplierInvoiceItems, supplierInvoicePayments,
    // Retail
    productUoms, productPriceTiers, deliveryOrders, deliveryOrderItems,
    // Laundry
    laundryOrders, laundryOrderItems
  };

  const exportedAt = new Date().toISOString();
  const { dataHash, signature } = computeSnapshotSignature(tenantId, exportedAt, snapshotData);

  return {
    metadata: {
      platform: 'Codenusa Multi-Tenant B2B SaaS POS',
      scope: `TENANT_${tenantId}`,
      sourceTenantId: tenantId,
      businessType,
      dataHash,
      signature,
      exportedAt,
      schemaVersion: '2026.3',
      isPreRestoreEmergency: true
    },
    data: snapshotData
  };
}

/**
 * POST /api/tenant-reset/restore/inspect
 * Memeriksa & memvalidasi file backup JSON sebelum dieksekusi (Dry-Run Inspector)
 */
router.post('/restore/inspect', authenticateToken, requireRole('SUPERADMIN', 'OWNER'), async (req: AuthRequest, res: Response) => {
  try {
    const { backupPayload } = req.body;
    if (!backupPayload || typeof backupPayload !== 'object') {
      return res.status(400).json({ error: 'Format berkas backup tidak valid (harus berupa objek JSON resmi).' });
    }

    // Verifikasi ketat tanda tangan HMAC-SHA256 & integritas isi backup
    const sigCheck = verifySnapshotSignature(backupPayload);
    if (!sigCheck.valid) {
      return res.status(400).json({
        error: sigCheck.reason || 'Tanda tangan berkas backup tidak valid atau telah dimodifikasi.',
        code: 'INVALID_BACKUP_SIGNATURE'
      });
    }

    const data = backupPayload.data;
    const metadata = backupPayload.metadata || {};

    const rowLimitError = validateRestoreRowLimits(data);
    if (rowLimitError) {
      return res.status(400).json({ error: rowLimitError, code: 'RESTORE_LIMIT_EXCEEDED' });
    }

    const currentTenantId = req.user?.tenantId;
    const sourceTenantId = metadata.sourceTenantId || (metadata.scope?.startsWith('TENANT_') ? metadata.scope.replace('TENANT_', '') : null);
    const isCrossTenant = Boolean(sourceTenantId && currentTenantId && sourceTenantId !== currentTenantId && sourceTenantId !== 'PLATFORM');

    let isTargetPaid = true;
    let crossTenantWarning: string | null = null;

    if (isCrossTenant && !req.user?.isPlatformAdmin && currentTenantId) {
      const targetTenant = await prisma.tenant.findUnique({
        where: { id: currentTenantId },
        include: {
          subscriptions: {
            where: { status: 'ACTIVE' }
          }
        }
      });
      isTargetPaid = Boolean(targetTenant?.subscriptions && targetTenant.subscriptions.length > 0);
      if (!isTargetPaid) {
        crossTenantWarning = 'Perhatian (Anti-Abuse): Berkas ini berasal dari tenant/kafe lain. Akun Anda saat ini masih berstatus Uji Coba Gratis (Trial). Pemulihan data lintas-tenant diwajibkan mengaktifkan langganan resmi terlebih dahulu.';
      }
    }

    const storeName = (Array.isArray(data.settings) && data.settings[0]?.storeName) || 
                      metadata.scope?.replace('TENANT_', '') || 
                      'Toko Backup';

    // Detect Business Vertical
    let detectedBusinessType = metadata.businessType;
    if (!detectedBusinessType) {
      if ((Array.isArray(data.workOrders) && data.workOrders.length > 0) || (Array.isArray(data.vehicles) && data.vehicles.length > 0)) {
        detectedBusinessType = 'BENGKEL';
      } else if (Array.isArray(data.laundryOrders) && data.laundryOrders.length > 0) {
        detectedBusinessType = 'LAUNDRY';
      } else if ((Array.isArray(data.deliveryOrders) && data.deliveryOrders.length > 0) || (Array.isArray(data.productUoms) && data.productUoms.length > 0)) {
        detectedBusinessType = 'RETAIL';
      } else {
        detectedBusinessType = 'CAFE';
      }
    }

    const summary = {
      isValid: true,
      storeName,
      sourceTenantId: sourceTenantId || null,
      businessType: detectedBusinessType,
      isCrossTenant,
      isTargetPaid,
      crossTenantWarning,
      exportedAt: metadata.exportedAt || null,
      schemaVersion: metadata.schemaVersion || '2026.3',
      platform: metadata.platform || 'Codenusa POS',
      counts: {
        categories: Array.isArray(data.categories) ? data.categories.length : 0,
        products: Array.isArray(data.products) ? data.products.length : 0,
        ingredients: Array.isArray(data.ingredients) ? data.ingredients.length : 0,
        recipeItems: Array.isArray(data.recipeItems) ? data.recipeItems.length : 0,
        tables: Array.isArray(data.tables) ? data.tables.length : 0,
        suppliers: Array.isArray(data.suppliers) ? data.suppliers.length : 0,
        orders: Array.isArray(data.orders) ? data.orders.length : 0,
        customers: Array.isArray(data.customers) ? data.customers.length : 0,
        // Multi-Vertical entities
        workOrders: Array.isArray(data.workOrders) ? data.workOrders.length : 0,
        vehicles: Array.isArray(data.vehicles) ? data.vehicles.length : 0,
        serviceTypes: Array.isArray(data.serviceTypes) ? data.serviceTypes.length : 0,
        mechanics: Array.isArray(data.mechanicProfiles) ? data.mechanicProfiles.length : 0,
        productUoms: Array.isArray(data.productUoms) ? data.productUoms.length : 0,
        deliveryOrders: Array.isArray(data.deliveryOrders) ? data.deliveryOrders.length : 0,
        laundryOrders: Array.isArray(data.laundryOrders) ? data.laundryOrders.length : 0
      }
    };

    res.json({ success: true, summary });
  } catch (error: any) {
    console.error('[Restore Inspect Error]', error);
    res.status(500).json({ error: error?.message || 'Gagal membaca berkas cadangan' });
  }
});

/**
 * POST /api/tenant-reset/restore/execute
 * Mengeksekusi pemulihan data dari backup JSON dengan pemetaan relasi ID aman & transaksi atomik
 */
router.post('/restore/execute', authenticateToken, requireRole('SUPERADMIN', 'OWNER'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.id;
    const { backupPayload, mode = 'FULL_OVERWRITE', password } = req.body;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.' });
    }

    // 1. Role Check (Strict OWNER or Platform Admin)
    const userRole = (req.user?.role || '').toUpperCase();
    if (userRole !== 'OWNER' && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Akun Owner yang berhak memulihkan data.' });
    }

    // 2. Password Challenge (Strict Password Only)
    if (!password) {
      return res.status(400).json({ error: 'Kata sandi akun Owner wajib diisi untuk konfirmasi pemulihan data.' });
    }
    const isAuthValid = await verifyUserSecurityCredentials(userId, password);
    if (!isAuthValid) {
      return res.status(401).json({ error: 'Kata sandi akun Owner salah. Pemulihan data dibatalkan demi keamanan.' });
    }

    // 3. Payload & HMAC Signature Integrity Check
    if (!backupPayload || typeof backupPayload !== 'object') {
      return res.status(400).json({ error: 'Data cadangan tidak valid.' });
    }
    const sigCheck = verifySnapshotSignature(backupPayload);
    if (!sigCheck.valid) {
      return res.status(400).json({
        error: sigCheck.reason || 'Tanda tangan berkas backup tidak valid atau telah dimodifikasi.',
        code: 'INVALID_BACKUP_SIGNATURE'
      });
    }

    const data = backupPayload.data;
    const metadata = backupPayload.metadata || {};

    // 3b. Validasi batas baris pemulihan (anti-DoS / OOM)
    const rowLimitError = validateRestoreRowLimits(data);
    if (rowLimitError) {
      return res.status(400).json({ error: rowLimitError, code: 'RESTORE_LIMIT_EXCEEDED' });
    }

    // 3c. Validasi kuota produk paket langganan (anti-bypass kuota via restore)
    const incomingProductsCount = Array.isArray(data.products) ? data.products.length : 0;
    if (!req.user?.isPlatformAdmin && incomingProductsCount > 0) {
      const usage = await QuotaService.getInstance().getUsageAndLimits(tenantId);
      const maxProducts = usage?.quotas?.products?.max ?? 100;
      if (maxProducts > 0 && incomingProductsCount > maxProducts) {
        return res.status(403).json({
          error: `Berkas cadangan berisi ${incomingProductsCount} produk, melebihi kuota maksimal paket Anda (${maxProducts} produk). Silakan upgrade paket terlebih dahulu.`,
          code: 'QUOTA_EXCEEDED',
          incomingProductsCount,
          maxProducts
        });
      }
    }

    // 4. Proteksi 1: Tenant Signature Binding & Cross-Tenant Restore Anti-Abuse Check
    const sourceTenantId = metadata.sourceTenantId || (metadata.scope?.startsWith('TENANT_') ? metadata.scope.replace('TENANT_', '') : null);
    const isCrossTenant = Boolean(sourceTenantId && sourceTenantId !== tenantId && sourceTenantId !== 'PLATFORM');

    if (isCrossTenant && !req.user?.isPlatformAdmin) {
      const targetTenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        include: {
          subscriptions: {
            where: { status: 'ACTIVE' }
          }
        }
      });
      const isPaid = Boolean(targetTenant?.subscriptions && targetTenant.subscriptions.length > 0);
      if (!isPaid) {
        return res.status(403).json({
          error: 'Akses Ditolak (Anti-Trial Abuse): Terdeteksi pemulihan berkas data lintas-tenant dari akun kafe sebelumnya. Akun Anda saat ini masih berstatus Uji Coba Gratis (Trial). Untuk memigrasikan database dari kafe lain, silakan aktifkan paket langganan berbayar resmi terlebih dahulu.'
        });
      }
    }

    // 5. Create Pre-Restore Safety Snapshot (Safety Parachute)
    try {
      const emergencySnapshot = await captureTenantStateSnapshot(tenantId);
      await setEphemeralJson(
        getSnapshotKey(tenantId),
        { snapshot: emergencySnapshot, timestamp: new Date().toISOString() },
        PRE_RESTORE_SNAPSHOT_TTL
      );
    } catch (snapErr) {
      console.warn('[Pre-Restore Snapshot Warning]', snapErr);
    }

    const tenantCondition = { tenantId };

    // 5. Atomic Transacted Restore
    const restoredStats = await executeTenantRestoreTransaction(tenantId, userId, data, mode);

    await AuditLogger.log({
      tenantId,
      action: 'DATA_RESTORE',
      resource: 'SETTINGS',
      description: `Pemulihan data berhasil (${mode}): ${restoredStats.productsCount} produk, ${restoredStats.ingredientsCount} bahan baku, ${restoredStats.ordersCount} pesanan dipulihkan.`,
      severity: 'CRITICAL'
    }, req);

    res.json({
      success: true,
      message: 'Pemulihan data cadangan berhasil! Seluruh relasi menu, bahan, resep, transaksi, dan arus kas telah disinkronkan.',
      stats: restoredStats,
      hasRollbackAvailable: await hasEphemeralKey(getSnapshotKey(tenantId))
    });
  } catch (error: any) {
    console.error('[Tenant Restore Execution Error]', error);
    res.status(500).json({ error: error?.message || 'Gagal memulihkan data cadangan' });
  }
});

/**
 * Reusable Atomic Transacted Tenant Restoration Logic
 */
export async function executeTenantRestoreTransaction(
  tenantId: string,
  userId: number,
  data: any,
  mode: 'FULL_OVERWRITE' | 'CATALOG_ONLY' = 'FULL_OVERWRITE'
) {
  const tenantCondition = { tenantId };

  return await prisma.$transaction(async (tx) => {
    // a. Wipe current data based on mode
    if (mode === 'FULL_OVERWRITE') {
      const orders = await tx.order.findMany({ where: tenantCondition, select: { id: true } });
      const orderIds = orders.map(o => o.id);
      if (orderIds.length > 0) {
        await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
        await tx.paymentTransaction.deleteMany({ where: { orderId: { in: orderIds } } });
      }
      await tx.order.deleteMany({ where: tenantCondition });
      await tx.cashFlow.deleteMany({ where: tenantCondition });
      await tx.shift.deleteMany({ where: tenantCondition });
      await tx.attendance.deleteMany({ where: tenantCondition });
      await tx.reservation.deleteMany({ where: tenantCondition });
      await tx.debtPayment.deleteMany({ where: tenantCondition });
      await tx.debt.deleteMany({ where: tenantCondition });
      await tx.kitchenChecklist.deleteMany({ where: tenantCondition });
      await tx.shiftHandover.deleteMany({ where: tenantCondition });

      // Bengkel vertical deletion (dependents first)
      await tx.commissionPayout.deleteMany({ where: tenantCondition });
      await tx.workOrderInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.workOrderInvoice.deleteMany({ where: tenantCondition });
      await tx.workOrderReturnItem.deleteMany({ where: { return: { tenantId } } });
      await tx.workOrderReturn.deleteMany({ where: tenantCondition });
      await tx.workOrderPart.deleteMany({ where: tenantCondition });
      await tx.workOrderService.deleteMany({ where: tenantCondition });
      await tx.partRequest.deleteMany({ where: tenantCondition });
      await tx.supplierInvoicePayment.deleteMany({ where: tenantCondition });
      await tx.supplierInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.supplierInvoice.deleteMany({ where: tenantCondition });
      await tx.workOrder.deleteMany({ where: tenantCondition });
      await tx.mechanicProfile.deleteMany({ where: tenantCondition });
      await tx.serviceType.deleteMany({ where: tenantCondition });
      await tx.vehicle.deleteMany({ where: tenantCondition });

      // Laundry vertical deletion
      await tx.laundryOrderItem.deleteMany({ where: { order: { tenantId } } });
      await tx.laundryOrder.deleteMany({ where: tenantCondition });

      // Retail vertical deletion
      await tx.deliveryOrderItem.deleteMany({ where: { deliveryOrder: { tenantId } } });
      await tx.deliveryOrder.deleteMany({ where: tenantCondition });
      await tx.productUOM.deleteMany({ where: tenantCondition });
      await tx.productPriceTier.deleteMany({ where: tenantCondition });

      await tx.wasteLog.deleteMany({ where: tenantCondition });
      await tx.ingredientLog.deleteMany({ where: tenantCondition });
      await tx.recipeItem.deleteMany({ where: { product: { tenantId } } });
      await tx.product.deleteMany({ where: tenantCondition });
      await tx.category.deleteMany({ where: tenantCondition });
      await tx.ingredient.deleteMany({ where: tenantCondition });
      await tx.table.deleteMany({ where: tenantCondition });
      await tx.supplier.deleteMany({ where: tenantCondition });
    } else if (mode === 'CATALOG_ONLY') {
      await tx.recipeItem.deleteMany({ where: { product: { tenantId } } });
      await tx.wasteLog.deleteMany({ where: { product: { tenantId } } });
      await tx.product.deleteMany({ where: tenantCondition });
      await tx.category.deleteMany({ where: tenantCondition });
      await tx.ingredient.deleteMany({ where: tenantCondition });
    }

    // b. Restore Categories (Hierarchy Aware + preserve stationTarget)
    const categoryMap = new Map<number, number>();
    if (Array.isArray(data.categories)) {
      const parents = data.categories.filter((c: any) => !c.parentId);
      for (const cat of parents) {
        const created = await tx.category.create({
          data: {
            tenantId,
            name: cat.name,
            printerTarget: cat.printerTarget || 'KITCHEN',
            stationTarget: cat.stationTarget || cat.printerTarget || 'KITCHEN'
          }
        });
        categoryMap.set(cat.id, created.id);
      }

      const subs = data.categories.filter((c: any) => c.parentId);
      for (const cat of subs) {
        const newParentId = categoryMap.get(cat.parentId) || null;
        const created = await tx.category.create({
          data: {
            tenantId,
            name: cat.name,
            printerTarget: cat.printerTarget || 'KITCHEN',
            stationTarget: cat.stationTarget || cat.printerTarget || 'KITCHEN',
            parentId: newParentId
          }
        });
        categoryMap.set(cat.id, created.id);
      }
    }

    let fallbackCategoryId: number | null = null;
    if (categoryMap.size === 0) {
      const defaultCat = await tx.category.create({
        data: { tenantId, name: 'Menu Umum', printerTarget: 'KITCHEN' }
      });
      fallbackCategoryId = defaultCat.id;
      categoryMap.set(0, defaultCat.id);
    } else {
      fallbackCategoryId = Array.from(categoryMap.values())[0];
    }

    // c. Restore Suppliers
    const supplierMap = new Map<number, number>();
    if (Array.isArray(data.suppliers)) {
      for (const sup of data.suppliers) {
        const created = await tx.supplier.create({
          data: {
            tenantId,
            name: sup.name,
            contact: sup.contact || null,
            phone: sup.phone || null,
            email: sup.email || null,
            address: sup.address || null,
            notes: sup.notes || null
          }
        });
        supplierMap.set(sup.id, created.id);
      }
    }

    // d. Restore Ingredients
    const ingredientMap = new Map<number, number>();
    if (Array.isArray(data.ingredients)) {
      for (const ing of data.ingredients) {
        const newSupplierId = ing.supplierId ? (supplierMap.get(ing.supplierId) || null) : null;
        const created = await tx.ingredient.create({
          data: {
            tenantId,
            name: ing.name,
            category: ing.category || 'FOOD',
            subCategory: ing.subCategory || null,
            unit: ing.unit || 'gram',
            stock: Number(ing.stock) || 0,
            minStock: Number(ing.minStock) || 0,
            buyPrice: Number(ing.buyPrice) || 0,
            supplierId: newSupplierId,
            purchaseUnit: ing.purchaseUnit || null,
            conversionRatio: Number(ing.conversionRatio) || 1,
            warehouseMinStock: Number(ing.warehouseMinStock) || 0
          }
        });
        ingredientMap.set(ing.id, created.id);
      }
    }

    // e. Restore Products
    const productMap = new Map<number, number>();
    if (Array.isArray(data.products)) {
      for (const prod of data.products) {
        const newCategoryId = (prod.categoryId && categoryMap.get(prod.categoryId)) || fallbackCategoryId!;
        const newSubCategoryId = prod.subCategoryId ? (categoryMap.get(prod.subCategoryId) || null) : null;

        const created = await tx.product.create({
          data: {
            tenantId,
            name: prod.name,
            barcode: prod.barcode ? `${prod.barcode}` : null,
            categoryId: newCategoryId,
            subCategoryId: newSubCategoryId,
            sellPrice: Number(prod.sellPrice) || 0,
            buyPrice: Number(prod.buyPrice) || 0,
            stock: Number(prod.stock) || 0,
            minStock: Number(prod.minStock) || 1,
            imageUrl: prod.imageUrl || null,
            status: prod.status || 'Aktif',
            // Preserve Bengkel 3-tier pricing & sparepart fields
            sellPriceRetail: prod.sellPriceRetail != null ? Number(prod.sellPriceRetail) : null,
            sellPriceMitra: prod.sellPriceMitra != null ? Number(prod.sellPriceMitra) : null,
            sellPriceGrosir: prod.sellPriceGrosir != null ? Number(prod.sellPriceGrosir) : null,
            minQtyGrosir: prod.minQtyGrosir != null ? Number(prod.minQtyGrosir) : null,
            brand: prod.brand || null,
            vehicleType: prod.vehicleType || null,
            storageLocation: prod.storageLocation || null,
            baseUom: prod.baseUom || 'PCS'
          }
        });
        productMap.set(prod.id, created.id);
      }
    }

    // e2. Restore Retail Vertical Master (UOM & Price Tiers)
    let restoredProductUomsCount = 0;
    if (Array.isArray(data.productUoms)) {
      for (const u of data.productUoms) {
        const newProdId = productMap.get(u.productId);
        if (newProdId) {
          await tx.productUOM.create({
            data: {
              tenantId,
              productId: newProdId,
              unitName: u.unitName || 'PCS',
              conversionRatio: Number(u.conversionRatio) || 1,
              barcode: u.barcode ? `${u.barcode}` : null,
              priceSell: Number(u.priceSell) || 0,
              isDefaultSale: Boolean(u.isDefaultSale)
            }
          }).catch(() => null);
          restoredProductUomsCount++;
        }
      }
    }

    if (Array.isArray(data.productPriceTiers)) {
      for (const pt of data.productPriceTiers) {
        const newProdId = productMap.get(pt.productId);
        if (newProdId) {
          await tx.productPriceTier.create({
            data: {
              tenantId,
              productId: newProdId,
              minQty: Number(pt.minQty) || 1,
              tierName: pt.tierName || 'Grosir',
              unitPrice: Number(pt.unitPrice) || 0,
              customerCategory: pt.customerCategory || null
            }
          }).catch(() => null);
        }
      }
    }

    // f. Restore Customers (Required for Orders & Vehicles)
    let restoredCustomersCount = 0;
    const customerMap = new Map<number, number>();
    if (Array.isArray(data.customers)) {
      for (const cust of data.customers) {
        const phone = cust.phone ? String(cust.phone).trim() : `08${Math.floor(1000000000 + Math.random() * 9000000000)}`;
        const existingCust = await tx.customer.findFirst({
          where: { tenantId, phone }
        });
        let createdCust;
        if (existingCust) {
          createdCust = await tx.customer.update({
            where: { id: existingCust.id },
            data: {
              name: cust.name || 'Pelanggan',
              email: cust.email || null,
              points: Number(cust.points) || existingCust.points
            }
          });
        } else {
          createdCust = await tx.customer.create({
            data: {
              tenantId,
              name: cust.name || 'Pelanggan',
              phone,
              email: cust.email || null,
              points: Number(cust.points) || 0
            }
          });
        }
        customerMap.set(cust.id, createdCust.id);
        restoredCustomersCount++;
      }
    }

    // g. Restore Tables (simpan pemetaan tableMap untuk Order & Reservation)
    let restoredTablesCount = 0;
    const tableMap = new Map<number, number>();
    if (Array.isArray(data.tables)) {
      for (const tbl of data.tables) {
        const createdTbl = await tx.table.create({
          data: {
            tenantId,
            tableNo: tbl.tableNo,
            name: tbl.name || null,
            capacity: Number(tbl.capacity) || 2,
            status: tbl.status || 'AVAILABLE',
            qrUrl: tbl.qrUrl || null,
            posX: Number(tbl.posX) || 10,
            posY: Number(tbl.posY) || 10,
            shape: tbl.shape || 'square'
          }
        });
        if (tbl.id !== undefined) tableMap.set(tbl.id, createdTbl.id);
        restoredTablesCount++;
      }
    }

    // g2. Restore Recipe Items
    let restoredRecipesCount = 0;
    if (Array.isArray(data.recipeItems)) {
      for (const r of data.recipeItems) {
        const newProductId = productMap.get(r.productId);
        const newIngredientId = ingredientMap.get(r.ingredientId);
        if (newProductId && newIngredientId) {
          await tx.recipeItem.create({
            data: {
              productId: newProductId,
              ingredientId: newIngredientId,
              qtyPerServing: Number(r.qtyPerServing) || 1,
              tenantId
            }
          });
          restoredRecipesCount++;
        }
      }
    }

    // h. Restore Bengkel Vertical Master (Vehicles, ServiceTypes, MechanicProfiles)
    let restoredVehiclesCount = 0;
    const vehicleMap = new Map<string, string>();
    if (Array.isArray(data.vehicles)) {
      for (const v of data.vehicles) {
        const mappedCustId = v.customerId ? (customerMap.get(v.customerId) || null) : null;
        const created = await tx.vehicle.create({
          data: {
            tenantId,
            plateNumber: v.plateNumber || 'B 0000 XX',
            brand: v.brand || 'Umum',
            model: v.model || 'Standar',
            vehicleType: v.vehicleType || 'MOTOR',
            year: v.year ? Number(v.year) : null,
            color: v.color || null,
            notes: v.notes || null,
            customerId: mappedCustId
          }
        });
        vehicleMap.set(v.id, created.id);
        restoredVehiclesCount++;
      }
    }

    let restoredServiceTypesCount = 0;
    const serviceTypeMap = new Map<string, string>();
    if (Array.isArray(data.serviceTypes)) {
      for (const st of data.serviceTypes) {
        const created = await tx.serviceType.create({
          data: {
            tenantId,
            name: st.name,
            description: st.description || null,
            vehicleType: st.vehicleType || 'ALL',
            priceRetail: Number(st.priceRetail) || 0,
            priceMitra: st.priceMitra ? Number(st.priceMitra) : null,
            priceGrosir: st.priceGrosir ? Number(st.priceGrosir) : null,
            isActive: st.isActive !== false
          }
        });
        serviceTypeMap.set(st.id, created.id);
        restoredServiceTypesCount++;
      }
    }

    // Ambil daftar userId valid milik tenant ini untuk validasi kepemilikan mechanicProfiles / attendances
    const tenantMembers = await tx.tenantMembership.findMany({
      where: { tenantId, status: 'ACTIVE' },
      select: { userId: true }
    });
    const validTenantUserIds = new Set<number>([userId, ...tenantMembers.map(m => m.userId)]);

    const mechanicProfileMap = new Map<string, string>();
    if (Array.isArray(data.mechanicProfiles)) {
      for (const mp of data.mechanicProfiles) {
        const safeUserId = (mp.userId && validTenantUserIds.has(Number(mp.userId))) ? Number(mp.userId) : userId;
        const createdMp = await tx.mechanicProfile.upsert({
          where: {
            tenantId_userId: {
              tenantId,
              userId: safeUserId
            }
          },
          update: {
            commissionRate: Number(mp.commissionRate) || 0,
            commissionType: mp.commissionType || 'PERCENT',
            pendingCommission: Number(mp.pendingCommission) || 0,
            paidCommission: Number(mp.paidCommission) || 0
          },
          create: {
            tenantId,
            userId: safeUserId,
            commissionRate: Number(mp.commissionRate) || 0,
            commissionType: mp.commissionType || 'PERCENT',
            pendingCommission: Number(mp.pendingCommission) || 0,
            paidCommission: Number(mp.paidCommission) || 0
          }
        }).catch(() => null);
        if (createdMp && mp.id) {
          mechanicProfileMap.set(mp.id, createdMp.id);
        }
      }
    }

    // h2. If FULL_OVERWRITE: Restore Reservations (mapped ke tableMap)
    const reservationMap = new Map<number, number>();
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.reservations)) {
      for (const resv of data.reservations) {
        const mappedTableId = resv.tableId ? tableMap.get(resv.tableId) : undefined;
        if (!mappedTableId) continue;
        const createdResv = await tx.reservation.create({
          data: {
            tenantId,
            customerName: resv.customerName || 'Tamu',
            phone: resv.phone || '-',
            date: resv.date || new Date().toISOString().slice(0, 10),
            time: resv.time || '12:00',
            tableId: mappedTableId,
            guests: Number(resv.guests) || 2,
            dpAmount: Number(resv.dpAmount) || 0,
            paymentMethod: resv.paymentMethod || 'Transfer',
            status: resv.status || 'Booking',
            dpRefundStatus: resv.dpRefundStatus || 'NONE',
            notes: resv.notes || null,
            checkedInAt: resv.checkedInAt ? new Date(resv.checkedInAt) : null,
            cancelledAt: resv.cancelledAt ? new Date(resv.cancelledAt) : null
          }
        }).catch(() => null);
        if (createdResv && resv.id !== undefined) {
          reservationMap.set(resv.id, createdResv.id);
        }
      }
    }

    // i. If FULL_OVERWRITE: Restore Orders & Transactions
    let restoredOrdersCount = 0;
    const orderMap = new Map<number, number>();
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.orders)) {
      for (const ord of data.orders) {
        const mappedCustomerId = ord.customerId ? (customerMap.get(ord.customerId) || null) : null;
        const mappedTableId = ord.tableId ? (tableMap.get(ord.tableId) || null) : null;
        const mappedReservationId = ord.reservationId ? (reservationMap.get(ord.reservationId) || null) : null;
        const createdOrder = await tx.order.create({
          data: {
            tenantId,
            orderNumber: ord.orderNumber,
            customerName: ord.customerName || 'Pelanggan',
            customerPhone: ord.customerPhone || null,
            customerId: mappedCustomerId,
            tableId: mappedTableId,
            reservationId: mappedReservationId,
            dpApplied: Number(ord.dpApplied) || 0,
            orderType: ord.orderType || 'Dine In',
            subtotal: Number(ord.subtotal) || 0,
            tax: Number(ord.tax) || 0,
            serviceCharge: Number(ord.serviceCharge) || 0,
            discount: Number(ord.discount) || 0,
            total: Number(ord.total) || 0,
            paymentMethod: ord.paymentMethod || 'Cash',
            status: ord.status || 'Paid',
            kdsStatus: ord.kdsStatus || 'Served',
            servedAt: ord.servedAt ? new Date(ord.servedAt) : null,
            paidAt: ord.paidAt ? new Date(ord.paidAt) : (ord.status === 'Paid' ? new Date(ord.createdAt || Date.now()) : null),
            userId: (ord.userId && validTenantUserIds.has(Number(ord.userId))) ? Number(ord.userId) : userId,
            createdAt: ord.createdAt ? new Date(ord.createdAt) : new Date()
          }
        });
        if (ord.id !== undefined) orderMap.set(ord.id, createdOrder.id);
        restoredOrdersCount++;

        // Restore associated OrderItems
        if (Array.isArray(data.orderItems)) {
          const matchingItems = data.orderItems.filter((i: any) => i.orderId === ord.id);
          for (const item of matchingItems) {
            const newProdId = productMap.get(item.productId) || Array.from(productMap.values())[0];
            if (newProdId) {
              await tx.orderItem.create({
                data: {
                  tenantId,
                  orderId: createdOrder.id,
                  productId: newProdId,
                  price: Number(item.price) || 0,
                  buyPrice: Number(item.buyPrice) || 0,
                  qty: Number(item.qty) || 1,
                  subtotal: Number(item.subtotal) || 0,
                  notes: item.notes || null,
                  stationTarget: item.stationTarget || 'KITCHEN',
                  kdsStatus: item.kdsStatus || 'Served'
                }
              });
            }
          }
        }
      }
    }

    // i2. If FULL_OVERWRITE: Restore Attendances & Debts
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.attendances)) {
      for (const att of data.attendances) {
        const safeUserId = (att.userId && validTenantUserIds.has(Number(att.userId))) ? Number(att.userId) : userId;
        await tx.attendance.create({
          data: {
            tenantId,
            userId: safeUserId,
            date: att.date || new Date().toISOString().slice(0, 10),
            clockIn: att.clockIn ? new Date(att.clockIn) : new Date(),
            clockOut: att.clockOut ? new Date(att.clockOut) : null,
            shiftName: att.shiftName || null,
            status: att.status || 'Hadir',
            lateMinutes: Number(att.lateMinutes) || 0,
            notes: att.notes || null
          }
        }).catch(() => null);
      }
    }

    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.debts)) {
      const debtMap = new Map<number, number>();
      for (const d of data.debts) {
        const mappedCustId = d.customerId ? customerMap.get(d.customerId) : undefined;
        if (!mappedCustId) continue;
        const mappedOrdId = d.orderId ? (orderMap.get(d.orderId) || null) : null;
        const createdDebt = await tx.debt.create({
          data: {
            tenantId,
            customerId: mappedCustId,
            orderId: mappedOrdId,
            amount: Number(d.amount) || 0,
            remaining: Number(d.remaining) || 0,
            status: d.status || 'Belum Lunas',
            dueDate: d.dueDate ? new Date(d.dueDate) : null,
            notes: d.notes || null,
            createdAt: d.createdAt ? new Date(d.createdAt) : new Date()
          }
        }).catch(() => null);
        if (createdDebt && d.id !== undefined) {
          debtMap.set(d.id, createdDebt.id);
        }
      }
      if (Array.isArray(data.debtPayments)) {
        for (const dp of data.debtPayments) {
          const mappedDebtId = debtMap.get(dp.debtId);
          if (!mappedDebtId) continue;
          const safeUserId = (dp.userId && validTenantUserIds.has(Number(dp.userId))) ? Number(dp.userId) : userId;
          await tx.debtPayment.create({
            data: {
              tenantId,
              debtId: mappedDebtId,
              amountPaid: Number(dp.amountPaid) || 0,
              paymentMethod: dp.paymentMethod || 'Tunai',
              userId: safeUserId,
              createdAt: dp.createdAt ? new Date(dp.createdAt) : new Date()
            }
          }).catch(() => null);
        }
      }
    }

    // j. If FULL_OVERWRITE: Restore CashFlows
    let restoredCashFlowsCount = 0;
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.cashFlows)) {
      for (const cf of data.cashFlows) {
        await tx.cashFlow.create({
          data: {
            tenantId,
            type: cf.type || 'Pemasukan',
            category: cf.category || 'Operasional',
            amount: Number(cf.amount) || 0,
            description: cf.description || '-',
            userId: userId,
            date: cf.date ? new Date(cf.date) : new Date(),
            cashPocket: cf.cashPocket || 'KAS_OPERASIONAL',
            status: cf.status || 'APPROVED'
          }
        });
        restoredCashFlowsCount++;
      }
    }

    // k. If FULL_OVERWRITE: Restore Shifts
    let restoredShiftsCount = 0;
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.shifts)) {
      for (const sh of data.shifts) {
        await tx.shift.create({
          data: {
            tenantId,
            userId: userId,
            waktuBuka: sh.waktuBuka ? new Date(sh.waktuBuka) : new Date(),
            waktuTutup: sh.waktuTutup ? new Date(sh.waktuTutup) : null,
            saldoAwal: Number(sh.saldoAwal) || 0,
            saldoSistem: sh.saldoSistem ? Number(sh.saldoSistem) : null,
            saldoElektronik: sh.saldoElektronik ? Number(sh.saldoElektronik) : null,
            saldoFisikLaci: sh.saldoFisikLaci ? Number(sh.saldoFisikLaci) : null,
            selisih: sh.selisih ? Number(sh.selisih) : null,
            status: sh.status || 'Closed'
          }
        });
        restoredShiftsCount++;
      }
    }

    // l. If FULL_OVERWRITE: Restore Bengkel Transactions (WorkOrders, Parts, Services, Invoices, Returns, Payouts, Defecta, SupplierInvoices)
    let restoredWorkOrdersCount = 0;
    const workOrderMap = new Map<string, string>();
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.workOrders)) {
      for (const wo of data.workOrders) {
        const newVehicleId = wo.vehicleId ? (vehicleMap.get(wo.vehicleId) || null) : null;
        const newCustomerId = wo.customerId ? (customerMap.get(wo.customerId) || null) : null;
        const safeMechanicId = (wo.mechanicId && validTenantUserIds.has(Number(wo.mechanicId))) ? Number(wo.mechanicId) : null;
        const createdWo = await tx.workOrder.create({
          data: {
            tenantId,
            spkNumber: wo.spkNumber,
            customerId: newCustomerId,
            vehicleId: newVehicleId,
            vehiclePlate: wo.vehiclePlate || null,
            vehicleBrand: wo.vehicleBrand || null,
            vehicleModel: wo.vehicleModel || null,
            vehicleType: wo.vehicleType || 'MOTOR',
            odometer: wo.odometer ? Number(wo.odometer) : null,
            fuelLevel: wo.fuelLevel || null,
            complaint: wo.complaint || null,
            diagnosis: wo.diagnosis || null,
            notes: wo.notes || null,
            status: wo.status || 'DONE',
            priceTier: wo.priceTier || 'UMUM',
            mechanicId: safeMechanicId,
            mechanicName: wo.mechanicName || null,
            totalServices: Number(wo.totalServices) || 0,
            totalParts: Number(wo.totalParts) || 0,
            discount: Number(wo.discount) || 0,
            taxAmount: Number(wo.taxAmount) || 0,
            totalAmount: Number(wo.totalAmount) || 0,
            paidAmount: Number(wo.paidAmount) || 0,
            completedAt: wo.completedAt ? new Date(wo.completedAt) : null,
            deliveredAt: wo.deliveredAt ? new Date(wo.deliveredAt) : null,
            cancelledAt: wo.cancelledAt ? new Date(wo.cancelledAt) : null,
            cancelReason: wo.cancelReason || null,
            createdAt: wo.createdAt ? new Date(wo.createdAt) : new Date()
          }
        });
        workOrderMap.set(wo.id, createdWo.id);
        restoredWorkOrdersCount++;
      }

      if (Array.isArray(data.workOrderParts)) {
        for (const part of data.workOrderParts) {
          const newWoId = workOrderMap.get(part.workOrderId);
          // Jangan kaitkan sparepart manual (productId null) ke produk acak
          const newProdId = part.productId ? (productMap.get(part.productId) || null) : null;
          if (newWoId) {
            await tx.workOrderPart.create({
              data: {
                tenantId,
                workOrderId: newWoId,
                productId: newProdId,
                partName: part.partName || 'Sparepart',
                partCode: part.partCode || null,
                price: Number(part.price || part.sellPrice) || 0,
                buyPrice: Number(part.buyPrice) || 0,
                qty: Number(part.qty) || 1,
                subtotal: Number(part.subtotal) || 0,
                stockDeducted: Boolean(part.stockDeducted)
              }
            });
          }
        }
      }

      if (Array.isArray(data.workOrderServices)) {
        for (const svc of data.workOrderServices) {
          const newWoId = workOrderMap.get(svc.workOrderId);
          if (newWoId) {
            const newStId = svc.serviceTypeId ? (serviceTypeMap.get(svc.serviceTypeId) || null) : null;
            const safeSvcMechId = (svc.mechanicId && validTenantUserIds.has(Number(svc.mechanicId))) ? Number(svc.mechanicId) : null;
            await tx.workOrderService.create({
              data: {
                tenantId,
                workOrderId: newWoId,
                serviceTypeId: newStId,
                serviceName: svc.serviceName || 'Jasa Servis',
                vehicleType: svc.vehicleType || 'MOTOR',
                price: Number(svc.price) || 0,
                qty: Number(svc.qty) || 1,
                subtotal: Number(svc.subtotal) || 0,
                mechanicId: safeSvcMechId,
                mechanicName: svc.mechanicName || null
              }
            });
          }
        }
      }

      // Restore WorkOrderInvoices & Items
      const woInvoiceMap = new Map<string, string>();
      if (Array.isArray(data.workOrderInvoices)) {
        for (const inv of data.workOrderInvoices) {
          const mappedCustId = inv.customerId ? (customerMap.get(inv.customerId) || null) : null;
          const createdInv = await tx.workOrderInvoice.create({
            data: {
              tenantId,
              invoiceNumber: inv.invoiceNumber,
              customerId: mappedCustId,
              billingName: inv.billingName || 'Pelanggan B2B',
              billingAddress: inv.billingAddress || null,
              billingNpwp: inv.billingNpwp || null,
              subtotal: Number(inv.subtotal) || 0,
              taxRate: Number(inv.taxRate) || 0,
              taxAmount: Number(inv.taxAmount) || 0,
              totalAmount: Number(inv.totalAmount) || 0,
              paidAmount: Number(inv.paidAmount) || 0,
              dueDate: inv.dueDate ? new Date(inv.dueDate) : null,
              status: inv.status || 'DRAFT',
              notes: inv.notes || null,
              createdAt: inv.createdAt ? new Date(inv.createdAt) : new Date()
            }
          }).catch(() => null);
          if (createdInv && inv.id) woInvoiceMap.set(inv.id, createdInv.id);
        }
      }
      if (Array.isArray(data.workOrderInvoiceItems)) {
        for (const item of data.workOrderInvoiceItems) {
          const newInvId = woInvoiceMap.get(item.invoiceId);
          const newWoId = workOrderMap.get(item.workOrderId);
          if (newInvId && newWoId) {
            await tx.workOrderInvoiceItem.create({
              data: {
                tenantId,
                invoiceId: newInvId,
                workOrderId: newWoId,
                amount: Number(item.amount) || 0
              }
            }).catch(() => null);
          }
        }
      }

      // Restore WorkOrderReturns & Items
      const woReturnMap = new Map<string, string>();
      if (Array.isArray(data.workOrderReturns)) {
        for (const ret of data.workOrderReturns) {
          const newWoId = workOrderMap.get(ret.workOrderId);
          if (!newWoId) continue;
          const safeHandler = (ret.handledBy && validTenantUserIds.has(Number(ret.handledBy))) ? Number(ret.handledBy) : userId;
          const createdRet = await tx.workOrderReturn.create({
            data: {
              tenantId,
              workOrderId: newWoId,
              type: ret.type || 'PART_RETURN_STOCK',
              reason: ret.reason || '-',
              handledBy: safeHandler,
              refundAmount: Number(ret.refundAmount) || 0,
              createdAt: ret.createdAt ? new Date(ret.createdAt) : new Date()
            }
          }).catch(() => null);
          if (createdRet && ret.id) woReturnMap.set(ret.id, createdRet.id);
        }
      }
      if (Array.isArray(data.workOrderReturnItems)) {
        for (const ri of data.workOrderReturnItems) {
          const newRetId = woReturnMap.get(ri.returnId);
          if (!newRetId) continue;
          const newProdId = ri.productId ? (productMap.get(ri.productId) || null) : null;
          await tx.workOrderReturnItem.create({
            data: {
              tenantId,
              returnId: newRetId,
              partName: ri.partName || 'Sparepart',
              productId: newProdId,
              qty: Number(ri.qty) || 1,
              unitPrice: Number(ri.unitPrice) || 0,
              subtotal: Number(ri.subtotal) || 0,
              stockRestored: Boolean(ri.stockRestored)
            }
          }).catch(() => null);
        }
      }

      // Restore CommissionPayouts
      if (Array.isArray(data.commissionPayouts)) {
        for (const cp of data.commissionPayouts) {
          const newMechProfileId = mechanicProfileMap.get(cp.mechanicId);
          if (!newMechProfileId) continue;
          const safePaidBy = (cp.paidById && validTenantUserIds.has(Number(cp.paidById))) ? Number(cp.paidById) : userId;
          await tx.commissionPayout.create({
            data: {
              tenantId,
              mechanicId: newMechProfileId,
              period: cp.period || new Date().toISOString().slice(0, 7),
              amount: Number(cp.amount) || 0,
              paidById: safePaidBy,
              notes: cp.notes || null,
              createdAt: cp.createdAt ? new Date(cp.createdAt) : new Date()
            }
          }).catch(() => null);
        }
      }

      // Restore PartRequests (Defecta)
      if (Array.isArray(data.partRequests)) {
        for (const pr of data.partRequests) {
          const newProdId = pr.productId ? (productMap.get(pr.productId) || null) : null;
          await tx.partRequest.create({
            data: {
              tenantId,
              productId: newProdId,
              partName: pr.partName || 'Sparepart',
              brand: pr.brand || null,
              vehicleType: pr.vehicleType || 'MOTOR',
              requestedQty: Number(pr.requestedQty) || 1,
              notes: pr.notes || null,
              customerName: pr.customerName || null,
              customerPhone: pr.customerPhone || null,
              status: pr.status || 'PENDING',
              targetPurchaseDate: pr.targetPurchaseDate ? new Date(pr.targetPurchaseDate) : null,
              createdAt: pr.createdAt ? new Date(pr.createdAt) : new Date()
            }
          }).catch(() => null);
        }
      }

      // Restore SupplierInvoices, Items & Payments
      const supInvMap = new Map<string, string>();
      if (Array.isArray(data.supplierInvoices)) {
        for (const si of data.supplierInvoices) {
          const newSupId = supplierMap.get(si.supplierId);
          if (!newSupId) continue;
          const createdSi = await tx.supplierInvoice.create({
            data: {
              tenantId,
              supplierId: newSupId,
              invoiceNumber: si.invoiceNumber,
              invoiceDate: si.invoiceDate ? new Date(si.invoiceDate) : new Date(),
              paymentTerm: si.paymentTerm || 'NET_30',
              dueDate: si.dueDate ? new Date(si.dueDate) : new Date(),
              subtotal: Number(si.subtotal) || 0,
              taxAmount: Number(si.taxAmount) || 0,
              totalAmount: Number(si.totalAmount) || 0,
              paidAmount: Number(si.paidAmount) || 0,
              remainingAmount: Number(si.remainingAmount) || 0,
              status: si.status || 'UNPAID',
              notes: si.notes || null,
              receivedBy: si.receivedBy || null,
              proofImageUrl: si.proofImageUrl || null,
              createdAt: si.createdAt ? new Date(si.createdAt) : new Date()
            }
          }).catch(() => null);
          if (createdSi && si.id) supInvMap.set(si.id, createdSi.id);
        }
      }
      if (Array.isArray(data.supplierInvoiceItems)) {
        for (const sit of data.supplierInvoiceItems) {
          const newSiId = supInvMap.get(sit.invoiceId);
          const newProdId = productMap.get(sit.productId);
          if (!newSiId || !newProdId) continue;
          await tx.supplierInvoiceItem.create({
            data: {
              tenantId,
              invoiceId: newSiId,
              productId: newProdId,
              partName: sit.partName || 'Sparepart',
              qty: Number(sit.qty) || 1,
              buyPrice: Number(sit.buyPrice) || 0,
              subtotal: Number(sit.subtotal) || 0
            }
          }).catch(() => null);
        }
      }
      if (Array.isArray(data.supplierInvoicePayments)) {
        for (const sip of data.supplierInvoicePayments) {
          const newSiId = supInvMap.get(sip.invoiceId);
          if (!newSiId) continue;
          await tx.supplierInvoicePayment.create({
            data: {
              tenantId,
              invoiceId: newSiId,
              amount: Number(sip.amount) || 0,
              paymentMethod: sip.paymentMethod || 'CASH',
              paymentDate: sip.paymentDate ? new Date(sip.paymentDate) : new Date(),
              referenceNo: sip.referenceNo || null,
              notes: sip.notes || null
            }
          }).catch(() => null);
        }
      }
    }

    // l. If FULL_OVERWRITE: Restore Retail Transactions (Delivery Orders)
    let restoredDeliveryOrdersCount = 0;
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.deliveryOrders)) {
      for (const d of data.deliveryOrders) {
        const createdDo = await tx.deliveryOrder.create({
          data: {
            tenantId,
            doNumber: d.doNumber,
            shippingAddress: d.shippingAddress || '-',
            driverName: d.driverName || null,
            vehiclePlate: d.vehiclePlate || null,
            status: d.status || 'DELIVERED',
            recipientName: d.recipientName || null,
            deliveredAt: d.deliveredAt ? new Date(d.deliveredAt) : null,
            notes: d.notes || null,
            createdAt: d.createdAt ? new Date(d.createdAt) : new Date()
          }
        });
        restoredDeliveryOrdersCount++;

        if (Array.isArray(data.deliveryOrderItems)) {
          const items = data.deliveryOrderItems.filter((it: any) => it.deliveryOrderId === d.id);
          for (const it of items) {
            await tx.deliveryOrderItem.create({
              data: {
                deliveryOrderId: createdDo.id,
                productName: it.productName || 'Barang',
                qtyShipped: Number(it.qtyShipped) || 1,
                unitName: it.unitName || 'PCS'
              }
            });
          }
        }
      }
    }

    // m. If FULL_OVERWRITE: Restore Laundry Transactions (Laundry Orders)
    let restoredLaundryOrdersCount = 0;
    if (mode === 'FULL_OVERWRITE' && Array.isArray(data.laundryOrders)) {
      for (const lo of data.laundryOrders) {
        const mappedCustId = lo.customerId ? (customerMap.get(lo.customerId) || null) : null;
        const createdLo = await tx.laundryOrder.create({
          data: {
            tenantId,
            orderNumber: lo.orderNumber,
            customerId: mappedCustId,
            customerName: lo.customerName || 'Pelanggan',
            customerPhone: lo.customerPhone || null,
            serviceCategory: lo.serviceCategory || 'KILOAN',
            serviceSpeed: lo.serviceSpeed || 'REGULAR',
            perfumeVariant: lo.perfumeVariant || 'Standar',
            rackLocation: lo.rackLocation || null,
            hangerCount: Number(lo.hangerCount) || 0,
            itemCountNotes: lo.itemCountNotes || null,
            specialNotes: lo.specialNotes || null,
            status: lo.status || 'COMPLETED',
            subtotal: Number(lo.subtotal) || 0,
            speedSurcharge: Number(lo.speedSurcharge) || 0,
            discount: Number(lo.discount) || 0,
            totalAmount: Number(lo.totalAmount) || 0,
            paidAmount: Number(lo.paidAmount) || 0,
            paymentStatus: lo.paymentStatus || 'PAID',
            paymentMethod: lo.paymentMethod || 'CASH',
            estimatedDoneAt: lo.estimatedDoneAt ? new Date(lo.estimatedDoneAt) : null,
            readyAt: lo.readyAt ? new Date(lo.readyAt) : null,
            completedAt: lo.completedAt ? new Date(lo.completedAt) : null,
            createdAt: lo.createdAt ? new Date(lo.createdAt) : new Date()
          }
        });
        restoredLaundryOrdersCount++;

        if (Array.isArray(data.laundryOrderItems)) {
          const items = data.laundryOrderItems.filter((it: any) => it.orderId === lo.id);
          for (const it of items) {
            await tx.laundryOrderItem.create({
              data: {
                orderId: createdLo.id,
                serviceName: it.serviceName || 'Layanan Laundry',
                unitType: it.unitType || 'KG',
                qty: Number(it.qty) || 1,
                pricePerUnit: Number(it.pricePerUnit) || 0,
                subtotal: Number(it.subtotal) || 0,
                notes: it.notes || null
              }
            });
          }
        }
      }
    }

    return {
      categoriesCount: categoryMap.size,
      ingredientsCount: ingredientMap.size,
      productsCount: productMap.size,
      recipesCount: restoredRecipesCount,
      tablesCount: restoredTablesCount,
      customersCount: restoredCustomersCount,
      ordersCount: restoredOrdersCount,
      cashFlowsCount: restoredCashFlowsCount,
      shiftsCount: restoredShiftsCount,
      // Multi-Vertical stats:
      workOrdersCount: restoredWorkOrdersCount,
      vehiclesCount: restoredVehiclesCount,
      serviceTypesCount: restoredServiceTypesCount,
      productUomsCount: restoredProductUomsCount,
      deliveryOrdersCount: restoredDeliveryOrdersCount,
      laundryOrdersCount: restoredLaundryOrdersCount
    };
  }, {
    maxWait: 20000,
    timeout: 90000
  });
}

/**
 * POST /api/tenant-reset/rollback
 * Mengembalikan toko ke kondisi darurat tepat sebelum restore terakhir dijalankan
 */
router.post('/rollback', authenticateToken, requireRole('SUPERADMIN', 'OWNER'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.id;
    const { password } = req.body;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.' });
    }

    const userRole = (req.user?.role || '').toUpperCase();
    if (userRole !== 'OWNER' && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Akun Owner yang berhak melakukan rollback darurat.' });
    }

    const cached = await getEphemeralJson<{ snapshot: any; timestamp: string }>(getSnapshotKey(tenantId));
    if (!cached || !cached.snapshot) {
      return res.status(404).json({ error: 'Tidak ada snapshot darurat pra-pemulihan yang tersimpan untuk toko ini.' });
    }

    if (!password) {
      return res.status(400).json({ error: 'Kata sandi akun Owner wajib diisi untuk konfirmasi Rollback.' });
    }
    const isAuthValid = await verifyUserSecurityCredentials(userId, password);
    if (!isAuthValid) {
      return res.status(401).json({ error: 'Kata sandi akun Owner salah. Rollback dibatalkan.' });
    }

    // Re-run actual restore using the emergency snapshot
    const emergencyPayload = cached.snapshot;
    await deleteEphemeralKey(getSnapshotKey(tenantId));

    const rollbackData = emergencyPayload.data || emergencyPayload;
    const restoredStats = await executeTenantRestoreTransaction(tenantId, userId, rollbackData, 'FULL_OVERWRITE');

    await AuditLogger.log({
      tenantId,
      action: 'DATA_ROLLBACK',
      resource: 'SETTINGS',
      description: `Rollback data darurat pra-pemulihan berhasil dijalankan (${restoredStats.productsCount} produk, ${restoredStats.ordersCount} pesanan).`,
      severity: 'CRITICAL'
    }, req);

    res.json({
      success: true,
      message: 'Rollback darurat berhasil! Kondisi toko telah dipulihkan ke saat sebelum restore.',
      stats: restoredStats
    });
  } catch (error: any) {
    console.error('[Tenant Rollback Error]', error);
    res.status(500).json({ error: error?.message || 'Gagal melakukan rollback data' });
  }
});

/**
 * GET /api/tenant-reset/export
 * Ekspor mandiri seluruh data tenant (Katalog, Resep, Bahan Baku, Meja, Pesanan, Kas, Shift, Pengaturan)
 * dalam format JSON standar backup. Tetap dapat diakses meskipun masa langganan sedang Read-Only.
 */
router.get('/export', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const userRole = (req.user?.role || '').toUpperCase();
    if (!['ADMIN', 'OWNER', 'MANAGER'].includes(userRole) && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Owner / Manajer yang berhak mengekspor data lengkap toko.' });
    }

    const snapshot = await captureTenantStateSnapshot(tenantId);

    await AuditLogger.log({
      tenantId,
      action: 'TENANT_DATA_EXPORT',
      resource: 'SETTINGS',
      description: `Owner/Manajer mengekspor cadangan lengkap data tenant (${snapshot.data.products?.length || 0} produk, ${snapshot.data.orders?.length || 0} transaksi).`,
      severity: 'INFO'
    }, req);

    return res.json({
      success: true,
      ...snapshot
    });
  } catch (error: any) {
    console.error('[Tenant Export Error]', error);
    return res.status(500).json({ error: error?.message || 'Gagal mengekspor data tenant.' });
  }
});

/**
 * POST /api/tenant-reset/delete-account
 * Hak tenant untuk menghapus seluruh data bisnisnya secara mandiri & menonaktifkan akun (Right to Erasure).
 */
router.post('/delete-account', authenticateToken, requireRole('SUPERADMIN', 'OWNER'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.id;
    const { confirmation, password } = req.body;

    if (!tenantId || !userId) {
      return res.status(400).json({ error: 'Sesi login tidak valid atau tenant ID tidak ditemukan.' });
    }

    const userRole = (req.user?.role || '').toUpperCase();
    if (userRole !== 'OWNER' && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Pemilik (Owner) yang dapat menghapus akun dan seluruh data bisnis.' });
    }

    if (confirmation !== 'HAPUS-AKUN-PERMANEN') {
      return res.status(400).json({
        error: 'Teks konfirmasi tidak sesuai. Ketik "HAPUS-AKUN-PERMANEN" dengan huruf kapital untuk mengonfirmasi penghapusan.'
      });
    }

    if (!password) {
      return res.status(400).json({ error: 'Kata sandi akun Owner wajib diisi untuk konfirmasi penghapusan akun.' });
    }

    const isAuthValid = await verifyUserSecurityCredentials(userId, password);
    if (!isAuthValid) {
      return res.status(401).json({ error: 'Kata sandi akun Owner salah. Penghapusan akun dibatalkan.' });
    }

    await prisma.$transaction(async (tx) => {
      // 1. Order & Payment transactions
      const orders = await tx.order.findMany({ where: { tenantId }, select: { id: true } });
      const orderIds = orders.map(o => o.id);
      if (orderIds.length > 0) {
        await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
        await tx.paymentTransaction.deleteMany({ where: { orderId: { in: orderIds } } });
      }
      await tx.order.deleteMany({ where: { tenantId } });
      await tx.cashFlow.deleteMany({ where: { tenantId } });
      await tx.shift.deleteMany({ where: { tenantId } });
      await tx.attendance.deleteMany({ where: { tenantId } });
      await tx.leaveRequest.deleteMany({ where: { tenantId } });
      await tx.employeeLoan.deleteMany({ where: { tenantId } });
      await tx.employeeDocument.deleteMany({ where: { tenantId } });
      await tx.employeeDocumentTemplate.deleteMany({ where: { tenantId } });
      await tx.reservation.deleteMany({ where: { tenantId } });
      await tx.debtPayment.deleteMany({ where: { tenantId } });
      await tx.debt.deleteMany({ where: { tenantId } });
      await tx.pointLog.deleteMany({ where: { tenantId } });
      await tx.voucher.deleteMany({ where: { tenantId } });
      await tx.kitchenChecklist.deleteMany({ where: { tenantId } });
      await tx.shiftHandover.deleteMany({ where: { tenantId } });

      // 2. Bengkel vertical — seluruh 15 tabel child -> parent (UU PDP Right to Erasure & anti P2003 Restrict)
      await tx.commissionPayout.deleteMany({ where: { tenantId } });
      await tx.workOrderInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.workOrderInvoice.deleteMany({ where: { tenantId } });
      await tx.workOrderReturnItem.deleteMany({ where: { return: { tenantId } } });
      await tx.workOrderReturn.deleteMany({ where: { tenantId } });
      await tx.workOrderPart.deleteMany({ where: { tenantId } });
      await tx.workOrderService.deleteMany({ where: { tenantId } });
      await tx.workOrder.deleteMany({ where: { tenantId } });
      await tx.partRequest.deleteMany({ where: { tenantId } });
      await tx.supplierInvoicePayment.deleteMany({ where: { tenantId } });
      await tx.supplierInvoiceItem.deleteMany({ where: { invoice: { tenantId } } });
      await tx.supplierInvoice.deleteMany({ where: { tenantId } });
      await tx.mechanicProfile.deleteMany({ where: { tenantId } });
      await tx.serviceType.deleteMany({ where: { tenantId } });
      await tx.vehicle.deleteMany({ where: { tenantId } });

      // 3. Retail, Laundry & Rental vertical entities
      await tx.deliveryOrderItem.deleteMany({ where: { deliveryOrder: { tenantId } } });
      await tx.deliveryOrder.deleteMany({ where: { tenantId } });
      await tx.productUOM.deleteMany({ where: { tenantId } });
      await tx.productPriceTier.deleteMany({ where: { tenantId } });
      await tx.laundryOrderItem.deleteMany({ where: { order: { tenantId } } });
      await tx.laundryOrder.deleteMany({ where: { tenantId } });
      await tx.rentalOrderItem.deleteMany({ where: { order: { tenantId } } });
      await tx.rentalOrder.deleteMany({ where: { tenantId } });

      // 4. Warehouse, PO & Inventory
      await tx.wasteLog.deleteMany({ where: { tenantId } });
      await tx.ingredientLog.deleteMany({ where: { tenantId } });
      await tx.warehouseInboundItem.deleteMany({ where: { inbound: { tenantId } } });
      await tx.warehouseInbound.deleteMany({ where: { tenantId } });
      await tx.warehouseRequisitionItem.deleteMany({ where: { requisition: { tenantId } } });
      await tx.warehouseRequisition.deleteMany({ where: { tenantId } });
      await tx.warehouseSaleItem.deleteMany({ where: { sale: { tenantId } } });
      await tx.warehouseSale.deleteMany({ where: { tenantId } });
      const pos = await tx.purchaseOrder.findMany({ where: { tenantId }, select: { id: true } });
      if (pos.length > 0) {
        await tx.purchaseOrderItem.deleteMany({ where: { poId: { in: pos.map(p => p.id) } } });
      }
      await tx.purchaseOrder.deleteMany({ where: { tenantId } });

      // 5. Catalog, CRM & Suppliers
      await tx.drinkModifier.deleteMany({ where: { tenantId } });
      await tx.recipeItem.deleteMany({ where: { product: { tenantId } } });
      await tx.product.deleteMany({ where: { tenantId } });
      await tx.category.deleteMany({ where: { tenantId } });
      await tx.ingredient.deleteMany({ where: { tenantId } });
      await tx.table.deleteMany({ where: { tenantId } });
      await tx.customer.deleteMany({ where: { tenantId } });
      await tx.supplier.deleteMany({ where: { tenantId } });

      // Nonaktifkan tenant & seluruh membership
      await tx.tenantMembership.updateMany({
        where: { tenantId },
        data: { status: 'SUSPENDED' }
      });
      await tx.tenant.update({
        where: { id: tenantId },
        data: { status: 'INACTIVE' }
      });
    });

    invalidateTenantCache(tenantId);

    return res.json({
      success: true,
      message: 'Seluruh data operasional bisnis Anda telah dihapus secara permanen dan akun tenant telah dinonaktifkan.'
    });
  } catch (error: any) {
    console.error('[Tenant Delete Account Error]', error);
    return res.status(500).json({ error: error?.message || 'Gagal menghapus data dan akun tenant.' });
  }
});

export default router;
