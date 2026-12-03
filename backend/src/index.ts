import 'dotenv/config';
if (!process.env.TZ) {
  process.env.TZ = 'Asia/Jakarta';
} // Connected to standalone vamos_cafe_db
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import path from 'path';
import jwt from 'jsonwebtoken';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'fs';
import { initRedis, getPubClient, getSubClient, isRedisReady, closeRedis } from './lib/redis';

import prisma from './db';
import { tenantResolverMiddleware } from './middlewares/tenantResolver';
import { securitySanitizerMiddleware } from './middlewares/securitySanitizer';
import { requireActiveTenant } from './middlewares/authMiddleware';
import { getJwtSecret, isTokenRevoked } from './utils/jwtSecret';
import { verifyTableQrToken } from './utils/publicTokens';
import { requestCorrelationMiddleware } from './utils/structuredLogger';
import authRoutes from './routes/auth';

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = getJwtSecret();

// ─── Trust Proxy: Izinkan Express membaca IP asli klien dari header Nginx ────
// WAJIB disetel jika berjalan di belakang Nginx / load balancer reverse proxy.
// Tanpa ini, seluruh request terbaca sebagai IP '127.0.0.1' sehingga rate
// limiter auth akan memblokir SEMUA kasir setelah 30 login dari IP manapun.
app.set('trust proxy', 1);

// ─── Cyber Security: Production Boot Guard ─────────────────────────────────
if (process.env.NODE_ENV === 'production') {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'super_secret_pooos_key' || process.env.JWT_SECRET.length < 32) {
    console.error('[CRITICAL SECURITY ERROR] JWT_SECRET wajib diatur dengan kunci acak aman minimal 32 karakter pada lingkungan produksi!');
    process.exit(1);
  }
}

// ─── Global Error Trapping: Cegah crash mendadak akibat unhandled promise ───
// Mencatat stack trace ke console/log file tanpa mematikan proses produksi.
process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
  console.error('[CRITICAL] Unhandled Promise Rejection:', reason?.message || reason);
  console.error('[CRITICAL] At promise:', promise);
  // Jangan process.exit() — biarkan PM2 autorestart menangani jika benar-benar fatal
});

process.on('uncaughtException', (err: Error) => {
  console.error('[CRITICAL] Uncaught Exception:', err.message);
  console.error(err.stack);
  // Untuk uncaughtException, proses JS sudah tidak dalam state yang aman —
  // lakukan graceful exit dan biarkan PM2 melakukan restart otomatis.
  process.exit(1);
});

// ─── Cyber Security: HTTP Headers & Content Security Policy ─────────────────
app.disable('x-powered-by');

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://app.sandbox.midtrans.com", "https://app.midtrans.com"],
      connectSrc: ["'self'", "ws:", "wss:", "https://app.sandbox.midtrans.com", "https://app.midtrans.com", "https://api.sandbox.midtrans.com", "https://api.midtrans.com"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      frameSrc: ["'self'", "https://app.sandbox.midtrans.com", "https://app.midtrans.com"]
    }
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  },
  frameguard: { action: 'sameorigin' },
  noSniff: true,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=()');
  next();
});

// ─── Zero-Latency POS CORS Policy ───────────────────────────────────────────
const extraAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(o => o.trim().toLowerCase())
  .filter(Boolean);

export function isAllowedProductionOrigin(origin: string): boolean {
  try {
    const parsedOrigin = new URL(origin);
    const protocol = parsedOrigin.protocol.toLowerCase();
    const hostname = parsedOrigin.hostname.toLowerCase();

    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return protocol === 'http:' || protocol === 'https:';
    }

    if (protocol !== 'https:') {
      return extraAllowedOrigins.includes(origin.trim().toLowerCase());
    }

    return Boolean(
      hostname === 'codenusa.id' ||
      hostname.endsWith('.codenusa.id') ||
      hostname === 'vamospool.id' ||
      hostname.endsWith('.vamospool.id') ||
      extraAllowedOrigins.some(allowed => hostname === allowed || origin.trim().toLowerCase() === allowed)
    );
  } catch {
    return false;
  }
}

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Izinkan non-browser client / mobile app native (no Origin header)
    if (!origin) return callback(null, true);

    if (
      origin.startsWith('capacitor://localhost') ||
      origin.startsWith('ionic://localhost') ||
      origin === 'http://localhost' ||
      process.env.NODE_ENV !== 'production'
    ) {
      return callback(null, true);
    }

    if (isAllowedProductionOrigin(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`Origin '${origin}' tidak diizinkan oleh kebijakan CORS produksi.`), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-tenant-id', 'x-outlet-id', 'x-requested-with', 'x-confirm-backup']
};

