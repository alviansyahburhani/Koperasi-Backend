import { Controller, Post, Body, Get, Param, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { SkipSubscriptionCheck } from '../auth/decorators/skip-subscription-check.decorator';
import { SubscriptionsService } from './subscriptions.service';
import { CreateSubscriptionPaymentDto } from './dto/create-subscription-payment.dto';
import { JwtAuthGuard } from '../auth/jwt-auth/jwt-auth.guard'; // ✅ PATH DIPERBAIKI
import { SubscriptionPlan } from '@prisma/client';
@ApiTags('subscriptions')
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Post('create-payment')
  @UseGuards(JwtAuthGuard)
  @SkipSubscriptionCheck()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create subscription payment (renewal)' })
  async createPayment(@Body() dto: CreateSubscriptionPaymentDto) {
    return this.subscriptionsService.createSubscriptionPayment(dto);
  }

  @Get('status/:tenantId')
  @UseGuards(JwtAuthGuard)
  @SkipSubscriptionCheck()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get subscription status' })
  async getStatus(@Param('tenantId') tenantId: string) {
    return this.subscriptionsService.getSubscriptionStatus(tenantId);
  }

  @Post('webhook')
  @SkipSubscriptionCheck()
  @ApiOperation({ summary: 'Midtrans webhook for subscription payment' })
  async handleWebhook(
    @Body()
    notification?: {
      // ✅ TAMBAH ? UNTUK OPTIONAL
      order_id?: string;
      transaction_status?: string;
      fraud_status?: string;
      payment_type?: string;
      transaction_time?: string;
    },
  ) {
    try {
      // ✅ VALIDASI BODY TIDAK NULL/UNDEFINED
      if (!notification) {
        return {
          status: 'error',
          message: 'Request body is required',
        };
      }

      // ✅ VALIDASI FIELD REQUIRED
      if (!notification.order_id) {
        return {
          status: 'error',
          message: 'order_id is required',
        };
      }

      if (!notification.transaction_status) {
        return {
          status: 'error',
          message: 'transaction_status is required',
        };
      }

      // ✅ CALL SERVICE
      return await this.subscriptionsService.handleSubscriptionPaymentWebhook({
        order_id: notification.order_id,
        transaction_status: notification.transaction_status,
        fraud_status: notification.fraud_status,
        payment_type: notification.payment_type,
        transaction_time: notification.transaction_time,
      });
    } catch (error) {
      // ✅ TYPE-SAFE ERROR HANDLING
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to process webhook';

      return {
        status: 'error',
        message: errorMessage,
      };
    }
  }
  @Post('initial-payment')
  @SkipSubscriptionCheck()
  @ApiOperation({ summary: 'Create initial payment (tenant WAITING_PAYMENT)' })
  async createInitialPayment(
    @Body()
    dto: {
      subdomain: string;
      email: string;
      plan: SubscriptionPlan;
    },
  ) {
    return this.subscriptionsService.createInitialPayment(dto);
  }
}
