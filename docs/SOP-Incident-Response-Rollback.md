# Standard Operating Procedure (SOP)
## Incident Response & Rollback — Sistem Pemesanan Antrean Kantin

**Versi Dokumen:** 1.0  
**Pemilik Sistem:** Tim DevSecOps (Arvi & Yuhsinu)  
**Arsitektur:** Nginx (HTTPS/TLS Reverse Proxy), Frontend, Backend (Node.js/Express), MySQL (`backend_net` internal), Prometheus, Grafana, & Loki.

---

## 1. Tujuan & Ruang Lingkup
SOP ini menjadi panduan operasional standar untuk mendeteksi, mengisolasi, memulihkan, serta melakukan *rollback* secara cepat dan terukur apabila terjadi insiden keamanan (*security incident*) maupun gangguan layanan (*availability incident*) pada Sistem Pemesanan Antrean Kantin.

---

## 2. Klasifikasi Tingkat Insiden (Severity Matrix)

| Level | Kategori | Contoh Insiden | Target Respons (MTTR) |
| :---: | :--- | :--- | :---: |
| **P1 (Critical)** | Layanan lumpuh / kebocoran data aktif | Database MySQL/Backend *down*, kebocoran *secret* (`.env`/`JWT_SECRET`), atau indikasi akses ilegal/eksploitasi *container*. | < 15 menit |
| **P2 (High)** | Degradasi performa / serangan aktif | Lonjakan trafik *brute force* / DoS (HTTP 429/5xx tinggi), Alert `High Backend CPU Usage` berstatus `Firing`, atau *error* autentikasi masif. | < 30 menit |
| **P3 (Medium)** | Anomali minor / temuan non-kritis | Temuan *security header* atau dependensi *Medium/Low* pada pemindaian berkala tanpa dampak langsung ke layanan aktif. | < 24 jam |

---

## 3. Alur Penanganan Insiden (NIST SP 800-61)

### A. Detection & Analysis (Deteksi & Analisis)
1. **Monitoring Metrik:** Pantau notifikasi *Alert Rule* di **Grafana Alerting** (`http://localhost:3001`) dan metrik **Prometheus** (`http://localhost:9090`).
2. **Investigasi Log Terpusat:** Buka **Grafana → Explore → Loki**, lalu periksa log kontainer terkait:
   - `{container="kantin_nginx"}` untuk mendeteksi lonjakan status `429` (*rate limit*), `401/403`, atau `502/500`.
   - `{container="kantin_backend"}` untuk melacak *stack trace*, kegagalan koneksi database, atau percobaan login tidak sah.
3. **Identifikasi Dampak:** Catat waktu kejadian, komponen terdampak, dan tingkat *severity* (P1–P3).

### B. Containment (Isolasi Insiden)
- **Serangan Trafik / DoS:** Perketat nilai `rate` dan `burst` pada `limit_req_zone` di `nginx/nginx.conf`, atau blokir IP penyerang menggunakan direktif `deny <IP>;`, lalu muat ulang Nginx (`docker-compose restart nginx`).
- **Kompromi Kontainer Aplikasi:** Hentikan kontainer terdampak secara langsung tanpa menghapus *volume* database agar bukti forensik dan data tetap aman:
  ```bash
  docker stop kantin_backend

### C. Eradication (Pembersihan AKar Masalah)
1. Perbaiki celah code, konfigurasi nginx.conf, atau pembaruan dependensi (package.json) pada branch perbaikan (hotfix).

2. Pastikan seluruh 5 Security Quality Gates di GitHub Actions (SCA npm audit, SAST Semgrep, Gitleaks, Checkov, dan Trivy) berstatus Passed (Hijau) sebelum di-merge ke main.

3. Jalankan ulang DAST OWASP ZAP Baseline Scan untuk memverifikasi celah telah tertutup. 

### D. Recovery (pemulihan Layanan)
1. Bangun dan jalankan ulang layanan yang sudah bersih:
    ```bash
    docker-compose up -d --build
2. Lakukan verifikasi pasca-pemulihan
 - Status seluruh kontainer Up (docker ps).

 - Redirect HTTP→HTTPS (301) dan halaman utama HTTPS (200 OK) normal.

 - Isolasi jaringan backend_net tetap terjaga (docker exec kantin_nginx ping -c 2 db → bad address).

 - Status Alert di Grafana kembali Normal.

### E. Post-Incident Activity (Evaluasi)
 - Dokumentasikan kronologi, akar masalah (Root Cause Analysis), dan langkah pencegahan pada log repo
 - Perbarui model OWASP Threat Dragon jika ditemukan serangan baru

## 4. Prosedur Rollback Cepat (Fast Rollback)
Jika rilis terbaru (deployment) menyebabkan aplikasi crash, gagal autentikasi, atau memicu lonjakan error 5xx secara tiba-tiba, lakukan rollback ke rilis stabil terakhir yang telah lolos seluruh Security Quality Gates (contoh: tag v1.0.0):
1. Tarik daftar tag rilis stabil dari repo:
    ```bash
    git fetch --tags
    git tag -l
2. Pindah ke versi rilis stabil:
    ```bash
    git checkout v1.0.0
3. Bangun ulang dan jalankan ulang stack container:
    ```bash
    docker-compose down
    docker-compose up -d --build
4. Verifikasi kesehatan sistem:
    ```bash
    docker ps
    curl -Ik https://localhost
5. Setelah layanan kembali normal, buat branch baru dari main untuk memperbaiki bug pada rilis yang gagal sebelum melakukan re-release.