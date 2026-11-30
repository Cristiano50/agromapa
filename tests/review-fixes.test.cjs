const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8');
const section=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
test('financial permission denies unknown, downgraded and revoked cloud roles',()=>{
 const c=vm.createContext({});vm.runInContext(section('function canSeeFinance','function renderFin'),c);
 for(const f of [{cloud:true},{cloud:true,_role:'viewer'},{cloud:true,_role:'agronomist'},{cloud:true,_role:'owner',_accessDenied:true}]) assert.equal(c.canSeeFinance(f),false);
 for(const f of [{cloud:false},{cloud:true,_role:'owner'},{cloud:true,_role:'admin'},{cloud:true,_role:'manager'}]) assert.equal(c.canSeeFinance(f),true);
});
test('farm switch leaves draft and current property intact until saved or cancelled',()=>{
 const select={},S={farmId:'A'},dirtyForms=new Set(['formFin']);let saves=0;
 const c=vm.createContext({$:()=>select,S,dirtyForms,editingOpId:null,editingFinId:null,FOLHA:null,toast(){},opResetForm(){},finResetForm(){},save(){saves++},refreshAll(){},fitFarm(){}});
 vm.runInContext(section("$('#farmSel').onchange=","$('#formFarm').onsubmit="),c);
 select.onchange({target:{value:'B'}});assert.equal(S.farmId,'A');assert.equal(saves,0);
 dirtyForms.clear();c.editingOpId='editing-A';select.onchange({target:{value:'B'}});assert.equal(S.farmId,'A');
 c.editingOpId=null;select.onchange({target:{value:'B'}});assert.equal(S.farmId,'B');assert.equal(saves,1);
});
test('rain points never add other fields or invalid measurements',()=>{
 const c=vm.createContext({});vm.runInContext(section('function rainAtPoint','function renderDashboard'),c);
 const rows=[{date:'2026-11-30',areaId:'A',mm:20},{date:'2026-11-30',areaId:'B',mm:20},{date:'2026-11-30',areaId:'A',mm:5},{date:'2026-11-30',areaId:'A',mm:-5},{date:'2026-11-30',mm:9}];
 assert.equal(c.rainAtPoint(rows,'A')['2026-11-30'],25);assert.equal(c.rainAtPoint(rows,'B')['2026-11-30'],20);assert.equal(c.rainAtPoint(rows,'')['2026-11-30'],9);
});
test('failed weather refresh preserves both farms and always releases refresh control',async()=>{
 const button={},S={alerts:{items:[{areaId:'A',title:'Rain'},{areaId:'B',title:'Wind'}],at:10,v2:true},forecast:{}};
 const c=vm.createContext({$:()=>button,A:()=>[{id:'A',name:'A',pts:[]}],navigator:{onLine:true},S,centroid:()=>({lat:1,lng:2}),fetchForecast:async()=>{throw Error('timeout')},save(){},renderAlerts(){},renderClimateCharts(){},renderDashboard(){},toast(){}});
 vm.runInContext(section('async function refreshAlerts','/* alertas do clima'),c);
 await c.refreshAlerts();await c.refreshAlerts();
 assert.equal(S.alerts.items.filter(x=>x.title==='Previsão indisponível').length,1);
 assert.ok(S.alerts.items.some(x=>x.areaId==='B'&&x.title==='Wind'));assert.ok(S.alerts.items.some(x=>x.areaId==='A'&&x.title==='Rain'));
 assert.equal(S.alerts.at,10);assert.equal(button.disabled,false);
});
test('forecast uses bounded request helper rather than an unbounded fetch',async()=>{
 let timeout;const c=vm.createContext({requestWithTimeout:async(u,o,read,ms)=>{timeout=ms;return read({ok:true,json:async()=>({valid:true})})}});
 vm.runInContext(section('async function fetchForecast','function deltaT'),c);assert.equal((await c.fetchForecast({lat:1,lng:2})).valid,true);assert.equal(timeout,15000);
});
