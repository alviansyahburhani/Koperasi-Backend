import { Module } from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsController } from './subscriptions.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { MidtransModule } from '../midtrans/midtrans.module';
import { PlatformSettingsModule } from '../admin/platform-settings/platform-settings.module';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [PrismaModule, MidtransModule, PlatformSettingsModule, EmailModule],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
