/**
 * DTO untuk menerima notifikasi webhook dari Midtrans
 * Dokumentasi: https://docs.midtrans.com/en/after-payment/http-notification
 */
export class MidtransNotificationDto {
  transaction_time: string; // "2024-12-27 10:30:00"
  transaction_status: string; // "capture", "settlement", "pending", "deny", "cancel", "expire"
  transaction_id: string; // "abc123-def456"
  status_message: string; // "midtrans payment notification"
  status_code: string; // "200"
  signature_key: string; // Hash untuk validasi
  settlement_time?: string; // "2024-12-27 11:00:00" (optional)
  payment_type: string; // "credit_card", "gopay", "bank_transfer", dll
  order_id: string; // "TENANT-xxx-123456789"
  merchant_id: string; // Merchant ID Anda
  gross_amount: string; // "100000.00"
  fraud_status?: string; // "accept", "deny", "challenge" (optional)
  currency?: string; // "IDR" (optional)
}
