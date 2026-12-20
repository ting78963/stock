// Synthetic fixtures only. Runs the scanner and archive paths without network access.
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
function part(a,b){
  const i=html.indexOf(a),j=html.indexOf(b,i);
  assert.ok(i>=0&&j>i,a);
  return html.slice(i,j);
}
const friday='2026-12-18', observed='2026-12-19T16:15:16.000Z'; // Sunday 00:15 Taipei
const dates=Array.from({length:100},(_,i)=>new Date(Date.parse(friday)-86400000*i))
  .filter(d=>d.getUTCDay()%6).map(d=>d.toISOString().slice(0,10)).reverse();
const rows=dates.map(date=>({date,close:100,max:101,min:99,Trading_Volume:2000000}));
function setup(){
  const data=new Map(),ui={},calls=[],files=[];
  const put=(k,v)=>data.set(k,JSON.stringify(v)),get=k=>JSON.parse(data.get(k)||'null');
  const c=vm.createContext({
    Date:class extends Date{constructor(...args){super(...(args.length?args:[observed]))}},
    localStorage:{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)},
    document:{getElementById:()=>({style:{}}),createElement:()=>({click(){}}),querySelectorAll:()=>[]},
    Blob,URL:{createObjectURL:b=>files.push(b),revokeObjectURL(){}},alert:()=>{},console,
    setTimeout:f=>f(),STOCK_MAP:{a:1},hotVolScanGeneration:0,
    shouldExcludeStock:()=>false,getStockName:x=>x,
    renderHotVolCard:(_,list)=>ui.hot=list,renderVcpSignalCard:(_,list)=>ui.vcp=list,
    renderInstitutionalWatchCard:(_,list)=>ui.inst=list,renderCloseSaveBtn(){},
    renderMktCard(){},startMktTimer(){},
    fetchRealtimeSnapshot:async()=>['3036','2382','2208'].map(stock_id=>({
      stock_id,date:friday,total_volume:4000,total_amount:50000000,change_rate:stock_id==='2208'?2:3,close:100
    })),
    fmFetchExtra:async(type,code)=>type==='TaiwanStockPrice'?
      [...rows,rows.at(-1),{date:'2026-12-19',close:500}]:
      (calls.push(code),[{date:friday,name:'Foreign_Investor',buy:2000}]),
    fetchKBar:async(code,d)=>(calls.push([code,d]),[{date:d}]),
    resolvePreviousTradingDate:async()=>dates.at(-2)
  });
  vm.runInContext([
    part('function maOf(','function analyze(raw)'),
    part('function calcKD(','function getMACDSignal('),
    part('const HOTVOL_KEY','function renderInstitutionalWatchCard('),
    part('const DAILY_SNAPSHOT_KEY','function oscBadgeHtml('),
    part('const RESEARCH_ARCHIVE_KEY','async function fetchKBar('),
    part('async function saveClosingSnapshot','function exportAllHistoryCSV'),
    part('async function loadStockDefault','const INTL_CACHE_KEY')
  ].join('\n'),c);
  return {c,get,put,ui,calls,files};
}
test('whole page parses',()=>new vm.Script(part('<script>','</script>').slice(8)));
test('3036 repeated Friday bars and refresh cannot advance Day1, Thursday breakout gives Day2',async()=>{
  for(const [day,expected] of [[friday,1],[dates.at(-2),2]]){
    const {c,put,get}=setup();
    put('vcp_breakout_track_v2',{'3036':{pivot:99,breakoutDate:day,highSinceBreak:100}});
    for(let n=0;n<2;n++){
      await c.loadHotVolStocks(true);
      const entry=get('hotvol_cache_v6').vcpSignalStocks.find(s=>s.code==='3036');
      assert.equal(entry.vcpInfo.type,expected===1?'broke':'tracking');
      assert.equal(entry.vcpInfo.dayCount??1,expected);
    }
  }
});
test('weekend observation archived on quote date, filtered and passed preserved on redownload',async()=>{
  const {c,get,put,calls,files}=setup();
  await c.loadHotVolStocks(true);
  await c.saveClosingSnapshot();
  const a=get('research_archive_v1');
  assert.deepEqual(Object.keys(a),[friday]);
  for(const saved of [a[friday],get('research_auto_v1')[friday],JSON.parse(await files[0].text())]){
    assert.equal(saved.passed.find(s=>s.code==='2382').observedAt,observed);
    assert.equal(saved.filtered.find(s=>s.code==='2208').observedAt,observed);
    assert.equal(saved.scanTime,'00:15');
  }
  assert.deepEqual(calls.filter(x=>x[0]==='2382').map(x=>x[1]),[friday,dates.at(-2)]);
  put('hotvol_cache_v6',{noVcpStocks:[{code:'other',quoteDate:friday}]});
  await c.saveClosingSnapshot();
  assert.deepEqual(get('research_archive_v1'),a);
  assert.equal(JSON.parse(await files[1].text()).filtered[0].code,'2208');
});
test('legacy caches ignored on reopen and institutional results bound to scan',async()=>{
  const {c,ui,put,get,calls}=setup();
  put('hotvol_cache_v5',{date:'20261220',noVcpStocks:[{code:'old'}]});
  put('institutional_watch_cache_v1',{date:'20261220',results:['old']});
  await c.loadStockDefault();
  assert.deepEqual(ui,{});
  await c.loadHotVolStocks(true);
  await c.loadInstitutionalWatchCard(false);
  assert.deepEqual(calls,['3036','2382']);
  delete ui.hot;delete ui.inst;
  await c.loadStockDefault();
  assert.equal(ui.hot[1].code,'2382');
  assert.equal(ui.inst[1].code,'2382');
  put('hotvol_cache_v6',{...get('hotvol_cache_v6'),observedAt:'later'});
  delete ui.inst;await c.loadStockDefault();
  assert.equal(ui.inst,undefined);
});
test('weekend cannot evict a real date or inflate counts; backup remains',()=>{
  const {c,put,get}=setup();
  const map=Object.fromEntries([...dates.slice(-20),'2026-12-19'].map(d=>[d,[{code:'2382'}]]));
  put('daily_snapshot_history_v1',map);
  for(let n=0;n<2;n++)c.updateMonthlyCount([{code:'2382',quoteDate:friday,observedAt:observed}]);
  assert.equal(c.getMonthlyCountFor('2382'),20);
  assert.deepEqual(Object.keys(get('daily_snapshot_history_v1')),dates.slice(-20));
  assert.deepEqual(JSON.parse(get('research_date_backup_v1').daily_snapshot_history_v1),map);
});
test('Monday intraday selects previous Friday; never mix quote dates',()=>{
  const {c,put}=setup();
  put('hotvol_cache_v6',{noVcpStocks:[{quoteDate:'2026-12-21'}]});
  put('hotvol_cache_previous_v6',{noVcpStocks:[{quoteDate:friday},{quoteDate:dates.at(-2)}]});
  const source=c.closingSource({},c.marketClock(new Date('2026-12-21T02:00Z')));
  assert.equal(source.date,friday);assert.equal(source.passed.length,1);
});
test('retroactive Day2 requires a distinct price and volume breakout without a stored track',async()=>{
  const {c,get}=setup();
  c.fmFetchExtra=async()=>[...rows.slice(0,-2),{...rows.at(-2),close:102,Trading_Volume:3000000},rows.at(-1),rows.at(-1)];
  await c.loadHotVolStocks(true);
  const s=get('hotvol_cache_v6').vcpSignalStocks.find(s=>s.code==='3036');
  assert.deepEqual(s.vcpTradingDates,['2026-12-17',friday]);
  assert.equal(s.vcpInfo.dayCount,2);
});
test('selection boundaries: amount, volume, volume ratio, change and MA20',async()=>{
  const {c,get}=setup();
  const changes=[{}, {total_amount:49999999},{total_volume:3999},{change_rate:0},
    {change_rate:2.99},{close:99},{total_volume:4499},{total_volume:4500}];
  c.fetchRealtimeSnapshot=async()=>changes.map((change,i)=>({
    stock_id:String(i),date:friday,total_volume:4000,total_amount:50000000,change_rate:3,close:100,...change
  }));
  c.fmFetchExtra=async(_,id)=>Number(id)<6?rows:rows.map(s=>({...s,Trading_Volume:3000000}));
  await c.loadHotVolStocks(true);
  const scan=get('hotvol_cache_v6');
  assert.deepEqual(scan.noVcpStocks.map(s=>s.code),['0','7']);
  assert.deepEqual(scan.filteredOutStocks.map(s=>s.code),['4','5']);
});
test('no valid source or storage failure cannot create a false successful download',async()=>{
  const {c,put,files,get}=setup();
  put('hotvol_cache_v6',{noVcpStocks:[{quoteDate:'2026-12-19'},{quoteDate:'2026-12-21'}]});
  await c.saveClosingSnapshot();
  put('hotvol_cache_v6',{noVcpStocks:[{quoteDate:friday}]});
  c.localStorage.setItem=()=>{throw Error('quota')};
  await c.saveClosingSnapshot();
  assert.equal(get('research_archive_v1'),null);
  assert.equal(files.length,0);
});
