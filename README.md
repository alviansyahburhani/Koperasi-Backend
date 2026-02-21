
### Tabel Perintah Dasar Docker & Docker Compose

| Kategori | Perintah | Deskripsi |
| --- | --- | --- |
| **Lifecycle** | `docker compose up -d` | Menjalankan semua layanan (`backend`, `frontend`, `postgres`, `nginx`) di latar belakang. |
|  | `docker compose stop` | Menghentikan semua layanan tanpa menghapus container. |
|  | `docker compose start` | Menjalankan kembali layanan yang sedang dihentikan. |
|  | `docker compose down` | Menghentikan dan menghapus semua container serta jaringan yang dibuat. |
| **Build & Cache** | `docker compose up --build` | Membangun ulang gambar (*image*) dan menjalankan layanan. Gunakan jika ada perubahan pada `Dockerfile` atau `package.json`. |
|  | `docker compose build --no-cache` | Membangun ulang semua layanan dari nol tanpa menggunakan cache. Solusi utama jika terjadi error "stale build". |
| **Logs** | `docker compose logs -f` | Menampilkan log dari seluruh layanan secara real-time. |
|  | `docker compose logs -f [service]` | Menampilkan log spesifik untuk satu layanan saja (contoh: `frontend` atau `backend`). |
| **Database (Prisma)** | `docker exec -it kop_backend npx prisma migrate dev` | Membuat dan menjalankan migrasi database baru di dalam skema PostgreSQL. |
|  | `docker exec -it kop_backend npx prisma generate` | Menghasilkan ulang Prisma Client setelah ada perubahan pada `schema.prisma`. |
|  | `docker exec -it kop_backend npx prisma studio` | Menjalankan antarmuka grafis untuk melihat data database (pastikan port di-expose). |
| **Cleanup** | `docker compose down -v` | Menghapus container sekaligus menghapus semua data di volume database (`postgres_data`). |
|  | `docker system prune -a` | Menghapus semua container, jaringan, dan gambar yang tidak digunakan untuk melegakan ruang disk. |

### Perintah Cepat Interaksi Container

Jika Anda perlu masuk ke dalam terminal container untuk melakukan pengecekan manual:

* **Masuk ke Backend:** `docker exec -it kop_backend sh`
* **Masuk ke Frontend:** `docker exec -it kop_frontend sh`
* **Masuk ke Database:** `docker exec -it kop_postgres psql -U user_koperasi -d db_koperasi_utama`


### Tips ubah folder tanpa nodemodule
`mkdir kopmerahputih_clean`
`git checkout-index -a -f --prefix=kopmerahputih_clean/`

`powershell -ExecutionPolicy Bypass -File .\generate_code.ps1`

