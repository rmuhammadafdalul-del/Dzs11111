# DZS Commission Bot V8.16.1 FINAL

Bot commission Discord berbasis Node.js 20, discord.js 14, dan SQLite. Target deploy: Railway, Render Background Worker, dan Pterodactyl.

## Struktur Discord yang dipakai

- **ORDER category**: hanya tempat channel-panel Create Ticket.
- **TIKET SKIN category**: ticket Skin aktual.
- **TIKET ANIMASI category**: ticket Animasi aktual.
- **TIKET LOGO category**: ticket Logo aktual.
- **TIKET RENDER category**: ticket Render aktual.
- **TIKET ART category**: ticket Art aktual.
- **TESTIMONI channel**: semua feedback/rating customer.
- **LOG channel**: log aktivitas (opsional).

Customer boleh membuat banyak ticket/order sekaligus (multi-ticket). Tidak ada constraint satu ticket aktif per customer.

## Environment Variables

```env
DISCORD_TOKEN=PASTE_BOT_TOKEN_HERE
GUILD_ID=PASTE_SERVER_ID_HERE
ORDER_CATEGORY_ID=PASTE_ORDER_CATEGORY_ID_HERE
TICKET_SKIN_CATEGORY_ID=PASTE_TIKET_SKIN_CATEGORY_ID_HERE
TICKET_ANIMASI_CATEGORY_ID=PASTE_TIKET_ANIMASI_CATEGORY_ID_HERE
TICKET_LOGO_CATEGORY_ID=PASTE_TIKET_LOGO_CATEGORY_ID_HERE
TICKET_RENDER_CATEGORY_ID=PASTE_TIKET_RENDER_CATEGORY_ID_HERE
TICKET_ART_CATEGORY_ID=PASTE_TIKET_ART_CATEGORY_ID_HERE
TESTIMONI_CHANNEL_ID=PASTE_TESTIMONI_CHANNEL_ID_HERE
LOG_CHANNEL_ID=PASTE_LOG_CHANNEL_ID_HERE
STAFF_ROLE_ID=PASTE_STAFF_ROLE_ID_HERE
DATA_DIR=./data

# Opsional (V8.15) — reward role feedback
FEEDBACK_REWARD_ROLE_ID=PASTE_ROLE_REWARD_ID_HERE
FEEDBACK_REWARD_THRESHOLD=8
```

`LOG_CHANNEL_ID` opsional. Variable category ticket per jenis **wajib** agar ticket tidak salah masuk ke ORDER.

## Setup panel

Staff/Admin menjalankan command di channel text yang berada di dalam **ORDER category**:

- `/setup-commission skin`
- `/setup-commission animasi`
- `/setup-commission logo`
- `/setup-commission render`
- `/setup-commission art`

Command tersebut memasang panel Create Ticket. Ticket yang dibuat masuk ke category khusus berdasarkan jenis commission.

`/setup-feedback` memasang panel informasi feedback di `TESTIMONI_CHANNEL_ID`.

## Animasi

Panel Animasi memiliki Basic, Medium, dan Hight tanpa harga, dengan deskripsi produk dan catatan Fighting Style. Fighting Style hanya untuk Medium/Hight sesuai spesifikasi project.

## Art

Panel Art berisi semua pilihan pada referensi yang diberikan, tanpa menampilkan harga: Half Body (Chiby Solo, Chiby Duo, Dewasa Solo, Dewasa Duo, VTuber Chiby, VTuber Dewasa) dan Full Body dengan pilihan yang sama. Customer memilih jenis Art melalui dropdown sebelum mengisi detail request.

## Workflow ticket

1. Customer memilih produk pada panel di ORDER.
2. Customer mengisi detail request.
3. Bot membuat order ID otomatis `DZS-0001`, dst.
4. Ticket private dibuat pada category khusus produk.
5. Staff dapat Claim; claim bersifat atomic sehingga satu ticket hanya dapat di-claim satu worker. Worker dapat melepas claim dengan `/cabut ticket:DZS-0001`, lalu ticket kembali Open.
6. Status: Open → Progress → Waiting → Completed.
7. Setelah Completed, customer dapat memberi rating 1–5 + review.
8. Feedback dikirim ke TESTIMONI.
9. Ticket dihapus 15 detik setelah feedback.
10. Ticket completed yang belum diberi feedback dibersihkan otomatis setelah 24 jam.

## Railway

