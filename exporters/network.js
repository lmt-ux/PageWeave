import { categories, groupNetwork, networkRecord } from '../services/network.js';
import { Zip } from './zip.js';
import { download } from './download.js';

export function writeNetwork(archive, folder, rows, savedAt) {
  const files = [];
  for (const [key,items] of groupNetwork(rows)) {
    if (!Object.hasOwn(categories,key) || key === 'all') continue;
    for (let i=0; i<items.length; i+=150) {
      const batch = items.slice(i,i+150);
      const file = folder + 'network/' + key + '-' + String(i/150+1).padStart(3,'0') + '.jsonl';
      archive.add(file,batch.map(row => JSON.stringify(networkRecord(row))).join('\n') + '\n');
      files.push({ category:key, label:categories[key], file, count:batch.length });
    }
  }
  const index = folder + 'network/index.json';
  archive.json(index,{ format:'PageWeave/network/1', savedAt, requests:rows.length, files,
    note:'仅包含所选请求的元数据。未收录查询值、请求头、请求体或响应正文。路径和参数名仍可能包含个人信息。' });
  return index;
}
export async function downloadNetwork(rows, savedAt = Date.now()) {
  const zip = new Zip();
  writeNetwork(zip,'',rows,savedAt);
  download('PageWeave-network-' + savedAt + '.zip',await zip.build());
}
