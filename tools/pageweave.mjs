// Offline PageWeave reader. No packages, network access or execution of captured code.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

const project=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const defaultDir=path.join(path.dirname(project),'PageWeave-Data');
const [command='help',dir=defaultDir,arg='',id='']=process.argv.slice(2);
const marker='pageweave.workspace.json';
const output=x=>console.log(JSON.stringify(x,null,2).replace(/[\u202a-\u202e\u2066-\u2069]/gu,''));
const error=text=>{throw new Error(text);};
const short=(value,n=180)=>String(value??'').slice(0,n);
const inside=(base,target)=>{
  const rel=path.relative(base,target);
  return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
};

function init() {
  const target=path.resolve(dir);
  const code=fs.realpathSync(project);
  if (inside(code,target) || inside(target,code)) error('资料目录与项目目录必须分开，建议使用同级 PageWeave-Data。');
  fs.mkdirSync(target,{recursive:true});
  const data=fs.realpathSync(target);
  if (inside(code,data)||inside(data,code)) error('不能在项目内存放采集资料。');
  const file=path.join(data,marker);
  if (fs.existsSync(file)) {
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    if (saved.format!=='PageWeaveWorkspace/1'||saved.project!==code||saved.data!==data) error('已存在其他工作区配置。请另选资料目录，原文件未改动。');
  } else {
    const config={format:'PageWeaveWorkspace/1',id:randomUUID(),project:code,data};
    fs.writeFileSync(file,JSON.stringify(config,null,2),{flag:'wx',mode:0o600});
  }
  output({project:code,data,next:'可将网页分析器导出的 ZIP 解压到资料目录下的独立子目录。'});
}

