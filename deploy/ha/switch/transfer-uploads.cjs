'use strict';

const fs = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { constants: flags } = fs;

const chunk = 256 * 1024;
const maxHeader = 32 * 1024 * 1024;
const dirFlags = flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW;
const fileFlags = flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK;
const root = '/app/uploads';
const sha = () => createHash('sha256');
const fdPath = (fd, name = '.') => `/proc/self/fd/${fd}/${name}`;
const fail = (category) => { throw new Error(category); };

function validPath(path) {
  return typeof path === 'string' && Buffer.byteLength(path) < 4096 &&
    !/[\\\x00-\x1f\x7f\ufffd]/u.test(path) && path.split('/').every((part) =>
      part && part !== '.' && part !== '..' && !part.startsWith('.ha-upload-') && Buffer.byteLength(part) <= 255);
}

function withFileParent(rootFd, path, create, use) {
  const parts = path.split('/');
  const name = parts.pop();
  let fd = rootFd;
  try {
    for (const part of parts) {
      const current = fdPath(fd, part);
      if (create) {
        try {
          fs.mkdirSync(current, { mode: 0o755 });
          fs.fsyncSync(fd);
        } catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      const next = fs.openSync(current, dirFlags);
      if (fd !== rootFd) fs.closeSync(fd);
      fd = next;
    }
    return use(fd, name);
  } finally {
    if (fd !== rootFd) fs.closeSync(fd);
  }
}

function fileIdentity(stat) {
  if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) fail('file-type');
  return [stat.size, stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].map(String);
}

function sameIdentity(actual, expected) {
  return actual.every((value, i) => value === expected[i]);
}

function sealIdentity(parent, name) {
  const path = fdPath(parent, name);
  const fd = fs.openSync(path, fileFlags);
  try {
    const identity = fileIdentity(fs.fstatSync(fd, { bigint: true }));
    if (!sameIdentity(fileIdentity(fs.lstatSync(path, { bigint: true })), identity)) fail('file-changed');
    return identity;
  } finally { fs.closeSync(fd); }
}

function inspect(parent, name, onChunk = () => {}, expectedIdentity) {
  const fd = fs.openSync(fdPath(parent, name), fileFlags);
  try {
    const initial = fs.fstatSync(fd, { bigint: true });
    const initialIdentity = fileIdentity(initial);
    if (expectedIdentity && !sameIdentity(initialIdentity, expectedIdentity)) fail('sealed-file-changed');
    const digest = sha();
    const buf = Buffer.allocUnsafe(chunk);
    let bytes = 0;
    for (let n; (n = fs.readSync(fd, buf)) > 0;) {
      const data = buf.subarray(0, n);
      bytes += n;
      if (BigInt(bytes) > initial.size) fail('file-changed');
      digest.update(data);
      onChunk(data);
    }
    const current = fs.fstatSync(fd, { bigint: true });
    const path = fs.lstatSync(fdPath(parent, name), { bigint: true });
    if (BigInt(bytes) !== initial.size || !sameIdentity(fileIdentity(current), initialIdentity) ||
        !sameIdentity(fileIdentity(path), initialIdentity)) fail('file-changed');
    return [bytes, digest.digest('hex'), Number(initial.mtimeNs / 1000000n)];
  } finally { fs.closeSync(fd); }
}

function withOwnStage(rootFd, name, use) {
  const match = /^\.ha-upload-([a-f0-9]{32})$/.exec(name);
  if (!match) fail('foreign-stage');
  const fd = fs.openSync(fdPath(rootFd, name), dirFlags);
  try {
    const attr = fs.fstatSync(fd);
    if (attr.uid !== process.geteuid() || (attr.mode & 0o777) !== 0o700) fail('foreign-stage');
    const marker = fs.openSync(fdPath(fd, 'owner'), fileFlags);
    let count;
    try {
      const row = fs.fstatSync(marker);
      if (!row.isFile() || row.uid !== attr.uid || (row.mode & 0o777) !== 0o600 || row.size > 96) fail('foreign-stage');
      const markerText = fs.readFileSync(marker, 'utf8');
      const parsed = /^HA-UPLOAD-STAGE-V1 ([a-f0-9]{32}) ([1-9][0-9]{0,8})\n$/.exec(markerText);
      if (!parsed || parsed[1] !== match[1]) fail('foreign-stage');
      count = Number(parsed[2]);
    } finally { fs.closeSync(marker); }
    const names = fs.readdirSync(fdPath(fd)).filter((entry) => entry !== 'owner');
    for (const entry of names) {
      const file = fs.lstatSync(fdPath(fd, entry));
      if (!/^(0|[1-9][0-9]*)$/.test(entry) || Number(entry) >= count || !file.isFile() || file.uid !== attr.uid ||
          ![0o600, 0o644].includes(file.mode & 0o777)) fail('foreign-stage-entry');
    }
    use(fd, names);
  } finally { fs.closeSync(fd); }
}

