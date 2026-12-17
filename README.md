# Sistem Pemesanan & Antrean Kantin Berbasis DevSecOps

Repositori proyek Tugas Besar mata kuliah **DevSecOps** yang mengimplementasikan arsitektur aplikasi web antrean kantin terkontainerisasi dengan pendekatan *Security by Design*. Proyek ini mencakup *reverse proxy* HTTPS/TLS (*hardened* Nginx), autentikasi JWT & RBAC (Pembeli, Penjual Kantin, dan Admin Sistem), isolasi jaringan internal Docker, *pipeline* CI/CD dengan 5 *Security Quality Gates* (*fail-fast*), pemodelan ancaman STRIDE, serta *observability stack* terpusat menggunakan Prometheus, Grafana, dan Loki.

## Status Proyek

- [x] **Tahap 1:** Perancangan Arsitektur Kontainerisasi (Nginx, Frontend, Node.js, MySQL), Segmentasi Jaringan Docker, & *Hardening* HTTPS/TLS
- [x] **Tahap 2:** Integrasi *Pipeline* CI/CD GitHub Actions dengan 5 *Security Quality Gates* (*Fail-Fast*: SCA, SAST, Gitleaks, Checkov, Trivy)
- [x] **Tahap 3:** Implementasi Autentikasi JWT (`HS256`), *Role-Based Access Control* (RBAC), & Sistem Antrean *Real-Time* Berbasis MySQL
- [x] **Tahap 4:** Integrasi *Observability Stack* (Prometheus, Grafana, Loki, Promtail) & Penyusunan SOP *Incident Response & Rollback*
- [x] **Tahap 5:** Pemodelan Ancaman (*Threat Modeling* STRIDE — OWASP Threat Dragon DFD Level 0–2) & Finalisasi Dokumentasi

---

## Fitur Utama & Kontrol Akses (RBAC)

Aplikasi dirancang dengan satu portal terpadu (`frontend/index.html`) yang menyesuaikan antarmuka berdasarkan peran pengguna, sementara validasi otorisasi dikunci sepenuhnya di sisi *backend* (`verifyToken` dan `authorizeRoles`).

- **Mode Pembeli / Mahasiswa (Publik tanpa Login):** Melihat katalog menu yang tersedia, menambahkan pesanan beserta catatan, memproses *checkout* dengan validasi harga resmi di server (*anti-parameter tampering*), serta memantau papan nomor antrean *real-time*.
- **Panel Penjual Kantin (`penjual`):** Melihat ringkasan statistik antrean aktif, pesanan selesai, dan total pendapatan; memproses pesanan (`menunggu` → `diproses`) agar tampil pada layar panggilan; serta menyelesaikan pesanan (`selesai`) secara *soft delete* sehingga riwayat audit tetap tersimpan di MySQL.
- **Panel Admin Sistem (`admin`):** Memiliki akses penuh ke seluruh tab (**Pembeli**, **Penjual**, dan **Admin**), menambahkan menu baru, mengubah status ketersediaan menu (`Tersedia` / `Habis`), memantau daftar akun RBAC, serta tautan langsung menuju *dashboard* Grafana dan Prometheus.
- **Integritas Nomor Antrean:** Pembuatan nomor antrean (`A01`, `A02`, dst.) menggunakan transaksi MySQL (`SELECT ... FOR UPDATE`) untuk mencegah *race condition* dan nomor duplikat.

### Matriks Hak Akses (RBAC)

| Fitur / Akses | Pembeli (Publik) | Penjual Kantin | Admin Sistem |
| :--- | :---: | :---: | :---: |
| Lihat Katalog Menu & Status Antrean *Real-Time* | Ya | Ya | Ya |
| Buat Pesanan (*Checkout* tanpa Login) | Ya | Tidak | Ya |
| Kelola Antrean Masuk (`Proses` / `Selesai`) & Rekap Penjualan | Tidak | Ya | Ya |
| Tambah Menu & Ubah Ketersediaan Menu | Tidak | Tidak | Ya |
| Lihat Daftar Akun Terdaftar & Akses Monitoring | Tidak | Tidak | Ya |

---

## Arsitektur Sistem & Segmentasi Jaringan

Sistem dijalankan menggunakan Docker Compose dengan 8 kontainer yang dipisahkan ke dalam 3 jaringan virtual (*segmented networks*) untuk meminimalkan *attack surface* dan *lateral movement*.

