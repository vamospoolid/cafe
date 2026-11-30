# Laporan Kesiapan Produksi (READINESS REPORT) — Vertikal CAFE (Codenusa SaaS POS)

**Tanggal Evaluasi:** 18 November 2026  
**Cakupan:** Vertikal **CAFE** (*Multi-Tenant SaaS*)  
**Tujuan:** Memverifikasi kelayakan tayang (*production-ready*) untuk klien kafe nyata dengan dua syarat mutlak: **(A) Mandiri (Self-Serve)** dan **(B) Terisolasi (Multi-Tenant Isolation)**.

---

## 1. Ringkasan Eksekutif & Rekomendasi Go-Live

- **Status Kelayakan:** **SIAP TAYANG BERTAHAP (LIMITED / CONTROLLED GO-LIVE READY)** untuk vertikal **CAFE**.
- Seluruh siklus uji otomatis lintas 5 fase lulus **100% (88 PASSED, 0 FAILED)** serta kompilasi TypeScript (`backend` & `frontend`) bersih tanpa error.
- **Rekomendasi Go-Live Bertahap:**
  1. **Gelombang 1 (Pilot Terkendali — Minggu 1–2):** Onboard 3–5 kafe nyata dengan pendampingan ringan (*onboarding check-in*) sambil mengaktifkan `NODE_ENV=production`, `JWT_SECRET` minimal 32 karakter acak, dan Redis terkelola (untuk *token revocation* & *rate limiting* terdistribusi lintas proses).
  2. **Gelombang 2 (Self-Serve Terbuka — Minggu 3+):** Aktifkan gateway pembayaran langganan (Midtrans/Xendit billing automation) dan pantau metrik `/api/health/deep` & `/api/audit-logs`.

---

## 2. Matriks Kesiapan (*Definition of Done*) & Bukti Kode

