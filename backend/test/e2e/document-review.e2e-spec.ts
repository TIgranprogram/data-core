import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { DesktopPairingKeyService } from '../../src/modules/desktop/desktop-pairing-key.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const url = '/api/supply/document-review';
const original = (label: string) => ({ source: 'max', sourceKey: createHash('sha256').update(label).digest('hex'),
  kind: 'invoice', reason: 'payment', supplier: 'Учебный (А)', order: 'Д-10', number: '17' });
const command = (items: {id: string; revision: number}[], reason = 'receipt') =>
  ({ requestId: randomUUID(), items: items.map(({id,revision}) => ({id,revision})), reason, note: 'Сверено оператором' });

describe('C287: разбор документов снабжения', () => {
  let ctx: TestContext | undefined;
  let admin: string, owner: string, other: string;
  const http = () => request(ctx!.app.getHttpServer());
  const send = (who: string, path: string, data: object) => http().post(url + path).set(authHeader(who)).send(data);
  const list = (who: string, query: object = {}) => http().get(url + '/cases').set(authHeader(who)).query(query);
  const user = async (role: string) => {
    const login = {username: 'review-' + randomUUID(), password: 'Synthetic-review-123'};
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...login, role }).expect(201);
    return (await http().post('/api/auth/login').send(login).expect(200)).body.access;
  };
  const counts = async () => Promise.all(['supplyrequests','supplyinvoices','supplyinvoicepayments','stockmovements','storageitems','expenses']
    .map(name => ctx!.connection.collection(name).countDocuments({})));
  beforeAll(async () => {
    ctx = await createTestApp({strictValidation:true});
    admin = (await loginAsAdmin(ctx.app)).access;
    owner = await user('manager');
    other = await user('manager');
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('повтор загрузки, уточнение и возврат сохраняют один исходник, квитанции и учётные итоги', async () => {
    const before = await counts();
    const input = original('повтор');
    const created = await Promise.all([send(owner,'/cases',input).expect(200), send(owner,'/cases',input).expect(200)]);
    const card = created[0].body;
    expect(created[1].body.id).toBe(card.id);
    expect(card).toMatchObject({...input,revision:1});
    expect(card).not.toHaveProperty('owner');
    const decision = command([card], 'reviewed');
    const result = (await send(owner,'/route',decision).expect(200)).body;
    expect(result).toEqual({requestId:decision.requestId,items:[{id:card.id,revision:2,reason:'reviewed'}]});
    const retry = (await send(owner,'/cases',input).expect(200)).body;
    expect(retry).toMatchObject({id:card.id,revision:2,reason:'reviewed',note:decision.note});
    await send(owner,'/cases',{...input,reason:'identify'}).expect(409);
    const reopened = command([retry], 'allocation');
    await send(owner,'/route',reopened).expect(200);
    expect((await send(owner,'/route',decision).expect(200)).body).toEqual(result);
    await send(owner,'/route',{...decision,note:'Другое решение'}).expect(409);
    const journal = await ctx!.connection.collection('supplydocumentreviewdecisions').findOne({requestId:decision.requestId});
    expect(journal).toMatchObject({actor:expect.any(String),createdAt:expect.any(Date),note:decision.note,items:[{id:card.id,previousReason:'payment',reason:'reviewed'}]});
    expect(await counts()).toEqual(before);
  });

  it('посторонний ключ, отсутствие раздела/денег и универсальные таблицы не дают доступ', async () => {
    const input = original('владелец');
    const mine = (await send(owner,'/cases',input).expect(200)).body;
    expect((await list(other).expect(200)).body.items).toEqual([]);
    const separate = (await send(other,'/cases',input).expect(200)).body;
    expect(separate.id).not.toBe(mine.id);
    await send(other,'/route',command([mine])).expect(409);
    await send(admin,'/route',command([mine])).expect(200);
    const me = (await http().get('/api/auth/me').set(authHeader(admin)).expect(200)).body;
    const { apiKey } = await ctx!.app.get(DesktopPairingKeyService).issue(me, {label:'c287',scope:{access:'full'}} as never);
    const roleToken = async (label: string, appSections: string[], money: boolean) => {
      const r = await http().post('/api/roles').set(authHeader(admin)).send({label, baseRole:'manager',appSections,money}).expect(201);
      return user(r.body.name);
    };
    for (const token of [apiKey, await roleToken('Без денег', ['requests'], false), await roleToken('Без снабжения', ['stock'], true)]) {
      await list(token).expect(403);
      await send(token,'/cases',input).expect(403);
      await send(token,'/route',command([mine])).expect(403);
    }
    await http().get(url+'/cases').expect(401);
    for (const name of ['supplydocumentreviewcases','supplydocumentreviewdecisions']) {
      await http().get('/api/admin/collections/'+name+'/docs').set(authHeader(admin)).expect(409);
      await http().get('/api/admin/collections/'+name).set(authHeader(admin)).expect(409);
    }
  });

  it('список фильтрует буквальные подстроки и проверяет контракт и даты', async () => {
    const input = {...original('фильтр'), source:'pult', date:'2024-02-29'};
    const card = (await send(owner,'/cases',input).expect(200)).body;
    const result = (await list(owner,{reason:'payment', source:'pult',supplier:'(а)',order:'д-1',page:1,limit:1}).expect(200)).body;
    expect(result).toEqual({items:[card],total:1,page:1,limit:1});
    expect((await list(owner,{supplier:'.*'}).expect(200)).body.total).toBe(0);
    expect((await list(owner,{source:'pult',page:2,limit:1}).expect(200)).body.items).toEqual([]);
    for (const fields of [{source:'web'},{reason:'reviewed'},{date:'2026-02-30'},{sourceKey:'1'},{number:null},{supplier:'   '},{paid:true}]) {
      await send(owner,'/cases',{...input,...fields}).expect(400);
    }
    await list(owner,{ignore:'yes'}).expect(400);
    await list(owner,{limit:201}).expect(400);
    const fromMax = original('оригинал из двух групп');
    const single = (await send(owner,'/cases',{...fromMax,sourceGroups:['sportin-yug']}).expect(200)).body;
    await send(owner,'/route',command([single],'reviewed')).expect(200);
    const both = (await send(owner,'/cases',{...fromMax,sourceGroups:['sportstroyug']}).expect(200)).body;
    expect(both.id).toBe(single.id);
    expect(both.reason).toBe('reviewed');
    expect(both.sourceGroups.sort()).toEqual(['sportin-yug','sportstroyug']);
    expect((await list(owner,{sourceGroup:'sportstroyug'}).expect(200)).body.total).toBe(1);
    await send(owner,'/cases',{...input,sourceGroups:['sportin-yug']}).expect(400);
    const cmd = command([card]);
    for (const fields of [{items:[]},{items:[...cmd.items,...cmd.items]},{items:[[]]},{items:[null]},{note:'  '},{reason:'paid'},{requestId:'invalid'}]) {
      await send(owner,'/route',{...cmd,...fields}).expect(400);
    }
  });

  it('две конкурирующие пачки принимают одно решение, сбой откатывает ранее изменённую строку', async () => {
    const a = (await send(owner,'/cases',original('гонка-1')).expect(200)).body;
    const b = (await send(owner,'/cases',original('гонка-2')).expect(200)).body;
    const [first, last] = [a,b].sort((x,y) => x.id.localeCompare(y.id));
    await send(owner,'/route',command([first,{...last,revision:8}])).expect(409);
    const same = command([first,last]);
    const replies = await Promise.all([send(owner,'/route',same), send(owner,'/route',{...same,items:[...same.items].reverse()})]);
    expect(replies.map(r=>r.status)).toEqual([200,200]);
    expect(replies[0].body).toEqual(replies[1].body);
    const variants = await Promise.all(['identify','conflict'].map(reason => send(owner,'/route',command(replies[0].body.items,reason))));
    expect(variants.map(r=>r.status).sort()).toEqual([200,409]);
    const current = (await list(owner).expect(200)).body.items.filter((r: {id:string}) => r.id===a.id || r.id===b.id);
    expect(current).toHaveLength(2);
    expect(current[0].reason).toBe(current[1].reason);
    expect(current.map((r:{revision:number})=>r.revision)).toEqual([3,3]);
  });

  it('история доступна владельцу и администратору, в пачке видна только запрошенная карточка', async () => {
    const card = (await send(owner,'/cases',original('история')).expect(200)).body;
    const foreign = (await send(other,'/cases',{...original('история другого'),reason:'duplicate'}).expect(200)).body;
    const history = (token: string, id: string, query: object = {}) =>
      http().get(url+'/cases/'+id+'/history').set(authHeader(token)).query(query);
    const me = (await http().get('/api/auth/me').set(authHeader(owner)).expect(200)).body;
    const first = command([card, foreign], 'allocation');
    await send(admin,'/route',first).expect(200);
    const second = command([{id:card.id,revision:2}], 'reviewed');
    await send(owner,'/route',second).expect(200);
    const latest = (await history(owner,card.id,{limit:1}).expect(200)).body;
    expect(latest).toMatchObject({page:1,limit:1,total:2,items:[{by:me.username,previousReason:'allocation',reason:'reviewed',revision:3,note:second.note}]});
    expect(Date.parse(latest.items[0].changedAt)).toBeGreaterThan(0);
    const earlier = (await history(admin,card.id,{limit:1,page:2}).expect(200)).body;
    expect(earlier.items).toHaveLength(1);
    expect(earlier.items[0]).toMatchObject({previousReason:'payment',reason:'allocation',revision:2,note:first.note});
    expect(earlier.items[0]).not.toHaveProperty('items');
    expect(JSON.stringify(earlier)).not.toContain(foreign.id);
    await history(other,card.id).expect(404);
    await history(admin,'wrong').expect(404);
    await history(admin,'000000000000000000000000').expect(404);
  });
});
