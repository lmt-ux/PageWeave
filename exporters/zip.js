// UTF-8 ZIP with optional native DEFLATE and a stored fallback.
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function crc32(data) {
  let state = 0xffffffff;
  for (const byte of data) state = (state >>> 8) ^ crcTable[(state ^ byte) & 255];
  return (state ^ 0xffffffff) >>> 0;
}
function header(length, signature) {
  const view = new DataView(new ArrayBuffer(length));
  view.setUint32(0, signature, true);
  return view;
}

export class Zip {
  files = [];
  directory = [];
  sources = [];
  offset = 0;

  add(path, content) {
    const name = encoder.encode(path);
    const data = typeof content === 'string' ? encoder.encode(content) : content;
    this.sources.push({ name, blob:new Blob([data]), crc:crc32(data) });
  }

  async append({ name,blob,crc }) {
    let payload = blob;
    if (blob.size >= 400 && typeof CompressionStream === 'function') {
      try {
        const stream = blob.stream().pipeThrough(new CompressionStream('deflate-raw'));
        const compressed = await new Response(stream).blob();
        if (compressed.size < blob.size) payload = compressed;
      } catch { /* Older browsers can still export stored ZIP entries. */ }
    }
    if (this.files.length >= 65534 || this.offset + payload.size >= 0xf0000000) throw new Error('文件过大，请缩短采集时长');
    const local = header(30, 0x04034b50);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    const date = new Date();
    local.setUint16(10, date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1, true);
    local.setUint16(12, (date.getFullYear()-1980) << 9 | (date.getMonth()+1) << 5 | date.getDate(), true);
    local.setUint16(8, payload === blob ? 0 : 8, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, payload.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    const entry = header(46, 0x02014b50);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    entry.setUint32(42, this.offset, true);
    this.files.push(new Blob([local, name, payload]));
    this.directory.push(new Blob([entry, name]));
    this.offset += 30 + name.length + payload.size;
  }

  json(path, data) { this.add(path, JSON.stringify(data, null, 2)); }

  async build() {
    for (let i=0; i<this.sources.length; i++) {
      await this.append(this.sources[i]);
      this.sources[i] = null;
    }
    this.sources = [];
    const end = header(22, 0x06054b50);
    end.setUint16(8, this.files.length, true);
    end.setUint16(10, this.files.length, true);
    end.setUint32(12, this.directory.reduce((sum, value) => sum + value.size, 0), true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.files, ...this.directory, end], { type: 'application/zip' });
  }
}