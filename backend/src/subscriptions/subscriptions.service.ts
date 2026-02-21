import {
  Injectable,
  NotFoundException,
  BadRequestException,
  UnauthorizedException,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaClient } from '@prisma/client'; // ✅ IMPORT LANGSUNG
import { MidtransService } from '../midtrans/midtrans.service';
import { PlatformSettingsService } from '../admin/platform-settings/platform-settings.service';
import { EmailService } from '../email/email.service';
import { CreateSubscriptionPaymentDto } from './dto/create-subscription-payment.dto';
import { SubscriptionPlan } from '@prisma/client';

@Injectable()
export class SubscriptionsService implements OnModuleDestroy {
  private readonly logger = new Logger(SubscriptionsService.name);
  private readonly prisma: PrismaClient; // ✅ Instance langsung untuk public schema

  constructor(
    private midtransService: MidtransService,
    private platformSettings: PlatformSettingsService,
    private emailService: EmailService,
  ) {
    // ✅ INISIALISASI PrismaClient di constructor (seperti PublicService)
    this.prisma = new PrismaClient({
      log: ['error', 'warn'],
    });

    void this.prisma.$connect().then(() => {
      this.logger.log('✅ Subscriptions Service Prisma connected');
    });
  }

  /**
   * Create payment untuk subscription (renewal)
   */
  async createSubscriptionPayment(dto: CreateSubscriptionPaymentDto) {
    // 1. Cek tenant exists (gunakan this.prisma langsung)
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: dto.tenantId },
      include: { registration: true },
    });

    if (!tenant || !tenant.registration) {
      throw new NotFoundException('Tenant tidak ditemukan');
    }

    // 2. Get pricing dari platform settings
    const pricing = await this.platformSettings.getPricing();
    const amount =
      dto.plan === SubscriptionPlan.MONTHLY
        ? pricing.monthlyPrice
        : pricing.yearlyPrice;

    // 3. Hitung periode subscription
    const now = new Date();
    const periodStart = now;
    const periodEnd = new Date(now);

    if (dto.plan === SubscriptionPlan.MONTHLY) {
      periodEnd.setMonth(periodEnd.getMonth() + 1);
    } else {
      periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    }

    // 4. Generate order ID unik
    const orderId = `SUB-${tenant.subdomain}-${Date.now()}`;

    // 5. Create record di database (status PENDING)
    const subscriptionPayment = await this.prisma.subscriptionPayment.create({
      data: {
        tenantId: dto.tenantId,
        plan: dto.plan,
        amount,
        periodStart,
        periodEnd,
        orderId,
        status: 'PENDING',
      },
    });

    // 6. Create Midtrans transaction
    const midtransTransaction = await this.midtransService.createTransaction(
      dto.tenantId, // ✅ PARAMETER 1: tenantId (bukan orderId)
      amount, // ✅ PARAMETER 2: amount
      {
        firstName: tenant.registration.picFullName,
        email: tenant.registration.email,
      },
      'SUBSCRIPTION', // ✅ PARAMETER 4: type
    );

    // 7. Update payment URL
    await this.prisma.subscriptionPayment.update({
      where: { id: subscriptionPayment.id },
      data: {
        paymentUrl: midtransTransaction.redirect_url,
        midtransOrderId: midtransTransaction.token,
      },
    });

    return {
      subscriptionPaymentId: subscriptionPayment.id,
      orderId,
      paymentUrl: midtransTransaction.redirect_url,
      amount,
      plan: dto.plan,
      periodStart,
      periodEnd,
    };
  }
  /**
   * Create initial payment untuk tenant WAITING_PAYMENT (belum pernah bayar)
   */
  async createInitialPayment(dto: {
    subdomain: string;
    email: string;
    plan: SubscriptionPlan;
  }) {
    // 1. Cari tenant berdasarkan subdomain
    const tenant = await this.prisma.tenant.findUnique({
      where: { subdomain: dto.subdomain },
      include: { registration: true },
    });

    if (!tenant) {
      throw new NotFoundException('Tenant tidak ditemukan');
    }

    // 2. ✅ CHECK: Hanya allow WAITING_PAYMENT
    if (tenant.status !== 'WAITING_PAYMENT') {
      throw new BadRequestException(
        `Initial payment hanya untuk tenant WAITING_PAYMENT. Status Anda: ${tenant.status}`,
      );
    }

    if (!tenant.registration) {
      throw new NotFoundException('Data registrasi tidak ditemukan');
    }

    // 3. ✅ SECURITY: Verifikasi email admin
    if (tenant.registration.email !== dto.email) {
      throw new UnauthorizedException(
        'Email tidak sesuai dengan data registrasi',
      );
    }

    // 4. Get pricing dari platform settings
    const pricing = await this.platformSettings.getPricing();
    const amount =
      dto.plan === SubscriptionPlan.MONTHLY
        ? pricing.monthlyPrice
        : pricing.yearlyPrice;

    // 5. Hitung periode subscription
    const now = new Date();
    const periodStart = now;
    const periodEnd = new Date(now);

    if (dto.plan === SubscriptionPlan.MONTHLY) {
      periodEnd.setMonth(periodEnd.getMonth() + 1);
    } else {
      periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    }

    // 6. Generate order ID unik
    const orderId = `INIT-${tenant.subdomain}-${Date.now()}`;

    // 7. Create record di database (status PENDING)
    const subscriptionPayment = await this.prisma.subscriptionPayment.create({
      data: {
        tenantId: tenant.id,
        plan: dto.plan,
        amount,
        periodStart,
        periodEnd,
        orderId,
        status: 'PENDING',
      },
    });

    // 8. Create Midtrans transaction
    const midtransTransaction = await this.midtransService.createTransaction(
      tenant.id,
      amount,
      {
        firstName: tenant.registration.picFullName,
        email: tenant.registration.email,
      },
      'INITIAL_SUBSCRIPTION',
    );

    // 9. Update payment URL
    await this.prisma.subscriptionPayment.update({
      where: { id: subscriptionPayment.id },
      data: {
        paymentUrl: midtransTransaction.redirect_url,
        midtransOrderId: midtransTransaction.token,
      },
    });

    return {
      subscriptionPaymentId: subscriptionPayment.id,
      orderId,
      paymentUrl: midtransTransaction.redirect_url,
      snapToken: midtransTransaction.token,
      amount,
      plan: dto.plan,
      periodStart,
      periodEnd,
      message: 'Silakan selesaikan pembayaran untuk aktivasi akun',
    };
  }
  /**
   * Handle Midtrans webhook untuk subscription payment
   */
  async handleSubscriptionPaymentWebhook(notification: {
    order_id: string;
    transaction_status: string;
    fraud_status?: string;
    payment_type?: string;
    transaction_time?: string;
  }) {
    // ✅ VALIDASI INPUT
    if (!notification || !notification.order_id) {
      this.logger.warn('Invalid webhook payload: missing order_id');
      throw new Error('order_id is required');
    }

    const orderId = notification.order_id;

    // Find subscription payment by orderId
    const payment = await this.prisma.subscriptionPayment.findUnique({
      where: { orderId },
      include: { tenant: { include: { registration: true } } },
    });

    if (!payment) {
      this.logger.warn(`Subscription payment not found: ${orderId}`);
      throw new NotFoundException(`Payment with order_id ${orderId} not found`);
    }

    const transactionStatus = notification.transaction_status;
    const fraudStatus = notification.fraud_status;

    // Update payment record
    await this.prisma.subscriptionPayment.update({
      where: { id: payment.id },
      data: {
        transactionStatus,
        paymentType: notification.payment_type || null,
        transactionTime: notification.transaction_time
          ? new Date(notification.transaction_time)
          : null,
      },
    });

    // Handle status
    if (transactionStatus === 'capture' || transactionStatus === 'settlement') {
      if (fraudStatus === 'accept' || !fraudStatus) {
        await this.activateSubscription(payment.id);
      }
    } else if (
      transactionStatus === 'cancel' ||
      transactionStatus === 'deny' ||
      transactionStatus === 'expire'
    ) {
      await this.prisma.subscriptionPayment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      });
    }

    return { status: 'ok', orderId }; // ✅ RETURN RESPONSE
  }

  /**
   * Activate subscription setelah payment berhasil
   */
  async activateSubscription(subscriptionPaymentId: string) {
    const payment = await this.prisma.subscriptionPayment.findUnique({
      where: { id: subscriptionPaymentId },
      include: { tenant: { include: { registration: true } } },
    });

    if (!payment || !payment.tenant.registration) {
      throw new NotFoundException('Subscription payment not found');
    }

    // Update payment status
    await this.prisma.subscriptionPayment.update({
      where: { id: payment.id },
      data: {
        status: 'SUCCESS',
        settledAt: new Date(),
      },
    });

    // Update tenant subscription
    await this.prisma.tenant.update({
      where: { id: payment.tenantId },
      data: {
        status: 'ACTIVE',
        subscriptionPlan: payment.plan,
        subscriptionStartDate: payment.periodStart,
        subscriptionEndDate: payment.periodEnd,
        lastPaymentDate: new Date(),
        isGracePeriod: false,
      },
    });

    // Send confirmation email
    try {
      const emailHtml = this.createSubscriptionConfirmationEmail(
        payment.tenant.name,
        payment.plan,
        payment.amount,
        payment.periodStart,
        payment.periodEnd,
      );

      await this.emailService.sendEmail(
        payment.tenant.registration.email,
        'Pembayaran Subscription Berhasil',
        emailHtml,
      );
    } catch (error) {
      this.logger.error('Failed to send subscription email', error);
    }

    this.logger.log(
      `Subscription activated for tenant: ${payment.tenant.subdomain}`,
    );
  }

  /**
   * CRON JOB: Check expired subscriptions
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async checkExpiredSubscriptions() {
    this.logger.log('Running cron: Check expired subscriptions');

    const now = new Date();
    const sevenDaysFromNow = new Date(now);
    sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);

    // 1. Find tenants yang akan expired
    const expiringSoon = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        subscriptionEndDate: {
          lte: sevenDaysFromNow,
          gt: now,
        },
      },
      include: { registration: true },
    });

    // Send reminder emails
    for (const tenant of expiringSoon) {
      if (!tenant.subscriptionEndDate || !tenant.registration) continue;

      const daysRemaining = Math.ceil(
        (tenant.subscriptionEndDate.getTime() - now.getTime()) /
          (1000 * 60 * 60 * 24),
      );

      try {
        const emailHtml = this.createReminderEmail(
          tenant.name,
          daysRemaining,
          tenant.subscriptionEndDate,
          tenant.id,
        );

        await this.emailService.sendEmail(
          tenant.registration.email,
          `Subscription Anda Akan Berakhir dalam ${daysRemaining} Hari`,
          emailHtml,
        );

        this.logger.log(
          `Reminder sent to ${tenant.subdomain} (${daysRemaining} days left)`,
        );
      } catch (error) {
        this.logger.error(
          `Failed to send reminder to ${tenant.subdomain}`,
          error,
        );
      }
    }

    // 2. Grace period
    const oneDayAgo = new Date(now);
    oneDayAgo.setDate(oneDayAgo.getDate() - 1);

    const inGracePeriod = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        subscriptionEndDate: {
          lte: now,
          gt: oneDayAgo,
        },
        isGracePeriod: false,
      },
    });

    for (const tenant of inGracePeriod) {
      await this.prisma.tenant.update({
        where: { id: tenant.id },
        data: { isGracePeriod: true },
      });
      this.logger.log(`Grace period started for ${tenant.subdomain}`);
    }

    // 3. Suspend
    const toSuspend = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        subscriptionEndDate: {
          lte: oneDayAgo,
        },
        isGracePeriod: true,
      },
      include: { registration: true },
    });

    for (const tenant of toSuspend) {
      if (!tenant.registration) continue;

      await this.prisma.tenant.update({
        where: { id: tenant.id },
        data: {
          status: 'SUSPENDED',
          isGracePeriod: false,
        },
      });

      try {
        const emailHtml = this.createSuspensionEmail(tenant.name, tenant.id);
        await this.emailService.sendEmail(
          tenant.registration.email,
          'Subscription Anda Telah Berakhir',
          emailHtml,
        );
      } catch (error) {
        this.logger.error(`Failed to send suspension email`, error);
      }

      this.logger.warn(`Tenant suspended: ${tenant.subdomain}`);
    }

    this.logger.log('Cron job completed');
  }

  /**
   * Get subscription status untuk tenant
   */
  async getSubscriptionStatus(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        status: true,
        subscriptionPlan: true,
        subscriptionStartDate: true,
        subscriptionEndDate: true,
        lastPaymentDate: true,
        isGracePeriod: true,
      },
    });

    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    const now = new Date();
    const daysRemaining = tenant.subscriptionEndDate
      ? Math.ceil(
          (tenant.subscriptionEndDate.getTime() - now.getTime()) /
            (1000 * 60 * 60 * 24),
        )
      : 0;

    return {
      status: tenant.status,
      subscriptionPlan: tenant.subscriptionPlan,
      subscriptionStartDate: tenant.subscriptionStartDate,
      subscriptionEndDate: tenant.subscriptionEndDate,
      lastPaymentDate: tenant.lastPaymentDate,
      isGracePeriod: tenant.isGracePeriod,
      daysRemaining,
      isExpired: daysRemaining <= 0,
    };
  }

  // ===== HELPER METHODS =====

  private createSubscriptionConfirmationEmail(
    cooperativeName: string,
    plan: SubscriptionPlan,
    amount: number,
    periodStart: Date,
    periodEnd: Date,
  ): string {
    const planName = plan === SubscriptionPlan.MONTHLY ? 'Bulanan' : 'Tahunan';
    return `
      <p>Halo <b>${cooperativeName}</b>,</p>
      <p>Pembayaran subscription Anda telah berhasil dikonfirmasi!</p>
      <br>
      <p><b>Detail Subscription:</b></p>
      <ul>
        <li>Paket: ${planName}</li>
        <li>Jumlah: Rp ${amount.toLocaleString('id-ID')}</li>
        <li>Periode: ${periodStart.toLocaleDateString('id-ID')} - ${periodEnd.toLocaleDateString('id-ID')}</li>
      </ul>
      <br>
      <p>Terima kasih telah menggunakan layanan kami!</p>
      <p>Tim Platform Koperasi</p>
    `;
  }

  private createReminderEmail(
    cooperativeName: string,
    daysRemaining: number,
    endDate: Date,
    tenantId: string,
  ): string {
    const renewalUrl = `${process.env.FRONTEND_URL}/subscription/renew?token=${tenantId}`;
    return `
      <p>Halo <b>${cooperativeName}</b>,</p>
      <p>Subscription Anda akan berakhir dalam <b>${daysRemaining} hari</b> (${endDate.toLocaleDateString('id-ID')}).</p>
      <p>Untuk melanjutkan akses tanpa gangguan, silakan perpanjang subscription Anda sekarang:</p>
      <p><a href="${renewalUrl}" style="background-color:#4CAF50;color:white;padding:10px 20px;text-decoration:none;border-radius:5px;display:inline-block;">Perpanjang Sekarang</a></p>
      <br>
      <p>Terima kasih,</p>
      <p>Tim Platform Koperasi</p>
    `;
  }

  private createSuspensionEmail(
    cooperativeName: string,
    tenantId: string,
  ): string {
    const renewalUrl = `${process.env.FRONTEND_URL}/subscription/renew?token=${tenantId}`;
    return `
      <p>Halo <b>${cooperativeName}</b>,</p>
      <p>Subscription Anda telah berakhir dan akun Anda sementara ditangguhkan.</p>
      <p>Untuk mengaktifkan kembali akses, silakan perpanjang subscription Anda:</p>
      <p><a href="${renewalUrl}" style="background-color:#f44336;color:white;padding:10px 20px;text-decoration:none;border-radius:5px;display:inline-block;">Perpanjang Subscription</a></p>
      <br>
      <p>Data koperasi Anda tetap aman dan akan langsung aktif setelah pembayaran.</p>
      <p>Terima kasih,</p>
      <p>Tim Platform Koperasi</p>
    `;
  }

  // ✅ TAMBAHKAN onModuleDestroy
  async onModuleDestroy() {
    await this.prisma.$disconnect();
    this.logger.log('🔌 Subscriptions Prisma Client disconnected');
  }
}
