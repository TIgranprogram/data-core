# C309. Сверка артикула 001245

Рабочий Data Core, штатный `api.sh prod GET`. Сверены ответы списков и карточек. Рабочие записи читались без изменений.

| GET | Результат |
| --- | --- |
| `/api/stock/items?search=001245` | 1 строка. `article` и `supplierArticle` точно равны `001245`. |
| `/api/supply/catalog/items?search=001245&view=all` | 1 строка `kind=material`. `article` и `materialArticle` точно равны `001245`. Поле `supplierId` пустое. |
| `/api/supply/catalog/items?materialId=<ID>` | 0 отдельных предложений по найденному материалу. |
| `/api/supply/supplier-items?search=001245` | 0 предложений по поиску артикула. |
| `/api/supply/requests?search=001245` | 0 заявок по поиску артикула. |
| `/api/supply/requests?materialId=<ID>` | 0 заявок по найденному материалу. |

Обе строки с артикулом указывают на один и тот же `materialId`. Детальные GET склада и каталога по найденным ID вернули карточки. В этих ответах заполненного `productUrl` нет. Связанных заявок и предложений, по которым можно было бы проверить наличие ссылки, в выдаче нет.
