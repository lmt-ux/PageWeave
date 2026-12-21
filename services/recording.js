// The archive can stay open with no recording active. Each uninterrupted
// recording window has its own id, including each resume after a pause.
export function currentSegment(session) {
  const segment = session.segments?.at(-1);
  return segment && !segment.endedAt ? segment : null;
}

export function segmentDuration(segment, at = Date.now()) {
  return segment.windows.reduce((total, window) =>
    total + Math.max(0, (window.endedAt ?? at) - window.startedAt), 0);
}

export function startWindow(session, name, resume) {
  const now = Date.now();
  let segment = currentSegment(session);
  if (resume) {
    if (!segment || session.windowId) throw new Error('当前没有暂停的录制');
  } else {
    if (segment) throw new Error('请先结束当前录制');
    const segments = session.segments ??= [];
    segment = {
      id: crypto.randomUUID(), name: name?.trim().slice(0, 60) || '录制 ' + (segments.length + 1),
      startedAt: now, windows: [], actionCount: 0
    };
    segments.push(segment);
  }
  session.windowId = crypto.randomUUID();
  segment.windows.push({ id: session.windowId, startedAt: now });
  session.updatedAt = now;
  return segment;
}

export function closeWindow(session, end, at = Date.now()) {
  const segment = currentSegment(session);
  if (!segment) return;
  if (session.windowId) segment.windows.at(-1).endedAt = at;
  session.windowId = null;
  if (end) segment.endedAt = at;
  session.updatedAt = at;
}

export function recordingIndex(session) {
  return (session.segments || []).map(segment => ({
    ...segment, durationMs: segmentDuration(segment),
    status: segment.endedAt ? 'ended' : session.windowId ? 'recording' : 'paused',
    pages: session.documents.filter(doc => doc.segmentId === segment.id).map(doc => doc.id)
  }));
}