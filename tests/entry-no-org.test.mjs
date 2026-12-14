import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const directory=process.env.MAGIK_FRONTEND_STATIC;
const url=name=>pathToFileURL(path.join(directory,'assets',name)).href;
const chunk=name=>{const dir=path.join(directory,'assets');return fs.readdirSync(dir).find(file=>file.startsWith(`${name}-`)&&file.endsWith('.js'))};
const vueChunk=directory?chunk('vendor-vue-core'):null;
const runtime=directory?await import(url(vueChunk)):null;

test('installation succeeds promptly when the organization service is missing, warning instead of blocking', {skip:!runtime}, async()=>{
 const fn=name=>Object.values(runtime).find(value=>typeof value==='function'&&value.name===name);
 const defineStore=fn('defineStore'),computed=fn('computed'),ref=fn('ref'),createPinia=fn('createPinia');
 const pinia=createPinia(),nodes=[{name:'Other'},{name:'MagikOne'},{name:'MagikTwo'}];
 class Search{searchNode(query,filters,options){return options?.limit?nodes.slice(0,options.limit):nodes}}
 const search=new Search();
 // Split layout: stores live in their own chunk; the bundle exports NO organization service.
 const defs=defineStore('nodeDef',()=>({visibleNodeDefs:ref(nodes),nodeSearchService:computed(()=>search),getNodeDefByName:name=>nodes.find(n=>n.name===name)}));
 const frequency=defineStore('nodeFrequency',()=>({topNodeDefs:computed(()=>nodes),nodeNamesByFrequency:computed(()=>nodes.map(n=>n.name))}));
 let extension,element={__vue_app__:{config:{globalProperties:{$pinia:pinia}},mixin(){},_instance:null},_vnode:null};
 const settingsValues=new Map();
 globalThis.__magikFixture={defs,frequency,app:{extensionManager:{setting:{get:key=>settingsValues.get(key) ?? true,async set(key,value){settingsValues.set(key,value);extension.settings.find(s=>s.id===key)?.onChange(value)}}},registerExtension(e){extension=e}}};
 const serviceURL=url(chunk('settingStore')??'settingStore-test.js');
 const storeURL=url('nodeDefStore-test.js');
 const appURL='data:text/javascript,'+encodeURIComponent('export const app=globalThis.__magikFixture.app');
 // The bundle exports only the store-unrelated namespace; no organization service anywhere.
 const namespaceURL='data:text/javascript,'+encodeURIComponent('export const unrelated=1');
 const storeURLModule='data:text/javascript,'+encodeURIComponent('export const d=globalThis.__magikFixture.defs; export const f=globalThis.__magikFixture.frequency');
 registerHooks({resolve(specifier,context,next){
  if(specifier==='../../scripts/app.js')return {url:appURL,shortCircuit:true};
  if(specifier===serviceURL)return {url:namespaceURL,shortCircuit:true};
  if(specifier===storeURL)return {url:storeURLModule,shortCircuit:true};
  return next(specifier,context);
 }});
 globalThis.document={baseURI:pathToFileURL(path.join(directory,'index.html')).href,getElementById:()=>element,querySelectorAll:()=>[]};
 globalThis.location={origin:'null'};
 Object.defineProperty(globalThis,'performance',{value:{getEntriesByType:()=>[{name:serviceURL},{name:url(vueChunk)},{name:storeURL}]},configurable:true});
 globalThis.LiteGraph={registered_node_types:{Other:nodes[0],MagikOne:nodes[1],MagikTwo:nodes[2]},ContextMenu:class ContextMenu{constructor(values){this.values=values}}};
 globalThis.MutationObserver=class{observe(){}disconnect(){}};
 const originalWarn=console.warn,originalInfo=console.info,warnings=[];
 console.warn=(...args)=>warnings.push(args);console.info=(...args)=>{};
 const start=Date.now();
 try {
  await import('../web/magik_nodes_first.js');
  extension.setup();
  async function until(predicate){const deadline=Date.now()+1500;while(!predicate()){if(Date.now()>deadline)assert.fail('timeout: '+JSON.stringify(globalThis.magikNodesFirst.status()));await new Promise(resolve=>setTimeout(resolve,5))}}
  await until(()=>globalThis.magikNodesFirst.active);
  // Installation completed on the first attempt — it did NOT block ~10s retrying for the org service.
  assert.ok(Date.now()-start<1000,'installation should not block on a missing organization service');
  const status=globalThis.magikNodesFirst.status();
  assert.equal(status.hooks.categoryAndClassicSidebar,undefined);
  assert.ok(status.warnings.some(w=>/organization service/.test(w)),'a warning about the missing organization service is reported');
  // The core hooks still install and reorder without the organization service.
  assert.equal(status.hooks.searchBeforeCutoff,true);
  assert.equal(status.hooks.emptySearch,true);
  assert.deepEqual(search.searchNode('',[],{limit:64}).map(n=>n.name),['MagikOne','MagikTwo','Other']);
 } finally {console.warn=originalWarn;console.info=originalInfo;globalThis.magikNodesFirst?.restore()}
});