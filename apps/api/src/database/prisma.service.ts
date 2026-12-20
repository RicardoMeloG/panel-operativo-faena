import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { withDatabaseRetry } from './startup-retry';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is required before Prisma starts');
    }
    super({ adapter: new PrismaPg({ connectionString, connectionTimeoutMillis: 10000 }) });
  }

  async onModuleInit(): Promise<void> {
    // The pg adapter creates its pool lazily. Verify a real connection before listening.
    await withDatabaseRetry('api', async () => {
      await this.$queryRaw`SELECT 1`;
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
