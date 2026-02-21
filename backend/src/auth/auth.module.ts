import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { JwtStrategy } from './jwt.strategy/jwt.strategy';
import { RefreshTokenStrategy } from './refresh-token.strategy/refresh-token.strategy';
import { PrismaModule } from 'src/prisma/prisma.module';
import { EmailModule } from 'src/email/email.module';
import type { StringValue } from 'ms';

// @Global() // ✅ Keep @Global
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    EmailModule,
    PassportModule.register({ defaultStrategy: 'jwt' }), // ✅ Pastikan ini ada
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService): JwtModuleOptions => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: (config.get<string>('JWT_EXPIRES_IN') ??
            '15m') as StringValue,
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy, // ✅ Provider
    RefreshTokenStrategy, // ✅ Provider
  ],
  exports: [
    AuthService,
    JwtModule,
    PassportModule, // ✅ PENTING: Export PassportModule
    JwtStrategy, // ✅ PENTING: Export JwtStrategy
    RefreshTokenStrategy, // ✅ PENTING: Export RefreshTokenStrategy
  ],
})
export class AuthModule {
  constructor() {
    console.log('🟢 AuthModule LOADED');
  }
}
