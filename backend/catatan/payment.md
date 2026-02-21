Terima kasih atas jawabannya! Sekarang saya sudah lebih paham. Mari kita refine konsep flownya berdasarkan jawaban Anda:

---

## 🎯 **REFINED CONCEPT - SUBSCRIPTION FLOW**

### **A. Flow Pembayaran yang Disederhanakan**

```
┌─────────────────────────────────────────────────────────────┐
│  FASE 1: REGISTRASI + SUBSCRIPTION PERTAMA                 │
├─────────────────────────────────────────────────────────────┤
│  1. Koperasi daftar → pilih paket (MONTHLY/YEARLY)         │
│     Status: PENDING                                         │
│                                                              │
│  2. Superadmin approve → status WAITING_PAYMENT             │
│     Email: Link pembayaran registrasi + subscription bulan 1│
│     Amount: Rp 100.000 + (Rp 50.000 atau Rp 500.000)       │
│                                                              │
│  3. Setelah bayar → status ACTIVE                           │
│     subscriptionEndDate = now + 30 hari (bulanan)           │
│                      atau = now + 365 hari (tahunan)        │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  FASE 2: PERPANJANGAN SUBSCRIPTION                         │
├─────────────────────────────────────────────────────────────┤
│  1. Tenant bisa perpanjang KAPAN SAJA via:                 │
│     → Dashboard (ada banner reminder)                       │
│     → Link di email reminder                                │
│                                                              │
│  2. Email reminder otomatis:                                │
│     - 7 hari sebelum expired                                │
│     - 3 hari sebelum expired                                │
│     - 1 hari sebelum expired                                │
│     - Setelah expired (1x sehari selama grace period)       │
│                                                              │
│  3. Grace Period = 1 HARI setelah expired:                  │
│     - Masih bisa akses dashboard (READ-ONLY)                │
│     - Banner merah besar: "SUBSCRIPTION EXPIRED!"           │
│     - Tombol "Bayar Sekarang" di semua halaman              │
│                                                              │
│  4. Setelah 1 hari grace period habis:                      │
│     - Status jadi SUSPENDED                                 │
│     - Redirect ke halaman khusus: "Subscription Expired"    │
│     - Halaman ini HANYA ada tombol "Perpanjang Sekarang"    │
│     - Data tetap aman, tidak dihapus                        │
└─────────────────────────────────────────────────────────────┘
```

---

### **B. Halaman "Subscription Expired" (untuk tenant SUSPENDED)**

```
┌────────────────────────────────────────────────────┐
│                                                     │
│        🔒 SUBSCRIPTION ANDA TELAH BERAKHIR         │
│                                                     │
│   Agar dapat melanjutkan akses sistem koperasi,    │
│   silakan perpanjang subscription Anda.            │
│                                                     │
│   📅 Terakhir Aktif: 15 Januari 2026              │
│   💰 Paket: Bulanan (Rp 50.000)                    │
│                                                     │
│   [📦 Perpanjang 1 Bulan - Rp 50.000]             │
│   [📦 Perpanjang 1 Tahun - Rp 500.000 (Hemat 17%)]│
│                                                     │
│   ✅ Data koperasi Anda tetap aman                 │
│   ✅ Semua data akan langsung aktif setelah bayar  │
│                                                     │
└────────────────────────────────────────────────────┘
```

---

### **C. Jawaban untuk Pertanyaan Spesifik Anda**

#### **2. Dimana tenant bayar saat suspended?**
**Jawaban:** Tenant akan diredirect ke halaman khusus `/subscription/renew` yang:
- Bisa diakses TANPA login (pakai token di URL)
- Tampilkan info koperasi mereka
- Pilihan paket bulanan/tahunan
- Langsung redirect ke Midtrans

**Implementasi:**
```typescript
// URL yang dikirim ke email:
https://kopmerahputih.com/subscription/renew?token={encrypted_tenant_id}

// Halaman ini bisa diakses TANPA middleware auth
// Setelah pilih paket → redirect ke Midtrans
// Setelah bayar → otomatis ACTIVE lagi
```

#### **4. Auto-renewal dengan Midtrans**
**Jawaban tentang auto-renewal:**

Midtrans mendukung **Recurring Payment** dengan 2 cara:

**Opsi 1: Recurring Payment (perlu kartu kredit)**
- User save kartu kredit mereka
- Sistem auto-charge setiap bulan
- ❌ **TIDAK COCOK** untuk Indonesia karena:
  - Kebanyakan koperasi pakai transfer bank
  - Jarang yang punya kartu kredit
  - Ribet setupnya

**Opsi 2: Manual Renewal (REKOMENDASI SAYA)**
- Tenant bayar manual setiap bulan/tahun
- Sistem kirim reminder otomatis
- Tenant klik link → redirect ke Midtrans
- ✅ **LEBIH COCOK** karena:
  - Simpel dan familiar
  - Support semua metode pembayaran (VA, QRIS, Alfamart, dll)
  - Tenant lebih "aware" soal pembayaran

**Jadi kesimpulan: SKIP auto-renewal, pakai manual renewal dengan reminder system yang bagus!**

---

