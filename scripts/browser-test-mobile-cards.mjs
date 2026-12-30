// Zabezpečený lokálny Chromium smoke test mobilného katalógu, bez zápisu do Supabase.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
import {chromium} from 'playwright';

const root=process.cwd();
const mime={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8',
 '.mjs':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8',
 '.json':'application/json','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png',
 '.svg':'image/svg+xml'};
const server=createServer((req,res)=>{
 try{
  const target=new URL(req.url,'http://localhost');
  const path=resolve(root,'.'+decodeURIComponent(target.pathname)+(target.pathname.endsWith('/')?'index.html':''));
  if(path!==root&&!path.startsWith(root+sep))throw Error('Forbidden');
  const bytes=readFileSync(path);
  res.writeHead(200,{'content-type':mime[extname(path)]||'application/octet-stream'});
  res.end(bytes);
 }catch{res.writeHead(404);res.end('Not found');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
const errors=[];
try{
 browser=await chromium.launch({
  headless:true,
  args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']
 });
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true});
 page.on('pageerror',error=>errors.push(error.message));
 // Test nesmie pracovať so skutočným cloudovým katalógom a nezapisuje do cloudu.
 await page.route(/\/rest\/v1\/site_content(?:\?|$)/,route=>route.fulfill({
  status:200,contentType:'application/json',
  headers:{'access-control-allow-origin':'*','access-control-allow-methods':'GET,OPTIONS',
   'access-control-allow-headers':'apikey,authorization,accept,content-type,x-client-info'},
  body:'[]'
 }));
 await page.goto('http://127.0.0.1:'+server.address().port+'/',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>typeof window.switchSection==='function',{timeout:35000});
 const hero=page.locator('#homeHero');
 await hero.waitFor({state:'visible'});
 assert.equal((await hero.locator('h1').innerText()).trim(),'Zberateľské semená paradajok');
 const heroImage=await hero.locator('.hero-media img').evaluate(img=>({loaded:img.complete&&img.naturalWidth>0,width:img.getBoundingClientRect().width,right:img.getBoundingClientRect().right}));
 assert.ok(heroImage.loaded,'Homepage hero photo did not load.');
 assert.ok(heroImage.right<=390,'Homepage hero image overflows the 390px viewport: '+JSON.stringify(heroImage));
 console.log('Homepage hero: headline, real photo and 390px mobile layout verified.');
 await page.evaluate(()=>window.switchSection('paradajky'));
 const grid=page.locator('[data-section-grid="paradajky"]');
 await grid.locator('.variety-card').first().waitFor({state:'visible',timeout:35000});
 const advancedFilters=page.locator('.advanced-filter-details').first();
 assert.equal(await advancedFilters.count(),1,'Advanced filters disclosure is missing.');
 assert.equal(await advancedFilters.locator('.enhanced-filters').isVisible(),false,'Advanced filters should start collapsed.');
 await advancedFilters.locator('summary').click();
 assert.equal(await advancedFilters.locator('.enhanced-filters').isVisible(),true,'Advanced filters did not expand.');
 await advancedFilters.locator('summary').click();
 assert.equal(await advancedFilters.locator('.enhanced-filters').isVisible(),false,'Advanced filters did not collapse.');
 console.log('Catalogue: primary filters stay visible and advanced filters expand/collapse correctly.');

 async function verifyNavAlignment(width) {
  const measurements=await page.evaluate(()=>{
    const elements=[...document.querySelectorAll('#mainNavLinks > li > button, #mainNavLinks > li > a')];
    const generator=elements.find(el=>el.matches('a[href="/3d/"]'));
    if(!generator)throw Error('3D generator navigation anchor missing.');
    const gen=generator.getBoundingClientRect();
    const others=elements.filter(el=>el!==generator).map(el=>{
      const r=el.getBoundingClientRect();
      return {label:el.textContent,top:r.top,height:r.height,center:r.top+r.height/2};
    });
    return {generator:{top:gen.top,height:gen.height,center:gen.top+gen.height/2},
      others,display:getComputedStyle(generator).display};
  });
  assert.ok(measurements.others.length>=3,'Too few navigation items: '+JSON.stringify(measurements));
  assert.ok(['flex','inline-flex'].includes(measurements.display), 'Navigation link needs a flex box: '+JSON.stringify(measurements));
  for(const item of measurements.others){
    assert.ok(Math.abs(item.center-measurements.generator.center)<=1,
       'At '+width+'px navigation 3D link not vertically aligned with '+item.label+': '+JSON.stringify(measurements));
    assert.ok(Math.abs(item.height-measurements.generator.height)<=1,
       'At '+width+'px navigation item height differs for '+item.label+': '+JSON.stringify(measurements));
  }
  console.log('Navigation '+width+'px: 3D anchor shares row and vertical center with '+measurements.others.length+' menu buttons.');
 }
 await verifyNavAlignment(390);
 async function measure(width){
  await page.setViewportSize({width,height:844});
  const result=await grid.evaluate(el=>{
   const cards=[...el.querySelectorAll('.variety-card')];
   const c0=cards[0],c1=cards[1];
   if(!c0||!c1)throw Error('Katalóg nemá dve viditeľné karty.');
   const rect=c0.getBoundingClientRect(),other=c1.getBoundingClientRect();
   const image=c0.querySelector('.card-img-placeholder').getBoundingClientRect();
   const add=c0.querySelector('.btn-select')?.getBoundingClientRect();
   const three=c0.querySelector('.marker-3d-card')?.getBoundingClientRect();
   const compare=c0.querySelector('.enhanced-compare-btn')?.getBoundingClientRect();
   const quantity=c0.querySelector('.quantity-selector')?.getBoundingClientRect();
   const gridrect=el.getBoundingClientRect();
   return {
    columns:getComputedStyle(el).gridTemplateColumns,
    width:rect.width,height:rect.height,
    imageHeight:image.height,gridWidth:gridrect.width,
    gridRight:gridrect.right,viewportWidth:innerWidth,
    twoAcross:Math.abs(other.y-rect.y)<3 && other.x>rect.x,
    hasDescription:getComputedStyle(c0.querySelector('p.info')).display!=='none',
    hasThree:!!three,hasCompare:!!compare,
    buttonsFit:!!add&&add.left>=rect.left-2&&add.right<=rect.right+2,
    quantityFit:!!quantity&&quantity.left>=rect.left-2&&quantity.right<=rect.right+2,
    overlayFit:!three||three.left>=rect.left-2&&three.right<=rect.right+2,
    compareFit:!compare||compare.left>=rect.left-2&&compare.right<=rect.right+2
   };
  });
  assert.ok(result.twoAcross,'At '+width+'px cards should be on same row: '+JSON.stringify(result));
  assert.ok(result.width<220,'Oversized card at '+width+'px: '+JSON.stringify(result));
  assert.ok(result.imageHeight<=158,'Oversized photo at '+width+'px: '+JSON.stringify(result));
  assert.ok(!result.hasDescription,'Catalog summary should be in detail at '+width+'px');
  assert.ok(result.buttonsFit&&result.quantityFit&&result.overlayFit&&result.compareFit,
   'Buttons overflow card at '+width+'px: '+JSON.stringify(result));
  assert.ok(result.gridRight<=result.viewportWidth+2,'Horizontal grid overflow: '+JSON.stringify(result));
  console.log('Mobile '+width+'px: 2-column cards '+result.width.toFixed(0)+'×'+result.height.toFixed(0)+'px, photo '+result.imageHeight.toFixed(0)+'px');
 }
 await measure(390);
 await measure(320);
 await verifyNavAlignment(320);
 await page.setViewportSize({width:390,height:844});
 // Karta zostala funkčná: +/- a pridanie do výberu.
 const first=grid.locator('.variety-card').first();
 const input=first.locator('.qty-input');
 const original=Number(await input.inputValue());
 await first.locator('.qty-btn').last().click();
 assert.equal(Number(await input.inputValue()),original+1,'Nefunguje tlačidlo +');
 await first.locator('.qty-btn').first().click();
 assert.equal(Number(await input.inputValue()),original,'Nefunguje tlačidlo -');
 await first.locator('.btn-select').click();
 await page.waitForFunction(()=>document.querySelector('[data-section-grid="paradajky"] .variety-card')?.classList.contains('in-selection'));
 assert.equal(await first.locator('.card-selection-indicator').isVisible(),true);
 // Karta otvára detail so všetkými vlastnosťami aj po skrytí stručného opisu.
 await first.locator('h3 a').click();
 assert.equal(await page.locator('#productDetailOverlay').getAttribute('aria-hidden'),'false');
 assert.ok((await page.locator('#detailDescription').textContent()).trim().length>0);
 await page.locator('#detailClose').click();

 // Zákazník vidí len pôvodný opis zo Supabase, nie odstránené dlhé texty.
 await page.evaluate(()=>window.HERBA_CATALOGUE.open('Ildi'));
 assert.ok((await page.locator('#detailDescription').textContent()).trim().length>0,
  'Pôvodný opis Ildi sa nesmie stratiť.');
 assert.equal(await page.locator('#detailResearched').count(),0,
  'Zrušená sekcia s dlhými externými textami sa nesmie vrátiť.');
 await page.locator('#detailClose').click();
 console.log('Variety detail: original Ildi text retained, unwanted research block absent.');

 // Pripravujeme smie byť na verejnej stránke neaktívne.
 assert.equal(await page.locator('#draftsOverlay').getAttribute('aria-hidden'),'true');
 assert.equal(await page.locator('#openDraftsButton').isVisible(),false);

 // Reálny scenár: zákazník vyberie 30 odrôd, obnoví stránku a nič nestratí.
 const cartNames=await page.evaluate(()=>
   varietyDatabase.filter(item=>!item.hidden && Number(item.stock)>0).slice(0,30).map(item=>item.name));
 assert.equal(cartNames.length,30,'Testovací katalóg neobsahuje 30 dostupných odrôd.');
 await page.evaluate(names=>{
   for(const name of names) addVarietyQuantityToForm(name,1);
 },cartNames);
 let cart=await page.evaluate(()=>JSON.parse(localStorage.getItem('herba_cart_v1')||'[]'));
 assert.equal(cart.length,30,'30 odrôd sa neuložilo do lokálneho výberu.');
 assert.ok(cart.every(item=>Object.keys(item).sort().join(',')==='name,quantity'),
   'Lokálne úložisko nesmie obsahovať ceny, sklad ani osobné údaje.');
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('#clearSavedCartButton')?.hidden===false);
 cart=await page.evaluate(()=>JSON.parse(localStorage.getItem('herba_cart_v1')||'[]'));
 assert.equal(cart.length,30,'Po obnovení sa výber 30 odrôd stratil.');
 const checked=await page.locator('#formTomatoSelector input[type="checkbox"]:checked').count();
 assert.equal(checked,30,'Po obnovení chýbajú označené odrody.');
 console.log('Saved cart: 30 distinct varieties survive page reload.');

 // Zákazník nemôže obnoviť skrytú/vypredanú/neexistujúcu odrodu ani nadlimitný počet.
 const stock=await page.evaluate(name=>Number(varietyDatabase.find(item=>item.name===name).stock),cartNames[0]);
 await page.evaluate(name=>{
   localStorage.setItem('herba_cart_v1',JSON.stringify([
      {name,quantity:9999},{name:'Neexistujúca súkromná odroda',quantity:5}
   ]));
 },cartNames[0]);
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('#clearSavedCartButton')?.hidden===false);
 cart=await page.evaluate(()=>JSON.parse(localStorage.getItem('herba_cart_v1')||'[]'));
 assert.deepEqual(cart,[{name:cartNames[0],quantity:Math.floor(stock)}],
   'Obnova musí zohľadniť súčasný sklad a odstrániť neprístupné odrody.');
 console.log('Saved cart: stock cap and invisible-item filtering verified.');

 // Samotné otvorenie ďakovnej stránky nesmie zmazať nedokončený dopyt.
 const origin='http://127.0.0.1:'+server.address().port;
 await page.goto(origin+'/dakujeme.html',{waitUntil:'domcontentloaded'});
 assert.ok(await page.evaluate(()=>localStorage.getItem('herba_cart_v1')),
   'Priame otvorenie ďakovnej stránky zmazalo rozpracovaný výber.');
 await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('#clearSavedCartButton')?.hidden===false);
 await page.evaluate(()=>switchSection('paradajky'));
 await page.locator('#clearSavedCartButton').click();
 assert.equal(await page.evaluate(()=>localStorage.getItem('herba_cart_v1')),null,
   'Tlačidlo Vymazať celý výber musí odstrániť lokálne uložené balenia.');
 assert.equal(await page.locator('#formTomatoSelector input[type="checkbox"]:checked').count(),0);
 console.log('Saved cart: manual clear and direct thank-you visit verified.');

 // Bez poslania e-mailu tretej strane otestuj prechod platného dopytu
 // cez overenie formulára a lokálnu ďakovnú stránku.
 const submitted=await page.evaluate(name=>{
   addVarietyQuantityToForm(name,1);
   farmSettings.email='test@example.com';
   let prevented=false;
   const form=document.getElementById('contactForm');
   form.reportValidity=()=>true;
   sendInquiry=function(){sessionStorage.setItem('herba_inquiry_pending_v1',String(Date.now()));};
   const accepted=handleFormSubmit({preventDefault(){prevented=true;}});
   return {accepted,prevented,pending:sessionStorage.getItem('herba_inquiry_pending_v1')};
 },cartNames[0]);
 assert.equal(submitted.accepted,true);
 assert.equal(submitted.prevented,true);
 assert.ok(Number(submitted.pending)>0);
 await page.goto(origin+'/dakujeme.html',{waitUntil:'domcontentloaded'});
 assert.equal(await page.evaluate(()=>localStorage.getItem('herba_cart_v1')),null,
   'Po simulovanom úspešnom návrate z formulára sa má vyčistiť anonymný výber.');
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('herba_inquiry_pending_v1')),null);
 console.log('Form flow: validation and thank-you cleanup verified without contacting FormSubmit.');
 // Návrat tlačidlom Späť nesmie znova oživiť vymazaný výber z bfcache.
 await page.goBack({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('#formTomatoSelector input[type="checkbox"]'));
 assert.equal(await page.locator('#formTomatoSelector input[type="checkbox"]:checked').count(),0,
   'Back/forward cache obnovila výber aj po návrate z úspešného dopytu.');
 console.log('History back: no stale selection after thank-you page.');

 // Desktop sa nemení na dve úzke karty.
 await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>typeof window.switchSection==='function');
 await page.evaluate(()=>window.switchSection('paradajky'));
 await grid.locator('.variety-card').first().waitFor({state:'visible'});
 await page.setViewportSize({width:1280,height:900});
 await verifyNavAlignment(1280);
 const desktop=await grid.evaluate(el=>{
  const cards=[...el.querySelectorAll('.variety-card')].slice(0,4);
  return cards.map(c=>({x:c.getBoundingClientRect().x,y:c.getBoundingClientRect().y,width:c.getBoundingClientRect().width,
   image:c.querySelector('.card-img-placeholder').getBoundingClientRect().height}));
 });
 assert.ok(desktop[1].x>desktop[0].x && desktop[2].x>desktop[1].x,'Desktop grid layout broken: '+JSON.stringify(desktop));
 assert.ok(desktop[0].image>=185,'Desktop image changed unexpectedly.');
 console.log('Desktop: grid remains multi-column with '+desktop[0].image+'px photos.');

 // Interaktívny test v skutočnom Chromiu. Meníme len lokálne údaje mock katalógu.
 const growthCases=await page.evaluate(()=>{
  const items=varietyDatabase.filter(v=>v.section==='paradajky'&&!v.hidden).slice(0,3);
  if(items.length!==3)throw Error('Chýbajú tri odrody na test rastu');
  const habits=['Indeterminantná','Determinantná','Polodeterminantná'];
  items.forEach((v,i)=>{v.growthHabit=habits[i]});
  renderVarietyGridForSection('paradajky');
  renderFilterChipsForSection('paradajky');
  return items.map((v,i)=>({name:v.name,growth:habits[i]}));
 });
 const growthBar=page.locator('#growthChips_paradajky');
 for(const row of growthCases){
  await growthBar.getByRole('button',{name:row.growth,exact:true}).click();
  const visible=await grid.locator('.variety-card').evaluateAll(cards=>
   cards.filter(c=>getComputedStyle(c).display!=='none')
    .map(c=>({name:c.dataset.name,growth:c.dataset.growth})));
  const habit=row.growth.toLocaleLowerCase('sk');
  assert.ok(visible.length,'Filter '+row.growth+' neukazuje žiadnu odrodu');
  assert.ok(visible.every(c=>c.growth===habit),'Filter mieša typy '+row.growth+': '+JSON.stringify(visible));
  assert.ok(visible.some(c=>c.name===row.name),'Zvolený rast nenašiel vzorovú odrodu');
  for(const other of growthCases.filter(c=>c.name!==row.name))
   assert.ok(!visible.some(c=>c.name===other.name),'Cudzí rast zostal viditeľný');
  assert.equal(await growthBar.locator('button[aria-pressed="true"]').count(),1);
 }
 await growthBar.getByRole('button',{name:'Všetky',exact:true}).click();
 assert.ok(await grid.locator('.variety-card:visible').count()>=3,'Všetky neobnovili odrody');
 console.log('Growth filter in Chromium: only matching habit visible for each chip.');


 // Admin workflow v izolovanom prehliadači so simulovanými súkromnými konceptmi.
 // Neodosielame žiadne autentifikačné požiadavky ani zmeny do Supabase.
 await page.evaluate(()=>{
   adminAuthenticated=true;
   cloudDatabaseReady=true;
   document.body.classList.add('admin-mode');
   window.__draftEdits=[];
   window.HERBA_DRAFTS={
     async load(){return true;},
     entries(){return [{id:'test-draft-001',content:{
       name:'Rozpracovaná skúšobná odroda',section:'pripravujeme',hidden:true,
       type:'Neurčené',color:'Neurčená',info:'Zatiaľ iba vlastný koncept',stock:0
     }}]},
     readiness(){return ['fotografia','opis'];},
     edit(id){window.__draftEdits.push(id);return true;}
   };
 });
 assert.equal(await page.evaluate(()=>window.HERBA_IMPROVEMENTS.dashboardOpen()),true);
 assert.ok(await page.locator('#enhancedDashboardOverlay').isVisible());
 await page.selectOption('#enhancedDashboardScope','drafts');
 await page.waitForFunction(()=>document.querySelector('#enhancedDashboardCount')?.textContent==='Zobrazených 1 z 1 odrôd');
 assert.ok(await page.locator('#enhancedDashboardRows').getByText('Rozpracovaná skúšobná odroda').isVisible());
 assert.equal(await page.locator('#enhancedDashboardRows tr').count(),1);
 await page.locator('#enhancedDashboardRows tr').getByRole('button',{name:/Upraviť/}).click();
 assert.deepEqual(await page.evaluate(()=>window.__draftEdits),['test-draft-001']);
 assert.equal(await page.locator('#enhancedDashboardOverlay').getAttribute('aria-hidden'),'true');
 assert.equal(await page.evaluate(()=>window.HERBA_IMPROVEMENTS.dashboardOpen()),true);
 await page.selectOption('#enhancedDashboardScope','published');
 await page.waitForFunction(()=>document.querySelectorAll('#enhancedDashboardRows tr').length>20);
 assert.ok(!(await page.locator('#enhancedDashboardRows').getByText('Rozpracovaná skúšobná odroda').count()));
 await page.locator('#enhancedDashboardClose').click();
 console.log('Admin overview: public / private drafts switch works without database writes.');

 // 3D štítky sa spustia zo samostatného označenia v hromadných operáciách.
 assert.equal(await page.evaluate(()=>window.HERBA_BULK.open()),true);
 const checks=page.locator('#bulkVarietyList input[type="checkbox"]');
 assert.ok(await checks.count()>=3);
 for(let i=0;i<3;i++)await checks.nth(i).check();
 const batchNames=await page.evaluate(()=>window.HERBA_BULK.selectedMarkerNames());
 assert.equal(batchNames.length,3);
 assert.equal(await page.locator('#bulkGenerateMarkers').isEnabled(),true);
 await page.route('**/3d/?vyber=1',route=>route.fulfill({
   status:200,contentType:'text/html;charset=utf-8',
   body:'<!doctype html><html lang="sk"><body><pre id="receivedNames"></pre><script>document.querySelector("#receivedNames").textContent=sessionStorage.getItem("herba_3d_names_v1")||"";</script></body></html>'
 }));
 await page.locator('#bulkGenerateMarkers').click();
 await page.waitForURL(/\/3d\/\?vyber=1/);
 assert.deepEqual(JSON.parse(await page.locator('#receivedNames').textContent()),batchNames);
 console.log('Bulk 3D: selected names transferred to generator route without cloud writes.');

 if(errors.length)console.log('Noncritical page console errors:',errors.slice(0,4));
}finally{
 await browser?.close();
 await new Promise(resolve=>server.close(resolve));
}
