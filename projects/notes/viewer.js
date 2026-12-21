import {mountFeed} from './feed.js';
const root=document.getElementById('root');
const channel=new BroadcastChannel('notes-'+location.hash.slice(1));
const timer=setTimeout(()=>{
  root.textContent='预览数据已释放，请回到 PageWeave 侧栏重新点「大屏查看」。';
  channel.close();
},5000);
channel.onmessage=({data})=>{
  clearTimeout(timer);
  channel.close();
  root.replaceChildren();
  mountFeed(root,data,{wide:true});
};
channel.postMessage('ready');