function cleanupStaleStages(rootFd) {
  for (const name of fs.readdirSync(fdPath(rootFd))) {
    if (!name.startsWith('.ha-upload-')) continue;
    withOwnStage(rootFd, name, (fd, names) => {
      for (const entry of names) fs.unlinkSync(fdPath(fd, entry));
      fs.unlinkSync(fdPath(fd, 'owner'));
    });
    fs.rmdirSync(fdPath(rootFd, name));
  }
}

function snapshot(rootFd, readFile) {
  const rows = [];
  function descend(fd, prefix) {
    for (const entry of fs.readdirSync(fdPath(fd), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (!prefix && entry.name.startsWith('.ha-upload-')) {
        withOwnStage(rootFd, entry.name, () => {});
        continue;
      }
      if (!validPath(path)) fail('unsupported-path');
      if (entry.isDirectory()) {
        const child = fs.openSync(fdPath(fd, entry.name), dirFlags);
        try { descend(child, path + '/'); }
        finally { fs.closeSync(child); }
      } else {
        if (!entry.isFile()) fail('unsupported-source');
        rows.push([path, ...readFile(fd, entry.name)]);
      }
    }
  }
  descend(rootFd, '');
  return rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function readSeal(reader) {
  const raw = reader.line();
  reader.end();
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || !raw.equals(Buffer.from(JSON.stringify(rows)))) fail('seal-shape');
  let previous = '';
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 6) fail('seal-entry');
    const [path, size, dev, ino, mtime, ctime] = row;
    const unsigned = (value) => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);
    const signed = (value) => typeof value === 'string' && /^(0|-?[1-9][0-9]{0,19})$/.test(value);
    if (!validPath(path) || path <= previous || ![size, dev, ino].every(unsigned) ||
        ![mtime, ctime].every(signed) || BigInt(size) > BigInt(Number.MAX_SAFE_INTEGER)) fail('seal-entry');
    previous = path;
  }
  return rows;
}

function sealedSnapshot(rootFd, reader) {
  const sealed = readSeal(reader);
  const rows = sealed.map(([path, ...identity]) => [path, ...withFileParent(rootFd, path, false,
    (parent, name) => inspect(parent, name, undefined, identity))]);
  // Файл в начале большого обхода тоже должен пережить весь проход.
  for (const [path, ...identity] of sealed) {
    const actual = withFileParent(rootFd, path, false, sealIdentity);
    if (!sameIdentity(actual, identity)) fail('sealed-file-changed');
  }
  return rows;
}

function openManifest(bytes, expected) {
  if (sha().update(bytes).digest('hex') !== expected) fail('manifest-sha');
  const rows = JSON.parse(bytes);
  if (!Array.isArray(rows) || !bytes.equals(Buffer.from(JSON.stringify(rows)))) fail('manifest-shape');
  let previous = '';
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 4) fail('manifest-entry');
    const [path, size, hash, mtime] = row;
    if (!validPath(path) || path <= previous || !Number.isSafeInteger(size) || size < 0 ||
        typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(mtime)) fail('manifest-entry');
    previous = path;
  }
  return rows;
}

function readBoundedLine(fd) {
  let pending = Buffer.alloc(0);
  function fill() {
    const block = Buffer.allocUnsafe(chunk);
    const size = fs.readSync(fd, block);
    pending = block.subarray(0, size);
    return size > 0;
  }
  return {
    line() {
      const blocks = [];
      let size = 0;
      for (;;) {
        if (!pending.length && !fill()) fail('truncated-header');
        const index = pending.indexOf(10);
        const length = index < 0 ? pending.length : index;
        size += length;
        if (size > maxHeader) fail('header-limit');
        blocks.push(pending.subarray(0, length));
        pending = pending.subarray(length + (index < 0 ? 0 : 1));
        if (index >= 0) return Buffer.concat(blocks, size);
      }
    },
    bytes(size, consume) {
      while (size > 0) {
        if (!pending.length && !fill()) fail('truncated-file');
        const next = pending.subarray(0, size);
        consume(next);
        size -= next.length;
        pending = pending.subarray(next.length);
      }
    },
    end() {
      if (pending.length || fill()) fail('extra-input');
    }
  };
}

function send(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset);
}

function printLine(value) {
  send(1, Buffer.from(value + '\n'));
}

