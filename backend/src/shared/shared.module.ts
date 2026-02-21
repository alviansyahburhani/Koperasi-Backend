import { DynamicModule, Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';

@Module({})
export class SharedModule {
  static forRoot(): DynamicModule {
    return {
      module: SharedModule,
      imports: [PrismaModule],
      exports: [PrismaModule],
      global: true,
    };
  }
}
