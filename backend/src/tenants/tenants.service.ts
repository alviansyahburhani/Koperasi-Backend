import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  forwardRef,
  Inject,
  BadRequestException,
} from '@nestjs/common';
import {
  Prisma,
  PrismaClient,
  TenantRegistration,
  Gender,
  TenantStatus,
  Tenant,
  SubscriptionPlan,
} from '@prisma/client';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { MidtransNotificationDto } from './dto/midtrans-notification.dto';
import * as bcrypt from 'bcrypt';
import { MidtransService } from 'src/midtrans/midtrans.service';
import { v4 as uuidv4 } from 'uuid';
import { EmailService } from 'src/email/email.service';
import { generateUniqueMemberNumber } from '../utils/generators';
import { PlatformSettingsService } from '../admin/platform-settings/platform-settings.service';
@Injectable()
export class TenantsService {
  private readonly prisma = new PrismaClient();

  constructor(
    @Inject(forwardRef(() => MidtransService))
    private midtransService: MidtransService,
    private emailService: EmailService,
    private platformSettings: PlatformSettingsService,
  ) {}

  findPending() {
    return this.prisma.tenant.findMany({
      where: { status: 'PENDING' },
      include: {
        registration: true,
      },
    });
  }
  async approve(tenantId: string) {
    const tenant = await this.prisma.tenant.findFirst({
      where: { id: tenantId, status: 'PENDING' },
      select: { id: true, name: true, subdomain: true },
    });

    if (!tenant) {
      throw new NotFoundException(
        `Tenant dengan ID ${tenantId} tidak ditemukan atau sudah diproses.`,
      );
    }
    // const registrationData = await this.prisma.tenantRegistration.findUnique({
    //   where: { tenantId: tenant.id },
    //   select: { picFullName: true, email: true },
    // });
    // if (!registrationData) {
    //   throw new InternalServerErrorException(
    //     `Data pendaftaran untuk tenant ${tenantId} tidak ditemukan.`,
    //   );
    // }

    // =================================================================
    // BAGIAN PEMBAYARAN MIDTRANS (DINONAKTIFKAN)
    // =================================================================

    const registrationData = await this.prisma.tenantRegistration.findUnique({
      where: { tenantId: tenant.id },
    });

    if (!registrationData) {
      throw new InternalServerErrorException(
        `Data pendaftaran untuk tenant ${tenantId} tidak ditemukan.`,
      );
    }

    // ✅ AMBIL SUBSCRIPTION PLAN DARI REGISTRASI (atau default MONTHLY)
    const subscriptionPlan =
      registrationData.subscriptionPlan || SubscriptionPlan.MONTHLY;

    // ✅ HITUNG SUBSCRIPTION FEE BERDASARKAN PLAN
    // TODO: Nanti ambil dari PlatformSettings, untuk sekarang hardcode dulu
    const pricing = await this.platformSettings.getPricing();
    const registrationFee = pricing.registrationFee;
    const subscriptionFee =
      subscriptionPlan === SubscriptionPlan.MONTHLY
        ? pricing.monthlyPrice
        : pricing.yearlyPrice;
    const totalAmount = registrationFee + subscriptionFee;

    console.log(
      `[TenantService] Pricing: Registration=${registrationFee}, Subscription=${subscriptionFee}, Total=${totalAmount}`,
    );

    // ✅ FIX: Buat order ID yang lebih pendek (max 50 karakter)
    // Format: REG-{8 char UUID}-{timestamp 10 digit}
    const shortId = tenant.id.split('-')[0]; // Ambil 8 karakter pertama UUID
    const timestamp = Date.now().toString().slice(-10); // Ambil 10 digit terakhir
    const orderId = `REG-${shortId}-${timestamp}`; // Total: 4+8+1+10 = 23 karakter

    console.log(
      `[TenantService] Generated Order ID: ${orderId} (${orderId.length} chars)`,
    );

    try {
      // Buat transaksi pembayaran
      const transaction = await this.midtransService.createTransaction(
        orderId,
        totalAmount, // ✅ GANTI INI
        {
          firstName: registrationData.picFullName,
          email: registrationData.email,
        },
        'REGISTRATION',
      );

      // Simpan data pembayaran ke database dengan order ID yang sama
      await this.prisma.tenantPayment.create({
        data: {
          tenantId: tenant.id,
          orderId: orderId, // ✅ Simpan order ID yang pendek
          amount: totalAmount,
          status: 'PENDING',
          midtransOrderId: transaction.order_id,
          paymentUrl: transaction.redirect_url,
        },
      });

      await this.prisma.tenant.update({
        where: { id: tenantId },
        data: {
          status: 'WAITING_PAYMENT',
          subscriptionPlan,
        },
      });
      console.log(
        `[TenantService] Memulai proses pembayaran untuk tenant: ${tenant.name}`,
      );

      await this.sendPaymentLinkEmail(
        registrationData.email,
        registrationData.picFullName,
        tenant.name,
        tenant.subdomain,
        orderId,
        totalAmount,
        transaction.redirect_url,
      );

      return {
        message:
          'Tautan pembayaran berhasil dibuat dan email notifikasi telah dikirim.',
        paymentUrl: transaction.redirect_url,
        orderId: orderId,
      };
    } catch (error) {
      console.error(
        '[TenantService] Error saat membuat transaksi pembayaran:',
        error,
      );
      throw new InternalServerErrorException(
        'Gagal membuat transaksi pembayaran. Silakan coba lagi.',
      );
    }
  }

