/**
 * The page count of a PDF, read from the file: the `/Count` of the page tree its catalog names (PDF 1.7 §7.7.2, §7.7.3.2). The
 * engine writes its dictionaries as plain text, not in object streams, so they are read as text; a file whose count cannot be
 * read fails, naming why.
 */
export function pageCount(bytes: Uint8Array): number {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const find = (pattern: RegExp, within: string, why: string): RegExpExecArray => {
    const found = pattern.exec(within);
    if (!found) throw new Error(`The rendered file has no page count to read: ${why}.`);
    return found;
  };
  find(/^%PDF-/, text, 'it is not a PDF');
  const at = find(/\/Type\s*\/Catalog\b/, text, 'it has no catalog').index;
  const catalog = text.slice(text.lastIndexOf(' obj', at), text.indexOf('endobj', at));
  const [, num, gen] = find(/\/Pages\s+(\d+)\s+(\d+)\s+R/, catalog, 'its catalog names no page tree');
  const start = find(new RegExp(`(?:^|\\s)${num}\\s+${gen}\\s+obj\\b`), text, `its page tree ${num} ${gen} R is missing`).index;
  const tree = text.slice(start, text.indexOf('endobj', start));
  const count = Number(find(/\/Count\s+(\d+)/, tree, 'its page tree has no /Count')[1]);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error(`The rendered file has no page count to read: its page tree counts ${count} pages.`);
  return count;
}
