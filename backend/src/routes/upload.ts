import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { authenticateToken, AuthRequest } from '../middlewares/authMiddleware';
import { AuditLogger } from '../services/AuditLogger';

const router = Router();

// Base upload directory
const baseUploadDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(baseUploadDir)) {
  fs.mkdirSync(baseUploadDir, { recursive: true });
}

// MIME Type to Safe Extension Mapping
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif'
};

/**
 * Inspect real binary magic bytes (file header signature) to verify authentic image format.
 * Blocks spoofed HTML/SVG/JS/PHP files disguised with image extensions or MIME types.
 */
export function detectImageMagicType(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | null {
  if (!buf || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

async function readMagicHeader(filePath: string): Promise<Buffer> {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * Sanitizes tenant ID string to prevent Directory / Path Traversal attacks.
 */
export function sanitizeTenantPath(rawTenantId?: string | null): string {
  if (!rawTenantId || typeof rawTenantId !== 'string') {
    return 'default';
  }
  // Hanya izinkan karakter alphanumeric, dash, dan underscore
  const sanitized = rawTenantId.replace(/[^a-zA-Z0-9-_]/g, '').trim();
  return sanitized.length > 0 ? sanitized : 'default';
}

// Multer Storage with Tenant Isolation
const storage = multer.diskStorage({
  destination: (req: any, _file: Express.Multer.File, cb: (error: Error | null, destination: string) => void) => {
    try {
      const tenantId = sanitizeTenantPath(req.tenantId || req.user?.tenantId);
      const tenantDir = path.join(baseUploadDir, 'tenants', tenantId);

      // Pastikan folder tenant dibuat jika belum ada
      if (!fs.existsSync(tenantDir)) {
        fs.mkdirSync(tenantDir, { recursive: true });
      }

      cb(null, tenantDir);
    } catch (err: any) {
      cb(err, baseUploadDir);
    }
  },
  filename: (_req: any, file: Express.Multer.File, cb: (error: Error | null, filename: string) => void) => {
    // Generate randomized UUID filename untuk mencegah tebakan file dan file-clobbering
    const safeExt = MIME_EXTENSION_MAP[file.mimetype.toLowerCase()] || path.extname(file.originalname).toLowerCase();
    const uniqueName = `${crypto.randomUUID()}${safeExt}`;
    cb(null, uniqueName);
  }
});

// Strict MIME Type & Extension Filter
const fileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const isMimeAllowed = Object.keys(MIME_EXTENSION_MAP).includes(file.mimetype.toLowerCase());
  const ext = path.extname(file.originalname).toLowerCase();
  const isExtAllowed = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext);

  if (isMimeAllowed && isExtAllowed) {
    cb(null, true);
  } else {
    cb(new Error('Format file tidak didukung. Hanya file gambar (JPG, PNG, WEBP, GIF) yang diizinkan.'));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024, // Maksimal 10MB
    files: 1 // Maksimal 1 file per request
  }
});

// POST /api/upload - Tenant-Isolated Secure File Upload
router.post('/', authenticateToken, (req: AuthRequest, res: Response) => {
  const verifiedTenantId = req.user?.tenantId || (req as any).tenantId;
  if (!verifiedTenantId && !req.user?.isPlatformAdmin) {
    return res.status(400).json({ error: 'Tenant context tidak tersedia untuk unggah file.', code: 'MISSING_TENANT_CONTEXT' });
  }
  upload.single('image')(req as any, res as any, async (err: any) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Ukuran file terlalu besar. Maksimal 10MB.' });
      }
      return res.status(400).json({ error: `Upload Error: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ error: err.message || 'Gagal mengunggah gambar' });
    }

    let file = (req as any).file;

    // Verifikasi magic bytes asli pada file multipart sebelum menerima unggahan
    if (file && file.path) {
      try {
        const headerBuf = await readMagicHeader(file.path);
        const detectedMime = detectImageMagicType(headerBuf);
        if (!detectedMime) {
          await fs.promises.unlink(file.path).catch(() => { });
          return res.status(400).json({
            error: 'Isi berkas bukan file gambar yang valid (verifikasi magic bytes JPG/PNG/WEBP/GIF gagal).',
            code: 'INVALID_IMAGE_MAGIC_BYTES'
          });
        }
      } catch {
        await fs.promises.unlink(file.path).catch(() => { });
        return res.status(400).json({ error: 'Gagal memverifikasi keaslian berkas gambar.', code: 'INVALID_IMAGE_MAGIC_BYTES' });
      }
    }

    // Fallback: Jika gambar dikirimkan sebagai base64 string di body (data:image/...)
    if (!file && req.body && req.body.image && typeof req.body.image === 'string') {
      const base64Data = req.body.image.trim();
      const matches = base64Data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        const mimeType = matches[1].toLowerCase();
        const allowedMimes = Object.keys(MIME_EXTENSION_MAP);
        if (allowedMimes.includes(mimeType)) {
          const buffer = Buffer.from(matches[2], 'base64');
          if (buffer.length > 10 * 1024 * 1024) {
            return res.status(400).json({ error: 'Ukuran file terlalu besar. Maksimal 10MB.' });
          }

          // Verifikasi magic bytes asli sebelum menulis ke disk (mencegah SVG/HTML/JS tersamar dalam base64)
          const detectedMime = detectImageMagicType(buffer);
          if (!detectedMime) {
            return res.status(400).json({
              error: 'Payload base64 bukan file gambar yang valid (verifikasi magic bytes JPG/PNG/WEBP/GIF gagal).',
              code: 'INVALID_IMAGE_MAGIC_BYTES'
            });
          }

          const ext = MIME_EXTENSION_MAP[detectedMime] || '.png';
          const uniqueName = `${crypto.randomUUID()}${ext}`;
          const rawTenantId = (req as any).tenantId || req.user?.tenantId;
          const tenantId = sanitizeTenantPath(rawTenantId);
          const tenantDir = path.join(baseUploadDir, 'tenants', tenantId);
          await fs.promises.mkdir(tenantDir, { recursive: true });
          const filePath = path.join(tenantDir, uniqueName);
          await fs.promises.writeFile(filePath, buffer);

          file = {
            filename: uniqueName,
            originalname: `upload${ext}`,
            mimetype: detectedMime,
            size: buffer.length,
            path: filePath
          };
        } else {
          return res.status(400).json({ error: 'Format file base64 tidak didukung.' });
        }
      }
    }

    if (!file) {
      return res.status(400).json({ error: 'Tidak ada file gambar yang diunggah.' });
    }

    const rawTenantId = (req as any).tenantId || req.user?.tenantId;
    const tenantId = sanitizeTenantPath(rawTenantId);
    // Relative URL path yang aman untuk akses publik/statis
    const imageUrl = `/uploads/tenants/${tenantId}/${file.filename}`;

    // Audit Log: File Upload
    await AuditLogger.log({
      tenantId: rawTenantId,
      action: 'FILE_UPLOAD',
      resource: 'INVENTORY',
      resourceId: file.filename,
      description: `Mengunggah berkas gambar "${file.originalname}" (${(file.size / 1024).toFixed(1)} KB).`,
      newValue: { originalName: file.originalname, size: file.size, mimeType: file.mimetype, path: imageUrl },
      severity: 'INFO'
    }, req);

    res.status(200).json({
      message: 'Gambar berhasil diunggah dengan aman ke penyimpanan terisolasi.',
      imageUrl,
      url: imageUrl,
      filename: file.filename,
      sizeBytes: file.size
    });
  });
});

export default router;