  /**
   * ✅ PRIVATE METHOD: Kirim Email Link Pembayaran (Profesional)
   */
  private async sendPaymentLinkEmail(
    email: string,
    picName: string,
    cooperativeName: string,
    subdomain: string,
    orderId: string,
    amount: number,
    paymentUrl: string,
  ) {
    const emailTemplate = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Link Pembayaran Registrasi Koperasi</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background: #ffffff; border-radius: 12px; box-shadow: 0 4px 12px rgba(0,0,0,0.1); overflow: hidden;">
          
          <!-- Header -->
          <tr>
            <td style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 40px 30px; text-align: center;">
              <div style="width: 80px; height: 80px; background: #ffffff; border-radius: 50%; margin: 0 auto 20px; display: flex; align-items: center; justify-content: center;">
                <span style="font-size: 40px;">🎉</span>
              </div>
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 700;">
                Pendaftaran Disetujui!
              </h1>
              <p style="margin: 10px 0 0 0; color: #d1fae5; font-size: 14px;">
                Selesaikan pembayaran untuk mengaktifkan koperasi Anda
              </p>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px 30px;">
              
              <!-- Greeting -->
              <p style="margin: 0 0 20px 0; font-size: 16px; color: #1f2937;">
                Halo <strong>${picName}</strong>,
              </p>

              <!-- Approval Message -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #ecfdf5; border-left: 4px solid #10b981; border-radius: 8px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px;">
                    <h3 style="margin: 0 0 10px 0; color: #065f46; font-size: 17px;">
                      ✅ Kabar Gembira!
                    </h3>
                    <p style="margin: 0; font-size: 15px; color: #047857; line-height: 1.6;">
                      Pendaftaran koperasi <strong>${cooperativeName}</strong> telah <strong>DISETUJUI</strong> oleh tim kami! 
                      Anda selangkah lagi menuju digitalisasi koperasi Anda.
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Payment Code Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border: 3px solid #3b82f6; border-radius: 12px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 30px 20px; text-align: center;">
                    <p style="margin: 0 0 10px 0; color: #1e40af; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px;">
                      📋 Kode Pembayaran Anda
                    </p>
                    <div style="font-size: 32px; font-weight: 800; color: #1e3a8a; font-family: 'Courier New', monospace; letter-spacing: 2px; background: #ffffff; padding: 15px 20px; border-radius: 8px; display: inline-block; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                      ${orderId}
                    </div>
                    <p style="margin: 15px 0 0 0; color: #1e40af; font-size: 13px;">
                      💡 Simpan kode ini untuk tracking status pembayaran
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Payment Details -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #f9fafb; border-radius: 8px; border: 1px solid #e5e7eb; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px;">
                    <h3 style="margin: 0 0 15px 0; color: #374151; font-size: 16px;">
                      💳 Detail Pembayaran:
                    </h3>
                    <table width="100%" cellpadding="8" cellspacing="0">
                      <tr>
                        <td style="color: #6b7280; font-size: 14px; border-bottom: 1px solid #e5e7eb;">
                          Nama Koperasi
                        </td>
                        <td style="color: #111827; font-size: 14px; font-weight: 600; text-align: right; border-bottom: 1px solid #e5e7eb;">
                          ${cooperativeName}
                        </td>
                      </tr>
                      <tr>
                        <td style="color: #6b7280; font-size: 14px; border-bottom: 1px solid #e5e7eb;">
                          Subdomain
                        </td>
                        <td style="color: #111827; font-size: 14px; font-weight: 600; text-align: right; border-bottom: 1px solid #e5e7eb;">
                          ${subdomain}.yourdomain.com
                        </td>
                      </tr>
                      <tr>
                        <td style="color: #6b7280; font-size: 14px; border-bottom: 1px solid #e5e7eb;">
                          Biaya Registrasi
                        </td>
                        <td style="color: #111827; font-size: 18px; font-weight: 700; text-align: right; border-bottom: 1px solid #e5e7eb;">
                          Rp ${amount.toLocaleString('id-ID')}
                        </td>
                      </tr>
                      <tr>
                        <td style="color: #6b7280; font-size: 14px;">
                          Kode Transaksi
                        </td>
                        <td style="color: #111827; font-size: 13px; font-family: 'Courier New', monospace; text-align: right;">
                          ${orderId}
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 30px 0;">
                <tr>
                  <td align="center" style="padding: 20px 0;">
                    <a href="${paymentUrl}" style="display: inline-block; background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%); color: #ffffff; text-decoration: none; padding: 16px 40px; border-radius: 8px; font-size: 16px; font-weight: 600; box-shadow: 0 4px 12px rgba(220, 38, 38, 0.3);">
                      💳 Bayar Sekarang
                    </a>
                  </td>
                </tr>
                <tr>
                  <td align="center">
                    <p style="margin: 0; color: #6b7280; font-size: 13px;">
                      Atau salin link berikut ke browser:
                    </p>
                    <p style="margin: 5px 0 0 0; font-size: 11px; word-break: break-all; color: #9ca3af;">
                      ${paymentUrl}
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Payment Guide -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #fef3c7; border: 2px solid #f59e0b; border-radius: 8px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px;">
                    <h3 style="margin: 0 0 15px 0; color: #92400e; font-size: 16px;">
                      📘 Panduan Pembayaran:
                    </h3>
                    <ol style="margin: 0; padding-left: 20px; color: #78350f; line-height: 1.8;">
                      <li style="margin-bottom: 10px;">
                        Klik tombol <strong>"Bayar Sekarang"</strong>
                      </li>
                      <li style="margin-bottom: 10px;">
                        Pilih metode pembayaran:
                        <ul style="margin-top: 5px; padding-left: 20px;">
                          <li>Transfer Bank (BCA, Mandiri, BNI, BRI)</li>
                          <li>E-Wallet (GoPay, OVO, Dana, ShopeePay)</li>
                          <li>Kartu Kredit/Debit</li>
                          <li>QRIS</li>
                        </ul>
                      </li>
                      <li style="margin-bottom: 10px;">
                        Selesaikan pembayaran sesuai instruksi
                      </li>
                      <li style="margin-bottom: 0;">
                        Akun koperasi akan <strong>aktif otomatis</strong> setelah pembayaran berhasil
                      </li>
                    </ol>
                  </td>
                </tr>
              </table>

              <!-- Important Warning -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #fee2e2; border: 2px solid #ef4444; border-radius: 8px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px;">
                    <h4 style="margin: 0 0 10px 0; color: #991b1b; font-size: 15px;">
                      ⚠️ Penting!
                    </h4>
                    <ul style="margin: 0; padding-left: 20px; color: #7f1d1d; line-height: 1.6;">
                      <li style="margin-bottom: 8px;">
                        Link pembayaran berlaku <strong>24 jam</strong>
                      </li>
                      <li style="margin-bottom: 8px;">
                        Segera lakukan pembayaran
                      </li>
                      <li style="margin-bottom: 0;">
                        Jangan bagikan link atau kode ke siapa pun
                      </li>
                    </ul>
                  </td>
                </tr>
              </table>

              <!-- Contact Support -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #f9fafb; border-radius: 8px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px; text-align: center;">
                    <h4 style="margin: 0 0 15px 0; color: #374151; font-size: 15px;">
                      💬 Butuh Bantuan?
                    </h4>
                    <p style="margin: 0 0 10px 0;">
                      <a href="mailto:support@koperasi.com" style="color: #dc2626; text-decoration: none; font-weight: 600; font-size: 14px;">
                        📧 support@koperasi.com
                      </a>
                    </p>
                    <p style="margin: 0;">
                      <a href="https://wa.me/6281234567890" style="color: #10b981; text-decoration: none; font-weight: 600; font-size: 14px;">
                        📱 WhatsApp: 0812-3456-7890
                      </a>
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Closing -->
              <p style="margin: 0; font-size: 15px; color: #4b5563; line-height: 1.6;">
                Terima kasih atas kepercayaan Anda! Kami siap mendukung kesuksesan koperasi ${cooperativeName}.
              </p>
              <p style="margin: 15px 0 0 0; font-size: 15px; color: #4b5563;">
                Salam sukses,<br>
                <strong style="color: #dc2626;">Tim Platform Koperasi</strong>
              </p>

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background: #f9fafb; padding: 20px 30px; border-top: 1px solid #e5e7eb;">
              <p style="margin: 0; text-align: center; color: #9ca3af; font-size: 12px;">
                Email otomatis dari Platform Koperasi<br>
                Mohon tidak membalas email ini
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;

    await this.emailService.sendEmail(
      email,
      `🎉 Link Pembayaran ${cooperativeName} - Kode: ${orderId}`,
      emailTemplate,
      'Platform Koperasi',
    );
    // =================================================================

    // =================================================================
    // ALUR AKTIVASI LANGSUNG (TANPA PEMBAYARAN)
    // =================================================================
    // Panggil fungsi aktivasi secara langsung. Fungsi ini sudah menggunakan
    // data asli dari `tenant_registrations` dan tidak lagi memakai data dummy.
    // try {
    //   // Panggil fungsi aktivasi (yang sekarang fokus pada DB setup)
    //   await this.activateTenant(tenantId); // activateTenant sekarang tidak perlu return message

    //   // Kirim Email Notifikasi (SETELAH activateTenant SUKSES)
    //   try {
    //     const htmlBody = this.emailService.createTenantApprovedHtml(
    //       registrationData.picFullName,
    //       tenant.name,
    //       tenant.subdomain, // Gunakan subdomain dari query
    //     );

    //     await this.emailService.sendEmail(
    //       registrationData.email,
    //       `Pendaftaran Koperasi Disetujui - ${tenant.name}`,
    //       htmlBody,
    //       'Platform Koperasi', // Sender Name (Generik)
    //     );
    //   } catch (emailError) {
    //     console.error(
    //       `[TenantService] Aktivasi tenant ${tenantId} berhasil, TAPI GAGAL kirim email notifikasi ke ${registrationData.email}:`,
    //       emailError,
    //     );
    //     // Jangan gagalkan proses utama
    //   }

    //   return {
    //     message: 'Koperasi telah berhasil diaktifkan dan notifikasi terkirim.',
    //     tenantId: tenant.id,
    //   };
    // } catch (activationError) {
    //   // Tangani error dari activateTenant
    //   console.error(
    //     `[TenantService] Gagal mengaktifkan tenant ${tenantId} saat proses approval:`,
    //     activationError,
    //   );
    //   // Lemparkan ulang error agar controller tahu
    //   throw activationError;
    // }
  }
  async create(createTenantDto: CreateTenantDto) {
    const {
      name,
      subdomain,
      adminName,
      adminEmail,
      adminPassword,
      adminNik,
      adminGender,
      adminPlaceOfBirth,
      adminDateOfBirth, // Ini string YYYY-MM-DD
      adminOccupation,
      adminAddress,
    } = createTenantDto;
    const schemaName = `tenant_${subdomain}`;

    // Cek duplikasi subdomain (tetap sama)
    const existingTenant = await this.prisma.tenant.findUnique({
      where: { subdomain },
    });
    if (existingTenant) {
      throw new ConflictException('Subdomain sudah digunakan.');
    }

    // Hash password admin
    const salt = await bcrypt.genSalt();
    const hashedPassword = await bcrypt.hash(adminPassword, salt);

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          // 1. Buat Tenant (tetap sama)
          const newTenant = await tx.tenant.create({
            data: { name, subdomain, schemaName, status: TenantStatus.ACTIVE }, // Atau PENDING? Sesuai kebutuhan
          });

          // 2. Buat Skema (tetap sama)
          await tx.$executeRawUnsafe(
            `CREATE SCHEMA IF NOT EXISTS "${schemaName}";`,
          );

          // 3. Buat Tabel (tetap sama)
          await this.createTenantTables(tx, schemaName);

          // 4. Buat Admin, Member, dan Posisi Awal
          // Siapkan data untuk fungsi helper
          const adminDetailsForHelper = {
            fullName: adminName,
            email: adminEmail,
            hashedPassword: hashedPassword, // Kirim HASHED password
            nik: adminNik,
            gender: adminGender,
            placeOfBirth: adminPlaceOfBirth,
            dateOfBirth: new Date(adminDateOfBirth), // <-- Konversi string ke Date di sini
            occupation: adminOccupation,
            address: adminAddress,
          };

          // Panggil fungsi helper dengan data yang sudah disiapkan
          await this.createFirstAdminMemberAndPosition(
            // <-- Nama fungsi baru
            tx,
            schemaName,
            adminDetailsForHelper, // <-- Kirim objek data admin
          );
          await this.createInitialCooperativeProfile(
            tx,
            schemaName,
            createTenantDto.name, // Ambil dari DTO
            createTenantDto.adminAddress, // Gunakan alamat admin sebagai default
            createTenantDto.adminEmail, // Gunakan email admin sebagai default
            null, // createTenantDto tidak punya no HP koperasi
          );
          return {
            message:
              'Koperasi berhasil dibuat beserta akun pengurus pertama, data anggota, dan jabatan awal.',
            tenant: newTenant,
          };
        },
        { timeout: 20000 }, // Sesuaikan timeout jika perlu
      );
      // Buat transaksi pembayaran Midtrans
      const registrationFee = 100000; // contoh biaya
      const transaction = await this.midtransService.createTransaction(
        result.tenant.id,
        registrationFee,
        {
          firstName: adminName,
          email: adminEmail,
        },
        'REGISTRATION',
      );
      return {
        ...result,
        paymentUrl: transaction.redirect_url, // <-- ini yang dibutuhkan frontend!
      };
    } catch (error) {
      console.error('Failed to create tenant:', error);
      // Tangani error spesifik jika perlu (misal: ConflictException dari helper)
      if (
        error instanceof ConflictException ||
        error instanceof InternalServerErrorException
      ) {
        throw error;
      }
      throw new InternalServerErrorException('Gagal membuat koperasi baru.');
    }
  }

  /**
   * Menolak pendaftaran tenant (koperasi).
   * Mengubah status Tenant menjadi REJECTED.
   * Mengirim email notifikasi ke PIC.
   * @param tenantId ID Tenant yang akan ditolak
   * @param reason Alasan penolakan
   */
  async rejectTenant(tenantId: string, reason: string) {
    console.log(`[TenantService] Mencoba menolak tenant ID: ${tenantId}`);

    // 1. Cari Tenant & Registrasi Data
    // Kita butuh transaksi karena membaca dari 2 tabel & update 1 tabel
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // Cari tenant yang statusnya PENDING
        const tenant = await tx.tenant.findFirst({
          where: { id: tenantId, status: TenantStatus.PENDING },
        });

        if (!tenant) {
          throw new NotFoundException(
            `Tenant dengan ID ${tenantId} tidak ditemukan atau statusnya bukan PENDING.`,
          );
        }

        // Cari data registrasi terkait untuk info PIC
        const registrationData = await tx.tenantRegistration.findUnique({
          where: { tenantId: tenant.id },
          select: { picFullName: true, email: true }, // Hanya ambil data yg perlu
        });

        if (!registrationData) {
          // Ini seharusnya tidak terjadi jika data konsisten
          throw new InternalServerErrorException(
            `Data pendaftaran untuk tenant ${tenantId} tidak ditemukan.`,
          );
        }

        // 2. Update Status Tenant menjadi REJECTED
        await tx.tenant.update({
          where: { id: tenantId },
          data: { status: TenantStatus.SUSPENDED }, // Gunakan Enum
        });

        return { tenant, registrationData }; // Kembalikan data untuk email
      });
      // --- AKHIR TRANSAKSI ---

      // 3. Kirim Email Notifikasi (SETELAH TRANSAKSI SUKSES)
      try {
        const { tenant, registrationData } = result;
        if (
          !tenant ||
          !registrationData ||
          !registrationData.email ||
          !registrationData.picFullName
        ) {
          console.error(
            `[TenantService] Data tenant/registrasi krusial hilang saat mencoba kirim email rejection untuk ID ${tenantId}`,
          );
          // Jangan throw error, cukup batalkan pengiriman email
          return {
            // Kembalikan pesan sukses tanpa email
            message: `Tenant ${result.tenant?.name ?? tenantId} berhasil ditolak (email gagal dikirim).`,
            tenantId: result.tenant?.id ?? tenantId,
          };
        }
        const htmlBody = this.emailService.createTenantRejectedHtml(
          registrationData.picFullName,
          tenant.name,
          reason,
        );

        await this.emailService.sendEmail(
          registrationData.email,
          `Pendaftaran Koperasi Ditolak - ${tenant.name}`,
          htmlBody,
          'Platform Koperasi', // Sender Name (Generik)
        );
      } catch (emailError) {
        console.error(
          `[TenantService] Penolakan tenant ${tenantId} berhasil, TAPI GAGAL kirim email notifikasi ke ${result.registrationData.email}:`,
          emailError,
        );
        // Jangan gagalkan proses utama
      }

      return {
        message: `Tenant ${result.tenant.name} berhasil ditolak.`,
        tenantId: result.tenant.id,
      };
    } catch (error) {
      // Tangani error dari transaksi
      console.error(`[TenantService] Gagal menolak tenant ${tenantId}:`, error);
      if (
        error instanceof NotFoundException ||
        error instanceof InternalServerErrorException
      ) {
        throw error; // Lemparkan error spesifik
      }
      throw new InternalServerErrorException(
        'Terjadi kesalahan saat menolak pendaftaran koperasi.',
      );
    }
  }

  /**
   * (Super Admin) Menonaktifkan tenant yang sudah aktif.
   * Mengubah status Tenant menjadi SUSPENDED.
   * @param tenantId ID Tenant yang akan dinonaktifkan
   */
  async suspend(tenantId: string): Promise<Tenant> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant) {
      throw new NotFoundException(
        `Tenant dengan ID ${tenantId} tidak ditemukan.`,
      );
    }

    if (tenant.status === TenantStatus.PENDING) {
      throw new BadRequestException(
        'Tenant ini masih PENDING. Gunakan "reject" untuk menolak.',
      );
    }

    if (tenant.status === TenantStatus.SUSPENDED) {
      return tenant; // Sudah nonaktif, tidak perlu diubah
    }

    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: { status: TenantStatus.SUSPENDED },
    });
  }

  /**
   * (Super Admin) Mengaktifkan kembali tenant yang ditangguhkan.
   * Mengubah status Tenant menjadi ACTIVE.
   * @param tenantId ID Tenant yang akan diaktifkan
   */
  async activate(tenantId: string): Promise<Tenant> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant) {
      throw new NotFoundException(
        `Tenant dengan ID ${tenantId} tidak ditemukan.`,
      );
    }

    if (tenant.status === TenantStatus.PENDING) {
      throw new BadRequestException(
        'Tenant ini masih PENDING. Gunakan "approve" untuk mengaktifkan.',
      );
    }

    if (tenant.status === TenantStatus.ACTIVE) {
      return tenant; // Sudah aktif, tidak perlu diubah
    }

    // Hanya ubah status, tidak perlu setup database lagi
    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: { status: TenantStatus.ACTIVE },
    });
  }

  private async createTenantTables(
    tx: Prisma.TransactionClient,
    schemaName: string,
  ) {
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".roles (
        id SERIAL PRIMARY KEY,
        name VARCHAR(50) NOT NULL UNIQUE
      );
    `);
    await tx.$executeRawUnsafe(`
      INSERT INTO "${schemaName}".roles (name) VALUES ('Pengurus'), ('Anggota'), ('Pengawas');
    `);
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".users (
        id VARCHAR(36) PRIMARY KEY,
        full_name VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        hashed_refresh_token TEXT,
        status VARCHAR(50) DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now(),
        role_id INT NOT NULL,
        CONSTRAINT fk_role FOREIGN KEY (role_id) REFERENCES "${schemaName}".roles(id)
      );
    `);
    await tx.$executeRawUnsafe(`
    CREATE TYPE "${schemaName}"."Gender" AS ENUM ('MALE', 'FEMALE');
  `);
    await tx.$executeRawUnsafe(`
      DO $$
      BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'registrationstatus' AND typnamespace = (SELECT oid FROM pg_namespace WHERE nspname = '${schemaName}')) THEN
              CREATE TYPE "${schemaName}"."RegistrationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
          END IF;
      END $$;
    `);

    // Tabel Member Registrations
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".member_registrations (
        "id" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        "nik" TEXT NOT NULL,
        "full_name" TEXT NOT NULL,
        "gender" TEXT NOT NULL CHECK ("gender" IN ('MALE', 'FEMALE')), -- Sesuaikan tipe jika perlu
        "email" TEXT NOT NULL,
        "phone_number" TEXT NOT NULL,
        "hashed_password" TEXT NOT NULL,
        "place_of_birth" TEXT NOT NULL,    -- Kolom baru
        "date_of_birth" TIMESTAMP(3) NOT NULL, -- Kolom baru
        "occupation" TEXT NOT NULL,        -- Kolom baru
        "address" TEXT NOT NULL,           -- Kolom baru
        -- "ktp_scan_url" TEXT,            -- Opsional
        -- "photo_url" TEXT,               -- Opsional
        "status" "${schemaName}"."RegistrationStatus" NOT NULL DEFAULT 'PENDING',
        "signature_data" TEXT NULL,
        "processed_by_id" TEXT,
        "processed_at" TIMESTAMP(3),
        "rejection_reason" TEXT,

        CONSTRAINT "member_registrations_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "member_registrations_nik_key" UNIQUE ("nik"),
        CONSTRAINT "member_registrations_email_key" UNIQUE ("email"),
        CONSTRAINT "member_registrations_processed_by_id_fkey" FOREIGN KEY ("processed_by_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
    `);
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".members (
        "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
        "member_number" TEXT NOT NULL,
        "full_name" TEXT NOT NULL,
        "nik" TEXT NOT NULL,
        "place_of_birth" TEXT NOT NULL,
        "date_of_birth" TIMESTAMP(3) NOT NULL,
        "gender" TEXT NOT NULL CHECK ("gender" IN ('MALE', 'FEMALE')),
        "occupation" TEXT NOT NULL,
        "address" TEXT NOT NULL,
        "phone_number" TEXT NULL,
        "join_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "status" TEXT NOT NULL DEFAULT 'ACTIVE',
        "signature_data" TEXT NULL,
        "resignation_request_date" TIMESTAMP(3),
        "termination_date" TIMESTAMP(3),
        "termination_reason" TEXT,
        "approved_by_ketua_id" TEXT NULL, 
        "approved_at" TIMESTAMP(3) NULL,
        "termination_approved_by_ketua_id" TEXT NULL, 
        "termination_approved_at" TIMESTAMP(3) NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "members_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "members_approved_by_ketua_id_fkey" FOREIGN KEY ("approved_by_ketua_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
        CONSTRAINT "members_termination_approved_by_ketua_id_fkey" FOREIGN KEY ("termination_approved_by_ketua_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
        CONSTRAINT "members_member_number_key" UNIQUE ("member_number"),
        CONSTRAINT "members_nik_key" UNIQUE ("nik")
        );
    `);

    await tx.$executeRawUnsafe(`
      CREATE TYPE "${schemaName}"."JabatanPengurus" AS ENUM (
        'Ketua',
        'Sekretaris',
        'Bendahara'
        -- Tambahkan jabatan lain jika diperlukan di masa depan
        -- 'Wakil_Ketua', 
        -- 'Lainnya'
      );
    `);
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".board_positions (
     "id" TEXT NOT NULL,
     "jabatan" "${schemaName}"."JabatanPengurus" NOT NULL,
     "tanggal_diangkat" TIMESTAMP(3) NOT NULL,
     "tanggal_berhenti" TIMESTAMP(3),
     "alasan_berhenti" TEXT,
     "member_id" TEXT NOT NULL,
     "termination_approved_by_user_id" TEXT NULL,
     "termination_approved_at" TIMESTAMP(3) NULL,
     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     "updated_at" TIMESTAMP(3) NOT NULL,

     CONSTRAINT "board_positions_pkey" PRIMARY KEY ("id"),
     CONSTRAINT "board_positions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
     CONSTRAINT "board_positions_termination_approved_by_user_id_fkey" FOREIGN KEY ("termination_approved_by_user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
   );
 `);
    // Opsional: Tambahkan index jika diperlukan, misal pada member_id
    // await tx.$executeRawUnsafe(`CREATE INDEX "board_positions_member_id_idx" ON "${schemaName}"."board_positions"("member_id");`);
    await tx.$executeRawUnsafe(`
    CREATE TABLE "${schemaName}".supervisory_positions (
     "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
     "jabatan" TEXT NOT NULL,
     "tanggal_diangkat" TIMESTAMP(3) NOT NULL,
     "tanggal_berhenti" TIMESTAMP(3),
     "alasan_berhenti" TEXT,
     "member_id" TEXT NOT NULL,
     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     "updated_at" TIMESTAMP(3) NOT NULL,

     CONSTRAINT "supervisory_positions_pkey" PRIMARY KEY ("id"),
     CONSTRAINT "supervisory_positions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
   );
 `);
    await tx.$executeRawUnsafe(`
    CREATE TYPE "${schemaName}"."JenisSimpanan" AS ENUM ('POKOK', 'WAJIB', 'SUKARELA');
  `);
    await tx.$executeRawUnsafe(`
    CREATE TYPE "${schemaName}"."TipeTransaksiSimpanan" AS ENUM ('SETORAN', 'PENARIKAN');
  `);

    await tx.$executeRawUnsafe(`
    CREATE TABLE "${schemaName}".simpanan_transaksi (
      "id" TEXT NOT NULL,
      "tanggal" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "nomor_bukti" TEXT,
      "uraian" TEXT NOT NULL,
      "jenis" "${schemaName}"."JenisSimpanan" NOT NULL,
      "tipe" "${schemaName}"."TipeTransaksiSimpanan" NOT NULL,
      "jumlah" DOUBLE PRECISION NOT NULL,
      "member_id" TEXT NOT NULL,
      "user_id" TEXT, -- ID Pengurus yg mencatat
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMP(3) NOT NULL,

      CONSTRAINT "simpanan_transaksi_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "simpanan_transaksi_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      CONSTRAINT "simpanan_transaksi_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
    );
  `);

    await tx.$executeRawUnsafe(`
    CREATE TABLE "${schemaName}".simpanan_saldo (
      "id" TEXT NOT NULL,
      "saldo_pokok" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "saldo_wajib" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "saldo_sukarela" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "member_id" TEXT NOT NULL,
      "last_updated_at" TIMESTAMP(3) NOT NULL,

      CONSTRAINT "simpanan_saldo_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "simpanan_saldo_member_id_key" UNIQUE ("member_id"),
      CONSTRAINT "simpanan_saldo_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    );
  `);
    // Tabel Pinjaman (Loans)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".loans (
        "id" TEXT NOT NULL,
        "loan_number" TEXT NOT NULL,
        "member_id" TEXT NOT NULL,
        "loan_amount" DOUBLE PRECISION NOT NULL,
        "interest_rate" DOUBLE PRECISION NOT NULL,
        "loan_date" TIMESTAMP(3) NOT NULL,
        "term_months" INTEGER NOT NULL,
        "due_date" TIMESTAMP(3) NOT NULL,
        "purpose" TEXT,
        "agreement_number" TEXT,
        "status" TEXT NOT NULL DEFAULT 'ACTIVE',
        "paid_off_date" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "loans_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "loans_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
      );
    `);
    await tx.$executeRawUnsafe(`
      CREATE UNIQUE INDEX "loans_loan_number_key" ON "${schemaName}"."loans"("loan_number");
    `);

    // Tabel Angsuran Pinjaman (Loan Installments)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".loan_installments (
        "id" TEXT NOT NULL,
        "loan_id" TEXT NOT NULL,
        "installment_number" INTEGER NOT NULL,
        "due_date" TIMESTAMP(3) NOT NULL,
        "payment_date" TIMESTAMP(3),
        "principal_amount" DOUBLE PRECISION NOT NULL,
        "interest_amount" DOUBLE PRECISION NOT NULL,
        "total_amount" DOUBLE PRECISION NOT NULL,
        "amount_paid" DOUBLE PRECISION,
        "status" TEXT NOT NULL DEFAULT 'PENDING',
        "notes" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "loan_installments_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "loan_installments_loan_id_fkey" FOREIGN KEY ("loan_id") REFERENCES "${schemaName}"."loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE
      );
    `);
    // Enum Kondisi Inventaris
    await tx.$executeRawUnsafe(`
      CREATE TYPE "${schemaName}"."InventoryCondition" AS ENUM ('BAIK', 'PERLU_PERBAIKAN', 'RUSAK');
    `);

    // Tabel Inventaris (Inventory Items)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".inventory_items (
        "id" TEXT NOT NULL,
        "item_code" TEXT NOT NULL,
        "item_name" TEXT NOT NULL,
        "purchase_date" TIMESTAMP(3) NOT NULL,
        "quantity" INTEGER NOT NULL,
        "unit_price" DOUBLE PRECISION NOT NULL,
        "total_value" DOUBLE PRECISION NOT NULL,
        "technical_life_span" INTEGER,
        "economic_life_span" INTEGER,
        "condition" "${schemaName}"."InventoryCondition" NOT NULL DEFAULT 'BAIK',
        "location" TEXT,
        "notes" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id")
      );
    `);
    await tx.$executeRawUnsafe(`
      CREATE UNIQUE INDEX "inventory_items_item_code_key" ON "${schemaName}"."inventory_items"("item_code");
    `);
    // Tabel Notulen Rapat Anggota (Member Meeting Notes)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".member_meeting_notes (
        "id" TEXT NOT NULL,
        "meeting_date" TIMESTAMP(3) NOT NULL,
        "location" TEXT NOT NULL,
        "meeting_type" TEXT NOT NULL,
        "total_members" INTEGER NOT NULL,
        "members_present" INTEGER NOT NULL,
        "leader" TEXT NOT NULL,
        "attendees" TEXT,
        "agenda_and_decision" TEXT NOT NULL,
        "document_url" TEXT,
        "notulis" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "member_meeting_notes_pkey" PRIMARY KEY ("id")
      );
    `);
    // Tabel Notulen Rapat Pengurus (Board Meeting Notes - Modul 08)
    await tx.$executeRawUnsafe(`
    CREATE TABLE "${schemaName}".board_meeting_notes (
      "id" TEXT NOT NULL,
      "meeting_date" TIMESTAMP(3) NOT NULL,        -- Kolom 1
      "location" TEXT NOT NULL,                    -- Kolom 2
      "meeting_type" TEXT NOT NULL,                -- Kolom 3
      "total_board" INTEGER NOT NULL,              -- Kolom 4
      "board_present" INTEGER NOT NULL,            -- Kolom 5
      "leader" TEXT NOT NULL,                      -- Kolom 6
      "attendees" TEXT,                            -- Kolom 7 (Opsional)
      "agenda_and_decision" TEXT NOT NULL,         -- Kolom 8
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMP(3) NOT NULL,

      CONSTRAINT "board_meeting_notes_pkey" PRIMARY KEY ("id")
    );
  `);
    // Tabel Notulen Rapat Pengawas (Supervisory Meeting Notes - Modul 09)
    await tx.$executeRawUnsafe(`
    CREATE TABLE "${schemaName}".supervisory_meeting_notes (
      "id" TEXT NOT NULL,
      "meeting_date" TIMESTAMP(3) NOT NULL,        
      "location" TEXT NOT NULL,                   
      "meeting_type" TEXT NOT NULL,                
      "total_supervisory" INTEGER NOT NULL,       
      "supervisory_present" INTEGER NOT NULL,     
      "leader" TEXT NOT NULL,                     
      "attendees" TEXT,                           
      "agenda_and_decision" TEXT NOT NULL,         
      "document_url" TEXT,                       
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMP(3) NOT NULL,

      CONSTRAINT "supervisory_meeting_notes_pkey" PRIMARY KEY ("id")
    );
  `);
    await tx.$executeRawUnsafe(`
   CREATE TABLE "${schemaName}".employees (
     "id" TEXT NOT NULL,
     "employee_number" SERIAL NOT NULL,
     "full_name" TEXT NOT NULL,
     "place_of_birth" TEXT NOT NULL,
     "date_of_birth" TIMESTAMP(3) NOT NULL,
     "gender" TEXT NOT NULL CHECK ("gender" IN ('MALE', 'FEMALE')),
     "address" TEXT NOT NULL,
     "hire_date" TIMESTAMP(3) NOT NULL,
     "position" TEXT NOT NULL,
     "notes" TEXT,
     "approved_by_pengurus_id" TEXT,
     "approved_by_ketua_id" TEXT,
     "ketua_approval_date" TIMESTAMP(3),
     "termination_date" TIMESTAMP(3),
     "termination_reason" TEXT,
     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     "updated_at" TIMESTAMP(3) NOT NULL,

     CONSTRAINT "employees_pkey" PRIMARY KEY ("id"),
     -- Definisikan Foreign Key Constraints
     CONSTRAINT "employees_approved_by_pengurus_id_fkey" FOREIGN KEY ("approved_by_pengurus_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
     CONSTRAINT "employees_approved_by_ketua_id_fkey" FOREIGN KEY ("approved_by_ketua_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
   );
 `);
    // Buku Tamu
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".guest_books (
        "id" TEXT NOT NULL,
        "entry_number" SERIAL NOT NULL,                     -- Kolom 1: NO URUT
        "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, -- Kolom 2: TANGGAL
        "guest_name" TEXT NOT NULL,                         -- Kolom 3: NAMA TAMU
        "origin" TEXT NOT NULL,                             -- Kolom 4: INSTANSI / ALAMAT
        "meet_with" TEXT,                                   -- Kolom 5: BERTEMU DENGAN SIAPA (Opsional)
        "purpose" TEXT NOT NULL,                            -- Kolom 6: MAKSUD DAN TUJUAN
        "signature_url" TEXT,                               -- Kolom 7: TANDA TANGAN (Opsional)
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
    
        CONSTRAINT "guest_books_pkey" PRIMARY KEY ("id")
      );
    `);
    // Saran Anggota (Modul 12)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".member_suggestions (
        "id" TEXT NOT NULL,
        "suggestion_number" SERIAL NOT NULL,                      -- Kolom 1: NO URUT
        "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,   -- Kolom 2: TANGGAL
        "member_id" TEXT NOT NULL,                                -- Kolom 3 & 4 (Relasi)
        "suggestion" TEXT NOT NULL,                               -- Kolom 5: ISI SARAN
        "response" TEXT,                                          -- Kolom 7: TANGGAPAN PENGURUS (Opsional)
        "response_by_user_id" TEXT,                               -- Kolom 8 (Relasi ke User Pengurus)
        "response_at" TIMESTAMP(3),                               -- Tanggal ditanggapi
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
    
        CONSTRAINT "member_suggestions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "member_suggestions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT "member_suggestions_response_by_user_id_fkey" FOREIGN KEY ("response_by_user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
    `);
    // Buku Saran Pengawas (Modul 13)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".supervisory_suggestions (
        "id" TEXT NOT NULL,
        "suggestion_number" SERIAL NOT NULL,                      -- Kolom 1: NO URUT
        "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,   -- Kolom 2: TANGGAL
        "supervisor_member_id" TEXT NOT NULL,                     -- Kolom 3 (Relasi ke Member)
        "suggestion" TEXT NOT NULL,                               -- Kolom 4: ISI SARAN
        "response" TEXT,                                          -- Kolom 7: TANGGAPAN PENGURUS (Opsional)
        "response_by_user_id" TEXT,                               -- Kolom 6 (Relasi ke User Pengurus)
        "response_at" TIMESTAMP(3),                               -- Tanggal ditanggapi
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
    
        CONSTRAINT "supervisory_suggestions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "supervisory_suggestions_supervisor_member_id_fkey" FOREIGN KEY ("supervisor_member_id") REFERENCES "${schemaName}"."members"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT "supervisory_suggestions_response_by_user_id_fkey" FOREIGN KEY ("response_by_user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
    `);
    // Anjuran Pejabat (Modul 14)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".official_recommendations (
        "id" TEXT NOT NULL,
        "entry_number" SERIAL NOT NULL,                     -- Kolom 1
        "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, -- Kolom 2
        "official_name" TEXT NOT NULL,                        -- Kolom 3
        "official_position_and_address" TEXT NOT NULL,      -- Kolom 4
        "recommendation" TEXT NOT NULL,                       -- Kolom 5
        "document_url" TEXT,                        -- Kolom 6
        "response" TEXT,                                    -- Kolom 7
        "response_by_user_id" TEXT,                         -- Kolom 8
        "response_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
    
        CONSTRAINT "official_recommendations_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "official_recommendations_response_by_user_id_fkey" FOREIGN KEY ("response_by_user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
    `);
    // Catatn kejadian Penting (Modul 15)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".important_events (
        "id" TEXT NOT NULL,
        "entry_number" SERIAL NOT NULL,                     -- Kolom 1
        "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, -- Kolom 2
        "description" TEXT NOT NULL,                        -- Kolom 3
        "resolution" TEXT,                                  -- Kolom 4
        "cause_and_notes" TEXT,                             -- Kolom 5
        "recorded_by_user_id" TEXT,                         -- Kolom 6
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "important_events_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "important_events_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
    `);
    //Agenda (Modul 16)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".agenda_expeditions (
        "id" TEXT NOT NULL,
        "entry_number" SERIAL NOT NULL,                     -- Kolom 1
        "letter_number" TEXT NOT NULL,                      -- Kolom 2 (Nomor)
        "letter_date" TIMESTAMP(3) NOT NULL,                -- Kolom 2 (Tanggal)
        "addressed_to" TEXT NOT NULL,                       -- Kolom 3
        "subject" TEXT NOT NULL,                            -- Kolom 4
        "notes" TEXT,                                       -- Kolom 5
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "agenda_expeditions_pkey" PRIMARY KEY ("id")
        -- Tidak ada foreign key di sini
      );
    `);
    // Tabel Password Reset Token
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".password_reset_tokens (
        "id" TEXT NOT NULL,
        "token" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "expires_at" TIMESTAMP(3) NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "password_reset_tokens_token_key" UNIQUE ("token"),
        CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "${schemaName}"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
    `);
    // profile koperasi
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".cooperative_profile (
        "id" TEXT NOT NULL,
        "display_name" TEXT NOT NULL,
        "logo_url" TEXT,
        "phone" TEXT,
        "email" TEXT,
        "website" TEXT,
        "address" TEXT,
        "description" TEXT,
        "operating_hours" TEXT,
        "map_coordinates" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "cooperative_profile_pkey" PRIMARY KEY ("id")
      );
    `);
    // Tabel Contact Messages (BARU)
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".contact_messages (
        "id" TEXT NOT NULL,
        "sender_name" TEXT NOT NULL,
        "sender_email" TEXT NOT NULL,
        "subject" TEXT NOT NULL,
        "message" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
      );
    `);
    // Tabel Artikel (Berita)
    await tx.$executeRawUnsafe(`
      CREATE TYPE "${schemaName}"."ArticleStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
    `);
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".articles (
        "id" TEXT NOT NULL,
        "title" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "content" TEXT NOT NULL,
        "excerpt" TEXT,
        "image_url" TEXT,
        "source_link" TEXT,
        "status" "${schemaName}"."ArticleStatus" NOT NULL DEFAULT 'DRAFT',
        "published_at" TIMESTAMP(3),
        "author_id" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "articles_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "articles_slug_key" UNIQUE ("slug"),
        CONSTRAINT "articles_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "${schemaName}"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
      );
    `);

    // Tambahkan index pada slug untuk pencarian lebih cepat (opsional tapi bagus)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "articles_slug_idx" ON "${schemaName}"."articles"("slug");
    `);
    // Tambahkan index pada status untuk filter lebih cepat (opsional tapi bagus)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "articles_status_idx" ON "${schemaName}"."articles"("status");
    `);
    // Tabel Kategori Produk
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".product_categories (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "product_categories_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "product_categories_name_key" UNIQUE ("name"),
        CONSTRAINT "product_categories_slug_key" UNIQUE ("slug")
      );
    `);

    // Index pada slug (opsional tapi bagus)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "product_categories_slug_idx" ON "${schemaName}"."product_categories"("slug");
    `);
    // Tabel Produk
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".products (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "description" TEXT,
        "price" INTEGER NOT NULL, -- Simpan sebagai integer
        "unit" TEXT,
        "sku" TEXT,
        "image_url" TEXT,
        "is_available" BOOLEAN NOT NULL DEFAULT true,
        "category_id" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "products_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "products_slug_key" UNIQUE ("slug"),
        CONSTRAINT "products_sku_key" UNIQUE ("sku"), -- Constraint unik untuk SKU
        CONSTRAINT "products_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "${schemaName}"."product_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE -- ON DELETE RESTRICT mencegah kategori dihapus jika masih ada produk
      );
    `);

    // Index pada slug produk (opsional tapi bagus)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "products_slug_idx" ON "${schemaName}"."products"("slug");
    `);
    // Index pada category_id untuk filter (opsional tapi bagus)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "products_category_id_idx" ON "${schemaName}"."products"("category_id");
    `);
    // Index pada is_available untuk filter (opsional tapi bagus)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "products_is_available_idx" ON "${schemaName}"."products"("is_available");
    `);
    // Tabel Item Galeri Foto
    await tx.$executeRawUnsafe(`
      CREATE TABLE "${schemaName}".gallery_items (
        "id" TEXT NOT NULL,
        "image_url" TEXT NOT NULL,
        "description" TEXT,
        "order" INTEGER,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "gallery_items_pkey" PRIMARY KEY ("id")
      );
    `);

    // Index pada createdAt atau order (opsional, untuk sorting)
    await tx.$executeRawUnsafe(`
        CREATE INDEX "gallery_items_created_at_idx" ON "${schemaName}"."gallery_items"("created_at" DESC);
    `);
    await tx.$executeRawUnsafe(`
        CREATE INDEX "gallery_items_order_idx" ON "${schemaName}"."gallery_items"("order" ASC NULLS LAST); -- Urutkan berdasarkan order, NULLS di akhir
    `);
  }

  /**
   * Helper untuk membuat baris data awal (singleton) untuk profil koperasi.
   * Dipanggil dari activateTenant dan create.
   */
  private async createInitialCooperativeProfile(
    tx: Prisma.TransactionClient,
    schemaName: string,
    // Data awal diambil dari DTO registrasi
    initialDisplayName: string,
    initialAddress: string,
    initialEmail: string,
    initialPhone: string | null,
    initialOperatingHours?: string | null,
    initialMapCoordinates?: string | null,
  ): Promise<void> {
    console.log(
      `[TenantService] Membuat profil koperasi awal untuk ${schemaName}`,
    );
    const profileId = uuidv4(); // ID unik untuk baris profil

    try {
      const query = `
        INSERT INTO "${schemaName}".cooperative_profile (
          id, display_name, address, email, phone, operating_hours, map_coordinates, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8);
      `;

      await tx.$executeRawUnsafe(
        query,
        profileId,
        initialDisplayName,
        initialAddress,
        initialEmail,
        initialPhone,
        initialOperatingHours ?? null, // Masukkan nilai atau null
        initialMapCoordinates ?? null,
        new Date(),
      );
    } catch (error) {
      console.error(
        `[TenantService] Gagal membuat cooperative_profile awal:`,
        error,
      );
      // Jangan gagalkan seluruh transaksi, tapi log errornya
      throw new InternalServerErrorException(
        'Gagal inisialisasi profil koperasi.',
      );
    }
  }

  private async createFirstAdminMemberAndPosition(
    tx: Prisma.TransactionClient,
    schemaName: string,
    adminDetails: {
      fullName: string;
      email: string;
      hashedPassword?: string;
      passwordHash?: string;
      nik: string;
      gender: Gender;
      placeOfBirth: string;
      dateOfBirth: Date;
      occupation: string;
      address: string;
    },
  ): Promise<{ userId: string; memberId: string }> {
    console.log(
      `[TenantService] Mencoba membuat admin, member, dan posisi awal untuk tenant ${schemaName} (via Raw SQL)`,
    );

    // 1. Dapatkan RoleId 'Pengurus' (Menggunakan Raw SQL)
    let pengurusRoleId: number;
    try {
      const query = `SELECT id FROM "${schemaName}".roles WHERE name = 'Pengurus' LIMIT 1;`;
      const pengurusRoleResult =
        await tx.$queryRawUnsafe<{ id: number }[]>(query);
      if (!pengurusRoleResult || pengurusRoleResult.length === 0) {
        throw new InternalServerErrorException(
          "KRITIS: Role 'Pengurus' tidak ditemukan.",
        );
      }
      pengurusRoleId = pengurusRoleResult[0].id;
      console.log(
        `[TenantService] Role 'Pengurus' ditemukan dengan ID: ${pengurusRoleId}`,
      );
    } catch (error: unknown) {
      console.error(
        `[TenantService] Gagal query Role 'Pengurus' di schema '${schemaName}':`,
        error,
      );
      if (error instanceof InternalServerErrorException) throw error;
      throw new InternalServerErrorException(
        'Gagal memverifikasi role sistem.',
      );
    }

    // 2. Buat User Pengurus (Menggunakan Raw SQL)
    const newUserId = uuidv4(); // Buat ID unik
    const passwordHash =
      adminDetails.hashedPassword || adminDetails.passwordHash || '';

    try {
      const query = `
        INSERT INTO "${schemaName}".users (id, full_name, email, password_hash, role_id, status)
        VALUES ($1, $2, $3, $4, $5, 'active');
      `;
      // Gunakan parameter $1, $2, dst. untuk keamanan
      await tx.$executeRawUnsafe(
        query,
        newUserId,
        adminDetails.fullName,
        adminDetails.email,
        passwordHash,
        pengurusRoleId,
      );
      console.log(
        `[TenantService] User Pengurus ${newUserId} berhasil dibuat.`,
      );
    } catch (error: unknown) {
      console.error('[TenantService] Gagal membuat User Pengurus awal:', error);
      // Cek P2002 untuk unique constraint (email)
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Email ${adminDetails.email} sudah digunakan.`,
        );
      }
      throw new InternalServerErrorException(
        'Gagal membuat akun pengurus awal.',
      );
    }

    // 3. Buat Member yang bersesuaian (Menggunakan Raw SQL)
    const memberNumber = generateUniqueMemberNumber();

    try {
      const query = `
        INSERT INTO "${schemaName}".members (
          id, member_number, full_name, nik, place_of_birth, 
          date_of_birth, gender, occupation, address, 
          join_date, status, created_at, updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, 
          $10, 'ACTIVE', $11, $12
        );
      `;

      const now = new Date(); // Gunakan timestamp yang sama untuk join, create, update

      await tx.$executeRawUnsafe(
        query,
        newUserId, // $1: id
        memberNumber, // $2: member_number
        adminDetails.fullName, // $3: full_name
        adminDetails.nik, // $4: nik
        adminDetails.placeOfBirth, // $5: place_of_birth
        adminDetails.dateOfBirth, // $6: date_of_birth
        adminDetails.gender, // $7: gender
        adminDetails.occupation, // $8: occupation
        adminDetails.address, // $9: address
        now, // $10: join_date
        now, // $11: created_at
        now, // $12: updated_at
      );
      console.log(
        `[TenantService] Member ${newUserId} (untuk User) berhasil dibuat.`,
      );
    } catch (error: unknown) {
      console.error(
        `[TenantService] Gagal membuat Member untuk Pengurus awal (${newUserId}):`,
        error,
      );
      // Cek P2002 untuk unique constraint (nik)
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `NIK ${adminDetails.nik} sudah terdaftar sebagai anggota.`,
        );
      }
      throw new InternalServerErrorException(
        'Gagal membuat data keanggotaan pengurus awal.',
      );
    }

    // 4. Buat Jabatan Awal (misal: Ketua) (Menggunakan Raw SQL)
    const newPositionId = uuidv4(); // ID untuk tabel board_positions

    try {
      const query = `
        INSERT INTO "${schemaName}".board_positions (
          id, member_id, jabatan, tanggal_diangkat, tanggal_berhenti,
          created_at, updated_at
        )
        VALUES (
          $1, $2, 'Ketua', $3, null,
          $4, $5
        );
      `;

      const now = new Date(); // Waktu saat ini

      await tx.$executeRawUnsafe(
        query,
        newPositionId, // $1: id
        newUserId, // $2: member_id
        now, // $3: tanggal_diangkat
        now, // $4: created_at
        now, // $5: updated_at
      );
      console.log(
        `[TenantService] Posisi 'Ketua' untuk Member ${newUserId} berhasil dibuat.`,
      );
    } catch (error: unknown) {
      console.error(
        `[TenantService] Gagal membuat BoardPosition awal untuk Member ${newUserId}:`,
        error,
      );
      throw new InternalServerErrorException(
        'Gagal menetapkan jabatan awal pengurus.',
      );
    }

    return { userId: newUserId, memberId: newUserId };
  }

  async activateTenant(tenantId: string): Promise<void> {
    console.log(`[TenantService] Mengaktifkan tenant dengan ID: ${tenantId}`);
    await this.prisma
      .$transaction(
        async (tx) => {
          const tenant = await tx.tenant.findFirst({
            where: { id: tenantId, status: TenantStatus.PENDING },
          });

          if (!tenant) {
            console.warn(
              `[TenantService] Aktivasi gagal: Tenant ${tenantId} tidak ditemukan atau tidak PENDING.`,
            );
            throw new NotFoundException(
              `Tenant dengan ID ${tenantId} tidak ditemukan atau sudah diproses.`,
            );
          }

          // --- TAMBAHKAN TYPE EXPLISIT DI SINI ---
          let registrationData: TenantRegistration;
          // ----------------------------------------
          try {
            registrationData = await tx.tenantRegistration.findUniqueOrThrow({
              where: { tenantId: tenant.id },
            });
          } catch (error) {
            console.error(
              `[TenantService] Data pendaftaran untuk tenant ${tenantId} tidak ditemukan!`,
              error,
            );
            throw new InternalServerErrorException(
              `Data pendaftaran krusial untuk tenant ${tenantId} tidak ditemukan.`,
            );
          }

          await tx.tenant.update({
            where: { id: tenantId },
            data: { status: TenantStatus.ACTIVE },
          });
          console.log(
            `[TenantService] Status tenant ${tenantId} diubah menjadi ACTIVE.`,
          );

          await tx.$executeRawUnsafe(
            `CREATE SCHEMA IF NOT EXISTS "${tenant.schemaName}";`,
          );
          console.log(
            `[TenantService] Skema "${tenant.schemaName}" dipastikan ada.`,
          );

          await this.createTenantTables(tx, tenant.schemaName);
          // Logging sudah ada di dalam createTenantTables

          // --- PERBAIKAN PEMANGGILAN FUNGSI ---
          // Siapkan data detail admin dari registrationData
          const adminDetailsForHelper = {
            fullName: registrationData.picFullName, // <-- Diubah dari pic_full_name
            email: registrationData.email,
            hashedPassword: registrationData.hashedPassword,
            nik: registrationData.picNik, // <-- Diubah dari pic_nik
            gender: registrationData.picGender, // <-- Diubah dari pic_gender
            placeOfBirth: registrationData.picPlaceOfBirth, // <-- Diubah dari pic_place_of_birth
            dateOfBirth: registrationData.picDateOfBirth, // <-- Diubah dari pic_date_of_birth
            occupation: registrationData.picOccupation, // <-- Diubah dari pic_occupation
            address: registrationData.picAddress, // <-- Diubah dari pic_address
          };
          // Panggil fungsi helper dengan data LENGKAP
          await this.createFirstAdminMemberAndPosition(
            tx,
            tenant.schemaName,
            adminDetailsForHelper,
          );
          // --- AKHIR PERBAIKAN ---
          await this.createInitialCooperativeProfile(
            tx,
            tenant.schemaName,
            registrationData.cooperativeName,
            registrationData.alamatLengkap,
            registrationData.email, // Gunakan email PIC sebagai email publik awal
            registrationData.picPhoneNumber, // Gunakan no HP PIC sebagai no HP publik awal
          );
          console.log(
            `[TenantService] Tenant ${tenant.name} (${tenantId}) berhasil diaktifkan (setup database selesai).`,
          );
        },
        { timeout: 25000, maxWait: 10000 },
      )
      .catch((error) => {
        console.error(
          `[TenantService] Terjadi error saat aktivasi (setup database) tenant ${tenantId}:`,
          error,
        );
        if (
          error instanceof NotFoundException ||
          error instanceof ConflictException ||
          error instanceof InternalServerErrorException
        ) {
          throw error;
        }
        throw new InternalServerErrorException(
          `Aktivasi tenant gagal karena kesalahan internal.`,
        );
      });
  }

  findAll() {
    return this.prisma.tenant.findMany({
      include: {
        registration: true, // <-- Tambahkan include ini
      },
      orderBy: {
        createdAt: 'desc', // Urutkan berdasarkan yang terbaru
      },
    });
  }

  async handlePaymentNotification(
    notificationData: MidtransNotificationDto,
  ): Promise<void> {
    const {
      order_id,
      transaction_status,
      payment_type,
      transaction_time,
      settlement_time,
    } = notificationData;

    console.log(
      `[TenantService] Menerima notifikasi pembayaran untuk order: ${order_id}`,
    );

    try {
      // Cari data pembayaran
      const payment = await this.prisma.tenantPayment.findFirst({
        where: { orderId: order_id },
        include: {
          tenant: {
            include: {
              registration: true,
            },
          },
        },
      });

      if (!payment) {
        throw new NotFoundException(
          `Pembayaran dengan order ID ${order_id} tidak ditemukan.`,
        );
      }

      // Update status pembayaran
      let newStatus = 'PENDING';
      if (
        transaction_status === 'capture' ||
        transaction_status === 'settlement'
      ) {
        newStatus = 'SUCCESS';
      } else if (
        transaction_status === 'deny' ||
        transaction_status === 'cancel' ||
        transaction_status === 'expire'
      ) {
        newStatus = 'FAILED';
      }

      await this.prisma.tenantPayment.update({
        where: { id: payment.id },
        data: {
          status: newStatus,
          transactionStatus: transaction_status,
          paymentType: payment_type,
          transactionTime: transaction_time ? new Date(transaction_time) : null,
          settledAt: settlement_time ? new Date(settlement_time) : null,
        },
      });

      // Jika pembayaran berhasil, aktifkan tenant
      if (newStatus === 'SUCCESS' && payment.tenant.status !== 'ACTIVE') {
        console.log(
          `[TenantService] Pembayaran berhasil, mengaktifkan tenant: ${payment.tenant.name}`,
        );

        try {
          // ✅ HITUNG SUBSCRIPTION END DATE
          const now = new Date();
          const subscriptionEndDate = new Date(now);

          const plan: SubscriptionPlan =
            (payment.tenant.subscriptionPlan as SubscriptionPlan) ||
            SubscriptionPlan.MONTHLY;

          if (plan === SubscriptionPlan.MONTHLY) {
            subscriptionEndDate.setMonth(subscriptionEndDate.getMonth() + 1);
          } else {
            subscriptionEndDate.setFullYear(
              subscriptionEndDate.getFullYear() + 1,
            );
          }

          // Aktifkan tenant
          await this.activateTenant(payment.tenantId);

          // ✅ SET SUBSCRIPTION DATES SETELAH AKTIVASI
          await this.prisma.tenant.update({
            where: { id: payment.tenantId },
            data: {
              subscriptionStartDate: now,
              subscriptionEndDate,
              lastPaymentDate: now,
            },
          });

          // ✅ KIRIM EMAIL AKTIVASI PROFESIONAL
          const registration = payment.tenant.registration;
          if (registration) {
            await this.sendActivationEmail(
              registration.email,
              registration.picFullName,
              payment.tenant.name,
              payment.tenant.subdomain,
              order_id,
              payment.amount,
            );
          }

          console.log(
            `[TenantService] Tenant ${payment.tenant.name} berhasil diaktifkan!`,
          );
        } catch (error) {
          console.error(
            `[TenantService] Gagal mengaktifkan tenant ${payment.tenantId}:`,
            error,
          );
          throw error;
        }
      }
    } catch (error) {
      console.error(
        `[TenantService] Error handling payment notification:`,
        error,
      );
      throw error;
    }
  }

  /**
   * ✅ PRIVATE METHOD: Kirim Email Aktivasi Akun (Profesional & Lengkap)
   */
  private async sendActivationEmail(
    email: string,
    picName: string,
    cooperativeName: string,
    subdomain: string,
    orderId: string,
    amountPaid: number,
  ) {
    const loginUrl = `https://${subdomain}.yourdomain.com/login`;
    // const dashboardUrl = `https://${subdomain}.yourdomain.com/dashboard`;

    const emailTemplate = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Akun Koperasi Aktif</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background: #ffffff; border-radius: 12px; box-shadow: 0 4px 12px rgba(0,0,0,0.1); overflow: hidden;">
          
          <!-- Header with Celebration -->
          <tr>
            <td style="background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%); padding: 50px 30px; text-align: center; position: relative;">
              <!-- Confetti Animation Effect -->
              <div style="position: relative; margin: 0 auto 20px;">
                <div style="width: 100px; height: 100px; background: #ffffff; border-radius: 50%; margin: 0 auto; display: flex; align-items: center; justify-content: center; box-shadow: 0 8px 24px rgba(0,0,0,0.2);">
                  <span style="font-size: 50px; animation: bounce 1s infinite;">🎉</span>
                </div>
              </div>
              <h1 style="margin: 0; color: #ffffff; font-size: 32px; font-weight: 700; text-shadow: 2px 2px 4px rgba(0,0,0,0.1);">
                Selamat! Akun Aktif 🎊
              </h1>
              <p style="margin: 15px 0 0 0; color: #fef2f2; font-size: 16px;">
                Koperasi ${cooperativeName} siap digunakan!
              </p>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px 30px;">
              
              <!-- Greeting -->
              <p style="margin: 0 0 20px 0; font-size: 16px; color: #1f2937;">
                Halo <strong>${picName}</strong>,
              </p>

              <!-- Success Message -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border-left: 4px solid #10b981; border-radius: 12px; margin: 0 0 30px 0; box-shadow: 0 2px 8px rgba(16, 185, 129, 0.1);">
                <tr>
                  <td style="padding: 25px;">
                    <h3 style="margin: 0 0 12px 0; color: #065f46; font-size: 18px; display: flex; align-items: center; gap: 8px;">
                      ✅ Pembayaran Berhasil Dikonfirmasi!
                    </h3>
                    <p style="margin: 0; font-size: 15px; color: #047857; line-height: 1.7;">
                      Terima kasih telah menyelesaikan pembayaran! Koperasi <strong>${cooperativeName}</strong> 
                      telah <strong>AKTIF</strong> dan siap digunakan untuk mengelola seluruh operasional koperasi Anda secara digital.
                    </p>
                  </td>
                </tr>
              </table>

              <!-- Payment Receipt Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #f9fafb; border-radius: 12px; border: 2px solid #e5e7eb; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 25px;">
                    <h3 style="margin: 0 0 20px 0; color: #374151; font-size: 16px; border-bottom: 2px solid #e5e7eb; padding-bottom: 12px;">
                      🧾 Rincian Pembayaran
                    </h3>
                    <table width="100%" cellpadding="10" cellspacing="0">
                      <tr>
                        <td style="color: #6b7280; font-size: 14px; border-bottom: 1px solid #e5e7eb;">
                          Nama Koperasi
                        </td>
                        <td style="color: #111827; font-size: 14px; font-weight: 600; text-align: right; border-bottom: 1px solid #e5e7eb;">
                          ${cooperativeName}
                        </td>
                      </tr>
                      <tr>
                        <td style="color: #6b7280; font-size: 14px; border-bottom: 1px solid #e5e7eb;">
                          Kode Pembayaran
                        </td>
                        <td style="color: #111827; font-size: 13px; font-family: 'Courier New', monospace; text-align: right; border-bottom: 1px solid #e5e7eb;">
                          ${orderId}
                        </td>
                      </tr>
                      <tr>
                        <td style="color: #6b7280; font-size: 14px; border-bottom: 1px solid #e5e7eb;">
                          Total Dibayar
                        </td>
                        <td style="color: #10b981; font-size: 18px; font-weight: 700; text-align: right; border-bottom: 1px solid #e5e7eb;">
                          Rp ${amountPaid.toLocaleString('id-ID')}
                        </td>
                      </tr>
                      <tr>
                        <td style="color: #6b7280; font-size: 14px;">
                          Status
                        </td>
                        <td style="text-align: right;">
                          <span style="display: inline-block; background: #10b981; color: white; padding: 6px 14px; border-radius: 20px; font-size: 12px; font-weight: 600;">
                            ✓ LUNAS
                          </span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Account Credentials Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border: 3px solid #3b82f6; border-radius: 12px; margin: 0 0 30px 0; box-shadow: 0 4px 12px rgba(59, 130, 246, 0.15);">
                <tr>
                  <td style="padding: 30px 25px; text-align: center;">
                    <h3 style="margin: 0 0 20px 0; color: #1e40af; font-size: 17px; font-weight: 700;">
                      🔐 Informasi Akses Koperasi Anda
                    </h3>
                    
                    <table width="100%" cellpadding="0" cellspacing="0" style="background: white; border-radius: 8px; margin-bottom: 20px;">
                      <tr>
                        <td style="padding: 20px; text-align: left;">
                          <p style="margin: 0 0 12px 0; color: #1e40af; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px;">
                            📧 Email Login
                          </p>
                          <p style="margin: 0; font-size: 16px; font-weight: 600; color: #1e3a8a; font-family: 'Courier New', monospace;">
                            ${email}
                          </p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 0 20px 20px 20px; text-align: left; border-top: 1px dashed #bfdbfe;">
                          <p style="margin: 15px 0 12px 0; color: #1e40af; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px;">
                            🔗 URL Koperasi
                          </p>
                          <a href="${loginUrl}" style="margin: 0; font-size: 16px; font-weight: 600; color: #1e3a8a; text-decoration: none; word-break: break-all;">
                            ${subdomain}.yourdomain.com
                          </a>
                        </td>
                      </tr>
                    </table>

                    <p style="margin: 0; color: #1e40af; font-size: 13px;">
                      🔒 Gunakan <strong>password yang Anda daftarkan</strong> untuk login
                    </p>
                  </td>
                </tr>
              </table>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 30px 0;">
                <tr>
                  <td align="center" style="padding: 20px 0;">
                    <a href="${loginUrl}" style="display: inline-block; background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%); color: #ffffff; text-decoration: none; padding: 18px 50px; border-radius: 10px; font-size: 17px; font-weight: 600; box-shadow: 0 6px 20px rgba(220, 38, 38, 0.35); transition: all 0.3s;">
                      🚀 Login ke Dashboard
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Quick Start Guide -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #fef3c7; border: 2px solid #f59e0b; border-radius: 12px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 25px;">
                    <h3 style="margin: 0 0 20px 0; color: #92400e; font-size: 17px; display: flex; align-items: center; gap: 8px;">
                      🚀 Panduan Memulai:
                    </h3>
                    <ol style="margin: 0; padding-left: 20px; color: #78350f; line-height: 2;">
                      <li style="margin-bottom: 12px;">
                        <strong>Login</strong> ke dashboard menggunakan email dan password Anda
                      </li>
                      <li style="margin-bottom: 12px;">
                        <strong>Lengkapi Profil Koperasi</strong> - Tambahkan logo, informasi kontak, dan deskripsi
                      </li>
                      <li style="margin-bottom: 12px;">
                        <strong>Tambahkan Pengurus & Anggota</strong> - Kelola struktur organisasi koperasi
                      </li>
                      <li style="margin-bottom: 12px;">
                        <strong>Mulai Transaksi</strong> - Catat simpanan, pinjaman, dan angsuran
                      </li>
                      <li style="margin-bottom: 0;">
                        <strong>Eksplorasi Fitur</strong> - Jelajahi seluruh modul yang tersedia
                      </li>
                    </ol>
                  </td>
                </tr>
              </table>

              <!-- Features Highlight -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #f0fdf4; border-left: 4px solid #10b981; border-radius: 8px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px;">
                    <h4 style="margin: 0 0 15px 0; color: #065f46; font-size: 15px;">
                      ✨ Fitur yang Tersedia:
                    </h4>
                    <table width="100%" cellpadding="0" cellspacing="0">
                      <tr>
                        <td width="50%" style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Manajemen Anggota
                        </td>
                        <td width="50%" style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Pencatatan Simpanan
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Kelola Pinjaman
                        </td>
                        <td style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Tracking Angsuran
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Laporan Keuangan
                        </td>
                        <td style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Manajemen Inventaris
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Notulen Rapat
                        </td>
                        <td style="padding: 6px 0; color: #047857; font-size: 14px;">
                          ✓ Website Publik
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Important Notes -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #fee2e2; border: 2px solid #ef4444; border-radius: 8px; margin: 0 0 30px 0;">
                <tr>
                  <td style="padding: 20px;">
                    <h4 style="margin: 0 0 12px 0; color: #991b1b; font-size: 15px;">
                      📌 Catatan Penting:
                    </h4>
                    <ul style="margin: 0; padding-left: 20px; color: #7f1d1d; line-height: 1.7;">
                      <li style="margin-bottom: 8px;">
                        <strong>Simpan email ini</strong> sebagai referensi informasi akun Anda
                      </li>
                      <li style="margin-bottom: 8px;">
                        <strong>Jangan bagikan password</strong> kepada siapa pun
                      </li>
                      <li style="margin-bottom: 8px;">
                        Ubah password secara berkala untuk keamanan
                      </li>
                      <li style="margin-bottom: 0;">
                        Backup data secara rutin melalui fitur export
                      </li>
                    </ul>
                  </td>
                </tr>
              </table>

              <!-- Support Section -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: #f9fafb; border-radius: 12px; margin: 0 0 30px 0; border: 1px solid #e5e7eb;">
                <tr>
                  <td style="padding: 25px; text-align: center;">
                    <h4 style="margin: 0 0 15px 0; color: #374151; font-size: 16px;">
                      💬 Butuh Bantuan?
                    </h4>
                    <p style="margin: 0 0 20px 0; color: #6b7280; font-size: 14px;">
                      Tim support kami siap membantu Anda 24/7
                    </p>
                    <table width="100%" cellpadding="0" cellspacing="0">
                      <tr>
                        <td align="center" style="padding: 10px;">
                          <a href="mailto:support@koperasi.com" style="color: #dc2626; text-decoration: none; font-weight: 600; font-size: 15px;">
                            📧 support@koperasi.com
                          </a>
                        </td>
                      </tr>
                      <tr>
                        <td align="center" style="padding: 10px;">
                          <a href="https://wa.me/6281234567890" style="color: #10b981; text-decoration: none; font-weight: 600; font-size: 15px;">
                            📱 WhatsApp: 0812-3456-7890
                          </a>
                        </td>
                      </tr>
                      <tr>
                        <td align="center" style="padding: 10px;">
                          <a href="https://docs.koperasi.com" style="color: #3b82f6; text-decoration: none; font-weight: 600; font-size: 15px;">
                            📖 Dokumentasi & Tutorial
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Closing Message -->
              <table width="100%" cellpadding="0" cellspacing="0" style="background: linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%); border-radius: 8px; padding: 20px; margin: 0 0 20px 0;">
                <tr>
                  <td>
                    <p style="margin: 0; font-size: 15px; color: #4b5563; line-height: 1.7; text-align: center;">
                      Terima kasih telah mempercayai <strong style="color: #dc2626;">Platform Koperasi</strong> untuk mendukung digitalisasi 
                      <strong>${cooperativeName}</strong>. Kami berkomitmen untuk membantu kesuksesan koperasi Anda!
                    </p>
                  </td>
                </tr>
              </table>

              <p style="margin: 0; font-size: 15px; color: #4b5563; text-align: center;">
                Selamat berkarya dan sukses selalu! 🚀<br>
                <strong style="color: #dc2626;">Tim Platform Koperasi</strong>
              </p>

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background: #f9fafb; padding: 25px 30px; border-top: 1px solid #e5e7eb;">
              <p style="margin: 0 0 10px 0; text-align: center; color: #6b7280; font-size: 13px;">
                <strong>Platform Koperasi Merah Putih</strong><br>
                Solusi Digital untuk Koperasi Modern Indonesia
              </p>
              <p style="margin: 0; text-align: center; color: #9ca3af; font-size: 12px;">
                Email otomatis - Mohon tidak membalas email ini<br>
                © 2025 Platform Koperasi. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;

    await this.emailService.sendEmail(
      email,
      `🎉 Selamat! Koperasi ${cooperativeName} Telah Aktif`,
      emailTemplate,
      'Platform Koperasi',
    );
  }
}
