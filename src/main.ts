import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ValidationPipe } from '@nestjs/common';

import helmet from 'helmet';
import * as compression from 'compression';

import { AppModule } from './app.module';
import { env } from './shared/config/env';
import { AppLogger } from './shared/observability/app-logger.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  app.useLogger(app.get(AppLogger));

  app.use(helmet());
  app.use(compression());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  app.enableCors({
    origin: env.corsOrigins,
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-tenant',
      'x-correlation-id',
    ],
  });

  const config = new DocumentBuilder()
    .setTitle('Plataforma de Gestão Municipal - API')
    .setDescription(
      'API multi-tenant para gestão de solicitações, ativos e serviços municipais.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .addGlobalParameters({
      name: 'x-tenant',
      in: 'header',
      required: false,
      description:
        'Slug do tenant (prefeitura). Obrigatório nas rotas públicas para identificar o município.',
      schema: { type: 'string' },
    })
    .build();

  const documentFactory = () => SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, documentFactory, {
    swaggerOptions: { persistAuthorization: true },
  });

  await app.listen(env.port);
}
bootstrap();
