// File-system handles can be structured-cloned into IndexedDB, not JSON storage.
async function connection() {
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open('PageWeaveLocalAI',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('settings');
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>resolve(r.result);
  });
}

async function access(write,operation) {
  const db=await connection();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('settings',write?'readwrite':'readonly');
      const request=operation(tx.objectStore('settings'));
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error||new Error('保存工作区失败。'));
    });
  } finally {
    db.close();
  }
}
export const loadWorkspace=()=>access(false,s=>s.get('workspace'));
export const remember=workspace=>access(true,s=>workspace?s.put(workspace,'workspace'):s.delete('workspace'));
