import './load-env';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { env } from './common/env';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableCors({ origin: env.webOrigin, credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks();
  await app.listen(env.port, '0.0.0.0');
  Logger.log(
    `API running on port ${env.port} (pubg: ${env.pubgMode}, payments: ${env.paymentsMode}, rooms: ${env.roomProvider})`,
    'Bootstrap',
  );
}

bootstrap();