- Deploy project menggunakan Dockerfile.
- Isi semua variables di atas.
- Tambahkan Railway Volume dengan mount path `/app/data`.
- Untuk konfigurasi sekarang, boleh set `DATA_DIR=/app/data` agar eksplisit.

## Render

Gunakan `render.yaml` atau Background Worker Docker manual. Persistent Disk dipasang ke `/app/data` dan `DATA_DIR=/app/data`.

## Pterodactyl

Gunakan Node.js 20+. Startup: `npm start`. Untuk filesystem persistent, gunakan `DATA_DIR=./data`.

## Discord permissions

Bot membutuhkan setidaknya View Channels, Send Messages, Embed Links, Read Message History, Attach Files, Manage Channels, dan Manage Messages. `Manage Roles` diperlukan untuk fitur Reward Role Feedback (V8.15) bila `FEEDBACK_REWARD_ROLE_ID` diisi. Role bot juga harus berada **di atas** role reward.

## Database

SQLite cocok untuk satu instance bot. Jangan menjalankan beberapa replica yang menulis database SQLite yang sama. Backup `data/commission.sqlite` atau `/app/data/commission.sqlite` sesuai platform.


## Pesan awal ticket

Setelah customer membuat ticket, bot otomatis mengirim pesan: **“Selagi menunggu Worker menjawab Tiket, bisa kirim referensinya dulu yah”** dan mengarahkan customer untuk mengirim gambar, video, link, atau referensi lain.

## Active ticket numbering

Active tickets are automatically compacted in creation order. If the active tickets are DZS-0001, DZS-0002, DZS-0003 and DZS-0001 is completed/removed from the active queue, the remaining active tickets become DZS-0001 and DZS-0002. When there are no active tickets left, the next ticket starts again at DZS-0001.

A completed ticket is renamed to `completed-dzs-XXXX` while its customer feedback is pending, so its historical order number remains available for the feedback record without blocking the active numbering.

## QRIS per Commission (V8.8)
Bot menyediakan satu command `/qris` dengan subcommand berbeda:
- `/qris skin`
- `/qris animasi`
- `/qris render`
- `/qris logo`
- `/qris art`

Setiap subcommand membaca QRIS yang berbeda dari Railway Variable:
- `QRIS_SKIN_URL`
- `QRIS_ANIMASI_URL`
- `QRIS_RENDER_URL`
- `QRIS_LOGO_URL`
- `QRIS_ART_URL`

Isi masing-masing variable dengan direct URL gambar QRIS yang sesuai.


## V8.9 ART setup fix
- Art memakai 2 dropdown terpisah: Half Body dan Full Body.
- `/setup-commission art` memakai deferred reply agar tidak timeout saat Discord API lambat.
- Error saat setup sekarang dikembalikan ke interaction, bukan hanya masuk log.

## Anti-Link per Channel (V8.14)

Admin dapat mengatur Anti-Link tanpa mengubah source code. Pengaturan disimpan di SQLite (`anti_link_channels`) dan berlaku terpisah untuk setiap channel.

Slash command:
- `/anti-link enable channel:#nama-channel` — aktifkan penghapusan pesan yang mengandung link.
- `/anti-link disable channel:#nama-channel` — nonaktifkan Anti-Link di channel tersebut.
- `/anti-link list` — tampilkan semua channel yang Anti-Link-nya aktif. Channel yang tidak tercantum berarti OFF.

Persyaratan:
1. Aktifkan **Message Content Intent** pada Discord Developer Portal → Bot → Privileged Gateway Intents.
2. Berikan bot permission **View Channel**, **Read Message History**, **Send Messages**, dan **Manage Messages** pada channel yang dilindungi.
3. Command hanya dapat dijalankan anggota dengan permission **Manage Server** atau **Administrator**.
4. Hanya channel yang diaktifkan secara eksplisit yang diperiksa. Channel lain tetap mengizinkan link.
5. Filter mengenali URL `http(s)://`, `www.` dan domain dengan akhiran umum (misalnya `.com`, `.net`, `.id`, `.gg`). Teks biasa/penomoran seperti `1.ipul` tidak dianggap URL.

Catatan: Pesan yang berisi URL di channel ON akan dihapus. Bot mengirim pemberitahuan singkat kepada pengirim, lalu menghapus pemberitahuan tersebut setelah 5 detik.

## Reward Role Feedback (V8.15)

Customer yang sudah mengirim feedback sebanyak target (default **8**) otomatis mendapat role spesial, langsung saat feedback ke-8 disimpan.

