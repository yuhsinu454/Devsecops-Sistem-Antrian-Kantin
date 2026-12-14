require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const client = require('prom-client');

const app = express();

// Monitoring dan Metrik Prometheus
client.collectDefaultMetrics();

app.get('/metrics', async (req, res) => {
    res.set('Content-Type', client.register.contentType);
    res.send(await client.register.metrics());
});

// Middleware Keamanan
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '50kb' }));

// Koneksi Database MySQL
const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

const ALLOWED_STATUSES = new Set(['menunggu', 'diproses', 'selesai']);

function formatQueueCode(num) {
    return `A${String(num).padStart(2, '0')}`;
}

function logEvent(level, event, details = {}) {
    console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        event,
        ...details
    }));
}

// Middleware Validasi JWT
const verifyToken = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Token tidak tersedia.' });
    }

    const tokenPart = authHeader.slice(7);
    jwt.verify(tokenPart, process.env.JWT_SECRET, { algorithms: ['HS256'] }, (err, decoded) => {
        if (err) {
            return res.status(401).json({ error: 'Sesi tidak valid atau kedaluwarsa.' });
        }
        req.user = decoded;
        return next();
    });
};

// Middleware RBAC (Role-Based Access Control)
const authorizeRoles = (...allowedRoles) => (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
        logEvent('warn', 'ACCESS_DENIED_RBAC', {
            userId: req.user ? req.user.id : null,
            role: req.user ? req.user.role : 'anonymous',
            method: req.method,
            path: req.originalUrl
        });
        return res.status(403).json({ error: 'Akses ditolak: Anda tidak memiliki izin untuk aksi ini.' });
    }
    return next();
};

// Autentikasi opsional (untuk pembeli walk-in tanpa login atau Admin dalam mode pembeli)
const optionalAuth = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        req.user = null;
        return next();
    }

    const tokenPart = authHeader.slice(7);
    jwt.verify(tokenPart, process.env.JWT_SECRET, { algorithms: ['HS256'] }, (err, decoded) => {
        req.user = err ? null : decoded;
        return next();
    });
};

// ==================== AUTH ====================

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body || {};

    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
        return res.status(400).json({ error: 'Username dan password wajib diisi.' });
    }

    const cleanUsername = username.trim();

    try {
        const [rows] = await pool.query(
            'SELECT id, username, password_hash, role FROM users WHERE username = ? LIMIT 1',
            [cleanUsername]
        );
        if (rows.length === 0) {
            logEvent('warn', 'LOGIN_FAILED', { username: cleanUsername });
            return res.status(401).json({ error: 'Username atau password salah.' });
        }

        const user = rows[0];
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            logEvent('warn', 'LOGIN_FAILED', { username: cleanUsername });
            return res.status(401).json({ error: 'Username atau password salah.' });
        }

        const token = jwt.sign(
            { id: user.id, username: user.username, role: user.role },
            process.env.JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '2h' }
        );

        logEvent('info', 'LOGIN_SUCCESS', { userId: user.id, username: user.username, role: user.role });
        return res.json({
            message: 'Login berhasil',
            token,
            user: {
                id: user.id,
                username: user.username,
                role: user.role
            }
        });
    } catch (error) {
        logEvent('error', 'LOGIN_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
    }
});

app.get('/api/me', verifyToken, (req, res) => {
    return res.json({ user: req.user });
});

// ==================== MENU ====================

app.get('/api/menus', async (req, res) => {
    try {
        const [rows] = await pool.query(
            'SELECT id, nama_menu, harga, tersedia FROM menus ORDER BY id ASC'
        );
        const menus = rows.map((row) => ({
            id: row.id,
            nama_menu: row.nama_menu,
            harga: Number(row.harga),
            tersedia: Boolean(row.tersedia)
        }));
        return res.json({ menus });
    } catch (error) {
        logEvent('error', 'GET_MENUS_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal memuat daftar menu.' });
    }
});