app.use(cors(corsOptions));

// ─── Standard Body Parser (Ultra-Lightweight) ──────────────────────────────
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// ─── Structured Request Logger & Correlation ID ─────────────────────────────
app.use(requestCorrelationMiddleware);

// ─── Input Sanitization Middleware (Anti-XSS & Prototype Pollution) ─────────
app.use(securitySanitizerMiddleware);

// ─── Fast POS Tenant Context Resolver (0ms In-Memory Resolution) ───────────
app.use(tenantResolverMiddleware);

// Rate Limiter: Anti-Brute Force on Auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit
  max: 30, // Maksimal 30 request per IP per 15 menit
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan login / PIN dari IP ini. Akses dibatasi sementara 15 menit demi keamanan sistem.' }
});

const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  // Kecualikan kasir terautentikasi agar tidak terblokir saat antrean transaksi padat
  skip: (req) => Boolean(req.headers.authorization),
  message: { error: 'Terlalu banyak request transaksi pembayaran. Silakan tunggu beberapa saat.' }
});

// Rate limiter khusus endpoint pembayaran publik (tanpa bypass header Authorization palsu)
const publicPaymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan pembayaran publik. Silakan coba lagi setelah beberapa saat.' }
});

const analyticsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak request analisis data. Silakan tunggu beberapa saat.' }
});

const publicDineInLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak request ke layanan mandiri meja. Silakan coba lagi setelah beberapa saat.' }
});

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan unggah berkas. Silakan coba lagi setelah beberapa saat.' }
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/switch-pin', authLimiter);
app.use('/api/auth/qr-login', authLimiter);
app.use('/api/auth/request-otp', authLimiter);
app.use('/api/auth/verify-otp', authLimiter);
app.use('/api/auth/register-tenant', authLimiter);
app.use('/api/auth/refresh', authLimiter);
app.use('/api/users/accept-invite', authLimiter);
app.use('/api/attendance/clock', authLimiter);
app.use('/api/upload', uploadLimiter);
app.use('/api/payments/pos/charge-order', paymentLimiter);
app.use('/api/analytics', analyticsLimiter);
app.use('/api/bengkel/reports', analyticsLimiter);
app.use('/api/orders/dinein', publicDineInLimiter);
app.use('/api/tables/public', publicDineInLimiter);
app.use('/api/products/public', publicDineInLimiter);
app.use('/api/public/invoice', publicDineInLimiter);
app.use('/api/invoice', publicDineInLimiter);
app.use('/api/tracking/public', publicDineInLimiter);
app.use('/api/payments/public/charge-dinein', publicPaymentLimiter);
app.use('/api/payments/public/generate-qris', publicPaymentLimiter);

const uploadDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
// ─── Path Traversal Protection for Static Upload Files ───────────────────────
// Mencegah akses `GET /uploads/../../etc/passwd` atau ekstensi berbahaya.
// File diakses secara publik tapi sudah ter-isolasi per tenant (uploads/tenants/{tenantId}/).
app.use('/uploads', (req: Request, res: Response, next: NextFunction) => {
  const normalizedPath = path.normalize(req.path);
  // Blokir path traversal
  if (normalizedPath.includes('..') || normalizedPath.includes('\0')) {
    return res.status(400).json({ error: 'Invalid file path.' });
  }
  // Blokir ekstensi berbahaya (script, executable, HTML/SVG/XML anti stored-XSS)
  const ext = path.extname(normalizedPath).toLowerCase();
  const BLOCKED_EXTENSIONS = ['.exe', '.sh', '.bat', '.cmd', '.php', '.py', '.rb', '.js', '.ts', '.env', '.sql', '.svg', '.html', '.htm', '.xhtml', '.xml'];
  if (BLOCKED_EXTENSIONS.includes(ext)) {
    return res.status(403).json({ error: 'Akses file ini tidak diizinkan.' });
  }
  next();
}, express.static(uploadDir, {
  dotfiles: 'ignore',
  maxAge: '1d',
  fallthrough: false
}));

