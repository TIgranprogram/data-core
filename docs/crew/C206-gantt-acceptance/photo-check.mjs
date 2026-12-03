import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import {findBrowser} from '../../../tools/browser-path.mjs';
const root=new URL('../../../backend/pwa/',import.meta.url), output=new URL('./photo-proof/',import.meta.url);
const origin='http://gantt.test', pkgPhoto='/uploads/fixture-canopy-thumb.webp';
const common={orderId:'order',orderNo:'36-26',productionNo:'36',title:'Позиция',partName:'Рама',partRowId:'frame',status:'work',hours:4,workTypeId:'weld',workTypeName:'Сварка',assigneeId:'smena',hue:1,rev:1,deadline:'2026-12-10',start:'2026-12-02',end:'2026-12-04'};
const bars=[
 {...common,planId:'p1',incomeId:'a',stepId:'one',productName:'Навес с боковыми панелями',photo:{thumb:pkgPhoto,url:'/uploads/fixture-canopy-large.webp'}},
 {...common,planId:'p1',incomeId:'a',stepId:'two',workTypeName:'Сборка',productName:'Навес с боковыми панелями',photo:{thumb:pkgPhoto,url:'/uploads/fixture-canopy-large.webp'}},
 {...common,planId:'p2',incomeId:'b',stepId:'three',productName:'Рама под оборудование',photo:null},
 {...common,planId:'p3',incomeId:'c',stepId:'four',productName:'Площадка сервисная',photo:{thumb:'/uploads/fixture-missing.webp',url:'/uploads/fixture-missing-lg.webp'}},
];
const people=[{id:'smena',name:'Алексей Иванов',capacityHours:8,workTypeIds:['weld']}];
const counts=[],screens=[],errors=[];await mkdir(output,{recursive:true});
const browser=await chromium.launch({executablePath:findBrowser(),headless:true});
try {
 for(const [theme,width,hash] of [['light',1440,'#work?view=gantt'],['dark',1024,'#workschedule']]){
  const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',reducedMotion:'reduce'}),page=await ctx.newPage();
  const requests=[]; page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4500);await page.clock.setFixedTime(new Date('2026-12-03T08:00:00Z'));
  const user={id:'review',username:'fixture',displayName:'Оператор',role:'manager'};
  await ctx.addInitScript(({theme,user})=>{localStorage.setItem('dc-theme',theme);sessionStorage.setItem('dca_access','fixture');sessionStorage.setItem('dca_refresh','fixture');sessionStorage.setItem('dca_user',JSON.stringify(user));},{theme,user});
  await ctx.route('**/*',async r=>{const url=new URL(r.request().url()),p=url.pathname;
   if(url.origin!==origin||r.request().method()!=='GET')return r.abort();
   if(p.startsWith('/app/')){const name=p.slice(5)||'index.html';const ct={js:'text/javascript',css:'text/css',html:'text/html',svg:'image/svg+xml',webp:'image/webp'}[name.split('.').pop()];try{return r.fulfill({contentType:ct,body:await readFile(new URL(name,root))});}catch{return r.fulfill({status:404});}}
   requests.push(p);if(p===pkgPhoto)return r.fulfill({contentType:'image/webp',body:await readFile(new URL('ui/catalog-art/categories/canopy.webp',root))});
   if(p.startsWith('/uploads/'))return r.fulfill({status:404});
   if(p==='/api/work-schedule')return r.fulfill({json:{bars,people,load:[],legend:[{name:'Сварка',workTypeId:'weld',hue:1}]}});
   if(p==='/api/auth/me')return r.fulfill({json:user});
   if(p==='/api/work-tasks/people')return r.fulfill({json:{items:people}});
   return r.fulfill({json:{items:[],total:0}});
  });
  await page.goto(origin+'/app/'+hash);
  const chart=page.locator('.k-planner'),button=name=>chart.getByRole('button',{name,exact:true});
  await chart.locator('[data-row]').first().waitFor();
  for(const [key,mode,id] of [['orders','По заказам','i:'],['people','По людям','pi:smena:']]){
   await button(mode).click();await button('Раскрыть всё').click();
   const row=n=>chart.locator('[data-row="'+id+n+'"]');await row('a').waitFor();
   const image=row('a').locator('img');await image.waitFor();
   await page.waitForFunction(()=>[...document.querySelectorAll('.k-planner img')].some(i=>i.naturalWidth>0));
   assert.ok(await image.evaluate(i=>i.naturalWidth>0));assert.ok((await image.getAttribute('src')).endsWith(pkgPhoto));
   assert.equal(await row('b').locator('img:visible').count(),0);
   await page.waitForFunction(()=>![...document.querySelectorAll('.k-planner img')].some(i=>i.src.includes('missing')&&i.getBoundingClientRect().width>0));
   assert.equal(await row('a').getByRole('button').first().getAttribute('aria-expanded'),'true');
   const bounds=await row('a').evaluate(r=>{const i=r.querySelector('img').getBoundingClientRect(),b=r.querySelector('b').getBoundingClientRect(),l=r.querySelector('.gt-label').getBoundingClientRect();return {size:i.width,inside:i.left>=l.left&&i.right<=l.right&&i.right<=b.left+1};});
   assert.ok(bounds.inside&&bounds.size>=16);
   await image.click();assert.equal(await row('a').getByRole('button').first().getAttribute('aria-expanded'),'false');await row('a').getByRole('button').first().click();
   assert.equal(await chart.locator('[data-bar]').count(),4);await button('Неделя').click();assert.equal(await chart.locator('[data-bar]').count(),4);
   const name=theme+'-'+key+'.png';await page.screenshot({path:fileURLToPath(new URL(name,output))});screens.push(name);
  }
  assert.equal(requests.includes('/uploads/fixture-canopy-large.webp'),false);
  assert.equal(requests.some(p=>/^\/api\/(products|photos|incomes)\/[^/]/.test(p)),false);
  await chart.locator('[data-bar=one]').click();await page.locator('.drawer input[name=start]').waitFor();
  assert.equal(await page.locator('.drawer input[name=start]').inputValue(),bars[0].start);
  assert.equal(await page.locator('.drawer input[name=end]').inputValue(),bars[0].end);
  counts.push({theme,width,hash,callsToSchedule:requests.filter(p=>p==='/api/work-schedule').length,detailLookups:requests.filter(p=>/^\/api\/(products|photos|incomes)\/[^/]/.test(p)).length});
  await ctx.close();
 }
 assert.deepEqual(errors,[]);await writeFile(new URL('result.json',output),JSON.stringify({result:'PASS',source:'локальная фикстура',counts,screens},null,2)+'\n');console.log('PASS',counts);
} finally {await browser.close();}