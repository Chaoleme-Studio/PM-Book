/**
 * Zero-dependency native `.xlsx` (OpenXML SpreadsheetML) reader.
 * Uses standard Web/Node24 `DecompressionStream('deflate-raw')` to unpack ZIP entries,
 * resolves `xl/sharedStrings.xml`, worksheet cells, inline strings, and merged cell ranges (`<mergeCell ref="A2:A5"/>`)
 * so contract functional module spreadsheets (`一级模块 | 二级模块 | 三级模块 | 需求内容`) import directly!
 */

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持原生 ZIP 解压，请另存为 CSV 后导入。');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  // Read and write MUST run concurrently so Web Streams internal highWaterMark (~16KB) never deadlocks on larger sheets!
  const readTask = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  })();

  const writeTask = (async () => {
    await writer.write(new Uint8Array(compressed));
    await writer.close();
  })();

  await Promise.all([readTask, writeTask]);

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

async function unzipXlsxEntries(buffer: ArrayBuffer | Uint8Array): Promise<Map<string, string>> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 22 || readUint32LE(bytes, 0) !== 0x04034b50) {
    throw new Error('文件不是有效的 .xlsx 工作簿（ZIP 签名校验失败，若为旧版 .xls 请另存为 .xlsx 或 .csv）。');
  }

  // Locate End of Central Directory (EOCD: 0x06054b50) scanning backwards from end
  let eocdOffset = -1;
  const minEocd = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minEocd; i -= 1) {
    if (readUint32LE(bytes, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无法解析 .xlsx 文件目录结构（缺少 EOCD 记录）。');
  }

  const totalEntries = readUint16LE(bytes, eocdOffset + 10);
  const cdOffset = readUint32LE(bytes, eocdOffset + 16);
  const decoder = new TextDecoder('utf-8');
  const xmlFiles = new Map<string, string>();

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= bytes.length; idx += 1) {
    if (readUint32LE(bytes, ptr) !== 0x02014b50) break;
    const method = readUint16LE(bytes, ptr + 10);
    const compSize = readUint32LE(bytes, ptr + 20);
    const nameLen = readUint16LE(bytes, ptr + 28);
    const extraLen = readUint16LE(bytes, ptr + 30);
    const commentLen = readUint16LE(bytes, ptr + 32);
    const localHeaderOffset = readUint32LE(bytes, ptr + 42);
    const entryName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!entryName.endsWith('.xml') && !entryName.endsWith('.rels')) continue;
    if (localHeaderOffset + 30 > bytes.length || readUint32LE(bytes, localHeaderOffset) !== 0x04034b50) continue;

    const lNameLen = readUint16LE(bytes, localHeaderOffset + 26);
    const lExtraLen = readUint16LE(bytes, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);

    let rawBytes: Uint8Array;
    if (method === 0) {
      rawBytes = slice;
    } else if (method === 8) {
      rawBytes = await inflateRawBytes(slice);
    } else {
      continue;
    }
    xmlFiles.set(entryName, decoder.decode(rawBytes));
  }

  return xmlFiles;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractTextFromSiOrIs(xmlFragment: string): string {
  const parts: string[] = [];
  // Strip phonetic ruby readings (<rPh>...</rPh>) so Chinese Excel cells don't duplicate pinyin!
  const withoutPhonetic = xmlFragment.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null = tRe.exec(withoutPhonetic);
  while (m !== null) {
    parts.push(decodeXmlEntities(m[1]));
    m = tRe.exec(withoutPhonetic);
  }
  return parts.join('');
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const list: string[] = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null = siRe.exec(xml);
  while (m !== null) {
    list.push(extractTextFromSiOrIs(m[1]));
    m = siRe.exec(xml);
  }
  return list;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.toUpperCase().charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!m) return null;
  return { col: colLettersToIndex(m[1]), row: parseInt(m[2], 10) - 1 };
}

function resolveFirstWorksheetXml(entries: Map<string, string>): string {
  // Respect workbook.xml sheet ordering + workbook.xml.rels target when available
  const wbXml = entries.get('xl/workbook.xml');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels');
  if (wbXml && relsXml) {
    const sheetMatch = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wbXml);
    if (sheetMatch) {
      const rId = sheetMatch[1];
      const relRe = new RegExp(`<Relationship\\b[^>]*Id="${rId}"[^>]*Target="([^"]+)"`, 'i');
      const relMatch = relRe.exec(relsXml) || new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rId}"`, 'i').exec(relsXml);
      if (relMatch) {
        const rawTarget = relMatch[1].replace(/^\/+/, '');
        const normalized = rawTarget.startsWith('xl/') ? rawTarget : `xl/${rawTarget}`;
        const hit = entries.get(normalized);
        if (hit) return hit;
      }
    }
  }
  if (entries.has('xl/worksheets/sheet1.xml')) {
    return entries.get('xl/worksheets/sheet1.xml')!;
  }
  for (const [k, v] of entries.entries()) {
    if (k.startsWith('xl/worksheets/sheet') && k.endsWith('.xml')) return v;
  }
  throw new Error('未在 .xlsx 文件中找到任何工作表（Worksheet）。');
}

