import importlib.util
from pathlib import Path
import json
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("register", Path(__file__).with_name("max-register.py"))
register = importlib.util.module_from_spec(spec)
spec.loader.exec_module(register)


def parse(*text):
    return register.details([("стр. 1", t) for t in text])


class RegisterTest(unittest.TestCase):
    def test_evidence_and_duplicate_sum(self):
        result = parse("Счет на оплату № Сч 23-100 от 14.09.2026г.",
                       "Всего к оплате: 5 232,20", "Всего наименований 2, на сумму 5 232,20 руб.")
        self.assertEqual(result[:3], ("Сч 23-100", "14.09.2026", "5 232,20 RUB"))
        self.assertEqual(result[-1], [])

    def test_no_bank_accounts_or_sum_without_invoice(self):
        self.assertEqual(parse("Корр. счет № 30101810745374525104", "Всего к оплате: 80")[:3], ("", "", ""))

    def test_other_totals_do_not_imply_gross(self):
        header = "Счёт № 43 от 30 ноября 2026 г."
        for lines in [("Итого: 2 100,00",), ("Итого к оплате: 3 50",),
                      ("Всего к оплате: 1200", "Всего к оплате: 1300")]:
            self.assertEqual(parse(header, *lines)[2], "")

    def test_site_full_exact_key_and_ambiguity(self):
        candidate = dict(id="first", no="00‐А-07/2", date="2026-11-30", currency="RUB", amount=1493.50)
        variants = [candidate, {**candidate,"id":"second"},
                    {**candidate,"id":"rounding","amount":1493.501},
                    {**candidate,"id":"usd","currency":"USD"},
                    {**candidate,"id":"short","no":"А-07/2"},
                    {**candidate,"id":"different_day","date":"2026-11-29"}]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / ".intake").mkdir()
            (root / ".intake/max-existing-invoices.json").write_text(json.dumps({"items":variants}))
            lookup, note = register.site_candidates(root)
        invoice = parse("Счёт № 00-А-07/2 от 30 ноября 2026 г.", "Всего к оплате: 1 493,50 руб.")
        self.assertEqual(len(lookup[register.local_site_key(invoice)]), 2)
        self.assertIsNone(register.local_site_key(parse("Счёт № 00-А-07/2 от 30 ноября 2026 г.", "Всего к оплате: 1493,50")))
        self.assertIsNone(register.local_site_key(parse("Счёт № 00-А-07/2 от 30 ноября 2026 г.", "К оплате: 1493,50 USD")))
        self.assertEqual(register.local_site_key(invoice), register.local_site_key(parse(
            "Счёт № 00-А-07/2 от 30 ноября 2026 г.", "Сумма к оплате (руб.): 1493,50")))

    def test_links_and_notes_are_escaped(self):
        line, valid = register.row_html("<script>", "abc", None, [], [{"kind":"nearby", "text":"<img>", "group":"A"}],
                                        ("","","",[],["Нет оригинала"]), False)
        self.assertFalse(valid)
        self.assertNotIn("<script>",line)
        self.assertIn("&lt;img&gt;",line)


if __name__ == "__main__":
    unittest.main()
