import { Module, forwardRef } from '@nestjs/common';
import { PublicService } from './public.service';
import { PublicController } from './public.controller';
import { TenantsModule } from '../tenants/tenants.module';
import { PrismaModule } from '../prisma/prisma.module'; // ✅ TAMBAHKAN INI
import { EmailModule } from '../email/email.module';
import { PublicStatsService } from './public-stats.service';
@Module({
  imports: [
    PrismaModule, // ✅ TAMBAHKAN INI
    EmailModule,
    forwardRef(() => TenantsModule), // ✅ Tambahkan
  ],
  controllers: [PublicController],
  providers: [PublicService, PublicStatsService],
  exports: [PublicService],
})
export class PublicModule {}
