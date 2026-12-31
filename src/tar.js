// tar 쓰기와 읽기 (65편). 흘려보내며 하므로 큰 파일도 메모리에 다 올리지 않는다. DB 도 디스크도 쓰지 않는다. 압축은 부르는 쪽이 한다.
// 풀지 않고 읽을 수 있어야 해서 따로 둔다: 풀면 월급과 연락처가 임시 폴더에 남고, 같은 이름이 두 번 든 묶음은 뒤의 것이 앞의 것을 덮는다.
const BLOCK = 512;
const OCTAL_MAX = 8 ** 11;        // 머리글의 크기 칸에 들어가는 한계(8GB). 넘으면 pax 줄에 적는다
const META_MAX = 1024 * 1024;     // 긴 이름과 pax 줄의 한계

const padding = (size) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

// ── 쓰기 ──
function header({ name, size, type, mtime }) {
  const h = Buffer.alloc(BLOCK);
  const octal = (n, at, len) => h.write(`${n.toString(8).padStart(len - 1, '0')}\0`, at, 'latin1');
  Buffer.from(name).copy(h, 0, 0, 100);
  octal(0o600, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size < OCTAL_MAX ? size : 0, 124, 12);
  octal(mtime, 136, 12);
  h.write('        ', 148, 'latin1');   // 합을 셀 때 이 칸은 빈칸으로 친다
  h.write(type, 156, 'latin1');
  h.write('ustar\x0000', 257, 'latin1');
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return h;
}

// pax 의 한 줄: "길이 이름=값\n". 길이는 자기 자신의 자릿수까지 센다.
function paxLine(key, value) {
  const rest = Buffer.byteLength(` ${key}=${value}\n`);
  let n = rest;
  while (rest + String(n).length !== n) n = rest + String(n).length;
  return `${n} ${key}=${value}\n`;
}

// entries: { name, size, body(바이트를 주는 async iterable) } 의 async iterable. 앞의 body 를 다 읽은 뒤에 다음 것을 달라고 한다.
export async function* packTar(entries, mtime = Math.floor(Date.now() / 1000)) {
  for await (const { name, size, body } of entries) {
    // 한글 이름은 pax 줄에 적어야 윈도우와 맥에서도 깨지지 않는다
    const pax = Buffer.from(paxLine('path', name) + (size >= OCTAL_MAX ? paxLine('size', size) : ''));
    yield Buffer.concat([header({ name: 'PaxHeader', size: pax.length, type: 'x', mtime }), pax, padding(pax.length), header({ name, size, type: '0', mtime })]);
    let sent = 0;
    for await (const chunk of body) {
      sent += chunk.length;
      yield chunk;
    }
    if (sent !== size) throw new Error(`묶는 동안 파일의 크기가 바뀌었습니다: ${name}`);
    yield padding(size);
  }
  yield Buffer.alloc(BLOCK * 2);
}

// ── 읽기 ──
export class TarError extends Error {}

// 조각으로 오는 바이트에서 정한 만큼씩 꺼낸다.
function reader(source) {
  const it = source[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0);
  async function* take(n) {
    let left = n;
    while (left > 0) {
      if (rest.length === 0) {
        const { done, value } = await it.next();
        if (done) throw new TarError('묶음이 중간에 끊겼습니다.');
        rest = value;
        continue;
      }
      const part = rest.subarray(0, left);
      rest = rest.subarray(part.length);
      left -= part.length;
      yield part;
    }
  }
  const read = async (n) => {
    const parts = [];
    for await (const p of take(n)) parts.push(p);
    return Buffer.concat(parts);
  };
  const drain = async () => {
    rest = Buffer.alloc(0);
    for (;;) if ((await it.next()).done) return;
  };
  return { take, read, drain };
}

const text = (b) => { const end = b.indexOf(0); return b.toString('utf8', 0, end < 0 ? b.length : end); };

function octalAt(h, at, len) {
  const s = h.toString('latin1', at, at + len).replace(/[\0 ]+$/, '').trim();
  if (!/^[0-7]+$/.test(s)) throw new TarError('tar 의 모양이 아닙니다.');
  return parseInt(s, 8);
}

function readPax(buf) {
  const out = {};
  for (let i = 0; i < buf.length;) {
    const space = buf.indexOf(0x20, i);
    const n = Number(buf.toString('latin1', i, space));
    if (space < 0 || !Number.isInteger(n) || n < 5 || i + n > buf.length) throw new TarError('tar 의 pax 줄을 읽을 수 없습니다.');
    const line = buf.toString('utf8', space + 1, i + n - 1);
    const eq = line.indexOf('=');
    out[line.slice(0, eq)] = line.slice(eq + 1);
    i += n;
  }
  return out;
}

// 압축을 푼 tar 의 바이트 → { name, type('file' | 'dir' | 'other'), size, body } 를 차례로. body 를 다 읽지 않았으면 나머지는 버리고 다음으로 간다.
// 다른 도구로 다시 묶은 것(ustar, GNU 긴 이름, pax)도 읽는다.
export async function* readTar(source) {
  const r = reader(source);
  let over = {};
  for (;;) {
    const h = await r.read(BLOCK);
    if (h.every((b) => b === 0)) return r.drain();   // 끝. 뒤의 압축이 상하지 않았는지까지 읽는다
    const sum = h.reduce((a, b, i) => a + (i >= 148 && i < 156 ? 32 : b), 0);
    if (octalAt(h, 148, 8) !== sum) throw new TarError('tar 의 머리글이 상했습니다.');
    const type = String.fromCharCode(h[156]);
    const size = over.size === undefined ? octalAt(h, 124, 12) : Number(over.size);
    if (!Number.isSafeInteger(size) || size < 0) throw new TarError('tar 의 크기를 읽을 수 없습니다.');
    const pad = (BLOCK - (size % BLOCK)) % BLOCK;

    if ('xgLK'.includes(type)) {
      if (size > META_MAX) throw new TarError('tar 의 이름이 너무 깁니다.');
      const meta = await r.read(size);
      await r.read(pad);
      if (type === 'x') over = { ...over, ...readPax(meta) };
      if (type === 'L') over = { ...over, path: text(meta) };
      continue;
    }
    const prefix = h.toString('latin1', 257, 263) === 'ustar\0' ? text(h.subarray(345, 500)) : '';
    const name = over.path ?? (prefix ? `${prefix}/` : '') + text(h.subarray(0, 100));
    over = {};
    let left = size;
    async function* body() {
      for await (const part of r.take(left)) { left -= part.length; yield part; }
    }
    yield { name, size, type: type === '0' || type === '\0' ? 'file' : type === '5' ? 'dir' : 'other', body: body() };
    for await (const _ of r.take(left + pad)) { /* 버린다 */ }
  }
}
