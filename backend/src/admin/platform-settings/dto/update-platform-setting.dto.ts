// src/admin/platform-settings/dto/update-platform-setting.dto.ts
import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsOptional } from 'class-validator';

export class UpdatePlatformSettingDto {
  @ApiProperty({
    example: 'hero_title',
    description: 'Kunci unik pengaturan (misal: hero_title, contact_email)',
  })
  @IsString()
  @IsNotEmpty()
  key: string;

  @ApiProperty({
    example: 'Platform Koperasi Terbaik',
    description:
      'Nilai baru untuk pengaturan (bisa string kosong atau null untuk menghapus)',
    required: false, // Value bisa null/kosong
  })
  @IsString()
  @IsOptional() // Boleh null atau string kosong
  value: string | null;
}
export class UpdatePricingDto {
  @ApiProperty({
    example: '100000',
    description: 'Biaya registrasi awal (dalam Rupiah)',
  })
  @IsString()
  @IsNotEmpty()
  registration_fee: string;

  @ApiProperty({
    example: '50000',
    description: 'Harga paket bulanan (dalam Rupiah)',
  })
  @IsString()
  @IsNotEmpty()
  monthly_price: string;

  @ApiProperty({
    example: '500000',
    description: 'Harga paket tahunan (dalam Rupiah)',
  })
  @IsString()
  @IsNotEmpty()
  yearly_price: string;

  @ApiProperty({
    example: '17',
    description: 'Persentase diskon untuk paket tahunan',
  })
  @IsString()
  @IsNotEmpty()
  yearly_discount_percent: string;
}
