import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { Request } from 'express';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RefreshTokenPayloadDto } from '../dto/refresh-token-payload.dto';

interface RawJwtPayload {
  sub: string;
  email: string;
  role: string;
  tenantId?: string;
}

interface RequestWithTenant extends Request {
  tenantId?: string;
}

@Injectable()
export class RefreshTokenStrategy extends PassportStrategy(
  Strategy,
  'jwt-refresh',
) {
  constructor(
    private configService: ConfigService, // ✅ HANYA INJECT SINGLETON
  ) {
    const secret = configService.get<string>('JWT_REFRESH_SECRET');
    if (!secret) {
      throw new Error('JWT_REFRESH_SECRET not found in environment variables.');
    }
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: secret,
      passReqToCallback: true, // ✅ PASSPORT PASS REQUEST
    });
  }

  validate(
    req: RequestWithTenant,
    payload: RawJwtPayload,
  ): RefreshTokenPayloadDto {
    const refreshToken = req.get('Authorization')?.replace('Bearer', '').trim();

    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token tidak ditemukan.');
    }

    // ✅ AMBIL TENANTID DARI PAYLOAD (token baru) ATAU REQUEST (token lama)
    const tenantId = payload.tenantId || req.tenantId || 'unknown';

    return {
      userId: payload.sub,
      email: payload.email,
      role: payload.role,
      refreshToken,
      tenantId,
    };
  }
}
