"""Сформировать проверяемый локальный реестр оригиналов, скачанных из MAX."""
import argparse
from collections import Counter, defaultdict
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import hashlib
import html
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import unicodedata
import zipfile

import openpyxl
import pymupdf

LIMIT = 20 * 1024 * 1024
REPO = Path(__file__).resolve().parents[2]
DIGEST = re.compile(r"[a-f0-9]{64}")
HEADING = re.compile(r"^сч[её]т(?:\s*[-–]\s*оферта)?(?:\s+(?:на\s+оплату|покупателю|заказчику))?\s*(?:№|N(?:o|°)?\.?|номер)\s*([\w][\w./–—-]*(?: [\w./–—-]+){0,4}?)(?=\s+от\b|\s*$)", re.I)
MONTHS = "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split()
DATE = re.compile(r"\bот\s+[«\"]?(\d{1,2})[»\"]?(?:[./-](\d{1,2})[./-]|\s+(" + "|".join(MONTHS) + r")\s+)(\d{4})(?!\d)", re.I)
TOTAL = re.compile(r"^\s*(?:всего\s+(?:к\s+оплате|к\s+перечислению)|итог[о]?\s+к\s+оплате|итого\s+по\s+сч[её]ту|всего\s+наименований\s+\d+\s*,?\s*на\s+сумму|итого\s+с\s+ндс|сумма\s+к\s+оплате|к\s+оплате)\s*(?:\((?:руб\.?|RUB|₽)\))?\s*[:=]?\s*(\d+(?: \d{3})*(?:[,.]\d{1,2})?)(?:\s*(руб\.?|рублей|RUB|₽|EUR|USD|€|\$))?\s*$", re.I)
MAX_ROWS = 15000


def json_read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def clean(value):
    return " ".join(str(value).replace("\u202f", " ").split())


def cell_text(value):
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%d.%m.%Y")
    if isinstance(value, float):
        return format(Decimal(str(value)).normalize(), "f")
    return clean(value)


def extract(data, ext):
    rows = []
    if ext == ".pdf":
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            if doc.is_encrypted or len(doc) > 120:
                raise ValueError("Защита PDF или превышен лимит страниц")
            for page in doc:
                for line in page.get_text("text", sort=True).splitlines():
                    if line.strip():
                        rows.append((f"стр. {page.number + 1}", clean(line)))
                if len(rows) > MAX_ROWS:
                    raise ValueError("Превышен лимит строк")
    elif ext == ".xlsx":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(f.file_size for f in z.infolist()) > 64 * 1024 * 1024:
                raise ValueError("Превышен лимит распаковки книги")
        book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in book:
                if (sheet.max_row or 0) > MAX_ROWS or (sheet.max_column or 0) > 256:
                    raise ValueError("Превышен диапазон книги")
                for i, cells in enumerate(sheet.values, 1):
                    if i > MAX_ROWS or len(rows) > MAX_ROWS or len(cells) > 256:
                        raise ValueError("Превышен диапазон книги")
                    line = " ".join(x for c in cells if (x := cell_text(c)))
                    if line:
                        rows.append((f"{sheet.title}, стр. {i}", line))
        finally:
            book.close()
    elif ext == ".xls":
        runtime = str(Path(os.environ.get("LOCALAPPDATA", "")) / "DataCore/runtime/max-register")
        if os.environ.get("LOCALAPPDATA") and runtime not in sys.path:
            sys.path.append(runtime)
        import xlrd
        book = xlrd.open_workbook(file_contents=data, on_demand=True)
        try:
            for sheet in book.sheets():
                if sheet.nrows + len(rows) > MAX_ROWS or sheet.ncols > 256:
                    raise ValueError("Превышен диапазон книги")
                for i in range(sheet.nrows):
                    cells = []
                    for c in sheet.row(i):
                        v = xlrd.xldate_as_datetime(c.value, book.datemode) if c.ctype == xlrd.XL_CELL_DATE else c.value
                        if (x := cell_text(v)):
                            cells.append(x)
                    if cells:
                        rows.append((f"{sheet.name}, стр. {i+1}", " ".join(cells)))
        finally:
            book.release_resources()
    else:
        raise ValueError("Формат не поддерживается")
    return rows


