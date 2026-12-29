"""Read a bounded, static XLSX parts list. Return cell evidence, never open linked resources."""
import json
import posixpath
import re
import sys
import unicodedata
import zipfile
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from xml.etree import ElementTree as ET

MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
DOC_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PKG_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
ADDRESS = re.compile(r"([A-Z]{1,3})([1-9][0-9]{0,6})\Z")
HEADERS = {
    "title": {"наименование", "наименование товара", "наименование позиции", "номенклатура"},
    "quantity": {"количество", "кол-во", "кол."},
    "unit": {"единица", "единица измерения", "ед. изм.", "ед. изм", "ед."},
}
DOCUMENT_TITLE = re.compile(r"^(?:сч[её]т(?:-фактура|-оферта)?|дополнительное\s+соглашение|"
                            r"спецификация|договор|контракт|акт|заказ|коммерческое\s+предложение)(?=\s|№|$)", re.I)


class Review(Exception):
    pass


def xml(archive, name):
    data = archive.read(name).decode("utf-8-sig")
    if "<!DOCTYPE" in data.upper() or "<!ENTITY" in data.upper():
        raise Review("В книге обнаружено неподдерживаемое объявление XML.")
    return ET.fromstring(data)


def text(node):
    if node is None:
        return ""
    pieces = node.findall(MAIN + "t") + node.findall(MAIN + "r/" + MAIN + "t")
    return "".join(part.text or "" for part in pieces).strip()


def column_index(name):
    value = 0
    for char in name:
        value = value * 26 + ord(char) - ord("A") + 1
    return value


def coordinate(sheet, address):
    return "'" + sheet.replace("'", "''") + "'!" + address


def money(cell, sheet):
    address, value, kind, fmt = cell
    if kind not in ("s", "inlineStr", "str", "n") or fmt not in ("0", "1", "2", "3", "4", "37", "38", "39", "40"):
        raise Review("Проверьте формат суммы в " + coordinate(sheet, address) + ".")
    # Цена и сумма в Data Core задаются с точностью до копейки.
    if not re.fullmatch(r"[0-9]{1,10}(?:[.,][0-9]{1,2})?", value) or (kind == "n" and "," in value):
        raise Review("Сверьте сумму до копеек в " + coordinate(sheet, address) + ".")
    return Decimal(value.replace(",", "."))


