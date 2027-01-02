import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext,Script} from 'node:vm';
import test from 'node:test';

const html=readFileSync('index.html','utf8');
const code=readFileSync('site-enhancements.js','utf8');
const css=readFileSync('site-enhancements.css','utf8');
const inline=[...html.matchAll(/<script(?![^>]*\btype=["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(x=>x[1]).filter(Boolean).join('\n');

function makeEnvironment() {
    const nodes=new Map();
    const doc={
        body:{classList:{contains:()=>false}},
        addEventListener(){},
        querySelectorAll(){return []},
        querySelector(){return null},
        getElementById(id){return nodes.get(id)||null},
        createElement(){return {dataset:{},style:{},children:[],setAttribute(){},addEventListener(){},append(...x){this.children.push(...x)},appendChild(x){this.children.push(x)},textContent:''}},
        activeElement:{focus(){}}
    };
    const window={HERBA_CONFIG:{}};
    const context=createContext({window,document:doc,console:{warn(){},error(){},info(){}},
        localStorage:{getItem(){return null}},setTimeout(){},alert(){},confirm(){return true}});
    runInContext(inline,context);
    runInContext(code,context);
    return {context,doc,window,nodes};
}

test('dashboard statistics are based on actual record fields and never mutate source',()=>{
    const env=makeEnvironment();
    const sample=[
        {name:'A',section:'paradajky',type:'Cherry',color:'Červená',weight:'15-25 g',
            info:'Kvalitná odroda',seedsPerPack:'10 ks',price:'1.5',stock:2,img:'https://example.test/a.jpg',hidden:false},
        {name:'B',section:'paradajky',type:'',color:'',weight:'',info:'',seedsPerPack:'10 ks',price:'1.2',
            stock:0,img:'',hidden:false},
        {name:'C',section:'paradajky',type:'Indeterminantná',color:'žltá',weight:'80g',
            info:'Opis',seedsPerPack:'10 ks',price:'1.3',stock:1,img:'',gallery:['https://example.test/b.jpg'],hidden:true}
    ];
    const before=JSON.stringify(sample);
    const d=env.window.HERBA_IMPROVEMENTS.diagnostics(sample);
    assert.deepEqual({...d},{total:3,visible:2,hidden:1,noPhoto:1,incomplete:1,shortDescription:2,soldOut:1,stock:3});
    assert.equal(JSON.stringify(sample),before);
});


test('redakčný prehľad rozpozná krátke verejné opisy bez zmeny Supabase dát',()=>{
    const {context,doc,window}=makeEnvironment();
    const input=[
      {name:'Krátka',section:'paradajky',info:'Krátky opis',hidden:false,stock:2},
      {name:'Dlhá',section:'paradajky',info:'X'.repeat(190),hidden:false,stock:1},
      {name:'Skrytá',section:'paradajky',info:'Chýba',hidden:true,stock:1}
    ];
    const before=JSON.stringify(input);
    runInContext('varietyDatabase = '+JSON.stringify(input),context);
    const d=window.HERBA_IMPROVEMENTS.diagnostics(input);
    assert.equal(d.shortDescription,1);
    const status={value:'short-description'}, search={value:''};
    const rows={children:[],replaceChildren(){this.children=[]},appendChild(el){this.children.push(el)}};
    const count={textContent:''};
    doc.getElementById=id=>({
      enhancedDashboardStatus:status,
      enhancedDashboardSearch:search,
      enhancedDashboardRows:rows,
      enhancedDashboardCount:count
    }[id]||null);
    window.HERBA_IMPROVEMENTS.dashboardFilter();
    assert.equal(rows.children.length,1);
    assert.equal(count.textContent,'Zobrazených 1 z 3 odrôd');
    assert.equal(JSON.stringify(input),before);
    assert.match(html,/value="short-description"/);
});

test('size filtering uses approximate range midpoint without fabricating mass',()=>{
    const {window}=makeEnvironment();
    const {grams,weightMatches}=window.HERBA_IMPROVEMENTS;
    assert.equal(grams('15–25g'),20);
    assert.equal(grams('1,2 kg'),1200);
    assert.ok(Number.isNaN(grams('neurčená')));
    assert.equal(weightMatches('15–25 g','small'),true);
    assert.equal(weightMatches('120–200 g','large'),true);
    assert.equal(weightMatches('10g','giant'),false);
    assert.equal(weightMatches('neznáma','small'),false);
});

test('yellow and orange, dark and striped color descriptions match their category labels',()=>{
    const {window}=makeEnvironment();
    const matches=window.HERBA_IMPROVEMENTS.colorMatches;
    assert.equal(matches('Oranžová', 'žltá'),true);
    assert.equal(matches('Žltá', 'žltá'),true);
    assert.equal(matches('Tmavofialová', 'čierna'),true);
    assert.equal(matches('Červeno-žltá pásikavá', 'pásikavá'),true);
    assert.equal(matches('Červená', 'žltá'),false);
});

test('comparison keeps a maximum of three distinct names and can remove one',()=>{
    const {context,window}=makeEnvironment();
    const names=Array.from(runInContext('varietyDatabase.slice(0,4).map(v=>v.name)',context));
    for (let i=0;i<3;i++) assert.equal(window.HERBA_IMPROVEMENTS.toggleCompare(names[i]),true);
    assert.equal(window.HERBA_IMPROVEMENTS.toggleCompare(names[3]),false);
    assert.deepEqual(Array.from(window.HERBA_IMPROVEMENTS.selected()),names.slice(0,3));
    assert.equal(window.HERBA_IMPROVEMENTS.toggleCompare(names[1]),true);
    assert.equal(window.HERBA_IMPROVEMENTS.selected().length,2);
    window.HERBA_IMPROVEMENTS.resetCompare();
    assert.equal(window.HERBA_IMPROVEMENTS.selected().length,0);
});

test('dashboard is gated behind administrator authentication',()=>{
    const env=makeEnvironment();
    assert.equal(env.window.HERBA_IMPROVEMENTS.dashboardOpen(),false);
});

test('price, availability and alphabetical sorting change only presentation',()=>{
    const env=makeEnvironment(),{doc,nodes,window}=env;
    const makeCard=(name,price,weight,stock,originalOrder)=>{
        return {dataset:{name,price:String(price),weight:String(weight),weightText:String(weight)+'g',
            stock:String(stock),originalOrder:String(originalOrder),hidden:'false',hasPhoto:'true',
            search:name.toLocaleLowerCase('sk'),type:'cherry',color:'červená'},
            style:{}};
    };
    const cards=[makeCard('Zulu',2.5,15,0,0),makeCard('Ábel',1.5,100,2,1),
        makeCard('Beta',1.9,50,1,2)];
    const grid={
        querySelectorAll(){return cards.slice()},
        appendChild(card){const i=cards.indexOf(card);if(i>=0)cards.splice(i,1);cards.push(card)}
    };
    const controls={
        'searchInput_paradajky':{value:''},
        'filterAvailability_paradajky':{value:'stock'},
        'filterWeight_paradajky':{value:'all'},
        'filterSort_paradajky':{value:'price-asc'},
        'filterCount_paradajky':{textContent:''}
    };
    doc.querySelector=s=>s.includes('paradajky')?grid:null;
    doc.getElementById=id=>controls[id]||null;
    window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
    assert.equal(cards.find(c=>c.dataset.name==='Zulu').style.display,'none');
    assert.deepEqual(cards.map(c=>c.dataset.name),['Ábel','Beta','Zulu']);
    assert.equal(controls.filterCount_paradajky.textContent,'Zobrazených 2 z 2 odrôd');
    controls.filterAvailability_paradajky.value='all';
    controls.filterSort_paradajky.value='default';
    window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
    assert.deepEqual(cards.map(c=>c.dataset.name),['Zulu','Ábel','Beta']);
});

test('rastové tlačidlá filtrujú presne bez miešania typov',()=>{
 const {doc,nodes,window}=makeEnvironment();
 const cards=['indeterminantná','determinantná','polodeterminantná'].map((growth,i)=>({
  dataset:{name:String(i),growth,price:'1.5',weight:'50',weightText:'50 g',
   stock:'2',originalOrder:String(i),hidden:'false',hasPhoto:'false',
   search:String(i),type:'cherry',color:'červená'},style:{}
 }));
 const grid={querySelectorAll(){return cards.slice()},appendChild(){}};
 nodes.set('growthChips_paradajky',{dataset:{selectedGrowth:'all'}});
 nodes.set('filterAvailability_paradajky',{value:'all'});
 nodes.set('filterWeight_paradajky',{value:'all'});
 nodes.set('filterSort_paradajky',{value:'default'});
 nodes.set('searchInput_paradajky',{value:''});
 nodes.set('filterCount_paradajky',{textContent:''});
 doc.querySelector=s=>s.includes('data-section-grid')?grid:null;
 for(const type of ['indeterminantná','determinantná','polodeterminantná']){
  nodes.get('growthChips_paradajky').dataset.selectedGrowth=type;
  window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
  assert.deepEqual(cards.filter(c=>c.style.display!=='none').map(c=>c.dataset.growth),[type]);
  assert.equal(nodes.get('filterCount_paradajky').textContent,'Zobrazených 1 z 1 odrôd');
 }
 nodes.get('growthChips_paradajky').dataset.selectedGrowth='all';
 window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
 assert.equal(cards.filter(c=>c.style.display!=='none').length,3);
});

test('catalogue optimization renders only the active section initially',()=>{
    assert.doesNotThrow(()=>new Script(code));
    assert.match(html,/if \(sec\.id === currentActiveSection\) renderVarietyGridForSection\(sec\.id\)/);
    assert.match(html,/grid\.dataset\.rendered !== 'true'/);
    assert.match(html,/grid\.dataset\.rendered = 'true'/);
    assert.match(html,/loading="lazy" decoding="async"/);
    assert.match(css,/content-visibility:auto/);
    assert.match(html,/id="enhancedDashboardOverlay"/);
    assert.match(html,/id="enhancedCompareOverlay"/);
    assert.match(html,/site-enhancements\.js/);
});


test('a re-rendered catalogue grid keeps the chosen sort and stable grids are not reordered again', () => {
    const {doc, window} = makeEnvironment();
    const controls = {
        searchInput_paradajky: {value: ''},
        filterAvailability_paradajky: {value: 'all'},
        filterWeight_paradajky: {value: 'all'},
        filterSort_paradajky: {value: 'name'},
        filterCount_paradajky: {textContent: ''}
    };
    const makeGrid = names => {
        const cards = names.map((name, i) => ({
            dataset: {
                name, price: '1.5', weight: '20', weightText: '20g',
                stock: '2', originalOrder: String(i), hidden: 'false',
                hasPhoto: 'false', search: name.toLocaleLowerCase('sk'),
                type: 'cherry', color: 'červená'
            },
            style: {}
        }));
        let moves = 0;
        const grid = {
            querySelectorAll() { return cards.slice(); },
            appendChild(card) {
                moves++;
                const i = cards.indexOf(card);
                if (i >= 0) cards.splice(i, 1);
                cards.push(card);
            }
        };
        return {grid, cards, moves: () => moves};
    };
    let current = makeGrid(['Zulu', 'Ábel']);
    doc.querySelector = selector => selector.includes('paradajky') ? current.grid : null;
    doc.getElementById = id => controls[id] || null;

    window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
    assert.deepEqual(current.cards.map(card => card.dataset.name), ['Ábel', 'Zulu']);
    const initialMoves = current.moves();
    window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
    assert.equal(current.moves(), initialMoves, 'An unchanged grid should not move its cards');

    current = makeGrid(['Zulu', 'Beta', 'Ábel']);
    window.HERBA_IMPROVEMENTS.applyFilters('paradajky');
    assert.deepEqual(current.cards.map(card => card.dataset.name), ['Ábel', 'Beta', 'Zulu']);
    assert.equal(controls.filterCount_paradajky.textContent, 'Zobrazených 3 z 3 odrôd');
});
