import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Prisma');

  /**
   * NO se espera la conexión antes de levantar el servidor: si la base tarda o
   * no responde, la API igual abre el puerto (Render la considera viva) y el
   * error queda en los logs. Prisma vuelve a conectar solo en la primera consulta.
   */
  onModuleInit() {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timeout de 20 s conectando a la base')), 20_000),
    );
    Promise.race([this.$connect(), timeout])
      .then(() => this.logger.log('Conectado a la base de datos'))
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`No se pudo conectar a la base (se reintenta en la primera consulta): ${msg}`);
      });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