def invoice_money(sheet, header, rows, items, footer, hidden_columns, merged):
    cents = Decimal("0.01")
    proof = []

    def evidence(cells):
        proof.extend({"address": c[0], "value": c[1]} for c in cells)

    def failure(message):
        return {"issue": message, "evidence": proof}

    columns = {}
    for col, cell in rows[header].items():
        key = unicodedata.normalize("NFKC", " ".join(cell[1].casefold().split()))
        field = "price" if key in ("цена", "цена за единицу") else "amount" if key in ("сумма", "стоимость") else None
        if field:
            evidence([cell])
            if field in columns or cell[2] not in ("s", "inlineStr", "str") or any(lo <= column_index(col) <= hi for lo, hi in hidden_columns):
                return failure("Неоднозначный или скрытый столбец цены или суммы.")
            columns[field] = col
    if len(columns) != 2:
        return failure("Нужны явные столбцы цены за единицу и суммы строки.")
    # Объединение может скрыть денежное значение под соседней ячейкой.
    last = max(rows)
    for region in merged:
        start, _, end = region.partition(":")
        lo, hi = ADDRESS.fullmatch(start), ADDRESS.fullmatch(end or start)
        if int(lo[2]) > int(hi[2]) or column_index(lo[1]) > column_index(hi[1]):
            return failure("Не удалось проверить диапазон " + coordinate(sheet, region) + ".")
        if int(hi[2]) >= header and int(lo[2]) <= last and (int(hi[2]) > items[-1]["row"] or any(
                column_index(lo[1]) <= column_index(c) <= column_index(hi[1]) for c in columns.values())):
            return failure("Проверьте объединённые ячейки денежных столбцов " + coordinate(sheet, region) + ".")
    currency = []
    for n in sorted(rows):
        if n >= header:
            break
        cells = [rows[n][col] for col in sorted(rows[n], key=column_index)]
        if re.match(r"^валюта(?:\s|:|$)", cells[0][1], re.I):
            if any(c[2] not in ("s", "inlineStr", "str") for c in cells):
                return failure("Сверьте формат строки валюты.")
            evidence(cells)
            currency.append(" ".join(c[1] for c in cells))
    if len(currency) != 1 or not re.fullmatch(r"валюта\s*:?\s*(?:RUB|руб\.?|российский рубль|₽)", currency[0], re.I):
        return failure("Нужна одна явная строка валюты RUB. Сверьте валюту счёта.")
    totals, taxes = [], []
    for cells in footer:
        evidence(cells)
        if cells[0][2] not in ("s", "inlineStr", "str"):
            return failure("Сверьте формат итоговой строки.")
        label = " ".join(cells[0][1].casefold().split()).removesuffix(":").strip()
        if label in ("итого к оплате", "всего к оплате"):
            if len(cells) != 2:
                return failure("Нужна отдельная ячейка с итогом к оплате.")
            totals.append(money(cells[1], sheet))
        elif label == "без ндс" and len(cells) == 1:
            taxes.append(("none", None, Decimal(0)))
        else:
            match = re.fullmatch(r"(в том числе ндс|ндс сверх)\s+(\d{1,2}(?:[.,]\d{1,2})?)\s*%", label)
            if not match or len(cells) != 2:
                return failure("Нужны явные режим, ставка и сумма НДС либо отдельная строка «Без НДС».")
            rate = Decimal(match[2].replace(",", "."))
            if rate not in (0, 5, 7, 10, 20, 22):
                return failure("Ставка НДС не поддерживается реестром счетов.")
            taxes.append(("included" if match[1].startswith("в том") else "excluded", rate, money(cells[1], sheet)))
    if len(totals) != 1 or len(taxes) != 1:
        return failure("Нужны единственный итог к оплате и отдельная строка НДС.")
    mode, rate, tax = taxes[0]
    gross = calculated_tax = Decimal(0)
    lines = []
    for item in items:
        values = rows[item["row"]]
        if any(col not in values for col in columns.values()):
            return failure("В строке " + str(item["row"]) + " не указаны цена или сумма.")
        price_cell, amount_cell = values[columns["price"]], values[columns["amount"]]
        price, amount = money(price_cell, sheet), money(amount_cell, sheet)
        qty = Decimal(item["quantity"]["decimal"])
        if qty < Decimal("0.001") or qty > 10**8 or Decimal(str(float(qty))) != qty:
            return failure("Сверьте точность количества в строке " + str(item["row"]) + ".")
        evidence([price_cell, amount_cell])
        if (qty * price).quantize(cents, rounding=ROUND_HALF_UP) != amount:
            return failure("Количество и цена не подтверждают сумму в " + coordinate(sheet, amount_cell[0]) + ".")
        row_tax = (amount * rate / (100 + rate if mode == "included" else 100)).quantize(cents, rounding=ROUND_HALF_UP) if rate is not None else 0
        calculated_tax += row_tax
        gross += amount + (row_tax if mode == "excluded" else 0)
        lines.append({"title": item["title"]["value"], "qty": float(qty), "unit": item["unit"]["value"],
                      "unitPrice": float(price), "amount": float(amount), "priceCell": price_cell[0], "amountCell": amount_cell[0]})
    if gross <= 0 or calculated_tax != tax or gross != totals[0]:
        return failure("Итог или НДС не совпадает с независимой суммой по строкам.")
    return {"currency": "RUB", "gross": float(gross), "vat": {"mode": mode, "rate": float(rate) if rate is not None else None,
            "amount": float(tax)}, "lines": lines, "evidence": proof}


