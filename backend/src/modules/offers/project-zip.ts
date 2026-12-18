import archiver from 'archiver';
import { buffer } from 'node:stream/consumers';

type Variant = { name: string; number?: string };
type Files = { pdf: Buffer; xlsx: Buffer };

function label(value: string) {
  return value.normalize('NFC').replace(/[^\p{L}\p{N}()_ -]+/gu, ' ').trim().replace(/\s+/g, ' ').slice(0, 68).trim();
}

export async function projectZip<T extends Variant>(firms: T[], complete: boolean, render: (firm: T) => Promise<Files>) {
  // Excel и PDF уже сжаты. Номер по порядку различает даже одноимённые организации.
  const stream = archiver('zip', { store: true });
  const result = buffer(stream);
  const write = async () => {
    try {
      for (const [i, firm] of firms.entries()) {
        const name = [String(i + 1).padStart(2, '0'), label(firm.name) || 'Фирма',
          firm.number ? label(firm.number) : complete ? 'КП' : 'КП для проверки'].join(' — ');
        const files = await render(firm);
        stream.append(files.pdf, { name: name + '.pdf' });
        stream.append(files.xlsx, { name: name + '.xlsx' });
      }
      await stream.finalize();
    } catch (error) {
      stream.abort();
      throw error;
    }
  };
  const [bytes] = await Promise.all([result, write()]);
  return bytes;
}
