import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Get,
  Param,
} from '@nestjs/common';
import { PublicService } from './public.service';
import { RegisterTenantDto } from './dto/register-tenant.dto';
import { ApiOperation, ApiTags, ApiResponse, ApiBody } from '@nestjs/swagger'; // <-- Tambahkan dekorator Swagger
import { CreateContactMessageDto } from './dto/create-contact-message.dto';
import { PublicStatsResponseDto } from './dto/public-stats.dto';
import { PublicStatsService } from './public-stats.service';
@ApiTags('Public')
@Controller('public')
export class PublicController {
  constructor(
    private readonly publicService: PublicService,
    private readonly statsService: PublicStatsService,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  register(@Body() registerTenantDto: RegisterTenantDto) {
    return this.publicService.register(registerTenantDto);
  }

  @Get('contact-info')
  @ApiOperation({ summary: 'Mengambil informasi kontak publik koperasi' })
  @ApiResponse({
    status: 200,
    description: 'Informasi kontak berhasil diambil.',
  })
  @ApiResponse({
    status: 404,
    description:
      'Profil koperasi tidak ditemukan (tenant salah/tidak aktif/profil belum ada).',
  })
  @ApiResponse({
    status: 500,
    description: 'Gagal mengambil informasi kontak.',
  })
  getContactInfo() {
    // Middleware Tenancy akan menentukan tenant berdasarkan subdomain
    return this.publicService.getContactInfo();
  }

  @Post('contact-message')
  @HttpCode(HttpStatus.OK) // Atau CREATED (201) jika Anda anggap ini membuat resource baru
  @ApiOperation({ summary: 'Mengirim pesan kontak dari publik' })
  @ApiBody({ type: CreateContactMessageDto })
  @ApiResponse({ status: 200, description: 'Pesan berhasil dikirim.' }) // Atau 201
  @ApiResponse({ status: 400, description: 'Data input tidak valid.' })
  @ApiResponse({ status: 500, description: 'Gagal mengirim pesan.' })
  saveContactMessage(@Body() createDto: CreateContactMessageDto) {
    // Middleware Tenancy akan menentukan tenant
    return this.publicService.saveContactMessage(createDto);
  }
  // --- TAMBAHKAN ENDPOINT BARU ---
  @Get('platform-settings')
  @ApiOperation({
    summary: 'Get public platform settings/content for main landing page',
  })
  @ApiResponse({
    status: 200,
    description: 'Returns platform settings as a key-value object.',
  })
  @ApiResponse({
    status: 500,
    description: 'Failed to retrieve platform settings.',
  })
  // Disarankan menambahkan Caching di sini nanti
  getPlatformSettings() {
    return this.publicService.getPlatformSettings();
  }
  /**
   * ✅ WEBHOOK MIDTRANS - TANPA AUTH!
   * Endpoint: POST /api/public/payment-webhook
   * Dipanggil oleh Midtrans setelah pembayaran
   */
  @Post('payment-webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Webhook notifikasi pembayaran dari Midtrans' })
  @ApiResponse({ status: 200, description: 'Notifikasi berhasil diproses' })
  @ApiResponse({ status: 400, description: 'Data notifikasi tidak valid' })
  async handlePaymentWebhook(@Body() notificationData: any) {
    try {
      console.log(
        '🔔 [PUBLIC WEBHOOK] Menerima notifikasi dari Midtrans:',
        notificationData,
      );

      // Panggil service untuk handle payment
      // Nanti kita inject TenantsService ke PublicController
      await this.publicService.handlePaymentNotification(notificationData);

      return {
        status: 'success',
        message: 'Notification processed successfully',
      };
    } catch (error) {
      console.error('❌ [PUBLIC WEBHOOK] Error processing payment:', error);

      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Failed to process notification';

      // Tetap return 200 agar Midtrans tidak retry terus
      return {
        status: 'error',
        message: errorMessage,
      };
    }
  }
  @Get('check-status/:tenantId')
  @ApiOperation({
    summary: 'Cek status pendaftaran tenant (publik, tanpa auth)',
  })
  async checkTenantStatus(@Param('tenantId') tenantId: string) {
    return await this.publicService.checkTenantStatus(tenantId);
  }
  /**
   * ✅ GET Statistik Platform (untuk landing page)
   */
  @Get('stats')
  @ApiOperation({
    summary: 'Ambil statistik publik platform (koperasi & anggota)',
    description:
      'Endpoint publik untuk menampilkan total koperasi bergabung dan total anggota aktif',
  })
  @ApiResponse({
    status: 200,
    description: 'Statistik berhasil diambil',
    type: PublicStatsResponseDto,
  })
  @Get('stats')
  @ApiOperation({ summary: 'Mendapatkan statistik platform publik' })
  async getPlatformStats() {
    return this.statsService.getPlatformStats(); // ✅ UBAH INI
  }
}
