import { ApiProperty } from '@nestjs/swagger';

export class PublicStatsResponseDto {
  @ApiProperty({
    description: 'Total koperasi yang bergabung dan aktif',
    example: 15,
  })
  totalKoperasiBergabung: number;

  @ApiProperty({
    description: 'Total anggota aktif dari semua koperasi',
    example: 1250,
  })
  totalAnggotaAktif: number;

  @ApiProperty({
    description: 'Timestamp data terakhir diupdate',
    example: '2025-12-30T12:00:00.000Z',
  })
  lastUpdated: Date;
}
