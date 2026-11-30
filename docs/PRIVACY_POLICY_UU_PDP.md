# Kebijakan Privasi & Ketentuan Pemrosesan Data Pribadi (Draf Kepatuhan UU PDP No. 27 Tahun 2022)

**Berlaku efektif:** 18 November 2026  
**Platform:** Codenusa SaaS POS (Vertikal Kafe & Restoran)  

---

## 1. Peran Pengendali & Prosesor Data
- **Klien UMKM / Pemilik Kafe (Tenant)** bertindak sebagai **Pengendali Data Pribadi** atas data staf, pelanggan, anggota loyalitas (*CRM*), serta tamu reservasi yang dikumpulkan di outlet masing-masing.
- **Penyedia Platform (Codenusa)** bertindak sebagai **Prosesor Data Pribadi** yang menyediakan infrastruktur cloud terisolasi (*Multi-Tenant Isolation*), enkripsi, dan pencadangan data atas instruksi dan penggunaan sah oleh Tenant.

## 2. Kategori Data yang Diproses
1. **Data Identitas Bisnis & Pengelola (Tenant & Staf):** Nama kafe, alamat outlet, koordinat GPS presensi (jika fitur presensi GPS diaktifkan oleh Owner), nomor WhatsApp/telepon, alamat email, *username*, peran/role, serta kata sandi/PIN (disimpan menggunakan *one-way hash* `bcrypt`).
2. **Data Operasional & Transaksi Kafe:** Daftar menu, harga, resep & bahan baku, denah meja, log pesanan (*Dine-In*, *Take Away*, *QR Self-Order*), dan rekonsiliasi shift kasir.
3. **Data Pelanggan & Reservasi:** Nama tamu, nomor WhatsApp/telepon (untuk struk digital/konfirmasi reservasi), poin loyalitas, dan catatan reservasi meja.
4. **Rekam Jejak Keamanan (*Audit Log*):** Alamat IP, *User-Agent*, cap waktu, dan ringkasan aksi sensitif (`LOGIN`, `LOGOUT`, `ORDER_VOID`, `PRICE_CHANGE`, `SHIFT_CLOSE`, `USER_UPDATE`) yang disensor (*redact*) untuk mencegah pencatatan kata sandi atau token autentikasi.

## 3. Dasar Pemrosesan & Tujuan Penggunaan
Data pribadi diproses semata-mata untuk:
- Pelaksanaan perjanjian layanan SaaS POS (operasional kasir, dapur/KDS, stok, absensi, dan laporan keuangan kafe).
- Keamanan akun, pencegahan penipuan/penyalahgunaan akses lintas tenant, dan pemenuhan kewajiban pembukuan/audit perpajakan bisnis klien.

## 4. Isolasi, Keamanan Teknis, & Retensi Data
- **Isolasi Ketat Antar-Tenant:** Setiap entitas data ditandai oleh `tenantId` dengan penjagaan middleware sesi JWT, konteks permintaan (`TenantContext`), dan penjagaan layer basis data (`attachTenantIsolationGuard`).
- **Keamanan Transmisi & Penyimpanan:** Koneksi HTTPS/TLS (HSTS), *rate-limiting* anti-brute force, validasi input, pencabutan token (*token revocation*) saat logout, serta pencadangan berkala terenkripsi **AES-256**.
- **Retensi:** Data operasional disimpan selama masa aktif langganan. Apabila masa langganan berakhir, akun memasuki **Mode Baca Saja (*Read-Only*)** sehingga klien tetap dapat mengekspor seluruh datanya sebelum dilakukan penghentian layanan.

## 5. Hak Subjek Data & Klien (Portabilitas & Penghapusan)
Sesuai prinsip UU No. 27 Tahun 2022:
1. **Hak Akses & Portabilitas:** Pemilik kafe berhak mengunduh seluruh salinan data katalog dan transaksi dalam format CSV maupun JSON standar melalui `/api/tenant-reset/export`, `/api/products/export-csv`, dan `/api/ingredients/export-csv`.
2. **Hak Perbaikan:** Pemilik kafe dapat memperbarui profil bisnis, menu, dan data staf kapan saja melalui panel Pengaturan & Manajemen Karyawan.
3. **Hak Penghapusan (*Right to Erasure*):** Pemilik kafe dapat menghapus secara permanen seluruh data operasional bisnis dan menonaktifkan akun tenant secara mandiri melalui mekanisme otorisasi kata sandi pada `POST /api/tenant-reset/delete-account`.

---

> *Catatan: Dokumen ini merupakan draf standar kepatuhan teknis-operasional minimum UU PDP sebelum peluncuran komersial dan disarankan untuk ditinjau bersama konsultan hukum perusahaan sebelum dipublikasikan sebagai perjanjian layanan resmi (ToS/DPA).*