def details(rows):
    heads, amounts, problems = {}, {}, []
    for loc, line in rows:
        heading = HEADING.search(line)
        if heading and len(heading[1]) <= 70 and not re.fullmatch(r"\d{20}", heading[1]):
            match = DATE.search(line, heading.end())
            when = ""
            if match:
                try:
                    month = int(match[2]) if match[2] else MONTHS.index(match[3].lower()) + 1
                    when = date(int(match[4]), month, int(match[1])).strftime("%d.%m.%Y")
                except ValueError:
                    pass
            heads[heading[1], when] = (loc, line)
        total = TOTAL.fullmatch(line)
        if total:
            try:
                value = Decimal(total[1].replace(" ", "").replace(",", "."))
                unit = (total[2] or "").upper()
                if unit in ("РУБ", "РУБ.", "РУБЛЕЙ", "₽"):
                    unit = "RUB"
                if re.search(r"\((?:руб\.?|RUB|₽)\)", line, re.I):
                    if unit not in ("", "RUB"):
                        continue
                    unit = "RUB"
                amounts[value, unit] = (loc, line)
            except InvalidOperation:
                continue
    number = when = amount = ""
    proof = []
    if len(heads) == 1:
        (number, when), evidence = next(iter(heads.items()))
        proof.append(evidence)
        if not when:
            problems.append("Дата не подтверждена в заголовке")
    elif not heads:
        problems.append("Нет однозначного заголовка счёта")
    else:
        problems.append("Несколько заголовков или дат")
    # Дубли одной суммы с явным указанием валюты достаточны для сверки.
    for value, unit in list(amounts):
        if not unit and any(v == value and u for v, u in amounts):
            del amounts[value, ""]
    if len(amounts) == 1 and len(heads) == 1:
        (value, unit), evidence = next(iter(amounts.items()))
        amount = f"{value:,.2f}".replace(",", " ").replace(".", ",") + (" " + unit if unit else "")
        proof.append(evidence)
    else:
        problems.append("Нет однозначного итога к оплате")
    return number, when, amount, proof, problems


def originals(root):
    out = defaultdict(list)
    for folder in ("Входящие", "Inbox", "В разборе", "Processing", "Проверенные", "Ready", "Сомнительные", "Question"):
        base = root / folder
        if not base.is_dir() or base.is_symlink():
            continue
        for p in base.glob("MAX-*") if folder in ("Входящие", "Inbox") else base.glob("*/MAX-*"):
            prefix = re.match(r"MAX-([a-f0-9]{16})-", p.name)
            if prefix and p.is_file() and not p.is_symlink() and not p.parent.is_symlink():
                out[prefix[1]].append(p)
    return out


def esc(value):
    return html.escape(str(value), quote=True)


def number_key(value):
    if not isinstance(value, str):
        return ""
    text = clean(unicodedata.normalize("NFC", value)).casefold()
    text = re.sub(r"^№\s*", "", text)
    text = text.translate(str.maketrans({ch: "-" for ch in "‐‑–—"}))
    return re.sub(r"\s*([/-])\s*", r"\1", text)


def rub_amount(value):
    if not isinstance(value, (str, int, Decimal)) or isinstance(value, bool):
        return None
    text = clean(value)
    if not re.fullmatch(r"\d+(?: \d{3})*(?:[.,]\d+)?", text):
        return None
    decimal_text = text.replace(" ", "").replace(",", ".")
    amount = Decimal(decimal_text)
    if amount <= 0 or len(decimal_text.partition(".")[2].rstrip("0")) > 2:
        return None
    return amount