function lookup(rootFd, row, checkHash) {
  const [path, size, hash] = row;
  try {
    return withFileParent(rootFd, path, false, (parent, name) => {
      if (!checkHash) {
        if (!fs.lstatSync(fdPath(parent, name)).isFile()) fail('destination-type');
      } else {
        const [actualSize, actualHash] = inspect(parent, name);
        if (actualSize !== size || actualHash !== hash) fail('destination-conflict');
      }
      return true;
    });
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function selection(reader, rows) {
  const indexes = JSON.parse(reader.line());
  if (!Array.isArray(indexes) || !indexes.every((index, pos) =>
    Number.isInteger(index) && index >= 0 && index < rows.length && (pos === 0 || index > indexes[pos - 1]))) fail('selection');
  return indexes;
}

function publish(rootFd, rows, indexes, reader, terminal) {
  cleanupStaleStages(rootFd);
  const missing = new Set(rows.flatMap((row, i) => lookup(rootFd, row, true) ? [] : [i]));
  const provided = new Set(indexes);
  if ([...missing].some((i) => !provided.has(i))) fail('missing-payload');
  function finishInput() {
    if (!reader.line().equals(Buffer.from(terminal))) fail('sender-terminal');
    reader.end();
  }
  if (indexes.length === 0) { finishInput(); return; }

  const nonce = randomBytes(16).toString('hex');
  const stagePath = fdPath(rootFd, '.ha-upload-' + nonce);
  fs.mkdirSync(stagePath, { mode: 0o700 });
  const stage = fs.openSync(stagePath, dirFlags);
  const created = [];
  try {
    fs.writeFileSync(fdPath(stage, 'owner'), `HA-UPLOAD-STAGE-V1 ${nonce} ${rows.length}\n`, { flag: 'wx', mode: 0o600 });
    for (const i of indexes) {
      const [, size, hash, mtime] = rows[i];
      const name = String(i);
      const path = fdPath(stage, name);
      const fd = fs.openSync(path, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600);
      created.push(name);
      try {
        const digest = sha();
        reader.bytes(size, (data) => { digest.update(data); send(fd, data); });
        if (digest.digest('hex') !== hash) fail('payload-sha');
        fs.fchmodSync(fd, 0o644);
        fs.futimesSync(fd, mtime / 1000, mtime / 1000);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    finishInput();
    for (const i of missing) {
      const row = rows[i];
      withFileParent(rootFd, row[0], true, (parent, name) => {
        try { fs.linkSync(fdPath(stage, String(i)), fdPath(parent, name)); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        fs.fsyncSync(parent);
      });
      if (!lookup(rootFd, row, true)) fail('publication-incomplete');
    }
  } finally {
    for (const name of created) fs.unlinkSync(fdPath(stage, name));
    fs.unlinkSync(fdPath(stage, 'owner'));
    fs.closeSync(stage);
    fs.rmdirSync(stagePath);
    fs.fsyncSync(rootFd);
  }
}

function run(where, [action, id, phase, expected, direction]) {
  const rootFd = fs.openSync(where, dirFlags);
  try {
    if (action === 'seal' || action === 'snapshot' || action === 'sealed-snapshot') {
      const rows = action === 'sealed-snapshot' ? sealedSnapshot(rootFd, readBoundedLine(0))
        : snapshot(rootFd, action === 'seal' ? sealIdentity : inspect);
      const manifest = JSON.stringify(rows);
      if (Buffer.byteLength(manifest) > maxHeader) fail('manifest-limit');
      if (action !== 'seal') printLine(String(rows.length));
      printLine(manifest);
      return;
    }
    if (!/^[a-f0-9]{6,32}$/.test(id) || !['photos_pre', 'photos'].includes(phase) ||
      !/^[a-f0-9]{64}$/.test(expected) || !['home-office', 'office-home'].includes(direction)) fail('session');
    const reader = readBoundedLine(0);
    const manifest = reader.line();
    const rows = openManifest(manifest, expected);
    if (action === 'plan') {
      reader.end();
      printLine(JSON.stringify(rows.flatMap((row, i) => lookup(rootFd, row, false) ? [] : [i])));
      return;
    }
    const indexes = selection(reader, rows);
    const terminal = `HA-UPLOAD-END-V1 ${id} ${phase} ${expected} ${direction}`;
    if (action === 'send') {
      reader.end();
      printLine(manifest.toString());
      printLine(JSON.stringify(indexes));
      for (const i of indexes) {
        const [path, size, hash] = rows[i];
        const [actualSize, actualHash] = withFileParent(rootFd, path, false,
          (parent, name) => inspect(parent, name, (bytes) => send(1, bytes)));
        if (actualSize !== size || actualHash !== hash) fail('source-changed');
      }
      printLine(terminal);
    } else if (action === 'apply') {
      publish(rootFd, rows, indexes, reader, terminal);
      printLine(`HA-UPLOAD-V1 ${id} ${phase} ${expected} ${direction} ${rows.length}`);
    } else fail('action');
  } finally { fs.closeSync(rootFd); }
}

if (!module.parent) {
  try { run(root, process.argv.slice(1)); }
  catch { process.exitCode = 1; }
}
module.exports = { run };
