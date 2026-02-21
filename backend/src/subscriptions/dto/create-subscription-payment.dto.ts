import { IsEnum, IsNotEmpty, IsString } from 'class-validator';
import { SubscriptionPlan } from '@prisma/client';
import { ApiProperty } from '@nestjs/swagger';

export class CreateSubscriptionPaymentDto {
  @ApiProperty({
    description: 'ID tenant yang akan perpanjang subscription',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiProperty({
    description: 'Paket subscription yang dipilih',
    enum: SubscriptionPlan,
    example: 'MONTHLY',
  })
  @IsEnum(SubscriptionPlan)
  @IsNotEmpty()
  plan: SubscriptionPlan;
}