// ─── Public Downloads Route for Compiled Standalone APK / EXE ───────────────
const releaseDir = path.resolve(process.cwd(), '..', 'release');
if (!fs.existsSync(releaseDir)) {
  fs.mkdirSync(releaseDir, { recursive: true });
}
app.use('/downloads', (req: Request, res: Response, next: NextFunction) => {
  const normalizedPath = path.normalize(req.path);
  if (normalizedPath.includes('..') || normalizedPath.includes('\0')) {
    return res.status(400).json({ error: 'Invalid file path.' });
  }
  const ext = path.extname(normalizedPath).toLowerCase();
  if (ext !== '.apk' && ext !== '.exe') {
    return res.status(403).json({ error: 'Hanya file aplikasi (.apk / .exe) yang dapat diunduh.' });
  }
  next();
}, express.static(releaseDir, {
  dotfiles: 'ignore',
  fallthrough: false
}));

// Routes
import categoryRoutes from './routes/categories';
import productRoutes from './routes/products';
import tableRoutes from './routes/tables';
import orderRoutes from './routes/orders';
import kdsRoutes from './routes/kds';
import attendanceRoutes from './routes/attendance';
import cashflowRoutes from './routes/cashflow';
import reservationRoutes from './routes/reservations';
import analyticsRoutes from './routes/analytics';
import shiftsRoutes from './routes/shifts';
import customerRoutes from './routes/customers';
import settingsRoutes from './routes/settings';
import usersRoutes from './routes/users';
import ingredientRoutes from './routes/ingredients';
import recipeRoutes from './routes/recipes';
import supplierRoutes from './routes/suppliers';
import purchaseOrderRoutes from './routes/purchaseOrders';
import printerRoutes from './routes/printer';
import debtsRoutes from './routes/debts';
import uploadRoutes from './routes/upload';
import databaseRoutes from './routes/database';
import tenantResetRoutes from './routes/tenantReset';
import warehouseRoutes from './routes/warehouse';
import employeeLoansRoutes from './routes/employeeLoans';
import vouchersRoutes from './routes/vouchers';
import featureRoutes from './routes/features';
import paymentRoutes from './routes/payments';
import auditLogsRoutes from './routes/auditLogs';
import healthRoutes from './routes/health';
import wasteRoutes from './routes/waste';
import recycleBinRoutes from './routes/recycleBin';
import { requireFeature } from './middlewares/featureMiddleware';

import supportRoutes from './routes/support';
import manifestRoutes from './routes/manifest';
import publicBrandingRoutes from './routes/publicBranding';
import devicePairingRoutes from './routes/devicePairing';
import bengkelRoutes from './routes/bengkel';
import retailRoutes from './routes/retail';
import laundryRoutes from './routes/laundry';
import rentalRoutes from './routes/rental';
import whatsappRoutes from './routes/whatsapp';
import hrDocumentsRoutes from './routes/hrDocuments';
import outletsRoutes from './routes/outlets';
import tenantsRoutes from './routes/tenants';
import platformAdminRoutes from './routes/platformAdmin';
import fastProvisioningRoutes from './routes/fastProvisioning';
import publicInvoiceRoutes from './routes/publicInvoice';
import aiMenuRoutes from './routes/aiMenu';
import syncRoutes from './routes/sync';
import trackingRoutes from './routes/tracking';
import { whatsAppManager } from './services/WhatsAppManager';

