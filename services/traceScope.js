import { allowedOrigin, siteScope } from './scope.js';

// A response can arrive after another click or route change. Resolve by start time
// inside one continuous recording window, never by the tab currently in focus.
export function documentAt(session,tabId,at) {
  if (!session || !Number.isFinite(at)) return null;
  const track = Object.values(session.tracks || {}).find(t=>t.tabId===tabId &&
    at >= (t.joinedAt || 0) && (!t.closedAt || at < t.closedAt));
  if (!track) return null;
  const segment = session.segments?.find(s=>s.windows.some(w=>at>=w.startedAt && (!w.endedAt || at<w.endedAt)));
  const win = segment?.windows.find(w=>at>=w.startedAt && (!w.endedAt || at<w.endedAt));
  if (!win) return null;
  const doc = session.documents.findLast(d=>d.trackId===track.id && d.windowId===win.id &&
    d.startedAt<=at && d.segmentId===segment.id);
  if (!doc || !doc.url) return null;
  return doc;
}
export function permittedResponse(session,doc,row) {
  try {
    const origin=new URL(row.path).origin;
    const docOrigin=new URL(doc.url).origin;
    if (origin===docOrigin) return true;
    const docSite=siteScope(docOrigin), rowSite=siteScope(origin);
    if (docSite.family && rowSite.family && docSite.root===rowSite.root) return true;
    const scope=session.segments.find(s=>s.id===doc.segmentId)?.scope || 'manual';
    return allowedOrigin({origin:session.origin,scope},origin);
  } catch { return false; }
}
