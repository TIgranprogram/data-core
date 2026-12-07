"""Выгрузка листа каталога: python backend/scripts/export-product-catalog.py [путь.xlsx]."""
import json
import re
import sys
from pathlib import Path

from openpyxl import load_workbook


def extract(sheet):
    rows = iter(sheet.values)
    headers = next(rows)
    columns = [headers.index(title) for title in
               ("Тип оборудования", "Наименование группы изделий", "№ группы изделий", "Артикул", "Наименование")]
    products, groups, skus = [], {}, set()
    for line, row in enumerate(rows, 2):
        section, group, number, sku, name = (str(row[c]).strip() if row[c] is not None else "" for c in columns)
        if not any((section, group, number, sku, name)):
            continue
        if not section or not group or not re.fullmatch(r"[0-9]{2}", number):
            raise ValueError(f"Строка {line}: неполная классификация")
        identity = {"type": section, "group": group, "groupNo": number}
        if groups.setdefault(number, identity) != identity:
            raise ValueError(f"Строка {line}: конфликт группы {number}")
        if not sku and not name:
            continue
        if not sku or not name or sku in skus:
            raise ValueError(f"Строка {line}: проверьте артикул и название")
        skus.add(sku)
        products.append({"sku": sku, "name": name, **identity})
    return products, list(groups.values())


if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else r"\\Nas\пко\Каталог оборудования СпортИН-ЮГ.xlsx"
    book = load_workbook(path, data_only=True, read_only=True)
    try:
        products, groups = extract(book["Перечень изделий 2026"])
    finally:
        book.close()
    folder = Path(__file__).resolve().parent
    encode = lambda x: json.dumps(x, ensure_ascii=False, indent=2) + "\n"
    (folder / "catalog-excel.json").write_text(encode(products), encoding="utf-8")
    (folder.parent / "pwa/sections/products/catalog-groups.mjs").write_text(
        "// Сгенерировано из Excel через backend/scripts/export-product-catalog.py.\nexport const catalogGroups = "
        + encode(groups).rstrip() + ";\n", encoding="utf-8")
    print(f"Групп {len(groups)}, изделий {len(products)}")