app.post('/api/menus', verifyToken, authorizeRoles('admin'), async (req, res) => {
    const { nama_menu, harga } = req.body || {};

    if (typeof nama_menu !== 'string' || nama_menu.trim().length < 2 || nama_menu.trim().length > 100) {
        return res.status(400).json({ error: 'Nama menu harus 2 hingga 100 karakter.' });
    }

    const numericPrice = Number(harga);
    if (!Number.isFinite(numericPrice) || numericPrice < 500 || numericPrice > 1000000) {
        return res.status(400).json({ error: 'Harga menu tidak valid (Rp 500 - Rp 1.000.000).' });
    }

    const cleanName = nama_menu.trim();

    try {
        const [result] = await pool.query(
            'INSERT INTO menus (nama_menu, harga, tersedia) VALUES (?, ?, TRUE)',
            [cleanName, numericPrice]
        );

        logEvent('info', 'MENU_CREATED', {
            actorId: req.user.id,
            actorRole: req.user.role,
            menuId: result.insertId,
            nama_menu: cleanName,
            harga: numericPrice
        });

        return res.status(201).json({
            message: 'Menu berhasil ditambahkan.',
            menu: { id: result.insertId, nama_menu: cleanName, harga: numericPrice, tersedia: true }
        });
    } catch (error) {
        logEvent('error', 'CREATE_MENU_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal menambahkan menu.' });
    }
});

app.patch('/api/menus/:id', verifyToken, authorizeRoles('admin'), async (req, res) => {
    const menuId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(menuId) || menuId <= 0) {
        return res.status(400).json({ error: 'ID menu tidak valid.' });
    }

    const { tersedia, harga } = req.body || {};

    try {
        const [existing] = await pool.query('SELECT id, harga, tersedia FROM menus WHERE id = ? LIMIT 1', [menuId]);
        if (existing.length === 0) {
            return res.status(404).json({ error: 'Menu tidak ditemukan.' });
        }

        const nextTersedia = typeof tersedia === 'boolean' ? tersedia : Boolean(existing[0].tersedia);
        let nextHarga = Number(existing[0].harga);

        if (harga !== undefined) {
            const parsedHarga = Number(harga);
            if (!Number.isFinite(parsedHarga) || parsedHarga < 500 || parsedHarga > 1000000) {
                return res.status(400).json({ error: 'Harga menu tidak valid.' });
            }
            nextHarga = parsedHarga;
        }

        await pool.query(
            'UPDATE menus SET harga = ?, tersedia = ? WHERE id = ?',
            [nextHarga, nextTersedia, menuId]
        );

        logEvent('info', 'MENU_UPDATED', {
            actorId: req.user.id,
            actorRole: req.user.role,
            menuId,
            harga: nextHarga,
            tersedia: nextTersedia
        });

        return res.json({ message: 'Menu berhasil diperbarui.' });
    } catch (error) {
        logEvent('error', 'UPDATE_MENU_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal memperbarui menu.' });
    }
});

// ==================== ANTREAN PUBLIK & PEMESANAN ====================

