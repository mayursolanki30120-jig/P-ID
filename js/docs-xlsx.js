/* P&ID Designer — docs-xlsx.js
 * PID.XLSX: a small, dependency-free writer for real Office Open XML workbooks (.xlsx) and the ZIP container they live in.
 *
 *   PID.XLSX.workbook({ title, author, sheets: [sheetSpec] }) -> Blob (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet)
 *   PID.XLSX.bytes(spec) -> Uint8Array            (same, raw bytes; used by tests)
 *   PID.XLSX.zip([{name, data: string|Uint8Array}]) -> Uint8Array   (stored entries, CRC-32, UTF-8 names)
 *   PID.XLSX.crc32(bytes), colName(i0) -> 'A', ref(r0, c0) -> 'A1', safeSheetName(name, used)
 *
 * sheetSpec = {
 *   name,                                   // tab name (made unique and valid: max 31 chars, no []:*?/\)
 *   cols: [width, ...],                      // column widths in Excel character units
 *   rows: [[cell, ...], ...],                // cell = value | null | {v, s, t?: 'n'|'s'}; rows may be {cells, h} for a height (pt)
 *   merges: ['A1:F1', {r, c, r2, c2}],       // merged ranges (0-based objects or A1 refs)
 *   freeze: {row, col},                      // frozen panes: rows above `row` / columns left of `col` stay visible
 *   autoFilter: 'A4:L40' | {r, c, r2, c2},
 *   printTitleRows: [r0, r1],                // rows repeated at the top of every printed page (0-based, inclusive)
 *   landscape: bool, fitWidth: bool, paper: 'A4'|'A3'|'Letter',
 *   hidden: bool,                             // the tab is not shown
 *   validations: [{range: {r, c, r2, c2}, list: [text]}],  // drop-down lists
 *   header: '&L...&C...&R...', footer: '...'  // Excel header / footer codes (&P page, &N pages, &D date)
 * }
 * Style names for cells (s): 'title', 'subtitle', 'meta', 'metaLabel', 'head', 'cell', 'num', 'label', 'section',
 *   'group', 'center', 'riskLow', 'riskMed', 'riskHigh', 'muted'. Numbers are written as numbers; strings as inline strings.
 */
