import { Injectable, Logger } from '@nestjs/common';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { PublicStatsResponseDto } from './dto/public-stats.dto';

@Injectable()
export class PublicStatsService {
  private readonly logger = new Logger(PublicStatsService.name);
  private readonly prisma: PrismaClient;

  constructor() {
    this.prisma = new PrismaClient({
      log: ['error', 'warn'],
    });

    // ✅ FIX: Tambahkan void untuk ignore promise
    void this.prisma.$connect().then(() => {
      this.logger.log('✅ Stats Prisma Client connected');
    });
  }

  async getPlatformStats(): Promise<PublicStatsResponseDto> {
    try {
      const totalKoperasiBergabung = await this.prisma.tenant.count({
        where: { status: TenantStatus.ACTIVE },
      });

      const tenants = await this.prisma.tenant.findMany({
        where: { status: TenantStatus.ACTIVE },
        select: { schemaName: true, name: true },
      });

      let totalAnggotaAktif = 0;

      for (const tenant of tenants) {
        try {
          const result = await this.prisma.$queryRawUnsafe<
            Array<{ count: bigint }>
          >(
            `SELECT COUNT(*) as count FROM "${tenant.schemaName}".members WHERE LOWER(status) = 'active'`,
          );

          const count = Number(result[0].count);
          totalAnggotaAktif += count;
        } catch {
          this.logger.warn(`Failed to count members in ${tenant.schemaName}`);
        }
      }

      return {
        totalKoperasiBergabung,
        totalAnggotaAktif,
        lastUpdated: new Date(),
      };
    } catch (error) {
      this.logger.error('Failed to get platform stats:', error);

      return {
        totalKoperasiBergabung: 0,
        totalAnggotaAktif: 0,
        lastUpdated: new Date(),
      };
    }
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }
}