function run() {
  if (command==='init') return init();
  if (!['summary','check','page','action','find'].includes(command)) {
    console.log('node tools/pageweave.mjs init [资料根目录]\n'+
      'node tools/pageweave.mjs summary|check [资料目录]\n'+
      'node tools/pageweave.mjs page <资料目录> <页号>\n'+
      'node tools/pageweave.mjs action <资料目录> <页号> <actionId>\n'+
      'node tools/pageweave.mjs find <资料目录> <文字或 Path>');
    if (command!=='help' && command!=='--help') process.exitCode=1;
    return;
  }
  let root=fs.realpathSync(dir);
  function safe(relative) {
    if (typeof relative!=='string'||relative.length>380||relative.split('/').some(s=>!s||s==='.'||s==='..'||/[^\w.-]/.test(s))) error('索引中有不安全的路径。');
    const abs=fs.realpathSync(path.join(root,relative));
    if (!inside(root,abs)) error('路径超出资料目录。');
    return abs;
  }
  function read(relative) {
    const file=safe(relative);
    const stat=fs.statSync(file);
    if (!stat.isFile() || stat.size>32*1024*1024) error('无法读取文件或文件过大 '+relative);
    return fs.readFileSync(file,'utf8');
  }
  const json=rel=>JSON.parse(read(rel));
  let expected;
  if (fs.existsSync(path.join(root,marker))) {
    if (!fs.existsSync(path.join(root,'LATEST.json'))) error('资料目录已就绪，尚未同步。');
    expected=json('LATEST.json').folder;
    if (!/^runs\/[0-9a-f-]+$/i.test(expected)) error('最新资料路径不合法。');
    root=safe(expected);
  }
  const haveReady=fs.existsSync(path.join(root,'READY.json'));
  const local=expected||path.basename(path.dirname(root))==='runs';
  if (!haveReady && local) error('资料未同步完成，缺少 READY.json。请使用上一次成功记录。');
  const ready=haveReady?json('READY.json'):null;
  if (ready && (ready.format!=='PageWeaveSync/1'||(expected && ready.folder!==expected))) error('同步标识不匹配。');
  const index=json('ai/index.json');
  const task=json('task.json');
  const pages=index.pages;
  if (!Array.isArray(pages) || !pages.length || pages.length>5000) error('无法识别 PageWeave 页面索引。');
  const map=index.evidenceFile?json(index.evidenceFile):null;
  if (command==='check') {
    const known=new Set();
    for (const record of ready?.files||[]) {
      const stat=fs.statSync(safe(record.path));
      if (!stat.isFile() || known.has(record.path) || stat.size!==record.bytes) error('重复文件或长度不一致 '+record.path);
      known.add(record.path);
    }
    if (ready && (ready.pages!==pages.length || known.size!==ready.count)) error('清单与实际页数或文件数量不匹配。');
    if (map && map.pages.length!==pages.length) error('证据地图页数不一致。');
    const verify=rel=>{
      if (ready && !known.has(rel)) error('索引引用不在清单中 '+rel);
      if (!fs.statSync(safe(rel)).isFile()) error('索引入口缺失 '+rel);
    };
    for (const rel of ['ai/index.json','task.json',index.briefFile,index.evidenceFile,index.timelineFile,task.entry].filter(Boolean)) verify(rel);
    for (const p of pages) {
      for (const rel of Object.values(p.files)) verify(rel);
      if (p.files.trace) {
        const trace=json(p.files.trace);
        for (const part of [...trace.requestFiles,...trace.changeFiles]) verify(part.file);
      }
    }
    return output({ok:true,root,pages:pages.length,manifestFiles:known.size,mode:ready?'同步清单、长度与引用':'仅索引引用'});
  }
  const number=p=>p.folder.split('/')[1];
  const meta=p=>({page:number(p),selected:p.selected,title:short(p.title,80),summary:p.files.summary});
  if (command==='summary') {
    return output({root,requirement:short(task.requirement,2400),scope:index.scope,include:index.include,
      count:pages.length,selected:index.selectedFolder,timeline:index.timelineFile,suggested:map?.suggested,
      warnings:map?.warnings,pages:pages.slice(0,24).map(meta)});
  }
  if (command==='find') {
    const word=arg.trim().toLowerCase();
    if (!word) error('请提供要查找的文字。');
    const hits=[];
    for (const p of pages) {
      for (const rel of [p.files.summary,p.files.trace,p.files.structure,p.files.structure&&p.folder+'structure/structure.html.txt'].filter(Boolean)) {
        const source=read(rel);
        const i=source.toLowerCase().indexOf(word);
        if (i!==-1) hits.push({page:number(p),file:rel,context:source.slice(Math.max(0,i-55),i+100)});
        if (hits.length>=16) return output({hits,limited:true});
      }
    }
    return output({hits,limited:false});
  }
  const page=pages.find(p=>Number(number(p))===Number(arg));
  if (!page) error('页号不在本次资料范围内，请先读 summary。');
  const trace=page.files.trace?json(page.files.trace):null;
  if (command==='page') {
    const summary=json(page.files.summary);
    return output({...meta(page),url:page.url,counts:summary.counts,files:page.files,
      candidates:summary.candidates?.map(g=>({selector:g.selector,fields:g.fields,rows:g.rows})),
      actions:trace?.actions.slice(0,30).map(a=>({id:a.actionId,type:a.type,label:short(a.label,50),path:short(a.path),
        requests:a.requestIds.length,changes:a.changeSeqs.length,inferred:a.inferred}))});
  }
  const a=trace?.actions.find(a=>a.actionId===id);
  if (!a) error('没有此操作，或未包含「操作关联」。请先用 page 查看可用 ID。');
  function scan(files,pick) {
    const result=[];
    for (const file of files) {
      for (const line of read(file).split('\n')) {
        if (!line) continue;
        const row=JSON.parse(line);
        if (row.actionId===id) result.push({file,...pick(row)});
        if (result.length>=12) return result;
      }
    }
    return result;
  }
  output({page:arg,id,type:a.type,path:a.path,inferred:a.inferred,requestsTotal:a.requestIds.length,changesTotal:a.changeSeqs.length,
    requests:scan(a.requestFiles,r=>({requestId:r.requestId,path:r.path,method:r.method,status:r.status,basis:r.basis,
      sample:r.response?.state,fields:r.response?.fields?.slice(0,15).map(f=>f.path)})),
    changes:scan(a.changeFiles,c=>({seq:c.seq,op:c.op,path:short(c.path,320),basis:c.basis,requestId:c.requestId}))});
}

try {run();} catch (err) {
  console.error('PageWeave · '+String(err.message).replace(/[\x00-\x1f]/g,' '));
  process.exitCode=1;
}
