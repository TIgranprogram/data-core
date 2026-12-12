import { type INestApplication, NotFoundException } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { buildSwaggerConfig } from '../../swagger.config';
import { ProductionOrdersController } from './production-orders.controller';
import { ProductionOrdersService } from './production-orders.service';

describe('HTTP выдача производственного листа', () => {
  let app: INestApplication;
  let pdf: Buffer;
  const svc = {
    pdf: jest.fn(async (key: string) => {
      if (key !== '84-26') throw new NotFoundException('Производственный заказ не найден');
      return { buf: pdf, filename: 'Заказ_84-26.pdf' };
    }),
    get: jest.fn(async () => ({
      key: '84-26', orders: [{ priceHint: 125, notes: 'служебное', legalSummary: {} }],
    })),
  };

  beforeAll(async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    pdf = Buffer.from(await doc.save());
    const module = await Test.createTestingModule({
      controllers: [ProductionOrdersController],
      providers: [{ provide: ProductionOrdersService, useValue: svc }],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.use((req: Request & { user?: { role: string } }, _res: Response, next: NextFunction) => {
      req.user = { role: req.get('x-test-role') ?? 'user' };
      next();
    });
    await app.init();
  });

  afterAll(() => app?.close());

  it.each([['admin', true], ['manager', true], ['user', false]])(
    'роль %s получает исходные байты, общее маскирование JSON сохранено',
    async (role, seeMoney) => {
      const api = request(app.getHttpServer());
      const response = await api.get('/api/production-orders/84-26/pdf').set('x-test-role', role)
        .buffer(true).parse((stream, done) => {
          const parts: Buffer[] = [];
          stream.on('data', chunk => parts.push(Buffer.from(chunk)));
          stream.on('end', () => done(null, Buffer.concat(parts)));
          stream.on('error', done);
        })
        .expect(200).expect('Content-Type', /application\/pdf/)
        .expect('Content-Disposition', /inline; filename="order\.pdf"; filename\*=UTF-8''.+_84-26\.pdf/)
        .expect('Content-Length', String(pdf.length));
      expect(response.body.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(response.body.equals(pdf)).toBe(true);
      expect(svc.pdf).toHaveBeenLastCalledWith('84-26', seeMoney);

      const card = await api.get('/api/production-orders/84-26').set('x-test-role', role).expect(200);
      expect(card.body.orders).toEqual(seeMoney
        ? [{ priceHint: 125, notes: 'служебное', legalSummary: {} }]
        : [{ legalSummary: {} }]);
    },
  );

  it('не устанавливает заголовки PDF до проверки заказа', async () => {
    await request(app.getHttpServer()).get('/api/production-orders/missing/pdf').expect(404)
      .expect('Content-Type', /application\/json/);
  });

  it('экспортирует защищённую операцию выдачи файла в OpenAPI', () => {
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    const operation = document.paths['/api/production-orders/{key}/pdf']?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.responses['200']).toMatchObject({
      content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
      headers: {
        'Content-Type': { schema: { type: 'string', enum: ['application/pdf'] } },
        'Content-Disposition': { schema: { type: 'string' } },
        'Content-Length': { schema: { type: 'integer', minimum: 0 } },
      },
    });
    const errorContent = {
      'application/json': { schema: { $ref: '#/components/schemas/HttpErrorResponseDto' } },
    };
    expect(operation?.responses['401']).toMatchObject({ content: errorContent });
    expect(operation?.responses['403']).toMatchObject({ content: errorContent });
  });
});