def local_site_key(parsed):
    number, when, amount, _, problems = parsed
    if problems or not amount.endswith(" RUB") or not number_key(number):
        return None
    try:
        day = datetime.strptime(when, "%d.%m.%Y").date()
    except ValueError:
        return None
    value = rub_amount(amount[:-4])
    return (number_key(number), day, value) if value is not None else None


def site_candidates(root):
    file = root / ".intake/max-existing-invoices.json"
    lookup = defaultdict(list)
    if not file.exists():
        return lookup, "Выборка счетов сайта для сравнения отсутствует."
    snapshot = json.loads(file.read_text(encoding="utf-8-sig"), parse_float=Decimal)
    items = snapshot["items"]
    indexed = set()
    for item in items:
        if not isinstance(item, dict) or item.get("currency") != "RUB":
            continue
        number = number_key(item.get("no"))
        value = rub_amount(item.get("amount"))
        record_id = item.get("id")
        if not number or value is None or not isinstance(record_id, str) or not record_id or record_id in indexed:
            continue
        try:
            day = date.fromisoformat(item["date"])
        except (KeyError, TypeError, ValueError):
            continue
        if day.isoformat() != item["date"]:
            continue
        parts = [f"№ {item['no']} от {day.strftime('%d.%m.%Y')}", "ID " + record_id]
        for field, label in (("supplierName","Поставщик"),("supplierInn","ИНН поставщика"),("payerName","Плательщик"),("payerInn","ИНН плательщика")):
            if item.get(field):
                parts.append(label + ": " + str(item[field]))
        indexed.add(record_id)
        lookup[number, day, value].append(" · ".join(parts))
    note = (f"Счета сайта с {snapshot.get('from', '—')} по {snapshot.get('to', '—')}. "
            f"В выборке {len(items)}, в периоде {snapshot.get('periodTotal', '—')}, "
            f"с полным ключом из номера, даты и суммы в рублях {len(indexed)}. "
            f"Дата получения выборки: {snapshot.get('checkedAt', '—')}.")
    return lookup, note


def row_html(name, digest, source, groups, notes, parsed, intact, candidates=()):
    number, when, amount, proof, problems = parsed
    verified = intact and not problems
    file = esc(name)
    if source:
        file = f'<a href="{esc(source.as_uri())}">{file}</a>'
    documents = "".join(f"<li><small>{esc(loc)}</small> {esc(text)}</li>" for loc, text in proof)
    evidence = f"<details><summary>Строки оригинала</summary><ul>{documents}</ul></details>" if proof else ""
    labels = {"caption":"Подпись", "reply":"Ответ", "nearby":"Соседнее сообщение · связь проверить"}
    context = "".join(f"<li><small>{esc(n.get('group',''))} · {labels[n['kind']]}</small><br>{esc(n['text'])}</li>" for n in notes if isinstance(n,dict) and n.get('kind') in labels and isinstance(n.get('text'),str))
    context = f'<details><summary>Сообщения MAX</summary><ul>{context}</ul></details>' if context else ""
    site = ""
    if candidates:
        candidates_text = "".join(f"<li>{esc(label)}</li>" for label in candidates)
        site = (f"<details><summary>Возможное совпадение с сайтом · {len(candidates)}</summary><ul>{candidates_text}</ul>"
                "<p>Совпали номер, дата и сумма в рублях. Сверьте стороны и оригинал.</p></details>")
    state = "Реквизиты подтверждены в оригинале" if verified else "; ".join(problems)
    return (f"<tr><td>{file}<br><small>{esc(' · '.join(groups))}</small>{evidence}</td><td>{esc(number)}</td><td>{esc(when)}</td>"
            f"<td>{esc(amount)}</td><td>{esc(state)}{site}{context}<details><summary>SHA-256</summary><code>{esc(digest)}</code></details></td></tr>"), verified