## 📋 **UPDATED DATABASE SCHEMA**

Berdasarkan diskusi, ini perubahan yang dibutuhkan:

````prisma
// ...existing code...

enum TenantStatus {
  PENDING
  WAITING_PAYMENT
  ACTIVE
  SUSPENDED
  // ...existing code...
}

model Tenant {
  // ...existing code...
  
  // ✅ TAMBAHAN UNTUK SUBSCRIPTION
  subscriptionPlan      SubscriptionPlan?  @default(MONTHLY) // Paket yang dipilih
  subscriptionStartDate DateTime?          @map("subscription_start_date") // Kapan mulai
  subscriptionEndDate   DateTime?          @map("subscription_end_date") // Kapan habis
  lastPaymentDate       DateTime?          @map("last_payment_date") // Terakhir bayar
  isGracePeriod         Boolean            @default(false) @map("is_grace_period") // Sedang grace period?
  
  subscriptionPayments  SubscriptionPayment[] // Riwayat pembayaran subscription
  
  // ...existing code...
}

// ✅ ENUM BARU: Jenis Paket
enum SubscriptionPlan {
  MONTHLY  // Bulanan
  YEARLY   // Tahunan
}

// ✅ MODEL BARU: Riwayat Pembayaran Subscription (terpisah dari TenantPayment)
model SubscriptionPayment {
  id                String    @id @default(uuid())
  tenantId          String    @map("tenant_id")
  tenant            Tenant    @relation(fields: [tenantId], references: [id])
  
  // Detail Pembayaran
  plan              SubscriptionPlan // MONTHLY atau YEARLY
  amount            Float     // Jumlah yang dibayar
  periodStart       DateTime  @map("period_start") // Periode mulai
  periodEnd         DateTime  @map("period_end") // Periode selesai
  
  // Midtrans Integration
  orderId           String    @unique @map("order_id")
  paymentUrl        String?   @map("payment_url")
  status            String    @default("PENDING") // PENDING, SUCCESS, FAILED
  midtransOrderId   String?   @map("midtrans_order_id")
  paymentType       String?   @map("payment_type")
  transactionStatus String?   @map("transaction_status")
  transactionTime   DateTime? @map("transaction_time")
  settledAt         DateTime? @map("settled_at")
  
  createdAt         DateTime  @default(now()) @map("created_at")
  updatedAt         DateTime  @updatedAt @map("updated_at")

  @@map("subscription_payments")
}

// ✅ UPDATE MODEL: Platform Settings
model PlatformSetting {
  key       String   @id
  value     String?
  // ...existing code...

  @@map("platform_settings")
}

// Kita akan tambahkan key-value pairs untuk:
// - "registration_fee" → "100000"
// - "monthly_price" → "50000"
// - "yearly_price" → "500000"
// - "yearly_discount" → "17" (persentase)
````

---

## 🚀 **STEP-BY-STEP IMPLEMENTATION PLAN**

Oke, sekarang kita sudah jelas konsepnya. Berikut urutan implementasinya:

### **STEP 1: Database Migration** ✅ (Kita mulai dari sini!)
- [ ] Update Prisma schema
- [ ] Generate migration
- [ ] Run migration
- [ ] Seed default settings

### **STEP 2: Backend - Platform Settings Service**
- [ ] CRUD untuk edit harga di superadmin
- [ ] Endpoint `GET /platform-settings/pricing`

### **STEP 3: Backend - Subscription Service**
- [ ] Service untuk create subscription payment
- [ ] Cron job cek expired subscriptions
- [ ] Logic untuk grace period
- [ ] Email reminder service

### **STEP 4: Backend - Update Payment Webhook**
- [ ] Bedakan `registration_payment` vs `subscription_payment`
- [ ] Update status tenant setelah bayar

### **STEP 5: Frontend - Landing Page Pricing Section**
- [ ] Desain section harga dinamis
- [ ] Fetch dari API
- [ ] Form pilih paket saat registrasi

### **STEP 6: Frontend - Subscription Renewal Page**
- [ ] Halaman `/subscription/renew`
- [ ] Bisa akses tanpa login (pakai token)
- [ ] Pilih paket → redirect Midtrans

### **STEP 7: Frontend - Dashboard Subscription Status**
- [ ] Banner reminder di dashboard
- [ ] Halaman detail subscription
- [ ] Button perpanjang

### **STEP 8: Frontend - Superadmin Settings**
- [ ] Form edit harga
- [ ] Monitoring subscription tenants

---

## ✅ **MARI KITA MULAI - STEP 1!**

Apakah Anda setuju dengan konsep di atas? Kalau iya, saya akan mulai dengan **STEP 1: Database Migration**.

Saya akan:
1. Update file schema.prisma
2. Buat migration file
3. Buat seed script untuk data default

**Konfirmasi dulu sebelum saya lanjut:**
- Harga default OK? (Registrasi: 100rb, Bulanan: 50rb, Tahunan: 500rb)
- Grace period 1 hari sudah cukup?
- Flow pembayaran sudah jelas?

Kalau sudah OK semua, balas **"OK, lanjut Step 1"** dan saya akan generate kodenya! 🚀