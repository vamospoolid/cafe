# DECISIONS.md — Catatan Keputusan Arsitektur & Keamanan (Vertikal CAFE Production-Ready)

Dokumen ini mencatat keputusan teknis, asumsi keamanan, dan pilihan desain selama pengerjaan Fase 0 hingga Fase 4 untuk menjadikan vertikal **CAFE** layak tayang (*production-ready*).

---

## FASE 0: Audit & Pengerasan Isolasi Multi-Tenant

### D0.1 — Otoritas Tunggal `tenantId` pada Request Terautentikasi
- **Masalah:** Sebelumnya, `tenantResolverMiddleware` berjalan sebelum `authenticateToken` dan menyetel `req.tenantId` serta `TenantContext` dari header `x-tenant-id` jika JWT tidak memuat `tenantId`. Beberapa route membaca `req.tenantId || req.user?.tenantId`.
- **Keputusan:**
  1. Pada request terautentikasi (`authenticateToken`), otoritas tertinggi `tenantId` adalah keanggotaan aktif (`TenantMembership`) user di database.
  2. Jika user non-SuperAdmin mengirimkan `x-tenant-id`, `req.query.tenantId`, atau `req.body.tenantId` milik tenant lain yang bukan haknya, middleware langsung menolak dengan **`403 Forbidden` (`CROSS_TENANT_ACCESS_DENIED`)**.
  3. Setelah verifikasi berhasil, `authenticateToken` menimpa `req.tenantId`, `req.headers['x-tenant-id']`, `req.query.tenantId`, `req.body.tenantId`, serta memperbarui `TenantContext` (`isAuthenticated: true`) sehingga tidak ada jalur bagi input client untuk memalsukan `tenantId`.

