/*
 * J.Newtrition grocery list: a small raw-DEFLATE decoder (RFC 1951).
 *
 * The page uses this instead of the browser's DecompressionStream so the same code
 * runs on every phone, older iPhones included. It follows the classic "tinf" design
 * (Joergen Ibsen) with byte-boundary handling for stored blocks and hard limits, so a
 * broken or hand-made link fails cleanly instead of freezing the page.
 *
 *   JNInflate.inflateRaw(Uint8Array) -> Uint8Array   (throws Error on bad input)
 */
(function (root) {
  'use strict';

  var MAX_OUT = 1 << 20; // 1 MB: a real list is a few KB

  function Tree() {
    this.table = new Uint16Array(16); // number of codes of each length
    this.trans = new Uint16Array(288); // code -> symbol translation
  }

  var lengthBits = new Uint8Array(30), lengthBase = new Uint16Array(30);
  var distBits = new Uint8Array(30), distBase = new Uint16Array(30);
  var clcIdx = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  var fixedLit = new Tree(), fixedDist = new Tree();

  function buildBitsBase(bits, base, delta, first) {
    var i, sum;
    for (i = 0; i < delta; ++i) bits[i] = 0;
    for (i = 0; i < 30 - delta; ++i) bits[i + delta] = (i / delta) | 0;
    for (sum = first, i = 0; i < 30; ++i) { base[i] = sum; sum += 1 << bits[i]; }
  }

  function buildFixedTrees(lt, dt) {
    var i;
    for (i = 0; i < 7; ++i) lt.table[i] = 0;
    lt.table[7] = 24; lt.table[8] = 152; lt.table[9] = 112;
    for (i = 0; i < 24; ++i) lt.trans[i] = 256 + i;
    for (i = 0; i < 144; ++i) lt.trans[24 + i] = i;
    for (i = 0; i < 8; ++i) lt.trans[24 + 144 + i] = 280 + i;
    for (i = 0; i < 112; ++i) lt.trans[24 + 144 + 8 + i] = 144 + i;
    for (i = 0; i < 5; ++i) dt.table[i] = 0;
    dt.table[5] = 32;
    for (i = 0; i < 32; ++i) dt.trans[i] = i;
  }

  var offs = new Uint16Array(16);
  function buildTree(t, lens, off, num) {
    var i, sum;
    for (i = 0; i < 16; ++i) t.table[i] = 0;
    for (i = 0; i < num; ++i) t.table[lens[off + i]]++;
    t.table[0] = 0;
    for (sum = 0, i = 0; i < 16; ++i) { offs[i] = sum; sum += t.table[i]; }
    for (i = 0; i < num; ++i) {
      if (lens[off + i]) t.trans[offs[lens[off + i]]++] = i;
    }
  }

  function State(src) {
    this.src = src;
    this.pos = 0;
    this.tag = 0;
    this.bitcount = 0;
    this.out = new Uint8Array(Math.min(MAX_OUT, Math.max(4096, src.length * 6)));
    this.len = 0;
  }

  function fill(d) {
    while (d.bitcount < 24) {
      if (d.pos > d.src.length + 4) throw new Error('truncated input');
      var b = d.pos < d.src.length ? d.src[d.pos] : 0;
      d.pos++;
      d.tag |= b << d.bitcount;
      d.bitcount += 8;
    }
  }

  function readBits(d, num, base) {
    if (!num) return base;
    fill(d);
    var val = d.tag & (0xffff >>> (16 - num));
    d.tag >>>= num;
    d.bitcount -= num;
    return val + base;
  }

  function decodeSymbol(d, t) {
    fill(d);
    var sum = 0, cur = 0, len = 0, tag = d.tag;
    do {
      cur = 2 * cur + (tag & 1);
      tag >>>= 1;
      ++len;
      if (len > 15) throw new Error('bad code');
      sum += t.table[len];
      cur -= t.table[len];
    } while (cur >= 0);
    d.tag = tag;
    d.bitcount -= len;
    var sym = t.trans[sum + cur];
    if (sym === undefined) throw new Error('bad code');
    return sym;
  }

  function put(d, byte) {
    if (d.len >= d.out.length) {
      if (d.out.length >= MAX_OUT) throw new Error('output too large');
      var bigger = new Uint8Array(Math.min(MAX_OUT, d.out.length * 2));
      bigger.set(d.out);
      d.out = bigger;
    }
    d.out[d.len++] = byte;
  }

  var lengths = new Uint8Array(288 + 32);
  var codeTree = new Tree();

  function decodeTrees(d, lt, dt) {
    var hlit = readBits(d, 5, 257);
    var hdist = readBits(d, 5, 1);
    var hclen = readBits(d, 4, 4);
    if (hlit > 286 || hdist > 30) throw new Error('bad tree sizes');
    var i, num, length, sym, prev;
    for (i = 0; i < 19; ++i) lengths[i] = 0;
    for (i = 0; i < hclen; ++i) lengths[clcIdx[i]] = readBits(d, 3, 0);
    buildTree(codeTree, lengths, 0, 19);
    for (num = 0; num < hlit + hdist;) {
      sym = decodeSymbol(d, codeTree);
      if (sym === 16) {
        if (num === 0) throw new Error('bad repeat');
        prev = lengths[num - 1];
        for (length = readBits(d, 2, 3); length; --length) lengths[num++] = prev;
      } else if (sym === 17) {
        for (length = readBits(d, 3, 3); length; --length) lengths[num++] = 0;
      } else if (sym === 18) {
        for (length = readBits(d, 7, 11); length; --length) lengths[num++] = 0;
      } else if (sym < 16) {
        lengths[num++] = sym;
      } else {
        throw new Error('bad code length');
      }
      if (num > hlit + hdist) throw new Error('bad code lengths');
    }
    buildTree(lt, lengths, 0, hlit);
    buildTree(dt, lengths, hlit, hdist);
  }

  function inflateBlock(d, lt, dt) {
    for (;;) {
      var sym = decodeSymbol(d, lt);
      if (sym === 256) return;
      if (sym < 256) {
        put(d, sym);
      } else {
        sym -= 257;
        if (sym > 28) throw new Error('bad length code');
        var length = readBits(d, lengthBits[sym], lengthBase[sym]);
        var dsym = decodeSymbol(d, dt);
        if (dsym > 29) throw new Error('bad distance code');
        var start = d.len - readBits(d, distBits[dsym], distBase[dsym]);
        if (start < 0) throw new Error('bad distance');
        for (var i = 0; i < length; ++i) put(d, d.out[start + i]);
      }
    }
  }

  function storedBlock(d) {
    // hand back whole bytes that were read ahead, then drop the rest of the current byte
    while (d.bitcount >= 8) { d.pos--; d.bitcount -= 8; }
    d.tag = 0;
    d.bitcount = 0;
    if (d.pos + 4 > d.src.length) throw new Error('truncated input');
    var length = d.src[d.pos] | (d.src[d.pos + 1] << 8);
    var inv = d.src[d.pos + 2] | (d.src[d.pos + 3] << 8);
    if (length !== (~inv & 0xffff)) throw new Error('bad stored block');
    d.pos += 4;
    if (d.pos + length > d.src.length) throw new Error('truncated input');
    for (var i = 0; i < length; ++i) put(d, d.src[d.pos++]);
  }

  function inflateRaw(src) {
    if (!(src instanceof Uint8Array)) throw new Error('expected bytes');
    var d = new State(src), bfinal, btype, lt, dt, blocks = 0;
    do {
      fill(d);
      bfinal = d.tag & 1;
      btype = (d.tag >>> 1) & 3;
      d.tag >>>= 3;
      d.bitcount -= 3;
      if (btype === 0) {
        storedBlock(d);
      } else if (btype === 1) {
        inflateBlock(d, fixedLit, fixedDist);
      } else if (btype === 2) {
        lt = new Tree(); dt = new Tree();
        decodeTrees(d, lt, dt);
        inflateBlock(d, lt, dt);
      } else {
        throw new Error('bad block type');
      }
      if (++blocks > 10000) throw new Error('too many blocks');
    } while (!bfinal);
    return d.out.subarray(0, d.len);
  }

  buildFixedTrees(fixedLit, fixedDist);
  buildBitsBase(lengthBits, lengthBase, 4, 3);
  buildBitsBase(distBits, distBase, 2, 1);
  lengthBits[28] = 0;
  lengthBase[28] = 258;

  var api = { inflateRaw: inflateRaw };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.JNInflate = api;
})(typeof self !== 'undefined' ? self : this);
