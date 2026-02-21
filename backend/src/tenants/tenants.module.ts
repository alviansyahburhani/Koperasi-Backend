import { Module, forwardRef } from '@nestjs/common';
import { TenantsService } from './tenants.service';
import { TenantsController } from './tenants.controller';
import { MidtransModule } from '../midtrans/midtrans.module';
import { PrismaService } from 'src/prisma/prisma.service';
import { PlatformSettingsModule } from '../admin/platform-settings/platform-settings.module';
import { EmailModule } from '../email/email.module';
@Module({
  imports: [
    forwardRef(() => MidtransModule),
    EmailModule,
    PlatformSettingsModule,
  ],
  controllers: [TenantsController],
  providers: [TenantsService, PrismaService],
  exports: [TenantsService],
})
export class TenantsModule {}
