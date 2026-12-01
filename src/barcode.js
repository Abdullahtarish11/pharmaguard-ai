/**
 * محلل الباركود القياسي وGS1 DataMatrix وQR وGS1 Digital Link الخاص بالأدوية.
 * يدعم:
 * - الباركود الخطي التقليدي (EAN-13 / EAN-8 / UPC-A / UPC-E / Code-128).
 * - باركود GS1 ثنائي الأبعاد بالصيغة الخام المفصولة بـ FNC1 (\u001d)
 *   أو صيغة الأقواس المقروءة مثل (01)06291000012345(17)270831(10)LOT42(21)SER99.
 * - روابط GS1 Digital Link في QR مثل https://id.gs1.org/01/06291000012345/10/LOT42/21/SER99?17=270831.
 */

const GS = '\u001d';
const SYMBOLOGY_PREFIX_RE = /^\](d2|C1|e0|E0|Q3|Q1)/i;

function parseGs1Expiry(yymmdd) {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  let dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  if (dd === 0) {
    // في معيار GS1 يعني اليوم 00 آخر يوم في الشهر.
    dd = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  }
  const check = new Date(Date.UTC(year, mm - 1, dd));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== mm - 1 || check.getUTCDate() !== dd) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export function isValidGtinCheckDigit(digits) {
  const clean = String(digits ?? '').trim();
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(clean)) return null;
  const body = clean.slice(0, -1);
  const check = Number(clean.slice(-1));
  let sum = 0;
  for (let i = body.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const num = Number(body[i]);
    sum += pos % 2 === 0 ? num * 3 : num;
  }
  const expected = (10 - (sum % 10)) % 10;
  return check === expected;
}

export function deriveUsNdcCandidates(digits) {
  const clean = String(digits ?? '').replace(/\D/g, '');
  let upc12 = null;
  if (clean.length === 12) upc12 = clean;
  else if (clean.length === 13 && clean.startsWith('0')) upc12 = clean.slice(1);
  else if (clean.length === 14 && clean.startsWith('00')) upc12 = clean.slice(2);

  if (!upc12) return [];

  const out = new Set();
  // الصيغة الأميركية في الصيدليات داخل UPC-A تبدأ بـ 3 متبوعًا بـ 10 أرقام NDC ثم رقم تحقق
  if (upc12.startsWith('3') && upc12.length === 12) {
    const ndc10 = upc12.slice(1, 11);
    out.add(`${ndc10.slice(0, 4)}-${ndc10.slice(4, 8)}-${ndc10.slice(8, 10)}`);
    out.add(`${ndc10.slice(0, 5)}-${ndc10.slice(5, 8)}-${ndc10.slice(8, 10)}`);
    out.add(`${ndc10.slice(0, 5)}-${ndc10.slice(5, 9)}-${ndc10.slice(9, 10)}`);
    out.add(ndc10);
  }
  return [...out];
}

function buildBarcodeCandidates(barcode, gtin) {
  const set = new Set();
  for (const val of [barcode, gtin]) {
    const clean = String(val ?? '').trim();
    if (!clean) continue;
    set.add(clean);
    if (/^\d{14}$/.test(clean) && clean.startsWith('0')) {
      set.add(clean.slice(1));
    }
    if (/^\d{14}$/.test(clean) && clean.startsWith('00')) {
      set.add(clean.slice(2));
    }
    if (/^\d{13}$/.test(clean)) {
      set.add(`0${clean}`);
      if (clean.startsWith('0')) {
        set.add(clean.slice(1));
      }
    }
    if (/^\d{12}$/.test(clean)) {
      set.add(`0${clean}`);
      set.add(`00${clean}`);
    }
  }
  return [...set];
}

function detectLinearSymbology(code, zxingFormat = null) {
  if (zxingFormat) {
    const upper = String(zxingFormat).toUpperCase();
    if (upper.includes('DATA_MATRIX')) return { format: 'gs1', formatLabel: 'GS1 DataMatrix' };
    if (upper.includes('QR')) return { format: 'qr', formatLabel: 'QR Code' };
    if (upper.includes('EAN_13')) return { format: 'ean13', formatLabel: 'EAN-13' };
    if (upper.includes('EAN_8')) return { format: 'ean8', formatLabel: 'EAN-8' };
    if (upper.includes('UPC_A')) return { format: 'upc_a', formatLabel: 'UPC-A' };
    if (upper.includes('UPC_E')) return { format: 'upc_e', formatLabel: 'UPC-E' };
  }
  if (/^\d{13}$/.test(code)) return { format: 'ean13', formatLabel: 'EAN-13' };
  if (/^\d{8}$/.test(code)) return { format: 'ean8', formatLabel: 'EAN-8' };
  if (/^\d{12}$/.test(code)) return { format: 'upc_a', formatLabel: 'UPC-A' };
  if (/^\d{14}$/.test(code)) return { format: 'gtin14', formatLabel: 'GTIN-14' };
  return { format: 'standard', formatLabel: 'رمز قياسي' };
}