| Aspek | Status | Implementasi & Lokasi Bukti | Hasil Verifikasi Teramati |
| :--- | :---: | :--- | :--- |
| **A. Isolasi Multi-Tenant (FASE 0)** | ✅ Lulus | [`tenantContext.ts`](file:///c:/ADATA/codepos/backend/src/utils/tenantContext.ts), [`authMiddleware.ts`](file:///c:/ADATA/codepos/backend/src/middlewares/authMiddleware.ts), [`db.ts`](file:///c:/ADATA/codepos/backend/src/db.ts) (`attachTenantIsolationGuard` pada 45 model), [`offlineDb.ts`](file:///c:/ADATA/codepos/frontend/src/db/offlineDb.ts) | **6/6 PASSED** (`test_fase0_cafe_tenant_isolation.js`): 0 fail-open query di 48 route, blokir spoofing header/query/body `403`, namespace offlineDB & upload per tenant/user |
| **B. Eliminasi Hardcode → Per Tenant (FASE 1)** | ✅ Lulus | [`schema.prisma`](file:///c:/ADATA/codepos/backend/prisma/schema.prisma) (`DrinkModifier`, `Settings.sopChecklistConfig`), [`orderPricing.ts`](file:///c:/ADATA/codepos/backend/src/utils/orderPricing.ts), [`DineInView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/DineInView.tsx), [`SettingsCafeModifiersAndSOP.tsx`](file:///c:/ADATA/codepos/frontend/src/components/settings/SettingsCafeModifiersAndSOP.tsx) | **15/15 PASSED** (`test_fase1_cafe_no_hardcode.js`): Pajak/service QR dihitung ulang server, modifier terikat `ingredientId` (tanpa fuzzy string), target omzet Dashboard & SOP Barista per tenant |
| **C. Integritas Alur Bisnis Cafe (FASE 2)** | ✅ Lulus | [`reservations.ts`](file:///c:/ADATA/codepos/backend/src/routes/reservations.ts), [`tableStatus.ts`](file:///c:/ADATA/codepos/backend/src/utils/tableStatus.ts), [`kds.ts`](file:///c:/ADATA/codepos/backend/src/routes/kds.ts), [`attendance.ts`](file:///c:/ADATA/codepos/backend/src/routes/attendance.ts), [`shifts.ts`](file:///c:/ADATA/codepos/backend/src/routes/shifts.ts), [`dateHelper.ts`](file:///c:/ADATA/codepos/backend/src/utils/dateHelper.ts) | **22/22 PASSED** (`test_fase2_cafe_business_integrity.js`): `Check-In Tamu`, kredit DP tanpa *double-counting*, KDS per stasiun `BAR`/`KITCHEN`, validasi dua arah Absensi ↔ Shift, `BREAK_IN`/`OUT`, IANA timezone |
| **D. Self-Serve & Operasional Mandiri (FASE 3)** | ✅ Lulus | [`auth.ts`](file:///c:/ADATA/codepos/backend/src/routes/auth.ts), [`tenantReset.ts`](file:///c:/ADATA/codepos/backend/src/routes/tenantReset.ts), [`settings.ts`](file:///c:/ADATA/codepos/backend/src/routes/settings.ts), [`users.ts`](file:///c:/ADATA/codepos/backend/src/routes/users.ts), [`tenants.ts`](file:///c:/ADATA/codepos/backend/src/routes/tenants.ts), [`products.ts`](file:///c:/ADATA/codepos/backend/src/routes/products.ts), [`ingredients.ts`](file:///c:/ADATA/codepos/backend/src/routes/ingredients.ts), [`orders.ts`](file:///c:/ADATA/codepos/backend/src/routes/orders.ts) | **26/26 PASSED** (`test_fase3_cafe_self_serve.js`): OTP + daftar mandiri, template & wizard idempoten, RBAC backend, invite link/OTP staf, expired Read-Only (`402`), CSV import/export, `delete-account`, konflik offline sync |
| **E. Kesiapan Produksi, Security, Mobile UX, Backup-Restore (FASE 4)** | ✅ Lulus | [`jwtSecret.ts`](file:///c:/ADATA/codepos/backend/src/utils/jwtSecret.ts), [`requestValidator.ts`](file:///c:/ADATA/codepos/backend/src/utils/requestValidator.ts), [`structuredLogger.ts`](file:///c:/ADATA/codepos/backend/src/utils/structuredLogger.ts), [`index.ts`](file:///c:/ADATA/codepos/backend/src/index.ts), [`TableView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/TableView.tsx), [`ReservationModal.tsx`](file:///c:/ADATA/codepos/frontend/src/components/ReservationModal.tsx), [`KDSView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/KDSView.tsx), [`PRIVACY_POLICY_UU_PDP.md`](file:///c:/ADATA/codepos/docs/PRIVACY_POLICY_UU_PDP.md) | **19/19 PASSED** (`test_fase4_production_readiness.js`): Password policy, refresh rotation + token revocation (`401 TOKEN_REVOKED`), security headers & CORS ketat, audit log terisolasi, backup→restore→rollback presisi, UU PDP & Health probes |

---

## 3. Audit Keamanan & Dependensi (`npm audit`)

1. **Pengerasan yang Diterapkan:**
   - Patch non-breaking `npm audit fix` dijalankan pada backend & frontend; kerentanan kritis/tinggi pada `proxy-addr`, `body-parser`, `engine.io`, `socket.io-parser`, `dompurify`, dan `react-router` telah tertutup.
   - Sentralisasi `JWT_SECRET` (wajib $\ge$ 32 karakter saat `NODE_ENV=production`), `jti` unik per token, *refresh token rotation*, dan pencabutan sesi instan di `/logout`.
   - CORS mode produksi menolak origin asing; Socket.IO room `tenant:{id}` hanya dapat dimasuki koneksi ber-JWT valid.
   - *Structured JSON Logging* (`pino` + `X-Request-Id`) menyensor otomatis `authorization`, `password`, `pin`, `token`, `refreshToken`, dan `midtransServerKey`.
2. **Sisa Risiko Dependensi (`--omit=dev`) yang Dicatat:**
   - **Backend (`6 vulnerabilities`: 4 moderate, 2 critical):** Seluruhnya berasal dari rantai dependensi transitif lama `escpos -> get-pixels -> request` (`form-data`, `qs`, `tough-cookie`, `uuid`). **Mitigasi:** `escpos`/`get-pixels` hanya dipanggil internal server saat mencetak gambar bitmap ke printer thermal LAN/USB, tidak pernah memproses HTTP upload atau multipart eksternal.
   - **Frontend (`3 vulnerabilities`: 2 high, 1 critical):** `xlsx` (SheetJS client-side export/import) dan `tar -> @mapbox/node-pre-gyp` (build native `canvas`). **Mitigasi:** Ekspor/impor CSV utama sudah didukung via endpoint CSV backend (`/api/products/export-csv`, `/api/ingredients/export-csv`); penggunaan `xlsx` dibatasi pada sesi pemilik terautentikasi. Disarankan mengganti `xlsx` dengan `exceljs` di rilis pemeliharaan berikutnya.

---

## 4. Sisa Risiko Operasional & Prasyarat Deploy Produksi

1. **Penyimpanan Blocklist Token & OTP Saat Multi-Instance / Restart:**
   - `revokedTokenMap`, `registrationOtpStore`, `staffInviteStore`, dan `preRestoreSnapshots` saat ini berada di memori proses Node.js (`Map`). **Rekomendasi Deploy:** Pada topologi 1 node PM2 sudah memadai untuk Fase Pilot; sebelum scale ke >1 worker cluster, pindahkan keempat store ini ke **Redis** yang sudah tersedia modul kliennya di [`backend/src/lib/redis.ts`](file:///c:/ADATA/codepos/backend/src/lib/redis.ts).
2. **Row-Level Security (RLS) Postgres:**
   - Isolasi multi-tenant saat ini ditegakkan secara berlapis di `AuthMiddleware` + `TenantContext` + Prisma Extension (`attachTenantIsolationGuard` di [`db.ts`](file:///c:/ADATA/codepos/backend/src/db.ts)), plus helper `SET LOCAL app.current_tenant_id`. Jika menjalankan Postgres dengan hak superuser aplikasi, pastikan koneksi runtime menggunakan role database non-bypass RLS jika ingin memaksa RLS Postgres aktif penuh di level SQL mentah.
3. **Otomasi Pembayaran Langganan SaaS (`billing`):**
   - Endpoint `POST /api/tenants/my-subscription/renew` saat ini mengaktifkan paket secara langsung setelah referensi pembayaran tercatat. Untuk komersialisasi penuh tanpa verifikasi manual, integrasikan webhook Midtrans/Xendit khusus billing platform SaaS agar status `ACTIVE` hanya terpicu dari callback terverifikasi (*signature check*).
4. **Pengiriman OTP Email & WhatsApp Pendaftaran:**
   - Pengiriman OTP WA menggunakan `WhatsAppManager` membutuhkan sesi WhatsApp gateway aktif di VPS; konfigurasi SMTP email produksi perlu diisi pada `.env` apabila kanal OTP email diaktifkan.
5. **Tinjauan Hukum Formal:**
   - [`docs/PRIVACY_POLICY_UU_PDP.md`](file:///c:/ADATA/codepos/docs/PRIVACY_POLICY_UU_PDP.md) dan `GET /api/public/legal/privacy` menyediakan kepatuhan teknis minimum UU No. 27/2022 (*Right to Export* & *Right to Erasure*); finalisasi redaksi Terms of Service & DPA disarankan ditinjau konsultan hukum sebelum peluncuran massal.
