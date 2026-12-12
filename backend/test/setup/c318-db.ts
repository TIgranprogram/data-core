/** C318 запускается только в отдельной БД на тестовой реплике IPv4 loopback. */
export function assertC318TestDb(database: string | undefined, uri: string | undefined): void {
  const error = 'C318: нужна отдельная одноразовая БД datacore-test-c318 на IPv4 loopback';
  let url: URL;
  try { url = new URL(uri ?? ''); }
  catch { throw new Error(error); }
  const port = Number(url.port);
  if (!database || !/^datacore-test-c318-[a-z0-9-]+$/.test(database) ||
      url.protocol !== 'mongodb:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' + database ||
      port < 1024 || port > 65535 || [3000, 3001, 3002, 3102, 27017, 27018, 27118].includes(port) ||
      url.searchParams.getAll('replicaSet').join(',') !== 'rs0' ||
      url.searchParams.getAll('directConnection').join(',') !== 'true') {
    throw new Error(error);
  }
}
