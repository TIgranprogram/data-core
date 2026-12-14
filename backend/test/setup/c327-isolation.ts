import { isAbsolute } from 'path';

export function assertC327Isolation() {
  const { MONGO_DB_TEST: db, MONGO_URI: uri, MONGO_PORT: port, UPLOAD_DIR: uploads } = process.env;
  const mongo = uri ? new URL(uri) : null;
  const owned = db === 'datacore-test-c327' || /^datacore-test-[a-f0-9]{24}-[1-4]-night$/.test(db ?? '');
  if (process.env.DC_NIGHT_E2E !== '1' || !owned || mongo?.protocol !== 'mongodb:' ||
      mongo.hostname !== '127.0.0.1' || mongo.port !== port || !port || Number(port) < 1024 ||
      [3000, 3001, 3002, 27017, 27018, 27118].includes(Number(port)) ||
      ![`/${db}`, '/x'].includes(mongo.pathname) || mongo.searchParams.get('replicaSet') !== 'rs0' ||
      mongo.searchParams.get('directConnection') !== 'true' || !uploads || !isAbsolute(uploads)) {
    throw new Error('C327 требует отдельную MongoDB rs0 на loopback и свой каталог загрузок');
  }
}
