const operations = new Set(['click','change','submit','scroll']);
let lastCapture = -Infinity;
export function acquireSlot() {
  const now = performance.now();
  if (now - lastCapture < 520) return false;
  lastCapture = now;
  return true;
}

export async function keyframes(session, track, pageId, events) {
  const frames = [];
  if (!session.autoFrames || !session.windowId) return frames;
  const enabledSince = session.segments?.at(-1)?.frameSettings?.at(-1)?.at || 0;
  const actions = events.filter(e => operations.has(e.type) && e.at >= enabledSince);
  for (const event of actions) {
    const frame = event.frame = { status:'missed', reason:'superseded' };
    if (event !== actions.at(-1)) continue;
    if (Date.now() - event.at > 1500) { frame.reason = 'late'; continue; }
    try {
      const check = async () => {
        const tab = await chrome.tabs.get(track.tabId);
        if (!tab.active || !tab.url || new URL(tab.url).origin !== track.origin) return null;
        const identity = await chrome.tabs.sendMessage(track.tabId,
          { type:'pageIdentity', id:session.id }, { frameId:0 });
        if (identity?.pageId !== pageId || identity.windowId !== session.windowId ||
            identity.actionId !== event.actionId || !identity.visible) return null;
        return tab.windowId;
      };
      frame.reason = 'page-changed';
      const windowId = await check();
      if (windowId == null) continue;
      if (!acquireSlot()) { frame.reason = 'rate-limit'; continue; }
      frame.reason = 'capture-denied';
      const capturedAt = Date.now();
      const data = await chrome.tabs.captureVisibleTab(windowId, { format:'jpeg', quality:76 });
      frame.reason = 'page-changed';
      if (await check() !== windowId) continue;
      const blob = await (await fetch(data)).blob();
      frames.push({ type:'frame', actionId:event.actionId, capturedAt, blob });
      event.frame = { status:'saved', capturedAt, delayMs:capturedAt-event.at };
    } catch { /* Explicit reason is set immediately before each fallible step. */ }
  }
  return frames;
}