import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import type { Request } from 'express';
import { JwtPayloadDto } from '../dto/jwt-payload.dto';
import { PrismaService } from '../../prisma/prisma.service';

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
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private configService: ConfigService,
    private moduleRef: ModuleRef, // ✅ Gunakan ModuleRef untuk resolve REQUEST-scoped service
  ) {
    console.log('🔵 JwtStrategy constructor START');

    const secret = configService.get<string>('JWT_SECRET');
    console.log('🔵 JWT_SECRET exists:', !!secret);

    if (!secret) {
      throw new Error('JWT_SECRET not found in environment variables.');
    }

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
      passReqToCallback: true, // ✅ Penting: kita butuh req untuk resolve PrismaService
    });

    console.log('🟢 JwtStrategy FULLY INITIALIZED with name: jwt');
  }

  async validate(
    req: RequestWithTenant,
    payload: RawJwtPayload,
  ): Promise<JwtPayloadDto> {
    console.log('🔐 JwtStrategy.validate() called');

    if (payload.tenantId) {
      return {
        userId: payload.sub,
        email: payload.email,
        role: payload.role,
        tenantId: payload.tenantId,
      };
    }

    // ✅ Resolve PrismaService dari ModuleRef (request-scoped)
    const prisma = await this.moduleRef.resolve(PrismaService);
    const prismaTenant = await prisma.getTenantClient();

    const user = await prismaTenant.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        role: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('User tidak ditemukan');
    }

    const tenantId = req.tenantId || 'unknown';

    return {
      userId: user.id,
      email: user.email,
      role: user.role.name,
      tenantId: tenantId,
    };
  }
}