### D0.2 — Penjagaan Berlapis di Data Layer (`backend/src/db.ts`)
- **Konteks:** Mengandalkan developer untuk selalu menulis `where: { tenantId }` di setiap route berisiko terjadi *human error* saat penambahan fitur baru.
- **Keputusan:** Memasang **Prisma Client Middleware (`attachTenantIsolationGuard`)** di [`backend/src/db.ts`](file:///c:/ADATA/codepos/backend/src/db.ts) untuk 44 model domain bisnis (`TENANT_SCOPED_MODELS`). Ketika `TenantContext` berstatus `isAuthenticated: true` (dan bukan `isPlatformAdmin`):
  - Semua operasi `findMany`, `findFirst`, `count`, `aggregate`, `groupBy`, `updateMany`, `deleteMany` otomatis diinjeksi/dikunci dengan `where.tenantId = activeTenantId`.
  - Operasi `findUnique` memverifikasi `result.tenantId === activeTenantId`; jika berbeda, mengembalikan `null`.
  - Operasi `create` dan `createMany` otomatis menyematkan `tenantId = activeTenantId`.

### D0.3 — Keamanan Endpoint Publik QR Self-Order (`/api/tables/public`, `/api/products/public`, `/api/categories/public`, `/api/settings/public`, `/api/orders/dinein`)
- **Masalah:**
  1. `GET /api/settings/public` sebelumnya memanggil `prisma.settings.findFirst({ where: undefined })` ketika tenant tidak ditemukan, yang membocorkan konfigurasi toko tenant pertama.
  2. `GET /api/products/public`, `GET /api/categories/public`, dan `POST /api/orders/dinein` belum memvalidasi silang ketika `tenantId` dan `tableId` dikirim bersamaan.
- **Keputusan:**
  1. `GET /api/settings/public` tidak pernah mengeksekusi query `Settings` jika `tenant` tidak teridentifikasi; hanya mengembalikan branding default platform. Ketika `tenant` valid, endpoint juga mengembalikan `taxRate`, `serviceCharge`, dan `includeTax` milik tenant tersebut.
  2. Semua endpoint publik yang menerima `tableId` wajib memvalidasi bahwa meja tersebut aktif (`deletedAt: null`) dan `table.tenantId` cocok dengan `tenantId` yang diminta; jika tidak cocok, mengembalikan `404`.
  3. Dipasang `publicDineInLimiter` (`180 req / 15 menit / IP`) pada `/api/orders/dinein` dan `/api/tables/public/call-waiter`.

### D0.4 — Isolasi Cache & Antrean Offline IndexedDB (`frontend/src/db/offlineDb.ts`)
- **Masalah:** Pada perangkat kasir/tablet bersama, `getPendingAttendances()` belum memfilter berdasarkan `tenantId`, dan `getPendingOrders()` masih mengizinkan record tanpa `tenantId`.
- **Keputusan:** Seluruh operasi tulis/baca antrean offline (`queueOfflineOrder`, `getPendingOrders`, `queueOfflineAttendance`, `getPendingAttendances`, `occupyTableOffline`, `releaseTableOffline`, `deductLocalCachedStock`) wajib menyematkan dan memfilter `tenantId === activeTenantId` (serta `cashierId`/`userId`).

---

## FASE 1: Hilangkan Hardcode → Konfigurasi Per Tenant

### D1.1 — Relasi Eksplisit Modifier Minuman ke Bahan Baku (`DrinkModifier` → `Ingredient`)
- **Masalah:** Sebelumnya, `DrinkCustomizationModal.tsx` menggunakan daftar hardcoded `DEFAULT_CAFE_ADDONS`, dan `deductModifierIngredients` di `orders.ts` mencari bahan baku dengan *fuzzy string matching* (`contains: "Biji Kopi"`, regex penghapus kata `Biji Kopi|Susu|Sirup`). Jika pemilik kafe menamai bahan bakunya `"House Blend Espresso 1kg"`, pemotongan stok gagal diam-diam atau memotong bahan yang salah.
- **Keputusan:**
  1. Membuat tabel baru `DrinkModifier` di [`backend/prisma/schema.prisma`](file:///c:/ADATA/codepos/backend/prisma/schema.prisma) yang terisolasi per `tenantId` dan memiliki foreign key eksplisit `ingredientId` (`Ingredient.id`) beserta `qtyUsed` dan `unit`.
  2. Menghapus total logika *fuzzy string matching* di `deductModifierIngredients` ([`backend/src/routes/orders.ts`](file:///c:/ADATA/codepos/backend/src/routes/orders.ts)). Pemotongan stok bahan baku modifier kini **hanya** dieksekusi berdasarkan `DrinkModifier.id` atau `ingredientId` eksplisit milik tenant terkait.
  3. Menyediakan endpoint `POST /api/settings/modifiers/clone-preset` dan UI di [`SettingsCafeModifiersAndSOP.tsx`](file:///c:/ADATA/codepos/frontend/src/components/settings/SettingsCafeModifiersAndSOP.tsx) agar tenant baru dapat memuat template modifier awal secara opsional (tidak dipaksakan).

### D1.2 — Modul Tunggal Perhitungan Pajak & Service Charge (`orderPricing.ts`) + Rekalkulasi Server
- **Masalah:** `DineInView.tsx` (QR Meja) sebelumnya menghardcode PPN `11%` (`0.11`) dan Service Charge `5%` (`0.05`), serta `POST /api/orders/dinein` langsung mempercayai angka `subtotal`, `tax`, `serviceCharge`, dan `total` yang dikirim dari browser pelanggan.
- **Keputusan:**
  1. Membuat modul bersama [`backend/src/utils/orderPricing.ts`](file:///c:/ADATA/codepos/backend/src/utils/orderPricing.ts) dan [`frontend/src/utils/orderPricing.ts`](file:///c:/ADATA/codepos/frontend/src/utils/orderPricing.ts) (`calculateOrderTotals`) yang menghitung `subtotal`, `discount`, `tax`, `serviceCharge`, dan `total` (mendukung mode pajak eksklusif maupun inklusif `includeTax`).
  2. `DineInView.tsx` membaca `taxRate`, `serviceCharge`, `includeTax`, dan `enableDrinkCustomization` dari `/api/settings/public` dan memakai `DrinkCustomizationModal` untuk pesanan minuman QR.
  3. `POST /api/orders/dinein` dan `POST /api/orders` di [`backend/src/routes/orders.ts`](file:///c:/ADATA/codepos/backend/src/routes/orders.ts) memverifikasi harga produk dan harga `DrinkModifier` dari database serta menghitung ulang pajak, service charge, dan total di server menggunakan `Settings` tenant.

### D1.3 — Eliminasi Fallback Target Omzet Rp 2,5 Juta & Konfigurasi SOP Barista per Tenant
- **Masalah:** `analytics.ts`, `settings.ts`, dan `DashboardView.tsx` memiliki fallback hardcoded `2500000` (`< Rp 2.5 Juta`), serta `StaffPWAView.tsx` memakai `VERTICAL_SOP_PRESETS.CAFE` statis di kode frontend.
- **Keputusan:**
  1. Menghapus seluruh fallback `2500000` di `analytics.ts`, `settings.ts`, `DashboardView.tsx`, dan `SettingsView.tsx`. Jika tenant belum mengatur target omzet harian (`enableDailyOmzetBonus: false` atau `dailyOmzetTiers` kosong), endpoint mengembalikan `configured: false` dan `DashboardView.tsx` menampilkan *empty state* informatif dengan tombol pintas ke `/pengaturan`.
  2. Menambahkan kolom `sopChecklistConfig` pada `Settings` beserta endpoint `GET/PUT /api/settings/sop-templates` dan `POST /api/settings/sop-templates/clone-preset`. `StaffPWAView.tsx` kini memuat checklist SOP langsung dari konfigurasi tenant di database.

---

## FASE 2: Integritas Alur Bisnis Cafe

### D2.1 — Siklus Hidup `Reservation` ↔ `Table` ↔ `Order` & Pencegahan Pencatatan Ganda DP
- **Masalah:** Sebelumnya, `Reservation` dan `Order` tidak memiliki relasi foreign key. Saat reservasi dengan DP dibuat, `CashFlow` mencatat `Pemasukan` sebesar `dpAmount`, tetapi ketika tamu datang dan memesan menu di kasir, kasir membuat `Order` penuh tanpa potongan `dpAmount`. Akibatnya, saat shift ditutup, nilai `dpAmount` terhitung dua kali (di `CashFlow` DP + di `Order.total`).
- **Keputusan:**
  1. Menambahkan `reservationId` dan `dpApplied` pada `Order` serta `dpRefundStatus`, `paymentMethod`, `checkedInAt`, dan `cancelledAt` pada `Reservation`.
  2. Menyediakan endpoint `POST /api/reservations/:id/check-in` (**Check-In Tamu**) yang mengubah status meja ke `OCCUPIED`, membuka `Order` di meja tersebut dengan `dpApplied = reservation.dpAmount`, dan menandai `dpRefundStatus = 'CREDITED_TO_ORDER'` tanpa membuat entri `CashFlow` baru.
  3. Saat rekonsiliasi shift (`shifts.ts` & `orders.ts`), kas yang diterima pada saat pelunasan order dihitung sebesar `getNetOrderAmount(o) = Math.max(0, o.total - o.dpApplied)`, sehingga DP hanya dihitung satu kali di laci kasir / `CashFlow`.
  4. Menyediakan endpoint `POST /api/reservations/:id/cancel` yang menangani pembatalan & `No-Show` sesuai kebijakan tenant (`Settings.reservationDpPolicy`: `FORFEIT_ON_NOSHOW` vs `REFUNDABLE`). Jika di-refund, sistem mencatat `Pengeluaran` penyeimbang di `CashFlow`.

### D2.2 — Standardisasi Enum `Table.status` & Sumber Kebenaran Tunggal Okupansi
- **Masalah:** Status meja di berbagai file sebelumnya memakai nilai campuran (`'Aktif'`, `'Kosong'`, `'Available'`, `'Terisi'`, `'Dipesan'`).
- **Keputusan:** Menstandarkan `Table.status` ke 4 nilai enum kanonik: **`AVAILABLE`**, **`OCCUPIED`**, **`RESERVED`**, dan **`CLEANING`** melalui modul [`backend/src/utils/tableStatus.ts`](file:///c:/ADATA/codepos/backend/src/utils/tableStatus.ts), lengkap dengan migrasi otomatis (`migrateLegacyTableStatuses`) dan evaluasi jendela waktu kedatangan reservasi (`isReservationWithinActiveWindow`).

### D2.3 — KDS Independen per Stasiun (`OrderItem.stationTarget` & `OrderItem.kdsStatus`)
- **Masalah:** Sebelumnya `kdsStatus` hanya tersimpan di header `Order`. Ketika Barista menyelesaikan minuman di Bar dan menekan Selesai, seluruh pesanan makanan di Dapur ikut tertutup.
- **Keputusan:** Menambahkan `stationTarget` (`KITCHEN` | `BAR` | `NONE`), `kdsStatus`, dan `servedAt` pada level `OrderItem`. Endpoint `PATCH /api/kds/:id/status` kini mendukung pembaruan per stasiun (`station: 'BAR' | 'KITCHEN'`) atau per item (`itemId`), dan `computeAggregateOrderKdsStatus` memastikan `Order.kdsStatus` hanya berubah menjadi `'Served'` apabila **seluruh** item/stasiun aktif telah `'Served'`.

### D2.4 — Validasi Dua Arah Absensi ↔ Shift Kasir, `BREAK_IN`/`BREAK_OUT`, & Zona Waktu Dinamis
- **Keputusan:**
  1. `POST /api/shifts/open` menolak pembukaan shift kasir (`400 CLOCK_IN_REQUIRED_FOR_SHIFT`) jika kasir belum melakukan `Clock-In` aktif hari ini (ketika `enableAttendance` aktif).
  2. `POST /api/attendance/clock` (`type: 'OUT'`) menolak `Clock-Out` (`400 ACTIVE_SHIFT_OPEN_ON_CLOCK_OUT`) apabila kasir masih memiliki shift laci kasir yang berstatus `Open`.
  3. Menambahkan dukungan `BREAK_IN` dan `BREAK_OUT` (`/api/attendance/break-in` & `/api/attendance/break-out`) dengan pelacakan `breakStart`, `breakEnd`, dan `totalBreakMinutes`.
  4. Menghapus konstanta `WIB_OFFSET_MS` hardcoded di `attendance.ts` dan mengonversi waktu UTC secara dinamis menggunakan `Settings.timezone` (`Asia/Jakarta` / `WIB`, `Asia/Makassar` / `WITA`, `Asia/Jayapura` / `WIT`, atau IANA timezone) melalui [`backend/src/utils/dateHelper.ts`](file:///c:/ADATA/codepos/backend/src/utils/dateHelper.ts).

---

## FASE 3 — Self-Serve Onboarding & Operasional Mandiri

### D3.1 — Registrasi Mandiri + Verifikasi OTP + Wizard Setup Kafe Idempoten
- **Keputusan:**
  1. Menambahkan `POST /api/auth/request-otp` dan `POST /api/auth/verify-otp` di [`backend/src/routes/auth.ts`](file:///c:/ADATA/codepos/backend/src/routes/auth.ts) untuk verifikasi nomor WhatsApp / Email 6 digit sebelum pembuatan tenant mandiri (`verificationToken` bertanda tangan JWT).
  2. Memperluas `POST /api/auth/register-tenant` agar langsung mengonfigurasi `timezone`, `currency`, `taxRate` (`taxPercentage`), `serviceCharge` (`servicePercentage`), `includeTax`, kategori kafe (`Makanan` -> `KITCHEN`, `Minuman` -> `BAR`), dan meja awal berstatus `AVAILABLE`.
  3. Mengubah `POST /api/tenant-reset/apply-template` di [`backend/src/routes/tenantReset.ts`](file:///c:/ADATA/codepos/backend/src/routes/tenantReset.ts) serta menambahkan `POST /api/settings/setup-wizard` & `GET /api/settings/onboarding-status` di [`backend/src/routes/settings.ts`](file:///c:/ADATA/codepos/backend/src/routes/settings.ts) agar **100% idempoten** (memeriksa keberadaan kategori, bahan baku, produk, resep, dan nomor meja per `tenantId` sebelum insert sehingga aman diulang jika koneksi terputus di tengah jalan tanpa menimbulkan data ganda).

### D3.2 — Matriks RBAC Backend & Undangan Staf via Link / Kode OTP
- **Keputusan:**
  1. Menetapkan matriks izin default berbasis peran (`getDefaultPermissionsForRole`) di [`backend/src/middlewares/authMiddleware.ts`](file:///c:/ADATA/codepos/backend/src/middlewares/authMiddleware.ts) untuk `OWNER`, `ADMIN`, `MANAGER`, `CASHIER`/`KASIR`, `BARISTA`/`KITCHEN`/`DAPUR`, dan `WAITER`, serta menegakkan pengecekan izin di backend (`requirePermission` / `requireRole`) pada mutasi produk, kategori, dan bahan baku (termasuk penyensoran `buyPrice` HPP dari respons `GET /api/ingredients` untuk role `BARISTA`/`KITCHEN`).
  2. Menambahkan `POST /api/users/invite` dan `POST /api/users/accept-invite` di [`backend/src/routes/users.ts`](file:///c:/ADATA/codepos/backend/src/routes/users.ts) sehingga Owner dapat mengundang staf baru cukup dengan tautan undangan (`inviteToken`) atau kode OTP 6 digit (`inviteCode`).

### D3.3 — Perilaku Langganan Habis (Read-Only Mode Tanpa Kehilangan Data)
- **Keputusan:**
  - Memperbarui `requireActiveTenant` (dipanggil otomatis di akhir `authenticateToken` pada [`backend/src/middlewares/authMiddleware.ts`](file:///c:/ADATA/codepos/backend/src/middlewares/authMiddleware.ts)) agar ketika masa uji coba (`TRIAL`) atau langganan berakhir (`EXPIRED`, `PAST_DUE`, `CANCELLED`), akun tenant **tidak dikunci dari datanya**, melainkan masuk ke **Mode Baca Saja (`Read-Only`)**:
    - Seluruh request baca (`GET`, `HEAD`, `OPTIONS`) serta ekspor data (`/api/tenant-reset/export`, `/export-csv`) dan pembayaran/perpanjangan (`/api/tenants/my-subscription/renew`, `/api/payments`) tetap diizinkan (`200 OK`).
    - Seluruh request mutasi operasional (`POST`, `PUT`, `PATCH`, `DELETE`) ditolak dengan HTTP `402 Payment Required` (`code: 'SUBSCRIPTION_EXPIRED_READ_ONLY'`).

### D3.4 — Impor/Ekspor Mandiri, Hak Penghapusan Data, & Resolusi Konflik Offline Sync
- **Keputusan:**
  1. Menambahkan `POST /api/products/import-csv`, `GET /api/products/export-csv` di [`backend/src/routes/products.ts`](file:///c:/ADATA/codepos/backend/src/routes/products.ts) dan `POST /api/ingredients/import-csv`, `GET /api/ingredients/export-csv` di [`backend/src/routes/ingredients.ts`](file:///c:/ADATA/codepos/backend/src/routes/ingredients.ts), ditambah `GET /api/tenant-reset/export` (full JSON snapshot) dan `POST /api/tenant-reset/delete-account` (hak penghapusan data mandiri).
  2. Memperkuat `POST /api/orders/sync` di [`backend/src/routes/orders.ts`](file:///c:/ADATA/codepos/backend/src/routes/orders.ts) agar selain idempoten pada `[tenantId, offlineId]` (`skippedDuplicateCount`), juga mendeteksi konflik ketika harga produk berubah di server selama tablet kasir sedang offline (`PRICE_CHANGED_DURING_OFFLINE` -> tetap menghormati harga yang sudah dibayar pelanggan) atau ketika stok fisik kurang dari kuantitas terjual offline (`STOCK_DEFICIT_BUFFER_APPLIED`), tanpa menggagalkan batch sinkronisasi.

---

## FASE 4 — Kesiapan Produksi (Keamanan, Audit, Logging, Backup-Restore, & Mobile UX)

### D4.1 — Sentralisasi Secret, Refresh Token Rotation, & Token Revocation
- **Keputusan:**
  1. Memusatkan pembacaan `JWT_SECRET` pada [`backend/src/utils/jwtSecret.ts`](file:///c:/ADATA/codepos/backend/src/utils/jwtSecret.ts) dengan *production guard* keras (menolak start jika `NODE_ENV=production` dan `JWT_SECRET` kosong/default/< 32 karakter) serta menghapus inkonsistensi *fallback* di `attendance.ts`.
  2. Menambahkan unik `jti` (`crypto.randomUUID()`) pada setiap JWT yang ditandatangani di [`backend/src/routes/auth.ts`](file:///c:/ADATA/codepos/backend/src/routes/auth.ts) agar pencabutan token (*token revocation*) di dalam detik yang sama tidak memengaruhi token login baru.
  3. Mengimplementasikan pasangan Access Token (`1d`) + Refresh Token (`7d`) dengan rotasi satu kali pakai pada `POST /api/auth/refresh` dan pencabutan sesi langsung (`401 TOKEN_REVOKED`) melalui `POST /api/auth/logout`.

### D4.2 — Pengetatan CORS Produksi, Socket.IO Handshake, Validasi Input, & Audit Trail
- **Keputusan:**
  1. Menutup celah CORS pada [`backend/src/index.ts`](file:///c:/ADATA/codepos/backend/src/index.ts) di mana origin tak dikenal sebelumnya tetap diizinkan; pada mode produksi kini ditolak eksplisit kecuali berasal dari domain terdaftar (`*.codenusa.id`, `*.vamospool.id`, `ALLOWED_ORIGINS`, atau scheme mobile Capacitor/Ionic).
  2. Menghapus fallback join room Socket.IO berbasis `socket.handshake.query.tenantId` tanpa token JWT agar klien anonim tidak dapat mendengarkan *broadcast* event internal kafe.
  3. Menambahkan validasi skema input terstandar ([`requestValidator.ts`](file:///c:/ADATA/codepos/backend/src/utils/requestValidator.ts)), *structured logging* berkorelasi `X-Request-Id` dengan sensor otomatis kredensial (`pino` via [`structuredLogger.ts`](file:///c:/ADATA/codepos/backend/src/utils/structuredLogger.ts)), `AuditLogger.log` pada siklus shift kasir (`SHIFT_OPEN`, `SHIFT_CLOSE`, `SHIFT_FORCE_CLOSE`) dan pembatalan/refund reservasi (`RESERVATION_CANCEL`, `RESERVATION_REFUND`), serta draf kebijakan privasi UU PDP ([`PRIVACY_POLICY_UU_PDP.md`](file:///c:/ADATA/codepos/docs/PRIVACY_POLICY_UU_PDP.md) & `GET /api/public/legal/privacy`).

### D4.3 — Pemolesan Mobile UX Kafe & Mitigasi Dependensi
- **Keputusan:**
  1. Menambahkan kontrol zoom (`− / 100% / +`) dan wadah *scroll/pan* 2 arah (`touch-pan-x touch-pan-y`) pada Denah Meja 2D di [`TableView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/TableView.tsx), mengganti `h-screen` ke `h-[100dvh]` di [`ReservationModal.tsx`](file:///c:/ADATA/codepos/frontend/src/components/ReservationModal.tsx), dan membungkus responsif *header* KDS di [`KDSView.tsx`](file:///c:/ADATA/codepos/frontend/src/components/KDSView.tsx).
  2. Menjalankan `npm audit fix` non-breaking pada backend & frontend; kerentanan minor/dev yang masih tersisa atau memerlukan *major upgrade* (`xlsx`, `request` dalam `escpos->get-pixels`, dev tools `nodemon`/`tailwindcss`/`@capacitor/cli`) didokumentasikan secara transparan beserta mitigasinya pada [`READINESS_REPORT.md`](file:///c:/ADATA/codepos/READINESS_REPORT.md).
