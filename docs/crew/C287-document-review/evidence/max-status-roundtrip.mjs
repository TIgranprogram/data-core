// Рабочие HTTP-маршруты на отдельной пустой базе. Все счета и организации учебные.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';

await withTestApp(async (origin, db, credentials) => {
  const auth = await fetch(origin + '/api/auth/login', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({username:credentials.TEST_ADMIN_USERNAME, password:credentials.TEST_ADMIN_PASSWORD}),
  });
  assert.equal(auth.status,200);
  const { access } = await auth.json();
  const request = async (route, body, status = 200) => {
    const res = await fetch(origin + '/api/supply/' + route, {
      method: body ? 'POST' : 'GET', headers: {Authorization:'Bearer ' + access,'Content-Type':'application/json'},
      ...(body && {body:JSON.stringify(body)}),
    });
    assert.equal(res.status,status,route + ' ' + await res.clone().text());
    return res.json();
  };
  const orgs = db.collection('organizations');
  const supplier = await orgs.insertOne({name:'Поставщик проверки MAX',inn:'7707083893',type:['supplier'],deletedAt:null});
  const payer = await orgs.insertOne({name:'Покупатель проверки MAX',inn:'7736050003',isOurCompany:true,deletedAt:null});
  const effects = () => Promise.all(['supplyinvoicepayments','stockmovements','storageitems','expenses','photos']
    .map(name => db.collection(name).countDocuments()));
  const before = await effects();
  const invoice = (no, appearedAt) => {
    const hash = createHash('sha256').update('Учебный оригинал ' + no).digest('hex');
    return { sourceKey:hash,sourceSha256:hash,appearedAt,no,date:'2026-10-01',gross:150,
      supplierId:String(supplier.insertedId),payerCompanyId:String(payer.insertedId),currency:'RUB',vatMode:'none',
      lines:[{rowKey:'1',title:'Опора учебная',unit:'шт',qty:3,unitPrice:50,amount:150}] };
  };
  const history = invoice('УЧ-МАКС-1','2026-11-30T20:59:59Z');
  const next = invoice('УЧ-МАКС-2','2026-11-30T21:00:00Z');
  const historical = await request('invoices/max-intake',history);
  const future = await request('invoices/max-intake',next);
  assert.equal(historical.stage,'received_direct');
  assert.equal(historical.receivedDate,'2026-11-30');
  assert.equal(future.stage,'awaiting_receipt');
  assert.equal((await request('invoices/max-intake',history)).invoiceId,historical.invoiceId);
  const other = await request('invoices/' + future.invoiceId);
  const { lines, ...confirmation } = history;
  confirmation.expectedVersion = other.version;
  confirmation.expectedLines = other.requests.map(row => ({ id:row.id,title:row.title,qty:row.qty,unit:row.unit,priceHint:row.priceHint,
    sourceUnitPrice:lines[0].unitPrice,sourceLineAmount:lines[0].amount }));
  await request('invoices/' + future.invoiceId + '/max-confirmation',confirmation,409);
  for (const [status, expected] of [['ordered',[]],['paid',[future.invoiceId]],['received',[historical.invoiceId]]]) {
    const rows = await request('requests?status=' + status);
    assert.deepEqual(rows.items.map(row => String(row.invoiceId)).sort(),expected);
    assert.equal(rows.total,expected.length);
  }
  assert.equal(await db.collection('supplyinvoices').countDocuments(),2);
  assert.equal(await db.collection('supplyrequests').countDocuments(),2);
  assert.deepEqual(await effects(),before);
  console.log('Два счёта с одной датой на документе попали в разные колонки по времени их появления в MAX. Полночь по Москве, повтор, конфликт идентичности и остатки проверены.');
});
