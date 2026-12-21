import { siteScope } from '../services/scope.js';

export function showSite(session,page) {
  const origin=session.origin, site=siteScope(origin);
  const summary=document.getElementById('siteSummary');
  const details=document.getElementById('siteDomains');
  const stamp=[session.id,page?.id,page?.capturedAt].join('/');
  if (summary.dataset.key===stamp) return;
  summary.dataset.key=stamp;
  const hosts=new Set([site.hostname]);
  if (site.family) {
    for (const row of [...(page?.links||[]),...(page?.assets?.entries||[])]) {
      const address=row.href || row.url || row.path;
      if (!address) continue;
      try {
        const url=new URL(address);
        if (url.hostname.endsWith('.'+site.root) && siteScope(url.origin).root===site.root) hosts.add(url.hostname);
      } catch { /* Ignore incomplete archive URLs. */ }
    }
  }
  summary.textContent=site.family ? '主域 '+site.root+(site.subdomain?'  ·  子域 '+site.subdomain:'') :
    '当前主机 '+site.hostname+' · 仅同源';
  const label=document.createElement('p');
  label.textContent='当前页及其链接、资源中发现的同站主机。仅供参考，未自动授权。';
  details.replaceChildren(label);
  for (const host of [...hosts].sort()) {
    const item=document.createElement('span');
    item.textContent=host;
    details.append(item);
  }
}
