import { parse } from '../vendor/tldts.js';

// Parse the hostname locally. A shared hosting suffix (such as github.io)
// is a boundary as well. Unknown suffixes may never broaden a host grant.
export function siteScope(origin) {
  const { hostname, protocol, port } = new URL(origin);
  const parsed = parse(hostname,{allowPrivateDomains:true,extractHostname:false});
  const family = !!(parsed.domain && (parsed.isIcann || parsed.isPrivate) &&
    !hostname.endsWith('.') && !parsed.isIp && /^https?:$/.test(protocol));
  const root = family ? parsed.domain : hostname;
  const subdomain = family ? parsed.subdomain || '' : '';
  const branch = family && !!subdomain && subdomain!=='www';
  const full = protocol+'//';
  return { root, hostname, family, subdomain, branch, port,
    exact:full+hostname+'/*', pattern:full+(family?'*.':'')+root+'/*',
    branchPattern:full+(branch?'*.':'')+hostname+'/*' };
}

export function accessRequest(origin, scope) {
  const site=siteScope(origin);
  const pattern=scope==='family'?site.pattern:scope==='branch'?site.branchPattern:site.exact;
  return {origins:[pattern],permissions:['webNavigation']};
}

export function allowedOrigin(session, candidate) {
  if (!candidate) return false;
  if (candidate===session.origin) return true;
  if (!['family','branch'].includes(session.scope)) return false;
  try {
    const source=new URL(session.origin), target=new URL(candidate);
    const site=siteScope(session.origin);
    const branch=session.scope==='branch';
    if (!site.family || (branch && !site.branch)) return false;
    const root=branch ? site.hostname : site.root;
    return source.protocol===target.protocol && source.port===target.port &&
      (target.hostname===root || target.hostname.endsWith('.'+root)) &&
      siteScope(target.origin).root===site.root;
  } catch { return false; }
}