/**
 * Parses the first worksheet of an `.xlsx` file into a 2D array of cell strings,
 * automatically propagating vertical/horizontal merged cells (`<mergeCell ref="A2:A5"/>`)
 * so hierarchical columns (一级模块 / 二级模块 / 三级模块) remain intact.
 */
export async function parseXlsxBufferToRows(buffer: ArrayBuffer | Uint8Array): Promise<string[][]> {
  const entries = await unzipXlsxEntries(buffer);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml'));
  const sheetXml = resolveFirstWorksheetXml(entries);

  const grid = new Map<number, Map<number, string>>();
  let maxRow = -1;
  let maxCol = -1;

  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rMatch: RegExpExecArray | null = rowRe.exec(sheetXml);
  let fallbackRowIdx = 0;

  while (rMatch !== null) {
    const rowAttrs = rMatch[1];
    const rowBody = rMatch[2];
    const rNumMatch = /\br="(\d+)"/.exec(rowAttrs);
    const rowIdx = rNumMatch ? parseInt(rNumMatch[1], 10) - 1 : fallbackRowIdx;
    fallbackRowIdx = rowIdx + 1;

    const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cMatch: RegExpExecArray | null = cellRe.exec(rowBody);
    let fallbackColIdx = 0;

    while (cMatch !== null) {
      const cAttrs = cMatch[1];
      const cBody = cMatch[2] || '';
      const refMatch = /\br="([A-Za-z]+\d+)"/.exec(cAttrs);
      const parsedRef = refMatch ? parseCellRef(refMatch[1]) : null;
      const colIdx = parsedRef ? parsedRef.col : fallbackColIdx;
      fallbackColIdx = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/.exec(cAttrs);
      const cellType = typeMatch ? typeMatch[1] : '';
      let val: string;

      if (cellType === 'inlineStr') {
        const isMatch = /<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/.exec(cBody);
        val = extractTextFromSiOrIs(isMatch ? isMatch[1] : cBody);
      } else {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cBody);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1].trim()) : '';
        if (cellType === 's') {
          const sIdx = parseInt(rawV, 10);
          val = Number.isFinite(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : '';
        } else if (cellType === 'b') {
          val = rawV === '1' ? 'TRUE' : 'FALSE';
        } else {
          val = rawV;
        }
      }

      if (val !== '') {
        let rMap = grid.get(rowIdx);
        if (!rMap) {
          rMap = new Map<number, string>();
          grid.set(rowIdx, rMap);
        }
        rMap.set(colIdx, val.trim());
        if (rowIdx > maxRow) maxRow = rowIdx;
        if (colIdx > maxCol) maxCol = colIdx;
      }

      cMatch = cellRe.exec(rowBody);
    }

    rMatch = rowRe.exec(sheetXml);
  }

  // Propagate vertical merged cells (e.g. A2:A6 in 一级功能模块 column) so child rows inherit their merged group name
  const mergeRe = /<mergeCell\b[^>]*ref="([A-Za-z]+\d+):([A-Za-z]+\d+)"/g;
  let mMatch: RegExpExecArray | null = mergeRe.exec(sheetXml);
  while (mMatch !== null) {
    const start = parseCellRef(mMatch[1]);
    const end = parseCellRef(mMatch[2]);
    if (start && end && start.col === end.col && end.row > start.row) {
      const topVal = grid.get(start.row)?.get(start.col) ?? '';
      if (topVal) {
        for (let r = start.row + 1; r <= end.row; r += 1) {
          let rMap = grid.get(r);
          if (!rMap) {
            rMap = new Map<number, string>();
            grid.set(r, rMap);
          }
          if (!rMap.get(start.col)) {
            rMap.set(start.col, topVal);
            if (r > maxRow) maxRow = r;
          }
        }
      }
    }
    mMatch = mergeRe.exec(sheetXml);
  }

  if (maxRow < 0 || maxCol < 0) return [];

  const rows: string[][] = [];
  for (let r = 0; r <= maxRow; r += 1) {
    const rMap = grid.get(r);
    if (!rMap) continue;
    const rowArr: string[] = [];
    let hasNonEmpty = false;
    for (let c = 0; c <= maxCol; c += 1) {
      const v = rMap.get(c) ?? '';
      if (v) hasNonEmpty = true;
      rowArr.push(v);
    }
    if (hasNonEmpty) rows.push(rowArr);
  }
  return rows;
}