app.get('/api/queue', async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT nomor_antrean, status, MIN(created_at) AS waktu_pesan
             FROM pesanan
             WHERE status IN ('menunggu', 'diproses')
             GROUP BY nomor_antrean, status
             ORDER BY nomor_antrean ASC`
        );

        const diproses = [];
        const menunggu = [];

        for (const row of rows) {
            const entry = {
                nomor: row.nomor_antrean,
                kode: formatQueueCode(row.nomor_antrean),
                status: row.status,
                waktu: row.waktu_pesan
            };
            if (row.status === 'diproses') {
                diproses.push(entry);
            } else {
                menunggu.push(entry);
            }
        }

        return res.json({ diproses, menunggu });
    } catch (error) {
        logEvent('error', 'GET_QUEUE_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal memuat status antrean.' });
    }
});

app.post('/api/orders', optionalAuth, async (req, res) => {
    const { items, catatan } = req.body || {};

    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
        return res.status(400).json({ error: 'Daftar pesanan tidak valid (minimal 1, maksimal 50 item).' });
    }

    const cleanNote = typeof catatan === 'string' ? catatan.trim().slice(0, 250) : '';

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Ambil harga resmi langsung dari MySQL (anti Parameter Tampering)
        const [menuRows] = await connection.query(
            'SELECT id, nama_menu, harga, tersedia FROM menus WHERE tersedia = TRUE'
        );

        const menuById = new Map();
        const menuByName = new Map();
        for (const m of menuRows) {
            const normalized = { id: m.id, nama_menu: m.nama_menu, harga: Number(m.harga) };
            menuById.set(m.id, normalized);
            menuByName.set(m.nama_menu, normalized);
        }

        let verifiedTotal = 0;
        const verifiedItems = [];

        for (const item of items) {
            if (!item || typeof item !== 'object') {
                await connection.rollback();
                return res.status(400).json({ error: 'Format item pesanan tidak valid.' });
            }

            let matchedMenu = null;
            if (Number.isInteger(item.menu_id) && menuById.has(item.menu_id)) {
                matchedMenu = menuById.get(item.menu_id);
            } else if (typeof item.nama === 'string' && menuByName.has(item.nama)) {
                matchedMenu = menuByName.get(item.nama);
            }

            if (!matchedMenu) {
                await connection.rollback();
                return res.status(400).json({ error: 'Salah satu menu tidak ditemukan atau sedang habis.' });
            }

            verifiedTotal += matchedMenu.harga;
            verifiedItems.push(matchedMenu);
        }

        // Tentukan user_id (dari JWT jika login, atau akun walk-in mahasiswa01)
        let buyerUserId = req.user ? req.user.id : null;
        if (!buyerUserId) {
            const [guestRows] = await connection.query(
                "SELECT id FROM users WHERE role = 'mahasiswa' ORDER BY id ASC LIMIT 1"
            );
            if (guestRows.length === 0) {
                await connection.rollback();
                return res.status(503).json({ error: 'Database belum di-seed. Jalankan seed.js terlebih dahulu.' });
            }
            buyerUserId = guestRows[0].id;
        }

        // Kunci nomor antrean terakhir dalam transaksi untuk mencegah race condition
        const [maxRows] = await connection.query(
            'SELECT COALESCE(MAX(nomor_antrean), 0) AS max_q FROM pesanan FOR UPDATE'
        );
        const nextQueueNum = Number(maxRows[0].max_q) + 1;

        for (const menuItem of verifiedItems) {
            await connection.query(
                `INSERT INTO pesanan (user_id, menu_id, nomor_antrean, status, catatan_pesanan)
                 VALUES (?, ?, ?, 'menunggu', ?)`,
                [buyerUserId, menuItem.id, nextQueueNum, cleanNote || null]
            );
        }

        await connection.commit();

        const nomorAntrean = formatQueueCode(nextQueueNum);
        logEvent('info', 'ORDER_CREATED', {
            userId: buyerUserId,
            nomorAntrean,
            itemCount: verifiedItems.length,
            total: verifiedTotal
        });

        return res.status(201).json({
            message: 'Pesanan berhasil diproses',
            nomorAntrean,
            nomor: nextQueueNum,
            total: verifiedTotal
        });
    } catch (error) {
        await connection.rollback();
        logEvent('error', 'ORDER_CREATE_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal memproses pesanan.' });
    } finally {
        connection.release();
    }
});

// ==================== PANEL PENJUAL & ADMIN (RBAC) ====================

app.get('/api/orders', verifyToken, authorizeRoles('penjual', 'admin'), async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT p.id, p.nomor_antrean, p.status, p.catatan_pesanan, p.created_at,
                    m.nama_menu, m.harga, u.username AS pemesan
             FROM pesanan p
             JOIN menus m ON p.menu_id = m.id
             LEFT JOIN users u ON p.user_id = u.id
             ORDER BY p.nomor_antrean ASC, p.id ASC`
        );

        const groupedMap = new Map();

        for (const row of rows) {
            const qNum = row.nomor_antrean;
            if (!groupedMap.has(qNum)) {
                groupedMap.set(qNum, {
                    nomor: qNum,
                    kode: formatQueueCode(qNum),
                    status: row.status,
                    catatan: row.catatan_pesanan || '',
                    pemesan: row.pemesan || 'Pembeli',
                    waktu: row.created_at,
                    total: 0,
                    itemCounts: new Map()
                });
            }

            const orderObj = groupedMap.get(qNum);
            orderObj.total += Number(row.harga);
            const prevCount = orderObj.itemCounts.get(row.nama_menu) || 0;
            orderObj.itemCounts.set(row.nama_menu, prevCount + 1);
        }

        const activeOrders = [];
        const completedOrders = [];
        let totalPendapatan = 0;

        for (const orderObj of groupedMap.values()) {
            const itemsSummary = [];
            for (const [nama, qty] of orderObj.itemCounts.entries()) {
                itemsSummary.push({ nama, qty });
            }

            const formatted = {
                nomor: orderObj.nomor,
                kode: orderObj.kode,
                status: orderObj.status,
                catatan: orderObj.catatan,
                pemesan: orderObj.pemesan,
                waktu: orderObj.waktu,
                total: orderObj.total,
                items: itemsSummary
            };

            if (orderObj.status === 'selesai') {
                completedOrders.push(formatted);
                totalPendapatan += orderObj.total;
            } else {
                activeOrders.push(formatted);
            }
        }

        // Urutkan riwayat selesai dari yang paling baru
        completedOrders.sort((a, b) => b.nomor - a.nomor);

        return res.json({
            activeOrders,
            completedOrders,
            summary: {
                antreanAktif: activeOrders.length,
                transaksiSelesai: completedOrders.length,
                totalPendapatan
            }
        });
    } catch (error) {
        logEvent('error', 'GET_ORDERS_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal mengambil daftar pesanan.' });
    }
});