def build(root):
    incoming = originals(root)
    try:
        candidates_by_key, site_note = site_candidates(root)
    except (ValueError, KeyError, TypeError, OSError):
        candidates_by_key, site_note = {}, "Выборка сайта недоступна для чтения; сравнение пропущено."
    groups = {True:[], False:[]}
    counts = Counter()
    for receipt in sorted((root / ".max-invoices").glob("*.json")):
        digest = receipt.stem
        if not DIGEST.fullmatch(digest):
            continue
        entry = json_read(receipt)
        original = None
        reasons = []
        parsed = ("", "", "", [], reasons)
        for candidate in incoming.get(digest[:16], []):
            if candidate.stat().st_size > LIMIT:
                continue
            data = candidate.read_bytes()
            if hashlib.sha256(data).hexdigest() != digest:
                continue
            original = candidate
            counts["intact"] += 1
            try:
                parsed = details(extract(data, original.suffix.lower()))
            except Exception as err:
                reasons.append("Не удалось извлечь строки: " + type(err).__name__)
            break
        if not original:
            reasons.append("Нет локального оригинала с подтверждённым хэшем")
        candidates = candidates_by_key.get(local_site_key(parsed), []) if original else []
        if candidates:
            counts["possibleSiteMatches"] += 1
            if len(candidates) > 1:
                counts["ambiguousSiteMatches"] += 1
        row, ok = row_html(entry["name"], digest, original, entry.get("groups", []), entry.get("notes", []), parsed, bool(original), candidates)
        groups[ok].append((entry["name"],row))
        counts["files"] += 1
        counts["confirmed"] += int(ok)
    made = datetime.now().astimezone().strftime('%d.%m.%Y %H:%M %z')
    body = ["<!doctype html><html lang=ru><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Реестр счетов MAX</title>"
            "<style>body{font:16px/1.5 system-ui;margin:2rem;color:#183128;background:#fafbf9}table{border-collapse:collapse;width:100%;background:white}td,th{padding:.65rem;vertical-align:top;text-align:left;border-bottom:1px solid #ccc}td:first-child{max-width:420px}td:nth-child(3),td:nth-child(4){white-space:nowrap}th{background:#e8efeb}small{color:#485d52}details{margin-top:.3rem}summary{cursor:pointer}a{color:#16593e}li{margin:.35rem 0}code{overflow-wrap:anywhere}h2{margin-top:2rem}</style><main><h1>Реестр счетов MAX</h1>",
            f"<p>Срез на {esc(made)}. Файлов по журналу загрузки: {counts['files']}. Подтверждён SHA-256: {counts['intact']}. Сверены номер, дата и сумма: {counts['confirmed']}.</p>"
            f"<p>{esc(site_note)} Возможные совпадения у {counts['possibleSiteMatches']} документов.</p>"
            "<p>Откройте название для просмотра оригинала. Пустые поля требуют сверки. Сообщения приведены для проверки назначения и оплаты. Этот локальный реестр сам по себе не подтверждает оплату или полный охват переписки.</p>"]
    for flag, title in [(True,"Сверены номер, дата и сумма"), (False,"Архив вложений · требуется сверка")]:
        body.extend([f"<h2>{title} · {len(groups[flag])}</h2><table><thead><tr><th>Оригинал</th><th>Номер</th><th>Дата</th><th>Сумма по документу</th><th>Проверка</th></tr></thead><tbody>",
                     "".join(row for _,row in sorted(groups[flag])), "</tbody></table>"])
    body.append("</main></html>")
    target = root / "Реестр счетов MAX.html"
    temp = None
    try:
        with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",delete=False,dir=root / ".intake",suffix=".tmp") as f:
            temp = Path(f.name)
            f.write("\n".join(body))
        os.replace(temp, target)
    finally:
        if temp: temp.unlink(missing_ok=True)
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",type=Path)
    args = parser.parse_args()
    root = args.root or Path(json_read(REPO / "pult/.state/document-intake.json")["root"])
    print(json.dumps(build(root.resolve())))
