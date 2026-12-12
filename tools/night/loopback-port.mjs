import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import net from 'node:net';

function range(first, last) {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > 65535) {
    throw new Error('Некорректный динамический диапазон IPv4 TCP');
  }
  return { first, last };
}

export function parseNetshDynamicRange(output) {
  const values = [...output.matchAll(/[:：]\s*([0-9]+)[ \t]*\r?$/gm)].map((match) => Number(match[1]));
  if (values.length !== 2) throw new Error('Не удалось прочитать динамический диапазон IPv4 TCP из netsh');
  const [first, count] = values;
  return range(first, first + count - 1);
}

export function readDynamicIpv4Range() {
  if (process.platform === 'win32') {
    return parseNetshDynamicRange(execFileSync('netsh.exe', ['interface', 'ipv4', 'show', 'dynamicport', 'tcp'], {
      encoding: 'utf8', windowsHide: true, timeout: 8000,
    }));
  }
  if (process.platform === 'linux') {
    const raw = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim();
    const match = /^(\d+)\s+(\d+)$/.exec(raw);
    if (!match) throw new Error('Не удалось прочитать динамический диапазон IPv4 TCP из /proc');
    return range(Number(match[1]), Number(match[2]));
  }
  throw new Error('Выбор выделенного loopback-порта проверен только на Windows и Linux');
}

function probe(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

/** После пробы слушатель освобождается. Запускающий должен сам захватить порт и проверить владельца. */
export async function chooseTestLoopbackPort(dynamic, { first = 20000, last = 23999, excluded = [] } = {}) {
  const desired = range(first, last);
  const system = range(dynamic.first, dynamic.last);
  if (desired.first < 1024) throw new Error('Тестовый порт должен быть непривилегированным');
  const size = desired.last - desired.first + 1;
  const offset = randomInt(size);
  for (let step = 0; step < size; step++) {
    const port = desired.first + (offset + step) % size;
    if ((port >= system.first && port <= system.last) || excluded.includes(port)) continue;
    try { return await probe(port); }
    catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    }
  }
  throw new Error('Нет свободного тестового loopback-порта вне динамического диапазона IPv4 TCP');
}