(function (PID) {
  'use strict';

  /* ---------------------------------------------------------------------------------------------------------------
   * CRC-32 + ZIP (store method)
   * ------------------------------------------------------------------------------------------------------------- */

  let CRC_TABLE = null;
  function crcTable() {
    if (CRC_TABLE) return CRC_TABLE;
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
    return CRC_TABLE;
  }
  function crc32(bytes) {
    const t = crcTable();
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  const utf8 = s => new TextEncoder().encode(String(s));

  /** DOS date/time words for a JS Date. */
  function dosTime(d) {
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { time: time & 0xFFFF, date: date & 0xFFFF };
  }

  /** ZIP archive of the given entries (no compression). */
  function zip(files, when) {
    const now = dosTime(when || new Date());
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const name = utf8(f.name);
      const data = typeof f.data === 'string' ? utf8(f.data) : f.data;
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);         // version needed
      local.setUint16(6, 0x0800, true);     // UTF-8 names
      local.setUint16(8, 0, true);          // stored
      local.setUint16(10, now.time, true);
      local.setUint16(12, now.date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);            // version made by
      cd.setUint16(6, 20, true);            // version needed
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(10, 0, true);
      cd.setUint16(12, now.time, true);
      cd.setUint16(14, now.date, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true);
      cd.setUint16(30, 0, true);            // extra
      cd.setUint16(32, 0, true);            // comment
      cd.setUint16(34, 0, true);            // disk
      cd.setUint16(36, 0, true);            // internal attrs
      cd.setUint32(38, 0, true);            // external attrs
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  }

  /* ---------------------------------------------------------------------------------------------------------------
   * SpreadsheetML
   * ------------------------------------------------------------------------------------------------------------- */

  // characters that are not allowed in XML 1.0 are dropped
  // eslint-disable-next-line no-control-regex
  const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
  const esc = s => String(s === null || s === undefined ? '' : s).replace(BAD_XML, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function colName(i) {
    let s = '';
    let n = i + 1;
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  const ref = (r, c) => colName(c) + (r + 1);
  const rangeRef = x => (typeof x === 'string' ? x : `${ref(x.r, x.c)}:${ref(x.r2, x.c2)}`);

  function safeSheetName(name, used) {
    let base = String(name || 'Sheet').replace(/[[\]:*?/\\]/g, '-').replace(/^'+|'+$/g, '').trim() || 'Sheet';
    base = base.slice(0, 31);
    let n = base, i = 2;
    const taken = x => used && Array.from(used).some(u => u.toLowerCase() === x.toLowerCase());
    while (taken(n)) { const suf = ` (${i++})`; n = base.slice(0, 31 - suf.length) + suf; }
    if (used) used.add(n);
    return n;
  }

  // style table: name -> cellXfs index (see stylesXML)
  const STYLE = {
    default: 0, title: 1, subtitle: 2, head: 3, cell: 4, num: 5, label: 6, section: 7, riskLow: 8, riskMed: 9, riskHigh: 10,
    metaLabel: 11, meta: 12, group: 13, center: 14, muted: 15, text: 16, number: 17, ro: 18, // 16-18: js/excel-lib.js
  };

  function stylesXML() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="6">
<font><sz val="10"/><color rgb="FF1B2130"/><name val="Arial"/><family val="2"/></font>
<font><b/><sz val="10"/><color rgb="FF1B2130"/><name val="Arial"/><family val="2"/></font>
<font><b/><sz val="14"/><color rgb="FF0F172A"/><name val="Arial"/><family val="2"/></font>
<font><sz val="9"/><color rgb="FF586172"/><name val="Arial"/><family val="2"/></font>
<font><b/><sz val="10"/><color rgb="FF1D4ED8"/><name val="Arial"/><family val="2"/></font>
<font><i/><sz val="9"/><color rgb="FF8A92A0"/><name val="Arial"/><family val="2"/></font>
</fonts>
<fills count="8">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFDCE3EE"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF2F4F7"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFC6EFCE"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFEB9C"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFEEF2FF"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="3">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FF8A92A0"/></left><right style="thin"><color rgb="FF8A92A0"/></right><top style="thin"><color rgb="FF8A92A0"/></top><bottom style="thin"><color rgb="FF8A92A0"/></bottom><diagonal/></border>
<border><left/><right/><top/><bottom style="medium"><color rgb="FF1B2130"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="19">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="4" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="49" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  }

  const isNumeric = v => typeof v === 'number' && isFinite(v);

  function cellXML(r, c, cell) {
    if (cell === null || cell === undefined) return '';
    let v = cell, s = 0, t = null;
    if (typeof cell === 'object' && !(cell instanceof Date)) {
      v = cell.v; s = STYLE[cell.s] !== undefined ? STYLE[cell.s] : (typeof cell.s === 'number' ? cell.s : 0); t = cell.t || null;
    }
    const at = ref(r, c);
    const sAttr = s ? ` s="${s}"` : '';
    if (v === null || v === undefined || v === '') return s ? `<c r="${at}"${sAttr}/>` : '';
    if ((t === 'n' || (t === null && isNumeric(v))) && isFinite(+v)) return `<c r="${at}"${sAttr}><v>${+v}</v></c>`;
    const text = esc(v).replace(/\r\n?/g, '\n');
    return `<c r="${at}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
  }

  const PAPER = { Letter: 1, A3: 8, A4: 9 };

  function sheetXML(sh) {
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    let maxC = 0;
    rows.forEach(row => { const cells = Array.isArray(row) ? row : (row && row.cells) || []; maxC = Math.max(maxC, cells.length); });
    const cols = Array.isArray(sh.cols) ? sh.cols : [];
    maxC = Math.max(maxC, cols.length, 1);
    const dim = `A1:${ref(Math.max(0, rows.length - 1), maxC - 1)}`;
    const fz = sh.freeze && (sh.freeze.row || sh.freeze.col) ? sh.freeze : null;
    let views = '<sheetViews><sheetView workbookViewId="0"';
    if (sh.zoom) views += ` zoomScale="${sh.zoom}"`;
    if (sh.gridLines === false) views += ' showGridLines="0"';
    views += '>';
    if (fz) {
      const tl = ref(fz.row || 0, fz.col || 0);
      const pane = fz.row && fz.col ? 'bottomRight' : (fz.row ? 'bottomLeft' : 'topRight');
      views += `<pane${fz.col ? ` xSplit="${fz.col}"` : ''}${fz.row ? ` ySplit="${fz.row}"` : ''} topLeftCell="${tl}" activePane="${pane}" state="frozen"/>`;
      views += `<selection pane="${pane}" activeCell="${tl}" sqref="${tl}"/>`;
    }
    views += '</sheetView></sheetViews>';
    const colXML = cols.length
      ? '<cols>' + cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(2, +w || 10).toFixed(2)}" customWidth="1"/>`).join('') + '</cols>'
      : '';
    const data = rows.map((row, r) => {
      const cells = Array.isArray(row) ? row : (row && row.cells) || [];
      const h = row && !Array.isArray(row) && row.h ? ` ht="${+row.h}" customHeight="1"` : '';
      const body = cells.map((cell, c) => cellXML(r, c, cell)).join('');
      return `<row r="${r + 1}"${h}>${body}</row>`;
    }).join('');
    const merges = Array.isArray(sh.merges) && sh.merges.length
      ? `<mergeCells count="${sh.merges.length}">${sh.merges.map(m => `<mergeCell ref="${rangeRef(m)}"/>`).join('')}</mergeCells>` : '';
    const af = sh.autoFilter ? `<autoFilter ref="${rangeRef(sh.autoFilter)}"/>` : '';
    // drop-down lists; Excel takes at most 255 characters and no commas inside a choice. Other texts stay allowed.
    const lists = (sh.validations || []).filter(v => v.list.length && v.list.join(',').length <= 255 && !v.list.some(x => /[,"]/.test(x)));
    const dv = lists.length ? `<dataValidations count="${lists.length}">${lists.map(v => `<dataValidation type="list" errorStyle="warning" allowBlank="1" showErrorMessage="1" sqref="${rangeRef(v.range)}"><formula1>${esc(`"${v.list.join(',')}"`)}</formula1></dataValidation>`).join('')}</dataValidations>` : '';
    const fit = sh.fitWidth !== false;
    const setup = `<pageSetup paperSize="${PAPER[sh.paper] || 9}" orientation="${sh.landscape ? 'landscape' : 'portrait'}"${fit ? ' fitToWidth="1" fitToHeight="0"' : ''}/>`;
    const hf = sh.header || sh.footer
      ? `<headerFooter>${sh.header ? `<oddHeader>${esc(sh.header)}</oddHeader>` : ''}${sh.footer ? `<oddFooter>${esc(sh.footer)}</oddFooter>` : ''}</headerFooter>` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheetPr>${fit ? '<pageSetUpPr fitToPage="1"/>' : ''}</sheetPr><dimension ref="${dim}"/>${views}<sheetFormatPr defaultRowHeight="13.2"/>${colXML}` +
      `<sheetData>${data}</sheetData>${af}${merges}${dv}<printOptions horizontalCentered="1"/>` +
      '<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.25" footer="0.25"/>' +
      `${setup}${hf}</worksheet>`;
  }

  function bytes(spec) {
    spec = spec || {};
    const used = new Set();
    const sheets = (Array.isArray(spec.sheets) && spec.sheets.length ? spec.sheets : [{ name: 'Sheet1', rows: [] }])
      .map(s => Object.assign({}, s, { name: safeSheetName(s.name, used) }));
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const files = [];
    files.push({
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
        '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
        '</Types>',
    });
    files.push({
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
        '</Relationships>',
    });
    files.push({
      name: 'docProps/core.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
        `<dc:title>${esc(spec.title || '')}</dc:title><dc:subject>${esc(spec.subject || '')}</dc:subject><dc:creator>${esc(spec.author || 'P&ID Designer')}</dc:creator>` +
        `<cp:lastModifiedBy>P&amp;ID Designer</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>` +
        `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
    });
    files.push({
      name: 'docProps/app.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
        `<Application>P&amp;ID Designer</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop>` +
        `<HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>${sheets.length}</vt:i4></vt:variant></vt:vector></HeadingPairs>` +
        `<TitlesOfParts><vt:vector size="${sheets.length}" baseType="lpstr">${sheets.map(s => `<vt:lpstr>${esc(s.name)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts>` +
        '<AppVersion>16.0300</AppVersion></Properties>',
    });
    const defined = [];
    sheets.forEach((s, i) => {
      const q = `'${s.name.replace(/'/g, "''")}'`;
      if (Array.isArray(s.printTitleRows) && s.printTitleRows.length === 2) {
        defined.push(`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(q)}!$${s.printTitleRows[0] + 1}:$${s.printTitleRows[1] + 1}</definedName>`);
      }
      if (s.autoFilter) {
        const rr = rangeRef(s.autoFilter).split(':').map(x => x.replace(/^([A-Z]+)(\d+)$/, '$$$1$$$2'));
        defined.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(q)}!${rr.join(':')}</definedName>`);
      }
    });
    files.push({
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000" activeTab="0"/></bookViews>' +
        `<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('')}</sheets>` +
        (defined.length ? `<definedNames>${defined.join('')}</definedNames>` : '') +
        '</workbook>',
    });
    files.push({
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        '</Relationships>',
    });
    files.push({ name: 'xl/styles.xml', data: stylesXML() });
    sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXML(s) }));
    return zip(files);
  }

  const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function workbook(spec) { return new Blob([bytes(spec)], { type: MIME }); }

  PID.XLSX = { workbook, bytes, zip, crc32, colName, ref, rangeRef, safeSheetName, STYLE, MIME, _sheetXML: sheetXML };
})(window.PID);