def workbook(file):
    with zipfile.ZipFile(file) as archive:
        members = archive.infolist()
        names = {row.filename for row in members}
        if len(members) > 480 or len(names) != len(members) or sum(row.file_size for row in members) > 24_000_000:
            raise Review("Книга слишком велика для локальной сверки или содержит повторяющиеся части.")
        if any(row.flag_bits & 1 or row.file_size > 8_000_000 for row in members):
            raise Review("Книга зашифрована или одна из её частей слишком велика.")
        if any(re.search(r"(?:vbaproject|activex/|embeddings/|externallinks/|connections\.xml|querytables/|macrosheets/)", name, re.I) for name in names):
            raise Review("В книге есть макрос, вложенный объект или внешнее подключение. Сохраните статическую копию.")
        type_ns = "{http://schemas.openxmlformats.org/package/2006/content-types}"
        manifest = xml(archive, "[Content_Types].xml")
        types = {node.get("PartName"): node.get("ContentType", "") for node in manifest.findall(type_ns + "Override")}
        if manifest.tag != type_ns + "Types" or types.get("/xl/workbook.xml") != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml":
            raise Review("Содержимое файла не является обычной книгой XLSX.")
        if any(re.search(r"macroenabled|vbaproject|activex|externallink|spreadsheetml\.macro", value, re.I) for value in types.values()):
            raise Review("Книга содержит активное содержимое или внешнюю ссылку. Сохраните статическую копию.")
        book = xml(archive, "xl/workbook.xml")
        if book.tag != MAIN + "workbook":
            raise Review("Не подтверждена структура книги XLSX.")
        links = xml(archive, "xl/_rels/workbook.xml.rels")
        relationships = {r.get("Id"): r for r in links.findall(PKG_REL + "Relationship")}
        shared = [text(si) for si in xml(archive, "xl/sharedStrings.xml").findall(MAIN + "si")] if "xl/sharedStrings.xml" in names else []
        styles = xml(archive, "xl/styles.xml").find(MAIN + "cellXfs") if "xl/styles.xml" in names else None
        formats = [xf.get("numFmtId", "0") for xf in styles] if styles is not None else ["0"]
        sheets = []
        candidates = []
        populated = []
        total = 0
        for sheet in book.findall(MAIN + "sheets/" + MAIN + "sheet"):
            name = sheet.get("name", "")
            if not name or len(name) > 31 or name in sheets or len(sheets) >= 32:
                raise Review("Не удалось однозначно определить листы книги.")
            sheets.append(name)
            rel = relationships[sheet.get(DOC_REL + "id")]
            target = rel.attrib["Target"]
            if rel.get("TargetMode") == "External" or not rel.attrib["Type"].endswith("/worksheet"):
                raise Review("Лист не является встроенной таблицей.")
            location = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join("xl", target))
            if not location.startswith("xl/worksheets/"):
                raise Review("Не удалось определить внутренний файл листа.")
            if types.get("/" + location) != "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml":
                raise Review("Тип листа «" + name + "» не подтверждён содержимым XLSX.")
            table = xml(archive, location)
            if table.tag != MAIN + "worksheet":
                raise Review("У листа «" + name + "» не подтверждена структура таблицы.")
            link = table.find(".//" + MAIN + "hyperlink")
            if link is not None:
                raise Review("В ячейке " + coordinate(name, link.get("ref", "?")) + " есть гиперссылка. Сохраните статические значения.")
            merged = [node.get("ref", "") for node in table.findall(".//" + MAIN + "mergeCell")]
            hidden_columns = [(int(col.get("min")), int(col.get("max"))) for col in table.findall(".//" + MAIN + "col")
                              if col.get("hidden") in ("1", "true")]
            hidden_rows = set()
            rows = {}
            seen = set()
            for row in table.findall(MAIN + "sheetData/" + MAIN + "row"):
                values = {}
                if row.get("hidden") in ("1", "true"):
                    hidden_rows.add(int(row.attrib["r"]))
                for cell in row.findall(MAIN + "c"):
                    address = cell.get("r", "")
                    match = ADDRESS.fullmatch(address)
                    if not match or address in seen or str(row.get("r")) != match.group(2):
                        raise Review("Адреса на листе «" + name + "» неоднозначны.")
                    seen.add(address)
                    total += 1
                    if total > 12_000:
                        raise Review("В книге больше 12 000 ячеек. Разделите её для сверки.")
                    source = coordinate(name, address)
                    if cell.find(MAIN + "f") is not None:
                        raise Review("Ячейка " + source + " содержит формулу. Сохраните статические значения.")
                    v = cell.findtext(MAIN + "v", "")
                    kind = cell.get("t", "n")
                    if kind == "s":
                        if not v.isdecimal() or int(v) >= len(shared):
                            raise Review("Не удалось прочитать текст " + source + ".")
                        v = shared[int(v)]
                    elif kind == "inlineStr":
                        v = text(cell.find(MAIN + "is"))
                    if not v:
                        continue
                    if len(v) > 1000:
                        raise Review("Содержимое " + source + " превышает предел просмотра.")
                    style = int(cell.get("s", "0"))
                    if style < 0 or style >= len(formats):
                        raise Review("Неизвестен формат " + source + ".")
                    values[match.group(1)] = (address, v.strip(), kind, formats[style])
                if values:
                    number = int(row.attrib["r"])
                    if number in rows:
                        raise Review("Номер строки повторяется на листе «" + name + "».")
                    rows[number] = values
            if rows:
                populated.append(name)
            for number, values in rows.items():
                columns = {}
                for col, (_, value, kind, _) in values.items():
                    key = unicodedata.normalize("NFKC", " ".join(value.casefold().split()))
                    for field, aliases in HEADERS.items():
                        if kind in ("s", "inlineStr", "str") and key in aliases:
                            if field in columns:
                                raise Review("Заголовок повторяется в " + coordinate(name, col + str(number)) + ".")
                            columns[field] = col
                if len(columns) == len(HEADERS):
                    if sheet.get("state", "visible") != "visible":
                        raise Review("Таблица позиций находится на скрытом листе «" + name + "».")
                    used = [column_index(c) for c in columns.values()]
                    if any(n >= number for n in hidden_rows if n in rows) or any(a <= c <= b for a, b in hidden_columns for c in used):
                        raise Review("Строка или столбец таблицы позиций скрыты на листе «" + name + "».")
                    for region in merged:
                        lo, _, hi = region.partition(":")
                        start, end = ADDRESS.fullmatch(lo), ADDRESS.fullmatch(hi or lo)
                        if not start or not end:
                            raise Review("Не удалось проверить диапазон объединённых ячеек.")
                        if int(end[2]) >= number and int(start[2]) <= max(rows) and any(column_index(start[1]) <= c <= column_index(end[1]) for c in used):
                            raise Review("В таблице позиций объединены ячейки " + coordinate(name, region) + ".")
                    candidates.append((name, number, columns, rows, hidden_rows, hidden_columns, merged))
        for name in names:
            if name.endswith(".rels"):
                if any(r.get("TargetMode") == "External" for r in xml(archive, name)):
                    raise Review("В книге есть внешняя ссылка. Используйте копию со статическими значениями.")
        if len(candidates) > 1:
            addresses = [coordinate(s, cols["title"] + str(n)) for s, n, cols, *_ in candidates[:4]]
            raise Review("Несколько таблиц позиций: " + ", ".join(addresses) + ". Разделите книгу.")
        if not candidates:
            raise Review("Не найдена одна строка заголовков «Наименование», «Количество», «Ед. изм.».")
        sheet, header, cols, rows, hidden_rows, hidden_columns, merged = candidates[0]
        items = []
        invoice = any(re.match(r"^сч[её]т(?:\s|№|$)", row[min(row, key=column_index)][1], re.I)
                      for n, row in rows.items() if n < header)
        footer = []
        for n in sorted(rows):
            if n <= header:
                continue
            values = rows[n]
            if invoice:
                cells = [values[c] for c in sorted(values, key=column_index)]
                label = " ".join(cells[0][1].split())
                if re.match(r"^(?:итого к оплате|всего к оплате|в том числе ндс|ндс сверх|без ндс)(?:\s|:|$)", label, re.I):
                    if any(lo <= column_index(c) <= hi for c in values for lo, hi in hidden_columns):
                        raise Review("Сумма или налог скрыты в строке " + str(n) + ".")
                    if len(footer) >= 8:
                        raise Review("Слишком много итоговых строк для одного счёта.")
                    footer.append(cells)
                    continue
                if footer:
                    raise Review("После итогов обнаружена дополнительная строка " + str(n) + ". Разделите документы.")
            record = {"row": n}
            for field, col in cols.items():
                address = col + str(n)
                if col not in values:
                    raise Review("Пустая ячейка " + coordinate(sheet, address) + " в строке позиции.")
                _, value, kind, fmt = values[col]
                if field == "quantity":
                    if kind not in ("n", "s", "inlineStr", "str") or not re.fullmatch(r"\d{1,15}([.,]\d{1,8})?", value):
                        raise Review("Количество в " + coordinate(sheet, address) + " не является однозначным положительным числом.")
                    if kind != "n" and re.fullmatch(r"[1-9]\d{0,2}[.,]\d{3}", value):
                        raise Review("У количества в " + coordinate(sheet, address) + " неоднозначен разделитель. Запишите значение числом.")
                    if kind == "n" and fmt not in ("0", "1", "2", "3", "4", "37", "38", "39", "40"):
                        raise Review("Проверьте числовой формат количества в " + coordinate(sheet, address) + ".")
                    if Decimal(value.replace(",", ".")) <= 0:
                        raise Review("Количество в " + coordinate(sheet, address) + " должно быть больше нуля.")
                elif kind not in ("s", "inlineStr", "str") or not value:
                    raise Review("Нужен текст в " + coordinate(sheet, address) + ".")
                record[field] = {"address": address, "value": value}
                if field == "quantity":
                    record[field]["decimal"] = str(Decimal(value.replace(",", ".")))
            items.append(record)
            if len(items) > 200:
                raise Review("В таблице больше 200 позиций. Разделите книгу для сверки.")
        if not items:
            raise Review("Под заголовками на листе «" + sheet + "» нет позиций.")
        book = {"format": "xlsx", "sheets": sheets, "sheet": sheet, "headerRow": header, "rows": items}
        prefix = []
        for n, values in rows.items():
            for col, (address, value, _, _) in values.items():
                if DOCUMENT_TITLE.match(value) and (n >= header or column_index(col) != min(map(column_index, values))):
                    book["routingIssue"] = "Проверьте отдельный деловой заголовок в " + coordinate(sheet, address) + "."
                    break
            if "routingIssue" in book:
                break
        for n in sorted(rows):
            if n >= header:
                break
            values = rows[n]
            if n in hidden_rows or any(lo <= column_index(c) <= hi for c in values for lo, hi in hidden_columns):
                book["routingIssue"] = "Среди реквизитов есть скрытая строка или столбец."
                break
            cells = [{"address": values[c][0], "value": values[c][1]} for c in sorted(values, key=column_index)]
            if len(prefix) >= 40 or len(cells) > 12 or sum(len(c["value"]) for c in cells) > 1000:
                book["routingIssue"] = "Заголовок книги слишком велик для однозначной классификации."
                break
            prefix.append(cells)
        if len(populated) > 1:
            book["routingIssue"] = "Заполнены несколько листов. Подтвердите, что они относятся к одному документу."
        book["headingRows"] = prefix
        if invoice and not book.get("routingIssue") and sum(bool(DOCUMENT_TITLE.match(row[0]["value"])) for row in prefix) == 1:
            try:
                book["money"] = invoice_money(sheet, header, rows, items, footer, hidden_columns, merged)
            except Review as issue:
                book["money"] = {"issue": str(issue), "evidence": []}
        return book


try:
    result = workbook(sys.argv[1])
except Review as error:
    result = {"reason": str(error)}
except (OSError, TypeError, ValueError, KeyError, IndexError, InvalidOperation, RuntimeError, ET.ParseError, zipfile.BadZipFile):
    result = {"reason": "Не удалось прочитать книгу XLSX. Проверьте формат и защиту паролем."}
sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
