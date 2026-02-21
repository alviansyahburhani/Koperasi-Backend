import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
  ForbiddenException,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { PrismaClient } from '@prisma/client';
import { Reflector } from '@nestjs/core';

// ✅ Interface untuk Request dengan User dan TenantId
interface RequestWithUser {
  user?: {
    userId: string;
    tenantId: string;
    role?: string;
  };
  tenantId?: string;
  url?: string; // ✅ Tambahkan type untuk url
}

@Injectable()
export class GracePeriodInterceptor implements NestInterceptor {
  private readonly logger = new Logger(GracePeriodInterceptor.name);
  private readonly prisma = new PrismaClient();

  constructor(private reflector: Reflector) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();

    // ✅ Ambil tenantId dari middleware atau user JWT
    const tenantId = request.tenantId || request.user?.tenantId;
    const skipCheck = this.reflector.getAllAndOverride<boolean>(
      'skipSubscriptionCheck', // ✅ Key dari decorator
      [context.getHandler(), context.getClass()],
    );
    // ✅ Skip untuk endpoint public
    const isPublic = this.reflector.get<boolean>(
      'isPublic',
      context.getHandler(),
    );

    // ✅ Skip untuk endpoint subscription/payment - PERBAIKAN TYPE
    const path: string = request.url || '';
    const isSubscriptionEndpoint =
      path.includes('/subscriptions/') ||
      path.includes('/webhooks/') ||
      path.includes('/public/');

    if (skipCheck || isPublic || !tenantId || isSubscriptionEndpoint) {
      return next.handle();
    }

    try {
      this.logger.log(`🔍 Checking subscription for tenant: ${tenantId}`);

      // ✅ Query tenant menggunakan subdomain
      const tenant = await this.prisma.tenant.findUnique({
        where: { subdomain: tenantId },
        select: {
          id: true,
          name: true,
          subscriptionEndDate: true,
          status: true,
          isGracePeriod: true,
        },
      });

      // Jika tenant tidak ditemukan, blokir
      if (!tenant) {
        throw new ForbiddenException('Tenant tidak ditemukan');
      }

      this.logger.log(
        `📊 Tenant Status: ${tenant.status}, Grace Period: ${tenant.isGracePeriod}`,
      );

      // ✅ BLOKIR jika status SUSPENDED
      if (tenant.status === 'SUSPENDED') {
        this.logger.error(`🚫 Tenant ${tenantId} is SUSPENDED`);
        throw new ForbiddenException({
          statusCode: 403,
          error: 'SUBSCRIPTION_EXPIRED',
          message: 'Subscription Anda telah berakhir',
          details: {
            tenantName: tenant.name,
            subscriptionEndDate: tenant.subscriptionEndDate,
            message:
              'Silakan perpanjang subscription untuk melanjutkan akses sistem',
            actionRequired: 'RENEW_SUBSCRIPTION',
          },
        });
      }

      // Jika tidak ada subscriptionEndDate, anggap aktif
      if (!tenant.subscriptionEndDate) {
        return next.handle();
      }

      // Hitung sisa hari subscription
      const now = new Date();
      const endDate = new Date(tenant.subscriptionEndDate);
      const diffTime = endDate.getTime() - now.getTime();
      const daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      // ✅ Jika dalam grace period (subscription expired tapi masih ada toleransi)
      if (tenant.isGracePeriod && daysRemaining <= 0) {
        this.logger.warn(
          `⚠️ Tenant ${tenantId} in GRACE PERIOD (${Math.abs(daysRemaining)} days overdue)`,
        );

        return next.handle().pipe(
          map((data: unknown) => {
            const warning = {
              isGracePeriod: true,
              daysOverdue: Math.abs(daysRemaining),
              message:
                'SUBSCRIPTION EXPIRED! Anda dalam masa tenggang 1 hari. Segera perpanjang atau akses akan diblokir.',
              subscriptionEndDate: endDate.toISOString(),
              severity: 'CRITICAL',
            };

            // Wrap response dengan warning
            if (
              typeof data === 'object' &&
              data !== null &&
              !Array.isArray(data)
            ) {
              return { ...data, subscriptionWarning: warning };
            } else {
              return { data, subscriptionWarning: warning };
            }
          }),
        );
      }

      // ✅ Jika subscription akan habis dalam 7 hari (warning saja)
      if (daysRemaining > 0 && daysRemaining <= 7) {
        this.logger.warn(
          `⏰ Tenant ${tenantId} subscription will expire in ${daysRemaining} days`,
        );

        return next.handle().pipe(
          map((data: unknown) => {
            const warning = {
              daysRemaining,
              message: `Subscription Anda akan habis dalam ${daysRemaining} hari. Segera perpanjang untuk menghindari gangguan layanan.`,
              subscriptionEndDate: endDate.toISOString(),
              severity: daysRemaining <= 3 ? 'HIGH' : 'MEDIUM',
            };

            if (
              typeof data === 'object' &&
              data !== null &&
              !Array.isArray(data)
            ) {
              return { ...data, subscriptionWarning: warning };
            } else {
              return { data, subscriptionWarning: warning };
            }
          }),
        );
      }

      // Subscription masih aman
      return next.handle();
    } catch (error) {
      // Jika error adalah ForbiddenException, throw ulang
      if (error instanceof ForbiddenException) {
        throw error;
      }

      this.logger.error('Error in GracePeriodInterceptor:', error);
      // Untuk error lain, tetap lanjutkan request
      return next.handle();
    }
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