| Layanan (Container) | Image / Stack | Port | Jaringan Docker | Kontrol Keamanan Utama |
| :--- | :--- | :---: | :--- | :--- |
| **Security Gateway** (`kantin_nginx`) | `nginx:alpine` | `80`, `443` | `frontend_net` | Redirect HTTP→HTTPS (`301`), TLS 1.2/1.3, *Rate Limiting* (`10r/s`, `burst=20`), HSTS, CSP ketat, `server_tokens off`, custom 404 |
| **Frontend UI** (`kantin_frontend`) | `nginxinc/nginx-unprivileged:alpine` | `8080` (internal) | `frontend_net` | Non-root (`USER nginx`), rendering DOM aman dari XSS (`textContent`), `HEALTHCHECK` aktif |
| **Backend API** (`kantin_backend`) | `node:22-alpine` (Express) | `3000` (internal) | `frontend_net`, `backend_net`, `monitoring_net` | OS ter-patch, `npm`/`npx`/`yarn` dihapus dari *image* produksi, `USER node`, `helmet`, `bcrypt`, JWT `HS256`, *parameterized query*, JSON *structured logging* |
| **Database** (`kantin_db`) | `mysql:8.0` | `3306` (internal) | `backend_net` (`internal: true`) | Isolasi penuh tanpa akses internet/publik maupun akses langsung dari kontainer Nginx |
| **Metrics Scraper** (`kantin_prometheus`) | `prom/prometheus` | `9090` | `monitoring_net` | Scraping metrik `/metrics` backend setiap 15 detik (`prom-client`) |
| **Visualization** (`kantin_grafana`) | `grafana/grafana:latest` | `3001` | `monitoring_net` | *Dashboard* metrik performa, *alerting*, dan eksplorasi log Loki |
| **Log Aggregation** (`kantin_loki` & `kantin_promtail`) | `grafana/loki:2.9.8` & `promtail:2.9.8` | `3100` (internal) | `monitoring_net` | Pengumpulan log seluruh kontainer Docker secara terpusat untuk kebutuhan audit trail & investigasi insiden |

---

## Pipeline CI/CD & 5 Security Quality Gates

Setiap `push` atau `pull_request` ke cabang `main` secara otomatis menjalankan `.github/workflows/devsecops-pipeline.yml` dengan kebijakan **Fail-Fast** (proses berhenti apabila ditemukan celah kritis/tinggi).

| Tahap | Kategori Keamanan | Tool | Target & Kebijakan |
| :---: | :--- | :--- | :--- |
| **1** | **SCA** (*Software Composition Analysis*) | `npm audit` | Memindai dependensi `backend/` (`--audit-level=high`) |
| **2** | **SAST** (*Static Application Security Testing*) | Semgrep (`p/nodejs`) | Analisis statis kode sumber untuk deteksi celah OWASP Top 10 |
| **3** | **Secrets Detection** | Gitleaks (`.gitleaks.toml`) | Mencegah *hardcoded password*, kredensial database, dan `JWT_SECRET` masuk ke repositori |
| **4** | **IaC Security** | Checkov | Validasi keamanan `Dockerfile` (`soft_fail: false`) |
| **5** | **Container Image Scan** | Trivy | Memindai *image* `kantin-backend` dari CVE OS & pustaka (`CRITICAL,HIGH`, `exit-code: 1`) |

---

## Ringkasan Endpoint API

| Method | Endpoint | Akses / RBAC | Deskripsi |
| :---: | :--- | :--- | :--- |
| `POST` | `/api/login` | Publik | Autentikasi akun menggunakan `bcrypt` dan menghasilkan token JWT (`HS256`, berlaku 2 jam) |
| `GET` | `/api/me` | JWT (`all`) | Memverifikasi sesi token aktif dan mengembalikan identitas serta peran pengguna |
| `GET` | `/api/menus` | Publik | Mengambil daftar katalog menu dan harga resmi dari tabel `menus` |
| `POST` | `/api/menus` | JWT (`admin`) | Menambahkan menu baru ke database |
| `PATCH` | `/api/menus/:id` | JWT (`admin`) | Memperbarui harga atau status ketersediaan menu (`tersedia`) |
| `GET` | `/api/queue` | Publik | Mengambil daftar nomor antrean berstatus `diproses` dan `menunggu` secara *real-time* |
| `POST` | `/api/orders` | Publik / Optional JWT | Membuat pesanan baru dengan validasi harga dari MySQL dan penguncian nomor antrean |
| `GET` | `/api/orders` | JWT (`penjual`, `admin`) | Mengambil antrean aktif, riwayat pesanan selesai, dan ringkasan pendapatan |
| `PATCH` | `/api/orders/:nomorAntrean/status` | JWT (`penjual`, `admin`) | Memperbarui status pesanan (`menunggu`, `diproses`, `selesai`) |
| `GET` | `/api/admin/users` | JWT (`admin`) | Menampilkan daftar akun terdaftar beserta perannya (tanpa `password_hash`) |
| `GET` | `/metrics` | Internal (`monitoring_net`) | Endpoint metrik Node.js untuk *scraping* Prometheus |

---

## Struktur Direktori

