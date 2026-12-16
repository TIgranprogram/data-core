import { createHash } from 'crypto';
import { ProjectParts } from './project-parts';

describe('C337 · резерв памяти для частей', () => {
  afterEach(() => { jest.useRealTimers(); });
  it('удаляет незавершённый комплект через десять минут, повтор не продлевает срок', () => {
    jest.useFakeTimers();
    const parts = new ProjectParts();
    const user = { id: 'manager', username: 'test', role: 'manager' };
    const uploadId = 'c337'.repeat(8), bytes = Buffer.from('данные');
    const files = [{ name: 'test.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }];
    parts.put(user, uploadId, 0, bytes);
    jest.advanceTimersByTime(599999);
    parts.put(user, uploadId, 0, bytes);
    jest.advanceTimersByTime(1);
    expect(() => parts.collect(user, { uploadId, files })).toThrow(/Не все части/);
    parts.put(user, uploadId, 0, bytes);
    expect(parts.collect(user, { uploadId, files }).archive).toEqual(bytes);
    expect(jest.getTimerCount()).toBe(0);
  });
});