Setting lewat Railway Variable (tanpa ubah source code):
- `FEEDBACK_REWARD_ROLE_ID` — ID role reward. **Kosong = fitur OFF.**
- `FEEDBACK_REWARD_THRESHOLD` — jumlah feedback yang dibutuhkan. Default `8`. Nilai tidak valid akan kembali ke 8.

Cara kerja:
1. Setelah feedback tersimpan, bot menghitung total feedback customer di server (semua jenis commission digabung).
2. Jika total sudah mencapai target dan customer belum punya role tersebut, bot memberikannya. Customer yang sudah punya role tidak diberi ulang.
3. Customer melihat ucapan selamat di balasan konfirmasi feedback. Sebelum target tercapai, balasan menampilkan progress (contoh: `5/8`).
4. Kejadian reward (berhasil/gagal) dicatat di `LOG_CHANNEL_ID`. Role tidak menimbulkan ping.
5. Role bersifat permanen; bot tidak pernah mencabutnya. Jika customer sudah punya lebih dari target (misalnya feedback ke-9) tetapi belum punya role, role akan diberikan pada feedback berikutnya.

Persyaratan:
- Bot memerlukan permission **Manage Roles**.
- Role bot harus berada **di atas** role reward di Server Settings → Roles. Role bawaan integrasi/bot (managed role) tidak bisa dipakai sebagai reward.
- Saat bot start, log akan menampilkan `FEEDBACK REWARD: ON` bila konfigurasi benar, atau pesan error bila role tidak ditemukan / tidak bisa diberikan.
- Kegagalan memberi role tidak menggagalkan feedback; feedback dan ticket tetap diproses normal.

Catatan: customer yang **sudah** punya feedback sebelum fitur ini dipasang tidak otomatis diberi role sampai mereka mengirim feedback baru.

## Image Ban per Category & Channel (V8.16)

Cara kerjanya sama seperti Anti-Link, tetapi untuk gambar. Admin dapat melarang pengiriman gambar di **category** (berlaku untuk semua channel di dalamnya) atau di **channel** tertentu, tanpa mengubah source code. Pengaturan disimpan di SQLite (`image_ban_targets`).

Slash command:
- `/image-ban enable target:#channel-atau-category` — aktifkan Image Ban. Pilih sebuah category untuk melarang gambar di semua channel di dalamnya, atau pilih satu channel text saja.
- `/image-ban disable target:#channel-atau-category` — nonaktifkan Image Ban pada target tersebut.
- `/image-ban list` — tampilkan semua category dan channel yang Image Ban-nya aktif. Yang tidak tercantum berarti OFF.

Yang dianggap gambar:
- Attachment bertipe gambar (PNG, JPG, GIF, WEBP, dan sejenisnya).
- Link gambar/GIF yang tampil sebagai embed gambar (termasuk GIF dari Tenor/Giphy). Embed link baru muncul beberapa saat setelah pesan dikirim, jadi pesannya dihapus begitu embed tersebut muncul.
- Gambar di dalam pesan hasil forward.
- Video, file lain, link biasa, emoji, dan sticker **tidak** dianggap gambar.

Perilaku:
1. Pesan berisi gambar di target yang ON akan dihapus. Bot mengirim pemberitahuan singkat kepada pengirim, lalu menghapus pemberitahuan itu setelah 5 detik (sama seperti Anti-Link).
2. Thread/forum post di dalam channel atau category yang ON ikut terkena larangan, jadi tidak bisa dipakai untuk menghindar.
3. Berlaku untuk semua anggota termasuk staff/admin, kecuali bot (sama seperti Anti-Link).
4. Channel di dalam category yang ON tidak bisa dikecualikan satu per satu. Nonaktifkan category-nya lalu aktifkan hanya pada channel yang diinginkan.
5. Jika channel/category dihapus dari server, pengaturannya ikut dibersihkan otomatis.

Persyaratan (sama dengan Anti-Link):
1. **Message Content Intent** aktif di Discord Developer Portal.
2. Bot punya permission **View Channel**, **Read Message History**, **Send Messages**, dan **Manage Messages** pada channel/category yang dilindungi.
3. Command hanya dapat dijalankan anggota dengan permission **Manage Server** atau **Administrator**.

Catatan: jangan aktifkan Image Ban di category ticket (Skin, Animasi, Logo, Render, Art). Customer mengirim gambar referensi di ticket, sehingga gambarnya akan ikut terhapus. Bot menampilkan peringatan bila Image Ban diaktifkan di area tersebut.
