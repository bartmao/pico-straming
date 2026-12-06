// Pure JS H.264 Annex-B -> Fragmented MP4 (fMP4) live muxer for MSE (ArkWeb / Chromium)

function u32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function u16(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16BE(v & 0xffff, 0);
  return b;
}

function box(type, ...parts) {
  const payload = Buffer.concat(parts);
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function fullBox(type, version, flags, ...parts) {
  const vf = Buffer.allocUnsafe(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >> 16) & 0xff;
  vf[2] = (flags >> 8) & 0xff;
  vf[3] = flags & 0xff;
  return box(type, vf, ...parts);
}

function buildFtyp() {
  return box(
    'ftyp',
    Buffer.from('isom', 'ascii'),
    u32(0x200),
    Buffer.from('isomiso2avc1mp41', 'ascii')
  );
}

function buildAvcC(sps, pps) {
  const head = Buffer.from([
    0x01,
    sps[1],
    sps[2],
    sps[3],
    0xff, // 4-byte NAL length prefix (lengthSizeMinusOne = 3)
    0xe1, // 1 SPS
  ]);
  return box('avcC', head, u16(sps.length), sps, Buffer.from([0x01]), u16(pps.length), pps);
}

function buildMoov(sps, pps, width, height, timescale = 90000) {
  const matrix = Buffer.from([
    0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00,
  ]);

  const mvhd = fullBox(
    'mvhd',
    0,
    0,
    u32(0), // creation_time
    u32(0), // modification_time
    u32(timescale),
    u32(0), // duration
    u32(0x00010000), // rate 1.0
    u16(0x0100), // volume 1.0
    Buffer.alloc(10),
    matrix,
    Buffer.alloc(24),
    u32(2) // next_track_ID
  );

  const tkhd = fullBox(
    'tkhd',
    0,
    0x000003,
    u32(0),
    u32(0),
    u32(1), // track_ID
    u32(0),
    u32(0), // duration
    Buffer.alloc(8),
    u16(0),
    u16(0),
    u16(0),
    u16(0),
    matrix,
    u32((width & 0xffff) << 16),
    u32((height & 0xffff) << 16)
  );

  const mdhd = fullBox(
    'mdhd',
    0,
    0,
    u32(0),
    u32(0),
    u32(timescale),
    u32(0),
    u16(0x55c4), // und
    u16(0)
  );

  const hdlr = fullBox(
    'hdlr',
    0,
    0,
    u32(0),
    Buffer.from('vide', 'ascii'),
    Buffer.alloc(12),
    Buffer.from('VideoHandler\0', 'ascii')
  );

  const vmhd = fullBox('vmhd', 0, 1, Buffer.alloc(8));
  const dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1));
  const dinf = box('dinf', dref);

  const avc1Body = Buffer.concat([
    Buffer.alloc(6),
    u16(1), // data_reference_index
    Buffer.alloc(16),
    u16(width),
    u16(height),
    u32(0x00480000), // horizresolution 72dpi
    u32(0x00480000), // vertresolution 72dpi
    u32(0),
    u16(1), // frame_count
    Buffer.alloc(32), // compressorname
    u16(0x0018), // depth 24
    u16(0xffff), // pre_defined = -1
    buildAvcC(sps, pps),
  ]);

  const stsd = fullBox('stsd', 0, 0, u32(1), box('avc1', avc1Body));
  const stts = fullBox('stts', 0, 0, u32(0));
  const stsc = fullBox('stsc', 0, 0, u32(0));
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(0));
  const stco = fullBox('stco', 0, 0, u32(0));
  const stbl = box('stbl', stsd, stts, stsc, stsz, stco);

  const minf = box('minf', vmhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, mdia);

  const trex = fullBox('trex', 0, 0, u32(1), u32(1), u32(3000), u32(0), u32(0));
  const mvex = box('mvex', trex);

  return box('moov', mvhd, trak, mvex);
}

