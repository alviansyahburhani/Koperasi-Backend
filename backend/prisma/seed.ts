import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function seedPlatformSettings() {
  console.log('🌱 Seeding Platform Settings...');

  const settings = [
    { key: 'registration_fee', value: '100000' },
    { key: 'monthly_price', value: '50000' },
    { key: 'yearly_price', value: '500000' },
    { key: 'yearly_discount_percent', value: '17' },
    { key: 'grace_period_days', value: '1' },
  ];

  for (const setting of settings) {
    await prisma.platformSetting.upsert({
      where: { key: setting.key },
      update: {}, // Jangan update jika sudah ada
      create: setting,
    });
  }

  console.log('✅ Platform Settings seeded!');
}

async function main() {
  console.log('🌱 Starting seeding...');
  await seedPlatformSettings();
  console.log('✅ Seeding completed!');
}

main()
  .catch((e) => {
    console.error('❌ Seeding failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
