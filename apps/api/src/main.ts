import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const port = process.env.PORT ?? process.env.API_PORT ?? 3000;
  console.log(`Iniciando API (NODE_ENV=${process.env.NODE_ENV ?? '-'}, puerto ${port})…`);
  for (const key of ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!process.env[key]) console.warn(`⚠ Falta la variable de entorno ${key}`);
  }

  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix('api/v1');

  app.enableCors({
    origin: process.env.ALLOWED_ORIGINS?.split(',') ?? ['http://localhost:5173'],
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Ruta de salud (sin autenticación) para el health check de Render.
  app.getHttpAdapter().get('/health', (_req: unknown, res: { json: (b: unknown) => void }) => {
    res.json({ ok: true, at: new Date().toISOString() });
  });

  await app.listen(port, '0.0.0.0');
  console.log(`API corriendo en puerto ${port}`);
}

bootstrap().catch((err: unknown) => {
  console.error('La API no pudo arrancar:', err);
  process.exit(1);
});
