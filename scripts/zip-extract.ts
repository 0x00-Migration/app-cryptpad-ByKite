import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

export interface ExtractZipOptions {
  zipPath: string;
  destDir: string;
  shouldInclude?: (entryPath: string) => boolean;
}

export interface ExtractZipResult {
  extractedFiles: number;
  skippedEntries: number;
  extractedBytes: number;
}

/**
 * Pure Node/Bun selective ZIP extractor reading the Central Directory directly
 * from disk so large archives (e.g. 556 MB OnlyOffice bundle) extract in seconds
 * using minimal memory and zero external OS binaries (`unzip`).
 */
export function extractZipSelective(opts: ExtractZipOptions): ExtractZipResult {
  const { zipPath, destDir, shouldInclude } = opts;
  const fd = fs.openSync(zipPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const fileSize = stat.size;
    if (fileSize < 22) {
      throw new Error(`Invalid ZIP archive (too small): ${zipPath}`);
    }

    // Locate End of Central Directory record within the final 65557 bytes.
    const tailLen = Math.min(fileSize, 65557);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, fileSize - tailLen);

    let eocdOffset = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tailBuf.readUInt32LE(i) === SIG_EOCD) {
        const commentLen = tailBuf.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailLen) {
          eocdOffset = i;
          break;
        }
      }
    }
    if (eocdOffset === -1) {
      throw new Error(`Could not locate ZIP End of Central Directory in ${zipPath}`);
    }

    const totalEntries = tailBuf.readUInt16LE(eocdOffset + 10);
    const cdSize = tailBuf.readUInt32LE(eocdOffset + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdOffset + 16);

    const cdBuf = Buffer.allocUnsafe(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const resolvedDest = path.resolve(destDir);
    fs.mkdirSync(resolvedDest, { recursive: true });
    const createdDirs = new Set<string>([resolvedDest]);

    const ensureDir = (dir: string) => {
      if (createdDirs.has(dir)) return;
      fs.mkdirSync(dir, { recursive: true });
      createdDirs.add(dir);
    };

    let cursor = 0;
    let extractedFiles = 0;
    let skippedEntries = 0;
    let extractedBytes = 0;
    const locHeader = Buffer.allocUnsafe(30);

    for (let idx = 0; idx < totalEntries && cursor + 46 <= cdSize; idx++) {
      if (cdBuf.readUInt32LE(cursor) !== SIG_CEN) {
        throw new Error(`Invalid Central Directory signature at entry ${idx}`);
      }
      const method = cdBuf.readUInt16LE(cursor + 10);
      const compSize = cdBuf.readUInt32LE(cursor + 20);
      const uncompSize = cdBuf.readUInt32LE(cursor + 24);
      const nameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const localOffset = cdBuf.readUInt32LE(cursor + 42);

      const rawName = cdBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
      cursor += 46 + nameLen + extraLen + commentLen;

      // Normalize slashes and guard against path traversal.
      const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normalized || normalized.endsWith('/')) {
        continue;
      }
      if (normalized.split('/').includes('..')) {
        throw new Error(`Refusing path-traversal ZIP entry: ${rawName}`);
      }

      if (shouldInclude && !shouldInclude(normalized)) {
        skippedEntries++;
        continue;
      }

      const outPath = path.resolve(resolvedDest, normalized);
      if (!outPath.startsWith(resolvedDest + path.sep)) {
        throw new Error(`Refusing escaped output path: ${outPath}`);
      }

      fs.readSync(fd, locHeader, 0, 30, localOffset);
      if (locHeader.readUInt32LE(0) !== SIG_LOC) {
        throw new Error(`Invalid Local File Header for ${normalized}`);
      }
      const locNameLen = locHeader.readUInt16LE(26);
      const locExtraLen = locHeader.readUInt16LE(28);
      const dataOffset = localOffset + 30 + locNameLen + locExtraLen;

      const compBuf = Buffer.allocUnsafe(compSize);
      if (compSize > 0) {
        fs.readSync(fd, compBuf, 0, compSize, dataOffset);
      }

      let outBuf: Buffer;
      if (method === 0) {
        outBuf = compBuf;
      } else if (method === 8) {
        outBuf = zlib.inflateRawSync(compBuf);
      } else {
        throw new Error(`Unsupported ZIP compression method ${method} for ${normalized}`);
      }

      if (outBuf.length !== uncompSize) {
        throw new Error(`Size mismatch extracting ${normalized}: got ${outBuf.length}, expected ${uncompSize}`);
      }

      ensureDir(path.dirname(outPath));
      fs.writeFileSync(outPath, outBuf);
      extractedFiles++;
      extractedBytes += outBuf.length;
    }

    return { extractedFiles, skippedEntries, extractedBytes };
  } finally {
    fs.closeSync(fd);
  }
}
