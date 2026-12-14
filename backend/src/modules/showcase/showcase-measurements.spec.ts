import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import type { CounterService } from '../counter/counter.service';
import { measurementChange, measurementUpdate, presentDimensions } from './showcase-measurements';
import { ShowcaseService } from './showcase.service';

const id = new Types.ObjectId();
const dimensions = { length: 430, width: 430, height: 501, unit: 'мм' };
const byAxis = (axis: 'length' | 'width', value: number) => ({
  dimensions: { ...dimensions, [axis]: value },
  expectedMeasurements: { dimensions },
});

describe('условная запись одного измерения изделия', () => {
  it('сверяет проекцию GET, а соседей в историческом BSON сохраняет точечная запись', () => {
    const raw = { length: '430', width: '430', height: 501, rawLabel: 'Старое значение' };
    expect(presentDimensions(raw)).toEqual(dimensions);
    expect(measurementUpdate(measurementChange(byAxis('width', 435)), raw)).toEqual({
      compare: { $eq: ['$dimensions', { $literal: raw }] },
      fields: { 'dimensions.width': 435 },
    });
  });

  it('допускает старую единицу при явной сверке и защищает скрытую единицу пустого блока', () => {
    const raw = { length: 43, width: null, height: 50, unit: 'см' };
    const change = measurementChange({ dimensions: { ...raw, width: 45 }, expectedMeasurements: { dimensions: raw } });
    expect(measurementUpdate(change, raw).fields).toEqual({ 'dimensions.width': 45 });
    const first = measurementChange({ dimensions: { length: 430, width: null, height: null, unit: 'мм' },
      expectedMeasurements: { dimensions: null } });
    expect(() => measurementUpdate(first, { unit: 'см' })).toThrow(ConflictException);
    expect(() => measurementUpdate(first, [{ type: 'length', value: 430 }])).toThrow(ConflictException);
    expect(measurementUpdate(first, undefined)).toEqual({
      compare: { $eq: [{ $type: '$dimensions' }, 'missing'] }, fields: { dimensions: { length: 430, unit: 'мм' } },
    });
  });

  it('сравнивает нормализованную массу с GET, но пишет только weightKg', () => {
    const change = measurementChange({ weightKg: 73.8, expectedMeasurements: { weightKg: null } });
    expect(measurementUpdate(change, '0')).toEqual({
      compare: { $eq: ['$weightKg', { $literal: '0' }] }, fields: { weightKg: 73.8 },
    });
    expect(() => measurementUpdate(change, 72)).toThrow(ConflictException);
  });

  it.each([
    { weightKg: 73.8, expectedMeasurements: { weightKg: '72' } },
    { weightKg: 73.8, expectedMeasurements: { weightKg: 0 } },
    { weightKg: -1, expectedMeasurements: { weightKg: 72 } },
    { weightKg: Number.POSITIVE_INFINITY, expectedMeasurements: { weightKg: 72 } },
    { ...byAxis('width', 435), name: 'Чужое поле' },
    { ...byAxis('width', 435), expectedMeasurements: null },
    { ...byAxis('width', 435), expectedMeasurements: { dimensions, weightKg: 72 } },
    { ...byAxis('width', 435), dimensions: { ...dimensions, width: 435, length: 440 } },
    { ...byAxis('width', 435), dimensions: { ...dimensions, width: 435, unit: 'см' } },
  ])('отклоняет условие, которое не совпадает с формой GET или затрагивает соседей: %j', (body) => {
    expect(() => measurementChange(body)).toThrow(BadRequestException);
  });

  function setup() {
    const coll = { findOne: jest.fn(), updateOne: jest.fn() };
    const db = { collection: jest.fn().mockReturnValue(coll) };
    const service = new ShowcaseService({ db } as unknown as Connection, {} as CounterService);
    jest.spyOn(service, 'get').mockResolvedValue({} as Awaited<ReturnType<ShowcaseService['get']>>);
    return { coll, service };
  }

  it('различает 409 конфликта записи и 404 исчезнувшего изделия', async () => {
    const { coll, service } = setup();
    coll.findOne.mockResolvedValueOnce({ dimensions }).mockResolvedValueOnce({ _id: id });
    coll.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(service.update(String(id), byAxis('width', 435))).rejects.toThrow(ConflictException);
    expect(coll.updateOne).toHaveBeenLastCalledWith({
      _id: id, deletedAt: null, $expr: { $eq: ['$dimensions', { $literal: dimensions }] },
    }, { $set: { 'dimensions.width': 435, updatedAt: expect.any(Date) } });

    coll.findOne.mockResolvedValueOnce({ dimensions }).mockResolvedValueOnce(null);
    coll.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(service.update(String(id), byAxis('width', 435))).rejects.toThrow(NotFoundException);
  });

  it('без expectedMeasurements по-прежнему заменяет весь блок обычным PATCH', async () => {
    const { coll, service } = setup();
    coll.updateOne.mockResolvedValueOnce({ matchedCount: 1 });
    await service.update(String(id), { dimensions: { length: '450' } });
    expect(coll.updateOne).toHaveBeenCalledWith(
      { _id: id, deletedAt: null },
      { $set: { dimensions: { length: 450, unit: 'мм' }, updatedAt: expect.any(Date) } },
    );
  });
});
