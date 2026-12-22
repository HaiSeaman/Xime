// 腾讯云 ASR 签名与 URL 编码工具（纯 JS 字节级实现）
//
// 不依赖 host.crypto / TextEncoder：部分真机上宿主加密桥异常会导致语音入口闪退，
// 这里统一用纯 JS 实现 UTF-8、SHA1/HMAC-SHA1 与 Base64，只保留经过验证的标准 JS API。

/** 字符串 → UTF-8 字节（纯 JS，正确处理代理对） */
export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let code = s.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        code = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00);
        i++;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
    } else if (code < 0x10000) {
      out.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
    } else {
      out.push(
        0xF0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3F),
        0x80 | ((code >> 6) & 0x3F),
        0x80 | (code & 0x3F),
      );
    }
  }
  return new Uint8Array(out);
}

function rotl(n: number, bits: number): number {
  return ((n << bits) | (n >>> (32 - bits))) >>> 0;
}

/** SHA1（纯 JS，输入输出均为字节数组） */
export function sha1(bytes: Uint8Array): Uint8Array {
  const bitLen = bytes.length * 8;
  let total = bytes.length + 1;
  while (total % 64 !== 56) total++;
  total += 8;
  const msg = new Uint8Array(total);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const high = Math.floor(bitLen / 0x100000000);
  const low = bitLen >>> 0;
  msg[total - 8] = (high >>> 24) & 0xFF;
  msg[total - 7] = (high >>> 16) & 0xFF;
  msg[total - 6] = (high >>> 8) & 0xFF;
  msg[total - 5] = high & 0xFF;
  msg[total - 4] = (low >>> 24) & 0xFF;
  msg[total - 3] = (low >>> 16) & 0xFF;
  msg[total - 2] = (low >>> 8) & 0xFF;
  msg[total - 1] = low & 0xFF;

  let h0 = 0x67452301;
  let h1 = 0xEFCDAB89;
  let h2 = 0x98BADCFE;
  let h3 = 0x10325476;
  let h4 = 0xC3D2E1F0;
  const w = new Uint32Array(80);
  for (let offset = 0; offset < total; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = (
        (msg[offset + i * 4] << 24)
        | (msg[offset + i * 4 + 1] << 16)
        | (msg[offset + i * 4 + 2] << 8)
        | msg[offset + i * 4 + 3]
      ) >>> 0;
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | ((~b) & d);
        k = 0x5A827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ED9EBA1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8F1BBCDC;
      } else {
        f = b ^ c ^ d;
        k = 0xCA62C1D6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const hs = [h0, h1, h2, h3, h4];
  for (let i = 0; i < 5; i++) {
    const v = hs[i];
    out[i * 4] = (v >>> 24) & 0xFF;
    out[i * 4 + 1] = (v >>> 16) & 0xFF;
    out[i * 4 + 2] = (v >>> 8) & 0xFF;
    out[i * 4 + 3] = v & 0xFF;
  }
  return out;
}

/** HMAC-SHA1（纯 JS） */
export function hmacSha1(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = key.length > blockSize ? sha1(key) : key;
  const kPad = new Uint8Array(blockSize);
  kPad.set(k);
  const iPad = new Uint8Array(blockSize);
  const oPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    iPad[i] = kPad[i] ^ 0x36;
    oPad[i] = kPad[i] ^ 0x5C;
  }
  const innerInput = new Uint8Array(blockSize + data.length);
  innerInput.set(iPad);
  innerInput.set(data, blockSize);
  const inner = sha1(innerInput);
  const outerInput = new Uint8Array(blockSize + inner.length);
  outerInput.set(oPad);
  outerInput.set(inner, blockSize);
  return sha1(outerInput);
}

/** 标准 Base64 编码（纯 JS） */
export function base64Encode(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(triple >> 18) & 63];
    out += chars[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? chars[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? chars[triple & 63] : '=';
  }
  return out;
}

// RFC 3986 unreserved 之外的字节按 UTF-8 百分号编码
export function percentEncode(s: string): string {
  const bytes = utf8Encode(s);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122)
        || b === 45 || b === 46 || b === 95 || b === 126) {
      out += String.fromCharCode(b);
    } else {
      out += '%' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
    }
  }
  return out;
}

/** params 按 key 字典序拼成 "k=v&k=v"；encodeValues=true 时值做百分号编码（签名原文用 false） */
export function buildQuery(params: Record<string, string | number>, encodeValues: boolean): string {
  const keys = Object.keys(params).sort();
  const parts: string[] = [];
  for (const key of keys) {
    let value = String(params[key]);
    if (encodeValues) value = percentEncode(value);
    parts.push(key + '=' + value);
  }
  return parts.join('&');
}