function parseParenthesizedGs1(cleaned) {
  const aiMap = {};
  const re = /\((\d{2,4})\)([^()]+)/g;
  let match;
  let count = 0;
  while ((match = re.exec(cleaned)) !== null) {
    aiMap[match[1]] = match[2].trim();
    count += 1;
  }
  if (count === 0 || (!aiMap['01'] && !aiMap['10'] && !aiMap['17'] && !aiMap['21'])) {
    return null;
  }
  const gtin = aiMap['01'] && /^\d{8,14}$/.test(aiMap['01']) ? aiMap['01'].padStart(14, '0') : aiMap['01'] ?? null;
  const barcode = gtin && /^\d{14}$/.test(gtin) && gtin.startsWith('0') ? gtin.slice(1) : gtin ?? cleaned;
  const expiryDate = aiMap['17'] ? parseGs1Expiry(aiMap['17']) : null;
  const batchNumber = aiMap['10'] ? aiMap['10'].slice(0, 40) : null;
  const serialNumber = aiMap['21'] ? aiMap['21'].slice(0, 40) : null;
  return {
    raw: cleaned,
    format: 'gs1',
    formatLabel: 'GS1 (DataMatrix / AI)',
    barcode,
    gtin,
    batchNumber,
    expiryDate,
    serialNumber,
    validCheckDigit: gtin ? isValidGtinCheckDigit(gtin) : null,
    ndcCandidates: deriveUsNdcCandidates(gtin || barcode),
    candidates: buildBarcodeCandidates(barcode, gtin),
  };
}

function parseRawGs1(cleaned) {
  let cursor = 0;
  let gtin = null;
  let expiryDate = null;
  let batchNumber = null;
  let serialNumber = null;
  let matchedAny = false;

  const readVariableUntilGs = (start) => {
    const idx = cleaned.indexOf(GS, start);
    if (idx === -1) return { value: cleaned.slice(start), next: cleaned.length };
    return { value: cleaned.slice(start, idx), next: idx + 1 };
  };

  while (cursor < cleaned.length) {
    if (cleaned[cursor] === GS) {
      cursor += 1;
      continue;
    }
    const ai2 = cleaned.slice(cursor, cursor + 2);
    if (ai2 === '01' && /^\d{14}/.test(cleaned.slice(cursor + 2, cursor + 16))) {
      gtin = cleaned.slice(cursor + 2, cursor + 16);
      cursor += 16;
      matchedAny = true;
      continue;
    }
    if (ai2 === '17' && /^\d{6}/.test(cleaned.slice(cursor + 2, cursor + 8))) {
      const parsedDate = parseGs1Expiry(cleaned.slice(cursor + 2, cursor + 8));
      if (!parsedDate) break;
      expiryDate = parsedDate;
      cursor += 8;
      matchedAny = true;
      continue;
    }
    if (ai2 === '11' && /^\d{6}/.test(cleaned.slice(cursor + 2, cursor + 8))) {
      // تاريخ الإنتاج: نتجاوزه بأمان
      cursor += 8;
      matchedAny = true;
      continue;
    }
    if (ai2 === '10') {
      const { value, next } = readVariableUntilGs(cursor + 2);
      if (value) batchNumber = value.slice(0, 40);
      cursor = next;
      matchedAny = true;
      continue;
    }
    if (ai2 === '21') {
      const { value, next } = readVariableUntilGs(cursor + 2);
      if (value) serialNumber = value.slice(0, 40);
      cursor = next;
      matchedAny = true;
      continue;
    }
    break;
  }

  if (!matchedAny || !gtin) return null;
  const barcode = gtin.startsWith('0') ? gtin.slice(1) : gtin;
  return {
    raw: cleaned,
    format: 'gs1',
    formatLabel: 'GS1 DataMatrix',
    barcode,
    gtin,
    batchNumber,
    expiryDate,
    serialNumber,
    validCheckDigit: isValidGtinCheckDigit(gtin),
    ndcCandidates: deriveUsNdcCandidates(gtin),
    candidates: buildBarcodeCandidates(barcode, gtin),
  };
}

