# Catatan Audit & Perbaikan V8.16.1

- Menghapus nilai kredensial/token dan URL QRIS aktif dari `.env.example`; gunakan token baru dan isi variabel pada environment deployment.
- Menambahkan antrean pembuatan order per server/kategori agar dua modal yang dikirim bersamaan tidak membaca nomor aktif yang sama; proses menunggu memakai deferred reply Discord. Tetap jalankan satu instance bot sesuai batasan SQLite.
- Menyesuaikan cleanup ticket Completed dengan dokumentasi: ticket yang belum/ sudah memberi feedback akan dihapus setelah 24 jam jika masih berstatus Completed. Ticket yang sudah mengirim feedback tetap mengikuti cleanup 15 detik.
- Memperbarui versi package dan judul README agar konsisten dengan lini V8.16.
- Menambahkan `TICKET_ART_CATEGORY_ID` ke template deployment Render.

Validasi lokal: `node --check src/index.js` berhasil. Integrasi Discord, permission server, QRIS URL, dan deployment belum diuji secara live.
