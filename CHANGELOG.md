# CHANGELOG — Vertikal CAFE Production-Ready (CodePOS Multi-Tenant SaaS)

Semua perubahan di bawah dikerjakan bertahap dari Fase 0 hingga Fase 4 untuk memastikan vertikal **CAFE** memenuhi dua syarat mutlak: **Mandiri (Self-Serve)** dan **Terisolasi (Multi-Tenant Isolation)**.

---

## [Fase 4] Kesiapan Produksi, Keamanan, Audit Trail, Mobile UX, & Observability
### Keamanan & Autentikasi
- Sentralisasi `JWT_SECRET` pada [`backend/src/utils/jwtSecret.ts`](file:///c:/ADATA/codepos/backend/src/utils/jwtSecret.ts) dengan blokir start di mode `production` apabila secret belum diset atau < 32 karakter; menyeragamkan `attendance.ts` & `auth.ts`.
- Menambahkan unik `jti` (`crypto.randomUUID()`), pasangan **Access Token (`1d`) + Refresh Token (`7d`)** dengan rotasi satu kali pakai (`POST /api/auth/refresh`), serta pencabutan sesi langsung (`POST /api/auth/logout` $\to$ `401 TOKEN_REVOKED`).
- Mengetatkan kebijakan CORS produksi di [`backend/src/index.ts`](file:///c:/ADATA/codepos/backend/src/index.ts) (menolak origin asing yang tidak terdaftar di whitelist/subdomain) dan membatasi Socket.IO room join hanya untuk koneksi dengan JWT valid.
- Menambahkan validator body input terstandar ([`backend/src/utils/requestValidator.ts`](file:///c:/ADATA/codepos/backend/src/utils/requestValidator.ts)), memperluas `authLimiter` ke seluruh endpoint otorisasi (`/qr-login`, `/request-otp`, `/verify-otp`, `/register-tenant`, `/refresh`), serta menerapkan patch dependensi non-breaking via `npm audit fix`.

### Observability, Audit Trail, & Legal
- Menambahkan *structured JSON logger* (`pino`) berkorelasi `X-Request-Id` ([`backend/src/utils/structuredLogger.ts`](file:///c:/ADATA/codepos/backend/src/utils/structuredLogger.ts)) dengan sensor otomatis field sensitif (`password`, `pin`, `token`, `authorization`).
- Melengkapi pencatatan `AuditLogger.log` per tenant untuk `SHIFT_OPEN`, `SHIFT_CLOSE`, `SHIFT_FORCE_CLOSE` ([`shifts.ts`](file:///c:/ADATA/codepos/backend/src/routes/shifts.ts)), dan `RESERVATION_CANCEL`/`RESERVATION_REFUND` ([`reservations.ts`](file:///c:/ADATA/codepos/backend/src/routes/reservations.ts)).
- Menyusun draf kebijakan privasi & pemrosesan data pribadi kepatuhan UU PDP No. 27/2022 ([`docs/PRIVACY_POLICY_UU_PDP.md`](file:///c:/ADATA/codepos/docs/PRIVACY_POLICY_UU_PDP.md) dan `GET /api/public/legal/privacy`).

### Mobile UX Cafe & Verifikasi Akhir
- Menambahkan kontrol zoom (`− / 100% / +`) dan area pan/scroll 2 arah pada Denah Meja 2D ([`TableView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/TableView.tsx)).
- Memperbaiki tinggi viewport modal reservasi menjadi `h-[100dvh]` ([`ReservationModal.tsx`](file:///c:/ADATA/codepos/frontend/src/components/ReservationModal.tsx)) dan wrap responsif bar KDS ([`KDSView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/KDSView.tsx)).
- Menambahkan suite uji [`backend/scripts/test_fase4_production_readiness.js`](file:///c:/ADATA/codepos/backend/scripts/test_fase4_production_readiness.js) (security headers, refresh rotation, token revocation, audit log isolation, backup/restore/rollback round-trip).

---

## [Fase 3] Self-Serve Onboarding & Operasional Mandiri
- **Registrasi Mandiri & OTP:** Menambahkan `POST /api/auth/request-otp`, `POST /api/auth/verify-otp`, dan memperluas `POST /api/auth/register-tenant` dengan pilihan zona waktu, mata uang, serta tarif pajak & service charge ([`auth.ts`](file:///c:/ADATA/codepos/backend/src/routes/auth.ts)).
- **Provisioning Idempoten & Onboarding:** Menjadikan `POST /api/tenant-reset/apply-template` ([`tenantReset.ts`](file:///c:/ADATA/codepos/backend/src/routes/tenantReset.ts)) aman diulang tanpa duplikasi, serta menambahkan `GET /api/settings/onboarding-status` & `POST /api/settings/setup-wizard` ([`settings.ts`](file:///c:/ADATA/codepos/backend/src/routes/settings.ts)) dan banner checklist progres di [`DashboardView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/DashboardView.tsx).
- **RBAC Backend & Undang Staf:** Menambahkan `getDefaultPermissionsForRole` & enforcement permission backend pada [`authMiddleware.ts`](file:///c:/ADATA/codepos/backend/src/middlewares/authMiddleware.ts), serta undangan staf via Link/OTP (`POST /api/users/invite`, `POST /api/users/accept-invite` di [`users.ts`](file:///c:/ADATA/codepos/backend/src/routes/users.ts)).
- **Langganan & Mode Baca Saja:** Menegakkan `402 SUBSCRIPTION_EXPIRED_READ_ONLY` saat masa aktif/trial habis tanpa mengunci akses baca/ekspor, plus `POST /api/tenants/my-subscription/renew` ([`tenants.ts`](file:///c:/ADATA/codepos/backend/src/routes/tenants.ts)).
- **Impor/Ekspor, Penghapusan Data, & Offline Sync Konflik:** Menambahkan `/api/products/import-csv`, `/export-csv`, `/api/ingredients/import-csv`, `/export-csv`, `/api/tenant-reset/export`, `/api/tenant-reset/delete-account`, serta deteksi konflik harga & stok di `POST /api/orders/sync` ([`orders.ts`](file:///c:/ADATA/codepos/backend/src/routes/orders.ts)).

---

## [Fase 2] Integritas Alur Bisnis Cafe
- **Reservasi ↔ Meja ↔ Order:** Menambahkan relasi `reservationId` & `dpApplied` pada `Order`, status `RESERVED` otomatis dalam window kedatangan, endpoint `Check-In Tamu` (`POST /api/reservations/:id/check-in`), pembatalan/no-show dengan kebijakan refund/forfeit DP (`POST /api/reservations/:id/cancel`), serta anti double-counting DP pada tutup shift ([`reservations.ts`](file:///c:/ADATA/codepos/backend/src/routes/reservations.ts), [`shifts.ts`](file:///c:/ADATA/codepos/backend/src/routes/shifts.ts), [`ReservationView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/ReservationView.tsx)).
- **Standarisasi Status Meja:** Menyeragamkan `Table.status` ke enum `AVAILABLE`, `OCCUPIED`, `RESERVED`, `CLEANING` dengan migrasi kompatibel nilai lama ([`tableStatus.ts`](file:///c:/ADATA/codepos/backend/src/utils/tableStatus.ts), [`tables.ts`](file:///c:/ADATA/codepos/backend/src/routes/tables.ts)).
- **KDS Per Stasiun (`BAR` vs `KITCHEN`):** Status per item pada `OrderItem.kdsStatus` & `stationTarget` sehingga Bar dan Dapur bergerak independen sebelum order dinyatakan `Served` ([`kds.ts`](file:///c:/ADATA/codepos/backend/src/routes/kds.ts), [`KDSView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/KDSView.tsx)).
- **Absensi ↔ Shift & Zona Waktu Dinamis:** Validasi dua arah buka shift wajib Clock-In & Clock-Out ditolak jika shift masih `Open`, dukungan `BREAK_IN`/`BREAK_OUT`, serta penghapusan `WIB_OFFSET` hardcoded menggunakan IANA timezone per tenant ([`dateHelper.ts`](file:///c:/ADATA/codepos/backend/src/utils/dateHelper.ts), [`attendance.ts`](file:///c:/ADATA/codepos/backend/src/routes/attendance.ts)).

---

## [Fase 1] Hilangkan Hardcode → Konfigurasi Per Tenant
- Memindahkan `DEFAULT_CAFE_ADDONS` ke tabel database per tenant (`DrinkModifier`) dengan relasi eksplisit `ingredientId` + `qtyUsed`, UI pengelola di [`SettingsCafeModifiersAndSOP.tsx`](file:///c:/ADATA/codepos/frontend/src/components/settings/SettingsCafeModifiersAndSOP.tsx), serta menghapus fuzzy matching string pada `deductModifierIngredients`.
- Menyatukan kalkulasi pajak & service charge di [`orderPricing.ts`](file:///c:/ADATA/codepos/backend/src/utils/orderPricing.ts) (frontend & backend) dengan rekalkulasi server-side pada `POST /api/orders` & `/api/orders/dinein`.
- Menghubungkan `DrinkCustomizationModal` ke `DineInView` (QR Self-Order) untuk kustomisasi gula/es/modifier dan pemotongan stok bahan baku.
- Menghapus fallback omzet Rp 2,5 juta di [`analytics.ts`](file:///c:/ADATA/codepos/backend/src/routes/analytics.ts) & [`DashboardView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/DashboardView.tsx).
- Memindahkan `VERTICAL_SOP_PRESETS.CAFE` ke konfigurasi database `Settings.sopChecklistConfig`.

---

## [Fase 0] Audit & Pengerasan Isolasi Multi-Tenant
- Memetakan model *Shared DB, Shared Schema* berbasis `tenantId`/`outletId`, memasang [`TenantContext`](file:///c:/ADATA/codepos/backend/src/utils/tenantContext.ts) terverifikasi JWT dan guard data-layer Prisma (`attachTenantIsolationGuard`) di [`backend/src/db.ts`](file:///c:/ADATA/codepos/backend/src/db.ts) untuk 45 model bisnis.
- Memblokir spoofing header/query/body `tenantId` (`403 CROSS_TENANT_ACCESS_DENIED`), menutup IDOR di `waste.ts`, `orders.ts`, `settings.ts`, `products.ts`, `categories.ts`, `upload.ts`, serta mengunci namespace `offlineDb.ts` per `tenantId` & `userId`.