// Soft delete antrean: ubah status ke 'diproses' atau 'selesai' agar riwayat audit tetap tersimpan
app.patch('/api/orders/:nomorAntrean/status', verifyToken, authorizeRoles('penjual', 'admin'), async (req, res) => {
    const queueNum = Number.parseInt(req.params.nomorAntrean, 10);
    const { status } = req.body || {};

    if (!Number.isInteger(queueNum) || queueNum <= 0) {
        return res.status(400).json({ error: 'Nomor antrean tidak valid.' });
    }

    if (typeof status !== 'string' || !ALLOWED_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Status tidak valid (gunakan: menunggu, diproses, selesai).' });
    }

    try {
        const [result] = await pool.query(
            'UPDATE pesanan SET status = ? WHERE nomor_antrean = ?',
            [status, queueNum]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Nomor antrean tidak ditemukan.' });
        }

        logEvent('info', 'ORDER_STATUS_UPDATED', {
            actorId: req.user.id,
            actorUsername: req.user.username,
            actorRole: req.user.role,
            nomorAntrean: formatQueueCode(queueNum),
            newStatus: status
        });

        return res.json({
            message: `Status antrean ${formatQueueCode(queueNum)} diperbarui menjadi ${status}.`,
            nomorAntrean: formatQueueCode(queueNum),
            status
        });
    } catch (error) {
        logEvent('error', 'UPDATE_ORDER_STATUS_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal memperbarui status antrean.' });
    }
});

// Endpoint khusus Admin untuk melihat daftar akun (tanpa password_hash)
app.get('/api/admin/users', verifyToken, authorizeRoles('admin'), async (req, res) => {
    try {
        const [rows] = await pool.query(
            'SELECT id, username, role, created_at FROM users ORDER BY id ASC'
        );
        return res.json({ users: rows });
    } catch (error) {
        logEvent('error', 'GET_USERS_ERROR', { message: error.message });
        return res.status(500).json({ error: 'Gagal mengambil daftar pengguna.' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Backend Server DevSecOps berjalan di port ${PORT}`);
});