```text
.
├── .github/
│   └── workflows/
│       └── devsecops-pipeline.yml     # Pipeline CI/CD dengan 5 Security Quality Gates
├── backend/
│   ├── src/
│   │   ├── seed.js                    # Seeder akun default (RBAC) & data menu awal
│   │   └── server.js                  # Express API, JWT, RBAC, MySQL transaction, & metrics
│   ├── .dockerignore
│   ├── Dockerfile                     # Hardened Node 22 Alpine (non-root & stripped npm)
│   └── package.json
├── database/
│   └── init.sql                       # Skema tabel users, menus, dan pesanan
├── docs/
│   └── SOP-Incident-Response-Rollback.md
├── frontend/
│   ├── Dockerfile                     # Hardened Nginx unprivileged container
│   └── index.html                     # Portal terpadu (Pembeli, Penjual, & Admin)
├── monitoring/
│   ├── loki-config.yml
│   ├── prometheus.yml
│   └── promtail-config.yml
├── nginx/
│   └── nginx.conf                     # Konfigurasi HTTPS/TLS, Security Headers, & Rate Limiting
├── .env.example                       # Template environment variables
├── .gitignore
├── .gitleaks.toml                     # Aturan deteksi secret custom Gitleaks
├── docker-compose.yml                 # Orkestrasi 8 layanan & 3 jaringan tersegmentasi
└── README.md
```

---

## Panduan Instalasi & Menjalankan Lokal

### Prasyarat
- **Docker** & **Docker Compose** (Docker Desktop aktif)
- **OpenSSL** (sudah tersedia pada **Git Bash** di Windows)

### 1. Clone Repositori & Siapkan `.env`
Salin template `.env.example` menjadi `.env`, lalu sesuaikan nilai kredensial lokal Anda (file `.env` diabaikan oleh `.gitignore` dan tidak diunggah ke GitHub):

```bash
git clone [https://github.com/yuhsinu454/Devsecops-Sistem-Antrian-Kantin.git](https://github.com/yuhsinu454/Devsecops-Sistem-Antrian-Kantin.git)
cd Devsecops-Sistem-Antrian-Kantin
cp .env.example .env
```

### 2. Buat Sertifikat SSL/TLS Lokal (*Self-Signed*)
Folder `nginx/certs/` tidak disimpan di repositori demi keamanan kunci privat. Jalankan perintah berikut di **Git Bash**:

```bash
mkdir -p nginx/certs
MSYS_NO_PATHCONV=1 openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout nginx/certs/server.key \
  -out nginx/certs/server.crt \
  -subj "/CN=localhost"
```
*(Jika menggunakan PowerShell/CMD tanpa Git Bash, hapus awalan `MSYS_NO_PATHCONV=1`.)*

### 3. Jalankan Seluruh Stack Docker
```bash
docker-compose up -d --build
```
Pastikan seluruh kontainer berjalan normal dengan `docker ps`.

### 4. Inisialisasi Data Awal (*Database Seeding*)
Tunggu sekitar 15–20 detik hingga kontainer MySQL selesai inisialisasi, lalu jalankan skrip *seeder* untuk membuat akun default dan 3 menu awal:

```bash
docker exec kantin_backend node src/seed.js
```

> **Catatan Troubleshooting:** Jika muncul error `Access denied for user 'kantin_user'` karena perubahan kredensial `.env` pada volume database lama, reset volume terlebih dahulu dengan menjalankan `docker-compose down -v`, lalu ulangi langkah 3 dan 4.

### 5. Akses Layanan & Akun Demo

| Layanan | URL Lokal | Keterangan |
| :--- | :--- | :--- |
| **Web Kantin (HTTPS)** | `https://localhost` | Klik *Advanced* → *Proceed to localhost* (sertifikat *self-signed* lokal) |
| **Grafana Dashboard** | `http://localhost:3001` | Visualisasi metrik Prometheus & log terpusat Loki |
| **Prometheus UI** | `http://localhost:9090` | *Target scraping* & kueri metrik mentah `backend_api` |

**Daftar akun hasil `backend/src/seed.js`:**
- **Admin Sistem:** `admin01` / `Admin123!`
- **Penjual Kantin:** `penjual01` / `Penjual123!`
- **Mahasiswa (uji penolakan RBAC `403`):** `mahasiswa01` / `Mhs123!`

---

## Operasional Keamanan & Dokumentasi

- **Threat Modeling:** Pemodelan ancaman berbasis metodologi **STRIDE** disusun menggunakan **OWASP Threat Dragon** mencakup DFD Level 0, DFD Level 1, dan DFD Level 2 (`1.0` Autentikasi, `2.0` Pemesanan, `3.0` Manajemen Antrean, `4.0` Logging & Monitoring).
- **Incident Response & Fast Rollback:** Prosedur klasifikasi insiden (P1–P3), alur penanganan berbasis **NIST SP 800-61**, isolasi kontainer, serta langkah *rollback* rilis stabil didokumentasikan pada [`docs/SOP-Incident-Response-Rollback.md`](docs/SOP-Incident-Response-Rollback.md).

---

## Tim Pengembang

- **Yuhsinu Syahbani Putra** (`@yuhsinu454`)
- **Arvi Mohamad Faith Zeal Beryliyana** (`@arvifaith`)
- **Dosen Pengampu / Reviewer:** Dr. Yudha Purwanto, S.T., M.T.
