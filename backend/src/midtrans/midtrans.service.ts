/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import {
  Injectable,
  InternalServerErrorException,
  forwardRef,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as midtransClient from 'midtrans-client';
import { TenantsService } from 'src/tenants/tenants.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PrismaClient, SubscriptionPlan } from '@prisma/client'; // ✅ TAMBAH PrismaClient

interface MidtransTransactionResponse {
  token: string;
  redirect_url: string;
  order_id: string;
}

interface MidtransNotification {
  order_id: string;
  transaction_status: string;
  fraud_status: string;
  payment_type: string;
  transaction_time: string;
  settlement_time?: string;
}

@Injectable()
export class MidtransService {
  private snap: midtransClient.Snap;
  private prismaClient: PrismaClient; // ✅ TAMBAH INI

  constructor(
    private configService: ConfigService,
    @Inject(forwardRef(() => TenantsService))
    private tenantsService: TenantsService,
    private prisma: PrismaService,
  ) {
    this.snap = new midtransClient.Snap({
      isProduction: configService.get('MIDTRANS_IS_PRODUCTION') === 'true',
      serverKey: configService.get<string>('MIDTRANS_SERVER_KEY'),
      clientKey: configService.get<string>('MIDTRANS_CLIENT_KEY'),
    });

    // ✅ INIT PRISMA CLIENT
    this.prismaClient = new PrismaClient();
  }

  async createTransaction(
    tenantId: string,
    amount: number,
    customerDetails: { firstName: string; email: string },
    type: 'REGISTRATION' | 'SUBSCRIPTION' | 'INITIAL_SUBSCRIPTION',
  ): Promise<MidtransTransactionResponse> {
    const orderId =
      type === 'REGISTRATION'
        ? `REG-${tenantId}`
        : `SUB-${tenantId}-${Date.now()}`;

    const parameter = {
      transaction_details: {
        order_id: orderId,
        gross_amount: amount,
      },
      customer_details: {
        first_name: customerDetails.firstName,
        email: customerDetails.email,
      },
    };

    try {
      const transaction = await this.snap.createTransaction(parameter);
      return transaction;
    } catch (error) {
      console.error('Midtrans transaction creation failed:', error);
      throw new InternalServerErrorException(
        'Gagal membuat transaksi pembayaran.',
      );
    }
  }

  async handlePaymentNotification(notificationPayload: any) {
    const notification: MidtransNotification =
      await this.snap.transaction.notification(notificationPayload);

    const orderId = notification.order_id;
    const transactionStatus = notification.transaction_status;
    const fraudStatus = notification.fraud_status;

    console.log(
      `📥 Webhook diterima untuk Order ID: ${orderId}, Status: ${transactionStatus}`,
    );

    if (orderId.startsWith('REG-')) {
      await this.handleRegistrationPayment(notification, fraudStatus);
    } else if (orderId.startsWith('SUB-')) {
      await this.handleSubscriptionPayment(notification, fraudStatus);
    } else {
      console.warn(`❓ Unknown order ID format: ${orderId}`);
    }

    return { status: 'ok' };
  }

  private async handleRegistrationPayment(
    notification: MidtransNotification,
    fraudStatus: string,
  ) {
    const orderId = notification.order_id;
    const transactionStatus = notification.transaction_status;

    console.log(`🏢 Processing REGISTRATION payment: ${orderId}`);

    if (transactionStatus === 'capture' || transactionStatus === 'settlement') {
      if (fraudStatus === 'accept') {
        const tenantId = orderId.replace('REG-', '');

        // ✅ GANTI JADI this.prismaClient
        const tenants = await this.prismaClient.$queryRaw<any[]>`
          SELECT "subscriptionPlan" FROM "public"."Tenant" WHERE "id" = ${tenantId}
        `;

        if (tenants && tenants.length > 0) {
          const tenant = tenants[0];
          const plan: SubscriptionPlan = (tenant.subscriptionPlan ??
            SubscriptionPlan.MONTHLY) as SubscriptionPlan;
          const subscriptionEndDate = this.calculateSubscriptionEnd(plan);

          // ✅ GANTI JADI this.prismaClient
          await this.prismaClient.$executeRaw`
            UPDATE "public"."Tenant"
            SET 
              "subscriptionStartDate" = ${new Date()},
              "subscriptionEndDate" = ${subscriptionEndDate},
              "lastPaymentDate" = ${new Date()},
              "updatedAt" = ${new Date()}
            WHERE "id" = ${tenantId}
          `;

          const formattedDate = subscriptionEndDate.toISOString().split('T')[0];
          console.log(`✅ Subscription set until: ${formattedDate}`);
        }

        await this.tenantsService.activateTenant(tenantId);
      }
    }
  }

  private async handleSubscriptionPayment(
    notification: MidtransNotification,
    fraudStatus: string,
  ) {
    const orderId = notification.order_id;
    const transactionStatus = notification.transaction_status;

    console.log(`🔄 Processing SUBSCRIPTION payment: ${orderId}`);

    if (transactionStatus === 'capture' || transactionStatus === 'settlement') {
      if (fraudStatus === 'accept') {
        // ✅ GANTI JADI this.prismaClient
        const payments = await this.prismaClient.$queryRaw<any[]>`
          SELECT sp.*, t."subscriptionPlan"
          FROM "public"."SubscriptionPayment" sp
          JOIN "public"."Tenant" t ON sp."tenantId" = t."id"
          WHERE sp."orderId" = ${orderId}
        `;

        if (!payments || payments.length === 0) {
          console.warn(`⚠️ Payment not found: ${orderId}`);
          return;
        }

        const payment = payments[0];

        // ✅ GANTI JADI this.prismaClient
        await this.prismaClient.$executeRaw`
          UPDATE "public"."SubscriptionPayment"
          SET 
            "status" = 'SUCCESS',
            "paymentType" = ${notification.payment_type},
            "transactionStatus" = ${notification.transaction_status},
            "transactionTime" = ${new Date(notification.transaction_time)},
            "settledAt" = ${notification.settlement_time ? new Date(notification.settlement_time) : null},
            "updatedAt" = ${new Date()}
          WHERE "orderId" = ${orderId}
        `;

        const plan: SubscriptionPlan = payment.plan as SubscriptionPlan;
        const newEndDate = this.calculateSubscriptionEnd(plan);

        // ✅ GANTI JADI this.prismaClient
        await this.prismaClient.$executeRaw`
          UPDATE "public"."Tenant"
          SET 
            "status" = 'ACTIVE',
            "subscriptionEndDate" = ${newEndDate},
            "lastPaymentDate" = ${new Date()},
            "isGracePeriod" = false,
            "updatedAt" = ${new Date()}
          WHERE "id" = ${payment.tenantId}
        `;

        const formattedDate = newEndDate.toISOString().split('T')[0];
        console.log(`✅ Subscription extended until: ${formattedDate}`);
      }
    }
  }

  private calculateSubscriptionEnd(plan: SubscriptionPlan): Date {
    const now = new Date();
    if (plan === SubscriptionPlan.YEARLY) {
      return new Date(now.setFullYear(now.getFullYear() + 1));
    } else {
      return new Date(now.setMonth(now.getMonth() + 1));
    }
  }
}