function buildFragment(nal, seqNum, decodeTime, duration, isKeyFrame) {
  const mdatPayload = Buffer.concat([u32(nal.length), nal]);
  const sampleFlags = isKeyFrame ? 0x02000000 : 0x01010000;

  const mfhd = fullBox('mfhd', 0, 0, u32(seqNum));
  const tfhd = fullBox('tfhd', 0, 0x020000, u32(1)); // default-base-is-moof

  const tfdtTime = Buffer.allocUnsafe(8);
  tfdtTime.writeBigUInt64BE(BigInt(decodeTime), 0);
  const tfdt = fullBox('tfdt', 1, 0, tfdtTime);

  // Placeholder data_offset=0, patched once moof size is known
  const trunFlags = 0x000701; // data-offset | duration | size | flags
  const makeTrun = (dataOffset) =>
    fullBox(
      'trun',
      0,
      trunFlags,
      u32(1), // sample_count
      u32(dataOffset),
      u32(duration),
      u32(mdatPayload.length),
      u32(sampleFlags)
    );

  const dummyMoof = box('moof', mfhd, box('traf', tfhd, tfdt, makeTrun(0)));
  const dataOffset = dummyMoof.length + 8; // +8 for mdat header
  const moof = box('moof', mfhd, box('traf', tfhd, tfdt, makeTrun(dataOffset)));
  const mdat = box('mdat', mdatPayload);

  return Buffer.concat([moof, mdat]);
}

export class H264ToFmp4Muxer {
  constructor({ width = 1280, height = 640, fps = 30, onInit, onFragment }) {
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.timescale = 90000;
    this.defaultDuration = Math.round(this.timescale / fps);
    this.onInit = onInit;
    this.onFragment = onFragment;

    this.buffer = Buffer.alloc(0);
    this.sps = null;
    this.pps = null;
    this.initSegment = null;
    this.codec = null;
    this.seqNum = 1;
    this.decodeTime = 0;
    this.lastFrameTs = 0;
  }

  reset(width, height) {
    if (width) this.width = width;
    if (height) this.height = height;
    this.buffer = Buffer.alloc(0);
    this.sps = null;
    this.pps = null;
    this.initSegment = null;
    this.codec = null;
    this.lastFrameTs = 0;
  }

  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const nals = this._extractNals();
    for (const nal of nals) {
      this._handleNal(nal);
    }
  }

  _findStartCode(buf, from) {
    for (let i = from; i <= buf.length - 3; i++) {
      if (buf[i] === 0 && buf[i + 1] === 0) {
        if (buf[i + 2] === 1) return { index: i, len: 3 };
        if (i <= buf.length - 4 && buf[i + 2] === 0 && buf[i + 3] === 1) {
          return { index: i, len: 4 };
        }
      }
    }
    return null;
  }

  _extractNals() {
    const out = [];
    let first = this._findStartCode(this.buffer, 0);
    if (!first) return out;

    while (true) {
      const start = first.index + first.len;
      const next = this._findStartCode(this.buffer, start);
      if (!next) {
        this.buffer = this.buffer.subarray(first.index);
        break;
      }
      if (next.index > start) {
        out.push(Buffer.from(this.buffer.subarray(start, next.index)));
      }
      first = next;
    }
    return out;
  }

  _handleNal(nal) {
    if (nal.length === 0) return;
    const nalType = nal[0] & 0x1f;

    if (nalType === 7) {
      const changed = !this.sps || !this.sps.equals(nal);
      this.sps = nal;
      if (changed) this._tryEmitInit();
      return;
    }
    if (nalType === 8) {
      const changed = !this.pps || !this.pps.equals(nal);
      this.pps = nal;
      if (changed) this._tryEmitInit();
      return;
    }

    if (nalType !== 5 && nalType !== 1) return;
    if (!this.initSegment) return;

    const now = Date.now();
    let duration = this.defaultDuration;
    if (this.lastFrameTs > 0) {
      const dtMs = Math.min(Math.max(now - this.lastFrameTs, 16), 120);
      this.avgFrameMs = this.avgFrameMs ? this.avgFrameMs * 0.85 + dtMs * 0.15 : dtMs;
      duration = Math.round((this.avgFrameMs * this.timescale) / 1000);
    }
    this.lastFrameTs = now;

    const isKeyFrame = nalType === 5;
    const frag = buildFragment(nal, this.seqNum++, this.decodeTime, duration, isKeyFrame);
    this.decodeTime += duration;

    if (this.onFragment) {
      this.onFragment(frag, isKeyFrame);
    }
  }

  _tryEmitInit() {
    if (!this.sps || !this.pps) return;
    const hex = (n) => n.toString(16).padStart(2, '0');
    this.codec = `avc1.${hex(this.sps[1])}${hex(this.sps[2])}${hex(this.sps[3])}`;
    this.initSegment = Buffer.concat([buildFtyp(), buildMoov(this.sps, this.pps, this.width, this.height, this.timescale)]);
    if (this.onInit) {
      this.onInit(this.initSegment, this.codec);
    }
  }
}
