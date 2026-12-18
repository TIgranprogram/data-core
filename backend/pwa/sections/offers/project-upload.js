const MIB = 1024 * 1024;
const PART = 8 * MIB;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

// Маленький комплект уходит по прежнему контракту. Для большого каждый повтор
// начинает новую последовательность, чтобы не смешать куски после истечения буфера.
export async function uploadProject(files, post, progress) {
  const size = files.reduce((total, file) => total + file.size, 0);
  if (size <= 12 * MIB) {
    const body = new FormData();
    files.forEach((f, index) => body.append(index ? 'documents' : 'file', f));
    return post('', body);
  }
  if (!globalThis.crypto?.subtle) throw new Error('Для загрузки большого пакета откройте сайт по HTTPS.');
  const uploadId = hex(crypto.getRandomValues(new Uint8Array(16)));
  const entries = [];
  for (const file of files) {
    progress('Проверяю файлы · ' + (entries.length + 1) + ' из ' + files.length);
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    entries.push({ name: file.name, size: file.size, sha256: hex(new Uint8Array(digest)) });
  }
  const bytes = new Blob(files);
  const count = Math.ceil(size / PART);
  for (let index = 0; index < count; index++) {
    progress('Загружаю часть ' + (index + 1) + ' из ' + count);
    const part = bytes.slice(index * PART, (index + 1) * PART);
    const body = new FormData();
    body.append('file', part, 'part-' + index + '.bin');
    const receipt = await post('/parts/' + uploadId + '/' + index, body);
    if (receipt?.index !== index || receipt.size !== part.size) {
      throw new Error('Сервер не подтвердил часть ' + (index + 1) + '. Повторите загрузку.');
    }
  }
  progress('Собираю черновик КП из загруженных частей…');
  return post('/assemble', { uploadId, files: entries });
}
