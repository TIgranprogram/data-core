import request from 'supertest';
import express from 'express';
import { createServer } from 'http';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { promises as fs } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';
import { Types, mongo as driver } from 'mongoose';
import sharp from 'sharp';
import { safeUploadPath } from '../../src/common/uploads/safe-path';
import { createTestApp } from '../setup/test-db';
import { TEST_ADMIN_PASSWORD, authHeader } from '../setup/admin.fixture';

it('учебные опоры: локальный клиент Inventor, импорт, повтор и открытие карточки', async () => {
  const run = promisify(execFile);
  const out = process.env.C173_OUTPUT!;
  const mongo = new URL(process.env.MONGO_URI!);
  const database = 'datacore-test-c173-cad';
  if (mongo.hostname !== '127.0.0.1' || mongo.pathname !== '/' + database || process.env.MONGO_DB_TEST !== database || !process.env.UPLOAD_DIR || !out) throw Error('Нужна отдельная локальная среда');
  // Новая временная Mongo; даже ошибка настройки контейнера не очистит чужую базу.
  const { MongoClient } = driver;
  const probe = await MongoClient.connect(mongo.toString());
  try { expect(await probe.db(database).listCollections().toArray()).toEqual([]); } finally { await probe.close(); }
  const ctx = await createTestApp({strictValidation:true, preserveDatabase:true});
  const site = createServer();
  try {
    const app = ctx.app, db = ctx.connection.db!;
    const routes = express();
    routes.use('/app', express.static(join(process.cwd(),'pwa')));
    routes.use('/uploads', express.static(process.env.UPLOAD_DIR!));
    routes.use(app.getHttpAdapter().getInstance());
    site.on('request',routes);
    await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));
    const port = (site.address() as import('net').AddressInfo).port;
    const origin = 'http://127.0.0.1:' + port;
    const http = request(origin);
    const login = await http.post('/api/auth/login').send({username:'admin',password:TEST_ADMIN_PASSWORD}).expect(200);
    const session = {user:login.body.user,access:login.body.access,refresh:login.headers['set-cookie'][0].split(';')[0].split('=')[1]};
    const auth = authHeader(session.access);
    const key = (await http.post('/api/desktop/pairing-keys').set(auth).send({label:'Учебный CAD C173',apiBaseUrl:origin}).expect(201)).body.apiKey;
    expect(key.startsWith('kppd_')).toBe(true);
    const install = (await db.collection('dict_values').insertOne({dict:'passportInstall',code:'CONCRETE_POSTS',name:'Учебное бетонирование',deletedAt:null})).insertedId;
    const name = 'Учебные опоры C173', number = '173';
    const p = (await db.collection('products').insertOne({sku:'C173-SYNTHETIC',name,passportDefaults:{installationTypeId:install},deletedAt:null})).insertedId;
    const old = new Types.ObjectId(), filename = 'previous.png';
    await fs.mkdir(process.env.UPLOAD_DIR!,{recursive:true});
    await sharp({create:{width:32,height:40,channels:3,background:'#759db1'}}).png().toFile(join(process.env.UPLOAD_DIR!,filename));
    await db.collection('photos').insertOne({_id:old,storageUrl:'/uploads/'+filename,mimeType:'image/png',deletedAt:null});
    const id = (await db.collection('productpassports').insertOne({productId:p,installationTypeId:install,name,status:'issued',revision:1,passportNumber:number,images:[{kind:'overview',photoId:old}],deletedAt:null})).insertedId;
    const {stdout} = await run('dotnet',[process.env.C173_DLL!,out,String(port)],{env:{...process.env,C173_TEST_KEY:key},timeout:450000});
    const target = (await fs.readFile(join(out,'target.txt'),'utf8')).trim();
    expect(target).toBe(origin+'/app/#passports?open='+id);
    const repeat = await fs.readFile(join(out,'repeat.txt'),'utf8');
    expect(repeat).toContain('Лишние редакции не созданы');
    const repeatRoute = repeat.split(/\r?\n/)[0];
    expect(repeatRoute).toBe(new URL(target).hash);
    const stored = (await db.collection('productpassports').findOne({_id:id}))!;
    expect(stored).toMatchObject({revision:2,passportNumber:number,foundationSupportCount:2});
    expect(stored.revisions).toHaveLength(1);
    expect(stored.revisions[0].data.images[0].photoId.toString()).toBe(old.toString());
    const names:Record<string,string>={overview:'01_Общий вид.png',dimensions:'02_Габаритные размеры.png',foundation:'04_Бетонирование.png',holes:'05_Разметка ям.png'};
    const manifest:Record<string,string>={};
    for (const [kind,file] of Object.entries(names)) {
      const link = stored.images.find((i:{kind:string})=>i.kind===kind);
      const photo = await db.collection('photos').findOne({_id:link.photoId});
      const expected = await fs.readFile(join(out,file));
      expect(await fs.readFile(safeUploadPath(photo!.storageUrl)!)).toEqual(expected);
      manifest[kind] = createHash('sha256').update(expected).digest('hex');
    }
    const browser = await require(process.env.C173_PLAYWRIGHT!).chromium.launch({executablePath:process.env.C173_BROWSER!,headless:true,args:['--disable-background-networking']});
    try {
      const page = await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce'});
      await page.route('**/*',(r:any)=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      await page.addInitScript((s:typeof session)=>{
        sessionStorage.setItem('dca_user',JSON.stringify(s.user));
        sessionStorage.setItem('dca_access',s.access);
        sessionStorage.setItem('dca_refresh',s.refresh);
      },session);
      const opened = page.waitForResponse((r:any)=>new URL(r.url()).pathname==='/api/passports/'+id && r.status()===200);
      await page.goto(origin+'/app/'+repeatRoute);
      await opened;
      await page.getByText(name,{exact:false}).first().waitFor({state:'visible',timeout:15000});
      await page.getByText('версия 2',{exact:true}).waitFor({state:'visible'});
      await page.screenshot({path:join(out,'card.png'),animations:'disabled'});
      // Повторный импорт двумя действующими экземплярами, затем только пропущенными.
      const second = new Types.ObjectId();
      await db.collection('productpassports').insertOne({...stored,_id:second,passportNumber:'174'});
      const importPath='/api/products/'+p+'/passport-import';
      const choose = async () => {
        const contextToken = (await http.get(importPath+'-context').set(auth).expect(200)).body.contextToken;
        const result = (await http.post(importPath).set(auth).send({contextToken,supportCount:2,
          images:stored.images.map((i:{kind:string;photoId:Types.ObjectId})=>({kind:i.kind,photoId:String(i.photoId)})),
          confirmed:{installationTypeId:String(install)}}).expect(200)).body;
        expect(result.status).toBe('unchanged');
        const route = (await run('dotnet',[process.env.C173_DLL!,'route',String(port),String(p),contextToken,JSON.stringify(result)],
          {env:{...process.env,C173_TEST_KEY:key},timeout:30000})).stdout.trim();
        return {route,skipped:result.skipped.length};
      };
      const many=await choose();
      expect(many.route).toContain('Паспорт № 173');
      expect(many.route).toContain('Паспорт № 174');
      expect(many.route).toContain('TARGET #passports?open='+second);
      await db.collection('productpassports').updateOne({_id:second},{$set:{status:'annulled'}});
      await db.collection('productpassports').updateOne({_id:id},{$set:{printFile:{name:'Учебное вложение.pdf'}}});
      const none=await choose();
      expect(none).toEqual({route:'TARGET #products?templateFor='+p,skipped:2});
      await fs.writeFile(join(out,'observations.json'),JSON.stringify({native:stdout.trim(),target:new URL(target).hash,number,revision:stored.revision,oldVersions:stored.revisions.length,unchanged:true,repeatRoute,multiple:many.route,none:none.route,pngSha256:manifest,browserNameVisible:name},null,2)+'\n');
    } finally { await browser.close(); }
  } finally {site.closeAllConnections(); site.close(); await ctx.cleanup();}
},520000);
