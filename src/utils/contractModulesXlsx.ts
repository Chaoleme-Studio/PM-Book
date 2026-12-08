import type { ContractModule } from '@/types/pmbook';
import { canSetParent, flattenHierarchyTree } from '@/utils/hierarchyRollup';

/** Refuse characters the XLSX writer would otherwise remove silently. */
function assertExportableCell(value: string): void {
  if (value.length > 32767) throw new Error('功能模块文本超过 Excel 单元格长度上限，无法无损导出。');
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const invalid = code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) ||
      (code >= 0x7f && code <= 0x84) || (code >= 0x86 && code <= 0x9f) ||
      (code >= 0xd800 && code <= 0xdfff) || (code >= 0xfdd0 && code <= 0xfdef) ||
      code === 0xfffd || code === 0xfffe || code === 0xffff ||
      (code > 0xffff && (code & 0xffff) >= 0xfffe);
    if (invalid) throw new Error('功能模块文本含 Excel 不支持的控制字符，无法无损导出。');
  }
}

/** Workbook-local row keys preserve structure even when business codes are empty or duplicated. */
export function contractModuleWorkbookRows(modules: ReadonlyArray<ContractModule>): string[][] {
  if (modules.length > 1048575) throw new Error('功能模块数量超过 Excel 工作表行数上限。');
  const byId = new Map<string, ContractModule>();
  for (const module of modules) {
    if (!module.id || byId.has(module.id)) throw new Error('功能模块标识缺失或重复，无法安全导出层级。');
    byId.set(module.id, module);
  }
  for (const module of modules) {
    if (module.parentId && (!byId.has(module.parentId) || !canSetParent(modules, module.id, module.parentId))) {
      throw new Error(`功能模块「${module.name}」的上级不存在或存在循环，无法安全导出层级。`);
    }
  }
  const flat = flattenHierarchyTree(modules, (module) => module.name);
  const rowKeys = new Map(flat.map((entry, index) => [entry.node.id, `ROW-${String(index + 1).padStart(6, '0')}`]));
  const rows = [['模块编码', '模块名称', '上级模块编码', '合同范围', '说明', '导出行标识', '上级导出行标识', '编码来源']];
  for (const { node } of flat) {
    rows.push([
      node.code ?? '',
      node.name,
      node.parentId ? byId.get(node.parentId)?.code ?? '' : '',
      node.scope === 'out' ? '合同外' : '合同内',
      node.description ?? '',
      rowKeys.get(node.id) ?? '',
      node.parentId ? rowKeys.get(node.parentId) ?? '' : '',
      node.codeSource === 'auto' ? '自动' : '手工',
    ]);
  }
  for (const row of rows) for (const value of row) assertExportableCell(value);
  return rows;
}

/** Add the OOXML Normal named style without changing any existing cell formats. */
function addNormalCellStyle(xml: string): string {
  const hasStyleFormats = /<cellStyleXfs(?:\s|>)/.test(xml);
  const hasNamedStyles = /<cellStyles(?:\s|>)/.test(xml);
  if (hasStyleFormats || hasNamedStyles) {
    if (hasStyleFormats && hasNamedStyles && /<cellStyle\b[^>]*\bbuiltinId=["']0["']/.test(xml)) return xml;
    throw new Error('工作簿已有的命名单元格样式不完整，已取消导出。');
  }
  for (const name of ['fonts', 'fills', 'borders']) {
    const count = new RegExp(`<${name}\\b[^>]*\\bcount=["']([0-9]+)["']`).exec(xml);
    if (!count || Number(count[1]) < 1) throw new Error('工作簿默认字体、填充或边框缺失，已取消导出。');
  }
  const starts = [...xml.matchAll(/<cellXfs(?:\s|>)/g)];
  const ends = [...xml.matchAll(/<\/cellXfs>/g)];
  if (starts.length !== 1 || ends.length !== 1 || starts[0].index >= ends[0].index) {
    throw new Error('工作簿单元格样式结构异常，已取消导出。');
  }
  // ISO/IEC 29500-1 §18.8.39: cellStyleXfs precedes cellXfs, then cellStyles.
  const start = starts[0].index;
  const end = ends[0].index + ends[0][0].length;
  const normalFormat = '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>';
  const normalStyle = '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>';
  return xml.slice(0, start) + normalFormat + xml.slice(start, end) + normalStyle + xml.slice(end);
}

/** Creates a real XLSX workbook, treating every cell as a literal string. */
export async function exportContractModulesXlsx(modules: ReadonlyArray<ContractModule>): Promise<Blob> {
  const rows = contractModuleWorkbookRows(modules);
  const { default: writeExcelFile } = await import('write-excel-file/universal-single-thread');
  const cells = rows.map((row, rowIndex) => row.map((value) => ({
    type: String,
    value,
    ...(rowIndex === 0 ? { fontWeight: 'bold' as const } : {}),
  })));
  const workbook = writeExcelFile(cells, {
    sheet: '合同功能模块',
    stickyRowsCount: 1,
    columns: [18, 28, 18, 12, 46, 18, 20, 12].map((width) => ({ width })),
  }, {
    features: [{ files: { transform: { 'xl/styles.xml': { transform: addNormalCellStyle } } } }],
  });
  if (!rows.some((row) => row.some((value) => value.includes('\r')))) return workbook.toBlob();

  // XML normalizes literal CR characters to LF. Encode CR as a character
  // reference inside cell text so Excel and other XML readers retain it.
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import('fflate');
  const files = unzipSync(new Uint8Array(await workbook.toArrayBuffer()));
  let encoded = 0;
  for (const name of Object.keys(files)) {
    if (name !== 'xl/sharedStrings.xml' && !/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const xml = strFromU8(files[name]);
    const patched = xml.replace(/(<t(?:\s[^>]*)?>)([\s\S]*?)(<\/t>)/g, (_match, open: string, text: string, close: string) => {
      return open + text.replace(/\r/g, () => { encoded += 1; return '&#13;'; }) + close;
    });
    files[name] = strToU8(patched);
  }
  if (!encoded) throw new Error('无法无损编码文本中的回车符，已取消导出。');
  return new Blob([new Uint8Array(zipSync(files))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