function parseGs1DigitalLink(cleaned) {
  if (!/^https?:\/\//i.test(cleaned)) return null;
  let parsedUrl;
  try {
    parsedUrl = new URL(cleaned);
  } catch {
    return null;
  }
  const segments = parsedUrl.pathname.split('/').filter(Boolean);
  const gtinIdx = segments.findIndex((s) => s === '01');
  if (gtinIdx === -1 || !segments[gtinIdx + 1] || !/^\d{8,14}$/.test(segments[gtinIdx + 1])) {
    return null;
  }
  const rawGtin = segments[gtinIdx + 1];
  const gtin = rawGtin.padStart(14, '0');
  const barcode = gtin.startsWith('0') ? gtin.slice(1) : gtin;

  let batchNumber = parsedUrl.searchParams.get('10') || null;
  let serialNumber = parsedUrl.searchParams.get('21') || null;
  const expiryRaw = parsedUrl.searchParams.get('17') || null;

  for (let i = gtinIdx + 2; i < segments.length - 1; i += 2) {
    const key = segments[i];
    const val = decodeURIComponent(segments[i + 1] || '');
    if (key === '10' && !batchNumber) batchNumber = val.slice(0, 40);
    if (key === '21' && !serialNumber) serialNumber = val.slice(0, 40);
  }

  return {
    raw: cleaned,
    format: 'gs1',
    formatLabel: 'QR (GS1 Digital Link)',
    barcode,
    gtin,
    batchNumber: batchNumber ? batchNumber.slice(0, 40) : null,
    expiryDate: expiryRaw ? parseGs1Expiry(expiryRaw) : null,
    serialNumber: serialNumber ? serialNumber.slice(0, 40) : null,
    validCheckDigit: isValidGtinCheckDigit(gtin),
    ndcCandidates: deriveUsNdcCandidates(gtin),
    candidates: buildBarcodeCandidates(barcode, gtin),
  };
}

export function parseBarcodePayload(rawValue, { zxingFormat = null } = {}) {
  const cleaned = String(rawValue ?? '')
    .trim()
    .replace(SYMBOLOGY_PREFIX_RE, '')
    .trim();

  if (!cleaned) {
    return {
      raw: '',
      format: 'empty',
      formatLabel: 'فارغ',
      barcode: '',
      gtin: null,
      batchNumber: null,
      expiryDate: null,
      serialNumber: null,
      validCheckDigit: null,
      ndcCandidates: [],
      candidates: [],
    };
  }

  const digitalLink = parseGs1DigitalLink(cleaned);
  if (digitalLink) return digitalLink;

  if (cleaned.includes('(')) {
    const parenthesized = parseParenthesizedGs1(cleaned);
    if (parenthesized) return parenthesized;
  }

  if (cleaned.startsWith('01') && cleaned.length >= 16) {
    const rawGs1 = parseRawGs1(cleaned);
    if (rawGs1) return rawGs1;
  }

  const normalized = cleaned.replace(/[\r\n\u001d]+/g, '');
  const sym = detectLinearSymbology(normalized, zxingFormat);
  const gtin = /^\d{8,14}$/.test(normalized) ? normalized.padStart(14, '0') : null;
  const checkDigits = /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(normalized)
    ? isValidGtinCheckDigit(normalized)
    : null;

  return {
    raw: normalized,
    format: sym.format,
    formatLabel: sym.formatLabel,
    barcode: normalized,
    gtin,
    batchNumber: null,
    expiryDate: null,
    serialNumber: null,
    validCheckDigit: checkDigits,
    ndcCandidates: deriveUsNdcCandidates(normalized),
    candidates: buildBarcodeCandidates(normalized, gtin),
  };
}

export function findMedicineByBarcode(medicines, parsedOrCode) {
  if (!Array.isArray(medicines) || medicines.length === 0) return null;
  const parsed = typeof parsedOrCode === 'string' ? parseBarcodePayload(parsedOrCode) : parsedOrCode;
  const candidates = (parsed?.candidates ?? []).map((c) => c.toLowerCase());
  if (candidates.length === 0) return null;

  return (
    medicines.find((medicine) => {
      const code = String(medicine?.barcode ?? '').trim().toLowerCase();
      if (!code) return false;
      if (candidates.includes(code)) return true;
      if (/^\d{13}$/.test(code) && candidates.includes(`0${code}`)) return true;
      if (/^\d{14}$/.test(code) && code.startsWith('0') && candidates.includes(code.slice(1))) return true;
      return false;
    }) ?? null
  );
}

export function pickFefoBatchForMedicine(batches, medicineId) {
  if (!Array.isArray(batches) || !medicineId) return null;
  const related = batches.filter(
    (b) => String(b.medicineId) === String(medicineId) && Number(b.quantity) > 0 && b.expiryBucket !== 'expired',
  );
  if (related.length === 0) return null;
  const flagged = related.find((b) => b.isFefoNext);
  if (flagged) return flagged;
  return [...related].sort((a, b) =>
    String(a.expiryDate ?? '9999-12-31').localeCompare(String(b.expiryDate ?? '9999-12-31')),
  )[0];
}