app.use('/api/tracking', trackingRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/public/invoice', publicInvoiceRoutes);
app.use('/api/invoice', publicInvoiceRoutes);
app.use('/api/health', healthRoutes);
app.get('/api/public/legal/privacy', (_req: Request, res: Response) => {
  res.json({
    title: 'Kebijakan Privasi & Pelindungan Data Pribadi (UU PDP No. 27 Tahun 2022)',
    effectiveDate: '2026-11-18',
    controller: 'PT Codenusa Digital Platform (Penyedia Layanan SaaS POS)',
    tenantRole: 'Setiap Kafe/UMKM bertindak sebagai Pengendali Data Pelanggan masing-masing dengan isolasi data per tenant.',
    dataCollected: [
      'Identitas bisnis & akun pengelola (nama usaha, slug, nomor WhatsApp/email, role staf).',
      'Data operasional kafe (menu, stok bahan baku, meja, reservasi, transaksi kasir, absensi staf).',
      'Log audit aktivitas sensitif (login/logout, void, refund, ubah harga, tutup shift) dengan sensor otomatis data kredensial.'
    ],
    dataSubjectRights: [
      'Hak akses & portabilitas: Tenant dapat mengekspor seluruh datanya (CSV/JSON) melalui GET /api/tenant-reset/export.',
      'Hak penghapusan (Right to Erasure): Tenant Owner dapat menghapus seluruh data bisnisnya secara mandiri melalui POST /api/tenant-reset/delete-account.'
    ],
    securityMeasures: [
      'Enkripsi password satu arah (bcrypt), pemisahan sesi JWT + token revocation saat logout, rate-limiting anti-brute force, HTTPS/HSTS, serta backup harian terenkripsi AES-256.'
    ]
  });
});
app.use('/api/public-branding', publicBrandingRoutes);
app.use('/api/outlets', outletsRoutes);
app.use('/api/hr-documents', hrDocumentsRoutes);
app.use('/api/bengkel', bengkelRoutes);
app.use('/api/retail', retailRoutes);
app.use('/api/laundry', laundryRoutes);
app.use('/api/rental', rentalRoutes);
app.use('/api/recycle-bin', recycleBinRoutes);
app.use('/api/devices', devicePairingRoutes);
app.get('/api/app/version', (_req, res) => {
  res.json({
    appName: 'CodePOS Universal Tablet',
    appVersion: '2.5.0',
    minRequiredVersion: '1.0.0',
    serverTimestamp: new Date().toISOString(),
    liveUpdateEnabled: true,
    latestBundleHash: 'v2.5.0-universal-mesh',
    changelog: [
      'Universal Tablet Architecture with Zero Rebuilds',
      'Global HID Barcode Scanner with <45ms burst detection',
      'Bluetooth ESC/POS Auto-Reconnect & RJ11 Cash Drawer Kick',
      'Network LAN Port 9100 Kitchen Ticket Relay',
      'Cryptographic 6-digit Device Pairing & Atomic Multi-Tenant Storage Wipe'
    ]
  });
});
app.use('/api', manifestRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/tenants', tenantsRoutes);
app.use('/api/features', featureRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/audit-logs', auditLogsRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/products', productRoutes);
app.use('/api/tables', tableRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/vouchers', vouchersRoutes);
app.use('/api/kds', kdsRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/cashflow', cashflowRoutes);
app.use('/api/reservations', reservationRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/shifts', shiftsRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/ingredients', ingredientRoutes);
app.use('/api/recipes', recipeRoutes);
app.use('/api/waste', wasteRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/purchase-orders', purchaseOrderRoutes);
app.use('/api/printer', printerRoutes);
app.use('/api/debts', debtsRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/database', databaseRoutes);
app.use('/api/tenant-reset', tenantResetRoutes);
app.use('/api/warehouse', warehouseRoutes);
app.use('/api/employee-loans', employeeLoansRoutes);
app.use('/api/platform-admin', platformAdminRoutes);
app.use('/api/fast-provisioning', fastProvisioningRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/ai-menu', aiMenuRoutes);

// Error handling
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal Server Error' });
});

// ─── HTTP Server + Socket.IO (Multi-Tenant Scoped) ──────────────────────────
const httpServer = createServer(app);

export const io = new SocketIOServer(httpServer, {
  cors: {
    // Production: hanya izinkan domain resmi CodePOS & custom domain tenant terdaftar
    // Development: longgar agar mudah debug dari localhost berbagai port
    origin: process.env.NODE_ENV === 'production'
      ? [
          'https://codenusa.id',
          /\.codenusa\.id$/,
          'https://vamospool.id',
          /\.vamospool\.id$/,
          ...(process.env.ALLOWED_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean)
        ]
      : '*',
    methods: ['GET', 'POST'],
    credentials: true
  }
});

app.set('io', io);

// ─── Socket.IO Redis Adapter Setup (Horizontal Cluster Mesh) ────────────────
(async () => {
  try {
    const { ready, latencyMs } = await initRedis();
    if (ready) {
      const pubClient = getPubClient();
      const subClient = getSubClient();
      if (pubClient && subClient) {
        io.adapter(createAdapter(pubClient, subClient));
        console.log(`[Socket.IO] Redis Adapter terpasang — event mesh multi-process aktif (Latency: ${latencyMs}ms).`);
      }
    } else {
      console.log('[Socket.IO] Menggunakan In-Memory Adapter (Standalone / Dev mode).');
    }
  } catch (err: any) {
    console.warn('[Socket.IO] Gagal memasang Redis adapter, fallback ke In-Memory:', err.message);
  }
})();

// ─── Register BullMQ Background Workers (Sync, WA, Reports) ─────────────────
import { registerSyncWorker } from './workers/syncWorker';
import { registerWhatsAppWorker } from './workers/waWorker';
import { registerReportWorker } from './workers/reportWorker';
import { queueManager } from './queues/queueManager';

registerSyncWorker();
registerWhatsAppWorker();
registerReportWorker();

export interface SocketAuthResult {
  authenticated: boolean;
  tenantId: string | null;
  outletId: string | null;
  reason?: string;
}

/**
 * Verifies a Socket.IO handshake JWT: rejects revoked tokens, rejects REFRESH tokens,
 * and ensures the tenant is not SUSPENDED or INACTIVE.
 */
export async function authenticateSocketToken(authToken?: string | null): Promise<SocketAuthResult> {
  if (!authToken || typeof authToken !== 'string') {
    return { authenticated: false, tenantId: null, outletId: null, reason: 'NO_TOKEN' };
  }
  try {
    if (await isTokenRevoked(authToken)) {
      return { authenticated: false, tenantId: null, outletId: null, reason: 'TOKEN_REVOKED' };
    }
    const decoded: any = jwt.verify(authToken, JWT_SECRET);
    if (!decoded || decoded.tokenType === 'REFRESH') {
      return { authenticated: false, tenantId: null, outletId: null, reason: 'INVALID_TOKEN_TYPE' };
    }

    const isSuper = Boolean(decoded.isPlatformAdmin || String(decoded.role || '').toUpperCase() === 'SUPERADMIN');
    const tenantId: string | null = decoded.tenantId || null;
    const outletId: string | null = decoded.outletId || null;

    if (tenantId && !isSuper) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { status: true }
      });
      if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
        return { authenticated: false, tenantId: null, outletId: null, reason: 'TENANT_BLOCKED' };
      }
    }

    return { authenticated: Boolean(tenantId || isSuper), tenantId, outletId };
  } catch {
    return { authenticated: false, tenantId: null, outletId: null, reason: 'INVALID_TOKEN' };
  }
}

io.on('connection', async (socket) => {
  // Hanya bergabung ke room tenant jika Access Token JWT valid, belum dicabut, bukan Refresh Token, dan tenant aktif
  const rawToken = socket.handshake.auth?.token || socket.handshake.query?.token;
  const authToken = typeof rawToken === 'string' ? rawToken : null;
  const authResult = await authenticateSocketToken(authToken);

  if (authResult.authenticated && authResult.tenantId) {
    socket.join(`tenant:${authResult.tenantId}`);
    if (authResult.outletId) {
      socket.join(`outlet:${authResult.outletId}`);
    }
    console.log(`[Socket.IO] Client connected: ${socket.id} -> Room: tenant:${authResult.tenantId}, outlet:${authResult.outletId || 'all'}`);
  } else {
    socket.join('unauthenticated');
    if (authResult.reason === 'TOKEN_REVOKED' || authResult.reason === 'TENANT_BLOCKED') {
      socket.emit('auth:rejected', { code: authResult.reason });
    }
    console.log(`[Socket.IO] Unauthenticated Client connected: ${socket.id} -> Room: unauthenticated (${authResult.reason || 'GUEST'})`);
  }

  // Room publik meja QR terverifikasi (HMAC signed tableToken) agar pelanggan Dine-In menerima stock sync & order:paid real-time
  socket.on('join:dinein', (payload: any) => {
    const tokenStr = typeof payload === 'string' ? payload : payload?.tableToken;
    if (!tokenStr || typeof tokenStr !== 'string') return;
    const verified = verifyTableQrToken(tokenStr);
    if (!verified) {
      socket.emit('dinein:error', { code: 'INVALID_TABLE_TOKEN', error: 'Token QR meja tidak valid.' });
      return;
    }
    socket.join(`dinein:${verified.tenantId}`);
    socket.join(`dinein:${verified.tenantId}:table:${verified.tableId}`);
    socket.emit('dinein:joined', { tableId: verified.tableId });
  });

  socket.on('join:tracking', (trackingCode: string) => {
    if (typeof trackingCode === 'string' && trackingCode.trim().length >= 6) {
      const room = `tracking:${trackingCode.trim().toUpperCase()}`;
      socket.join(room);
      console.log(`[Socket.IO] Tracking client ${socket.id} joined ${room}`);
    }
  });

  socket.on('disconnect', () => {
    console.log(`[Socket.IO] Client disconnected: ${socket.id}`);
  });
});

/**
 * Helper to emit real-time events to a specific tenant room only
 */
export function emitToTracking(trackingCode: string, event: string, data: any) {
  if (trackingCode) {
    io.to(`tracking:${trackingCode.toUpperCase()}`).emit(event, data);
  }
}

export function emitToTenant(tenantId: string, event: string, data: any) {
  io.to(`tenant:${tenantId}`).emit(event, data);

  // Teruskan event publik aman ke room meja Dine-In terverifikasi (tanpa membocorkan data internal kasir/finansial)
  if (event === 'menu:stock_sync' || event === 'product:sold_out') {
    io.to(`dinein:${tenantId}`).emit(event, data);
  } else if (event === 'order:paid' && data?.tableId) {
    io.to(`dinein:${tenantId}:table:${data.tableId}`).emit('order:paid', {
      orderId: data.orderId,
      orderNumber: data.orderNumber,
      tableId: data.tableId,
      status: 'Paid'
    });
  }
}

/**
 * Helper to emit real-time events to a specific outlet room only
 */
export function emitToOutlet(outletId: string, event: string, data: any) {
  io.to(`outlet:${outletId}`).emit(event, data);
}

import { runShiftAutoCutoff } from './routes/shifts';
import { runAttendanceAutoCutoff } from './routes/attendance';
import { runBengkelInvoiceOverdueCheck } from './routes/bengkel/invoices';

// ─── SaaS Subscription & Backup Background Automation ───────────────────────
import { subscriptionCronService } from './services/SubscriptionCronService';
import { backupCronService } from './services/BackupCronService';
import { rentalReminderCronService } from './services/RentalReminderCronService';
import { bengkelOilReminderCronService } from './services/BengkelOilReminderCronService';
import { StandaloneConfig } from './utils/standaloneConfig';
import { LocalMigrationService } from './services/LocalMigrationService';

if (require.main === module) {
  // Jika berjalan dalam Mode Standalone Offline, periksa dan migrasikan database SQLite lokal secara senyap
  if (StandaloneConfig.isStandalone()) {
    LocalMigrationService.ensureLocalDatabaseReady().catch(e => {
      console.error('[Standalone Boot] Error during local migration initialization:', e);
    });
  }

  httpServer.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
    console.log(`[Socket.IO] Ready for real-time multi-tenant connections`);

    // ─── Cron Isolation: Hanya PM2 Primary Worker (instance 0) yang menjalankan ──
    // Mencegah double-execution saat PM2 dijalankan dalam mode cluster multi-core.
    // NODE_APP_INSTANCE diinjeksi otomatis oleh PM2 untuk setiap worker process.
    const isPrimaryWorker = !process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0';

    if (isPrimaryWorker) {
      console.log('[Cron] Worker primer terdeteksi — background jobs diaktifkan.');

      // Run initial EOD, Subscription, Bengkel Overdue, Rental Reminder, and Backup check on startup
      setTimeout(async () => {
        try {
          await runShiftAutoCutoff();
          await runAttendanceAutoCutoff();
          await runBengkelInvoiceOverdueCheck();
        } catch (e) {
          console.error('[Auto-EOD Background Task Error]', e);
        }

        try {
          const rentalReminderResult = await rentalReminderCronService.runRentalReminderCycle();
          console.log('[RentalReminderCron Startup Result]', rentalReminderResult);
        } catch (e) {
          console.error('[RentalReminderCron Startup Error]', e);
        }

        try {
          const summary = await subscriptionCronService.runSubscriptionAuditCycle();
          console.log('[SubscriptionCron Startup Audit Result]', summary);
        } catch (e) {
          console.error('[SubscriptionCron Startup Error]', e);
        }

        try {
          const backupResult = await backupCronService.runDailyBackupCycle(false);
          if (backupResult.executed) {
            console.log('[BackupCron Startup Execution]', backupResult.backup?.filename);
          }
        } catch (e) {
          console.error('[BackupCron Startup Error]', e);
        }

        try {
          await whatsAppManager.autoRestoreActiveSessions();
        } catch (e) {
          console.error('[WhatsApp Startup Error]', e);
        }
      }, 5000);

      // Periodic interval (runs every 30 minutes to check auto-cutoff, subscriptions, rental reminders, and 03:00 WIB backup)
      setInterval(async () => {
        try {
          await runShiftAutoCutoff();
          await runAttendanceAutoCutoff();
          await runBengkelInvoiceOverdueCheck();
        } catch (e) {
          console.error('[Auto-EOD Periodic Error]', e);
        }

        try {
          await rentalReminderCronService.runRentalReminderCycle();
        } catch (e) {
          console.error('[RentalReminderCron Periodic Error]', e);
        }

        try {
          await bengkelOilReminderCronService.runOilReminderCycle();
        } catch (e) {
          console.error('[BengkelOilReminderCron Periodic Error]', e);
        }

        try {
          await subscriptionCronService.runSubscriptionAuditCycle();
        } catch (e) {
          console.error('[SubscriptionCron Periodic Error]', e);
        }

        try {
          await backupCronService.runDailyBackupCycle(false);
        } catch (e) {
          console.error('[BackupCron Periodic Error]', e);
        }
      }, 30 * 60 * 1000);

    } else {
      console.log(`[Cron] Worker sekunder (instance ${process.env.NODE_APP_INSTANCE}) — background jobs dilewati untuk mencegah eksekusi duplikat.`);
    }
  });

  // ─── Graceful Shutdown: Pastikan koneksi DB & HTTP tertutup rapi ─────────────
  // Dipicu saat PM2 reload, restart, stop, atau server VPS reboot.
  // Memberi kesempatan transaksi aktif untuk selesai (maksimal 10 detik).
  const gracefulShutdown = async (signal: string) => {
    console.log(`\n[Server] Menerima sinyal ${signal}. Memulai graceful shutdown...`);
    httpServer.close(async () => {
      console.log('[Server] HTTP server ditutup. Menutup koneksi database, Redis, dan Queue...');
      try {
        await queueManager.closeAll();
        await closeRedis();
        await prisma.$disconnect();
        console.log('[Server] Database, Redis, & BullMQ disconnected. Proses selesai dengan aman.');
      } catch (e) {
        console.error('[Server] Gagal menutup koneksi database/Redis/Queue:', e);
      }
      process.exit(0);
    });

    // Force kill setelah 10 detik jika server tidak juga selesai menutup koneksi
    setTimeout(() => {
      console.error('[Server] Graceful shutdown timeout (10s). Force exit.');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}


