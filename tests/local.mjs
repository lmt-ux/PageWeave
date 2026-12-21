// Run with node --experimental-default-type=module tests/local.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {permission,syncFolder} from '../local/folder.js';
import {xhsComments} from '../projects/plugins/xhsComments.js';
import {catalog} from '../projects/catalog.js';
import {csv} from '../exporters/download.js';
import {searchProjectTab} from '../projects/runner.js';
import {buildSelection} from '../exporters/selection.js';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// All built-ins share the same option controls and results/export surface.
assert.equal(new Set(catalog.map(project=>project.id)).size,catalog.length);
for (const project of catalog) {
  const options = project.options || [];
  assert.equal(new Set(options.map(spec=>spec.key)).size, options.length, project.id);
  for (const spec of options) {
    assert.ok(spec.key && spec.label && ['text','select','boolean'].includes(spec.type), project.id);
    if (spec.type === 'select') {
      assert.ok(spec.choices.some(([key])=>String(key) === String(spec.default)), project.id + '/' + spec.key);
    }
  }
  assert.ok(project.filter && project.columns.length, project.id);
  assert.equal(new Set(project.columns).size, project.columns.length, project.id);
  if (project.cardView) {
    assert.ok(project.cardView.title, project.id);
    for (const field of Object.values(project.cardView)) assert.ok(project.columns.includes(field), project.id + '/' + field);
  }
}
assert.ok(csv([{title:'=1+1'}]).includes("'=1+1"));
console.log('OK: catalog IDs, option defaults, card fields and CSV formula protection');
const cli=path.join(root,'tools/pageweave.mjs');
const arg=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:'utf8'}));
const dir=fs.mkdtempSync(path.join(tmpdir(),'pageweave-'));
let failPath,activeTab;
const urls=[];
globalThis.chrome={
  runtime:{
    getManifest:()=>JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')),
    getURL:name=>path.join(root,name)
  },
  tabs:{
    async create({url}) {urls.push(url);return activeTab={url,active:true,status:'complete',id:21};},
    async get() {return activeTab;},
    async update(id,{url}) {
      assert.equal(id,21);
      urls.push(url);
      activeTab.url=url;
    }
  }
};
globalThis.fetch=async file=>new Response(fs.readFileSync(file));

// Use a private temporary directory. Mirror just the handle methods used by syncFolder.
function directory(folder) {
  return {
    name:path.basename(folder),
    queryPermission:async()=>'granted',
    keys:()=>fs.readdirSync(folder),
    async getDirectoryHandle(name) {
      assert.equal(path.basename(name),name);
      const child=path.join(folder,name);
      fs.mkdirSync(child,{recursive:true});
      return directory(child);
    },
    async getFileHandle(name) {
      assert.equal(path.basename(name),name);
      const file=path.join(folder,name);
      return {
        getFile:async()=>new Blob([fs.readFileSync(file)]),
        async createWritable() {
          if (failPath===name) throw Error('simulated disk failure');
          return {
            write:async blob=>fs.writeFileSync(file,new Uint8Array(await blob.arrayBuffer())),
            close:async()=>{},
            abort:async()=>{}
          };
        }
      };
    }
  };
}

const session={id:'test',pageId:'p',documents:[{id:'p',counts:{click:1}}]};
const sample={id:'p',title:'示例页面',url:'https://example.org/list',capturedAt:123,
  dom:{text:'示例',count:3,html:'<article>示例</article>'},assets:{entries:[]},groups:[],headings:[]};
const repo={
  async exportSnapshot(id,start,emit,filter) {
    assert.equal(id,'test');
    start(session);
    emit(sample,filter.logs?[{type:'click',actionId:'act1',at:123,target:{selector:'article',label:'查看'}}]:[],0,[]);
  }
};
const options={task:'测试标题',selectedPage:'p',include:['structure','actions','linksTrace','template']};

try {
  const info=arg('init',dir);
  assert.equal(info.data,fs.realpathSync(dir));
  const config=JSON.parse(fs.readFileSync(path.join(dir,'pageweave.workspace.json'),'utf8'));
  const workspace={handle:directory(dir),config};
  await assert.rejects(permission({...workspace,config:{...config,id:'wrong'}}),/配置/);
  const first=await syncFolder(workspace,repo,session,options);
  assert.ok(first.prompt.includes(config.project) && first.prompt.includes(first.path));
  const verified=arg('check',dir);
  assert.equal(verified.pages,1);
  const action=arg('action',first.path,'1','act1');
  assert.equal(action.path,'article');
  assert.equal(arg('find',dir,'示例').hits[0].page,'001');
  const guide=fs.readFileSync(path.join(first.path,'PLUGIN_GUIDE.md'),'utf8');
  assert.equal(guide,fs.readFileSync(path.join(root,'docs/PLUGIN_GUIDE.md'),'utf8'));
  const zip=await buildSelection(repo,session,options);
  assert.ok((await zip.build()).size>500);
  failPath='task.json';
  await assert.rejects(syncFolder(workspace,repo,session,options),/simulated disk failure/);
  assert.equal(arg('summary',dir).root,first.path);
  failPath=null;
  const second=await syncFolder(workspace,repo,session,{...options,include:[]});
  assert.notEqual(second.path,first.path);
  assert.equal(arg('check',dir).root,second.path);
  fs.appendFileSync(path.join(first.path,'task.json'),' ');
  assert.notEqual(spawnSync(process.execPath,[cli,'check',first.path]).status,0);
  assert.ok(arg('check',dir).ok);
  console.log('OK: init, sync, trace, ZIP, guide, last successful version and damaged file checks');

  const scope=xhsComments.searchScope;
  const opts=xhsComments.prepareOptions({searchWords:'课程，C++，课程'});
  assert.deepEqual(opts.searchWords,['课程','C++']);
  let nav=await searchProjectTab({scope,word:opts.searchWords[0],source:scope.origin+'/explore'});
  nav=await searchProjectTab({scope,...nav,word:opts.searchWords[1]});
  assert.equal(urls.length,2);
  assert.equal(new URL(urls[1]).searchParams.get('keyword'),'C++');
  assert.ok(!scope.isResult(scope.origin+'/explore','课程 - 小红书搜索','课程'));
  activeTab.url=scope.origin+'/explore';
  await assert.rejects(searchProjectTab({scope,...nav,word:'another'}),/切换/);
  assert.equal(urls.length,2);
  const results={posts:[],rows:[],preview:true};
  for (const word of opts.searchWords) {
    const entry={'帖子ID':'p','层级':'帖子','搜索词':word};
    results.posts.push(entry);
    results.rows.push(entry);
  }
  xhsComments.mergeSearch(results);
  assert.equal(results.posts.length,1);
  assert.equal(results.rows[0]['搜索词'],'课程、C++');
  console.log('OK: search routing, query preservation, tab isolation and source merging');
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
