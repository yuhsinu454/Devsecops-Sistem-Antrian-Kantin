require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

async function seedDatabase() {
    const pool = mysql.createPool({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASS,
        database: process.env.DB_NAME
    });

    try {
        console.log('Menghubungkan ke database dan memulai seeding...');

        // Hashing password menggunakan bcrypt (DevSecOps)
        const hashedPassAdmin = await bcrypt.hash('Admin123!', 10);
        const hashedPassPenjual = await bcrypt.hash('Penjual123!', 10);
        const hashedPassMahasiswa = await bcrypt.hash('Mhs123!', 10);

        const defaultUsers = [
            ['admin01', hashedPassAdmin, 'admin'],
            ['penjual01', hashedPassPenjual, 'penjual'],
            ['mahasiswa01', hashedPassMahasiswa, 'mahasiswa']
        ];

        for (const [username, passwordHash, role] of defaultUsers) {
            await pool.query(
                'INSERT IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
                [username, passwordHash, role]
            );
        }

        // Seeding menu awal tanpa duplikasi
        const defaultMenus = [
            ['Ayam Geprek', 15000],
            ['Es Teh Manis', 4000],
            ['Nasi Goreng', 18000]
        ];

        for (const [namaMenu, harga] of defaultMenus) {
            const [existing] = await pool.query(
                'SELECT id FROM menus WHERE nama_menu = ? LIMIT 1',
                [namaMenu]
            );
            if (existing.length === 0) {
                await pool.query(
                    'INSERT INTO menus (nama_menu, harga, tersedia) VALUES (?, ?, TRUE)',
                    [namaMenu, harga]
                );
            }
        }

        console.log('Seeding selesai! Akun (admin01, penjual01, mahasiswa01) & menu awal siap.');
    } catch (error) {
        console.error('Gagal melakukan seeding. Pastikan database sudah siap:', error.message);
    } finally {
        await pool.end();
    }
}

seedDatabase();