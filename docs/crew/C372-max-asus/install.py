"""Обновление только проверенной редакции загрузчика C372, без запуска импорта."""
from pathlib import Path
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile

BASE = 'f7768850a32114b82fbe2f1f7eaeb021b211faadc2e02ba1aae694f84e732809'
FILES = {'max-registration.mjs': '8c25b783e359cf774173b5c894d394c57d7e612c6f50ddaba96ebd35aa63dfbf', 'max-registration.test.mjs': '439ddf3f58c9f7f7b3ff392cceeb069848236db936f67f8c3cbbaef1133fca2f'}
P = Path(__file__).resolve().parent


def render(data):
    if hashlib.sha256(data).hexdigest() != BASE:
        raise ValueError('Редакция sync.mjs отличается. Нужна сверка дельты до установки.')
    text = data.decode()
    edits = [
        ('authorize,decideInvoice,makeInvoicePayload', 'authorize,makeInvoicePayload'),
        (" const result=await decideInvoice(api,p);\n guard(result.kind==='supplier_invoice','direction');d.parties=result.parties;",
         " d.parties=await resolveMaxParties(api,p);"),
        (" if(!r){", " if(r)guard(oid(d.parties.supplierId),'receipt-supplier');\n if(!r){"),
        ("guard(oid((await api.post(log+'/register',source)).id),'registration');",
         "d.parties=await registerMax(api,source,p);"),
        ("=>request('GET',p+'?'+new URLSearchParams(q),undefined,opt)",
         "=>readMax(()=>request('GET',p+'?'+new URLSearchParams(q),undefined,opt))"),
    ]
    for old, new in edits:
        if text.count(old) != 1:
            raise ValueError('Не совпадает структура адаптера')
        text = text.replace(old, new)
    return "import {resolveMaxParties,registerMax,readMax} from './max-registration.mjs';\n" + text


def install():
    import fcntl
    os.umask(0o077)
    root = Path.home() / '.hermes/profiles/datacore/erp-max04/autocollect'
    target = root / 'sync.mjs'
    module = root / 'max-registration.mjs'
    if not target.is_file() or target.is_symlink() or module.is_symlink() or root.resolve() != root:
        raise RuntimeError('Проверьте расположение профиля ERP')
    with (root / '.cycle').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        original = target.read_bytes()
        replacement = render(original)
        if module.exists():
            raise RuntimeError('Модуль уже существует, повторная установка остановлена')
        checked = {}
        with tempfile.TemporaryDirectory() as test:
            for name, digest in FILES.items():
                data = (P / name).read_bytes().replace(b'\r\n', b'\n')
                if hashlib.sha256(data).hexdigest() != digest:
                    raise RuntimeError('Не совпадает файл комплекта ' + name)
                checked[name] = data
                (Path(test) / name).write_bytes(data)
            subprocess.run(['node', '--test', 'max-registration.test.mjs'], cwd=test, check=True)
        backup = Path(tempfile.mkdtemp(dir=root.parent, prefix='pre-c372-'))
        for name in ['sync.mjs', 'confirmed.json', 'review.json', 'manual-review.json',
                     'manifest.json', 'manifest-manual.json', 'payers.json']:
            path = root / name
            if path.is_symlink():
                raise RuntimeError('Недопустимая ссылка')
            if path.is_file():
                shutil.copy2(path, backup / name)
        if not (backup / 'confirmed.json').is_file():
            raise RuntimeError('Нет контрольных точек. Не начинать импорт заново.')
        with tempfile.TemporaryDirectory(dir=root) as work:
            temp = Path(work) / 'sync.mjs'
            temp.write_text(replacement, encoding='utf8')
            subprocess.run(['node', '--check', str(temp)], check=True)
            if (backup / 'sync.mjs').read_bytes() != original:
                raise RuntimeError('Исходник изменился до сохранения копии')
            staged = Path(work) / module.name
            staged.write_bytes(checked[module.name])
            os.link(staged, module)
            try:
                # Проверяем импорты в рабочем каталоге без вызова run и доступа к ключу.
                check = root / (Path(work).name + '.mjs')
                with check.open('x') as out:
                    out.write(replacement)
                try:
                    subprocess.run(['node', '--input-type=module', '-e',
                                    "await import('./" + check.name + "')"], cwd=root, check=True)
                finally:
                    check.unlink()
                if target.read_bytes() != original or (backup / 'sync.mjs').read_bytes() != original:
                    raise RuntimeError('Код был изменён во время проверки')
                os.replace(temp, target)
            except BaseException:
                if target.read_bytes() != replacement.encode() and module.samefile(staged):
                    module.unlink()
                raise
        print('Установлено, резерв', backup.name, 'SHA-256', hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == '__main__':
    if sys.argv[1:] != ['--apply']:
        sys.exit('Без --apply установка не производится')
    install()
