import fs from 'node:fs';

// Normalizes a raw fMP4 recording (removes duplicate ftyp/moov from screenrecord restarts
// and rewrites strictly monotonic mfhd sequence_number + tfdt baseMediaDecodeTime starting at 0).
export function repairFmp4(inputPath, outputPath) {
  const buf = fs.readFileSync(inputPath);
  const out = [];
  let off = 0;
  let keptHeader = false;
  let seqNum = 1;
  let decodeTime = 0n;
  let pendingMoof = null;
  let frameCount = 0;

  while (off + 8 <= buf.length) {
    const size = buf.readUInt32BE(off);
    if (size < 8 || off + size > buf.length) break;
    const type = buf.toString('ascii', off + 4, off + 8);
    const slice = buf.subarray(off, off + size);

    if (type === 'ftyp' || type === 'moov') {
      if (!keptHeader) {
        out.push(Buffer.from(slice));
        if (type === 'moov') keptHeader = true;
      }
      pendingMoof = null;
    } else if (type === 'moof') {
      pendingMoof = Buffer.from(slice);
    } else if (type === 'mdat' && pendingMoof) {
      // Patch mfhd.sequence_number, tfdt.baseMediaDecodeTime, and read trun duration
      let duration = 3000n;
      let p = 8;
      while (p + 8 <= pendingMoof.length) {
        const bSize = pendingMoof.readUInt32BE(p);
        if (bSize < 8 || p + bSize > pendingMoof.length) break;
        const bType = pendingMoof.toString('ascii', p + 4, p + 8);
        if (bType === 'mfhd' && bSize >= 16) {
          pendingMoof.writeUInt32BE(seqNum++, p + 12);
        } else if (bType === 'traf') {
          let tp = p + 8;
          while (tp + 8 <= p + bSize) {
            const tbSize = pendingMoof.readUInt32BE(tp);
            if (tbSize < 8 || tp + tbSize > p + bSize) break;
            const tbType = pendingMoof.toString('ascii', tp + 4, tp + 8);
            if (tbType === 'tfdt' && tbSize >= 20) {
              const version = pendingMoof[tp + 8];
              if (version === 1) {
                pendingMoof.writeBigUInt64BE(decodeTime, tp + 12);
              } else {
                pendingMoof.writeUInt32BE(Number(decodeTime & 0xffffffffn), tp + 12);
              }
            } else if (tbType === 'trun' && tbSize >= 24) {
              const d = pendingMoof.readUInt32BE(tp + 20);
              if (d > 0 && d < 90000) duration = BigInt(d);
            }
            tp += tbSize;
          }
        }
        p += bSize;
      }
      decodeTime += duration;
      out.push(pendingMoof, Buffer.from(slice));
      pendingMoof = null;
      frameCount++;
    }

    off += size;
  }

  fs.writeFileSync(outputPath, Buffer.concat(out));
  return { frameCount, durationSec: Number(decodeTime) / 90000 };
}

if (process.argv[1] && process.argv[1].endsWith('repair-fmp4.mjs') && process.argv.length >= 4) {
  const res = repairFmp4(process.argv[2], process.argv[3]);
  console.log(JSON.stringify(res));
}
