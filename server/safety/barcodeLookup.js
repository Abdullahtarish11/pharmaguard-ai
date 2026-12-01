/**
 * محرك الماسح الذكي للباركود متعدد المصادر (PharmaGuard AI):
 * - يقرأ ويفكّك الباركود (EAN-13 / EAN-8 / UPC / GS1 DataMatrix / QR / GS1 Digital Link)
 *   مع استخراج GTIN ورقم التشغيلة وتاريخ الصلاحية والرقم التسلسلي.
 * - ينفذ بحثًا منظمًا متعدد المصادر عبر:
 *   1) openFDA (مطابقة UPC / NDC المباشرة والنشرات الرسمية)
 *   2) OpenSERP ← SearXNG (عند التفعيل: اكتشاف المنتج والشركة المصنعة عبر الويب فقط، دون اعتباره مرجعًا طبيًا رسميًا)
 *   3) RxNorm (توحيد الاسم العلمي والمواد الفعالة)
 *   4) DailyMed (النشرة الرسمية SPL XML)
 *   5) PubMed (الأبحاث والدراسات العلمية المحكّمة)
 *   6) المخزون المحلي للصيدلية (قراءة فقط — دون أي إضافة أو تعديل تلقائي على المخزون).
 * - يكشف التعارضات بين المصادر، ولا يختلق أي معلومة عند غياب التطابق،
 *   ويخرج جميع البيانات والتنبيهات باللغة العربية، مع تنبيه صريح بأن الباركود وحده لا يثبت أصالة الدواء.
 */

import {
  findMedicineByBarcode,
  parseBarcodePayload,
  pickFefoBatchForMedicine,
} from '../../src/barcode.js';
import {
  extractDosageForm,
  extractStrength,
  listSupportedArabicMappings,
  normalizeArabicText,
  normalizeBilingualDrugInput,
} from './bilingual.js';
import { resolveMedicineIdentity, trackSourceResult } from './sources/index.js';
import { fetchOpenFdaByBarcode, fetchOpenFdaLabel } from './sources/openfda.js';
import { fetchDailyMedSpl } from './sources/dailymed.js';
import { searchPubMedDrug } from './sources/pubmed.js';
import { getSearchEngineConfigStatus, searchMedicalWeb } from './sources/openserp.js';
import { synthesizeMonographSectionInArabic } from '../agent/arabicSynthesizer.js';

export const BARCODE_AUTHENTICITY_DISCLAIMER =
  'تنبيه مهم حول الأصالة: قراءة الباركود أو مطابقته في قواعد البيانات لا يُثبتان بمفردهما أصالة الدواء أو سلامة العبوة من الغش أو التزوير؛ يجب فحص العبوة فيزيائيًا والتحقق من رقم التشغيلة والصلاحية عبر المورد المرخّص والجهات التنظيمية المختصة.';

export const UNAVAILABLE_LABEL = 'غير متوفر في المصادر المفحوصة';

const VERIFICATION_LABELS = Object.freeze({
  confirmed_official: 'مؤكد من مصدر طبي رسمي',
  local_only: 'مسجل محليًا في الصيدلية (بانتظار مطابقة رسمية للباركود)',
  web_discovery: 'اكتشاف ويب إضافي — غير معتمد كمصدر طبي رسمي',
  unavailable: UNAVAILABLE_LABEL,
});

// بوادئ GS1 لبلد ترخيص الباركود فقط (ليست بالضرورة بلد التصنيع الفعلي)
const GS1_REGISTRAR_HINTS = Object.freeze([
  { prefix: '628', label: 'ترخيص GS1: المملكة العربية السعودية' },
  { prefix: '629', label: 'ترخيص GS1: الإمارات العربية المتحدة' },
  { prefix: '622', label: 'ترخيص GS1: مصر' },
  { prefix: '625', label: 'ترخيص GS1: الأردن' },
  { prefix: '626', label: 'ترخيص GS1: إيران' },
  { prefix: '627', label: 'ترخيص GS1: الكويت' },
  { prefix: '620', label: 'ترخيص GS1: البحرين/قطر إقليميًا' },
  { prefix: '50', label: 'ترخيص GS1: المملكة المتحدة' },
  { prefix: '40', label: 'ترخيص GS1: ألمانيا' },
  { prefix: '30', label: 'ترخيص GS1: فرنسا' },
  { prefix: '80', label: 'ترخيص GS1: إيطاليا' },
  { prefix: '84', label: 'ترخيص GS1: إسبانيا' },
  { prefix: '890', label: 'ترخيص GS1: الهند' },
  { prefix: '0', label: 'ترخيص GS1: الولايات المتحدة / كندا' },
]);

const ARABIC_TO_INN_MAP = listSupportedArabicMappings();
const KNOWN_INNS = [...new Set(Object.values(ARABIC_TO_INN_MAP))];
const INN_STEM_RE =
  /\b([A-Za-z][a-z]{3,}(?:statin|cillin|mycin|cycline|prazole|sartan|dipine|olol|pril|formin|glitazone|gliptin|lukast|navir|vir|conazole|oxacin|zodone|tidine|setron|mab|nib|xaban|parin|phylline|tadine|caine|sone|lone))\b/gi;

function field(value, status = 'unavailable', sourceName = null) {
  const clean = value != null ? String(value).trim() : '';
  if (!clean) {
    return {
      value: UNAVAILABLE_LABEL,
      raw: null,
      available: false,
      status: 'unavailable',
      statusLabel: VERIFICATION_LABELS.unavailable,
      sourceName: null,
    };
  }
  return {
    value: clean,
    raw: clean,
    available: true,
    status,
    statusLabel: VERIFICATION_LABELS[status] ?? VERIFICATION_LABELS.unavailable,
    sourceName,
  };
}

function getGs1RegistrarNote(barcodeOrGtin) {
  const clean = String(barcodeOrGtin ?? '').replace(/\D/g, '');
  const ean = clean.length === 14 && clean.startsWith('0') ? clean.slice(1) : clean;
  if (!ean || ean.length < 8) return null;
  for (const entry of GS1_REGISTRAR_HINTS) {
    if (ean.startsWith(entry.prefix)) {
      return `${entry.label} (ملاحظة: بادئة GS1 تشير إلى بلد تسجيل الرقم فقط ولا تثبت بلد التصنيع الفعلي)`;
    }
  }
  return null;
}

function cleanSnippetValue(raw, maxLen = 90) {
  if (!raw) return null;
  const cleaned = String(raw)
    .replace(/\s+/g, ' ')
    .replace(/[|•·<>]/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trim()}` : cleaned;
}

/**
 * يستخرج مؤشرات أولية من نتائج محركات البحث (OpenSERP / SearXNG) فقط عندما تتضمن الباركود أو اسم الدواء فعليًا.
 */
export function extractWebProductSignals(webResults = [], parsedBarcode = {}) {
  if (!Array.isArray(webResults) || webResults.length === 0) {
    return { matchedResults: [], candidateName: null, candidateIngredient: null, strength: null, dosageForm: null, manufacturer: null, countryOfOrigin: null };
  }

  const barcodeTokens = (parsedBarcode?.candidates ?? []).filter((c) => String(c).length >= 8);
  const matchedResults = webResults.filter((r) => {
    const text = `${r?.pageTitle || ''} ${r?.title || ''} ${r?.pageText || ''} ${r?.snippet || ''} ${r?.url || ''}`;
    return barcodeTokens.some((tok) => text.includes(tok));
  });

  const pool = matchedResults.length > 0 ? matchedResults : webResults.filter((r) => r?.clinicallyCertified);
  if (pool.length === 0) {
    return { matchedResults: [], candidateName: null, candidateIngredient: null, strength: null, dosageForm: null, manufacturer: null, countryOfOrigin: null };
  }

  let candidateName = null;
  let candidateIngredient = null;
  let strength = null;
  let dosageForm = null;
  let manufacturer = null;
  let countryOfOrigin = null;

  for (const item of pool.slice(0, 5)) {
    const title = String(item.pageTitle || item.title || '').trim();
    const body = String(item.pageText || item.snippet || '').trim();
    const combined = `${title} ${body}`;
    const combinedNorm = normalizeArabicText(combined);

    if (!candidateName && title) {
      let strippedTitle = title
        .replace(/\b(?:gtin|ean|upc|barcode|ndc)\b[:#\s-]*\d*/gi, ' ')
        .replace(/\b\d{8,14}\b/g, ' ')
        .split(/\s[-–—|•]\s/)[0]
        ?.trim();
      strippedTitle = cleanSnippetValue(strippedTitle, 75);
      if (strippedTitle && strippedTitle.length >= 3 && !/^\d+$/.test(strippedTitle)) {
        candidateName = strippedTitle;
      }
    }

    if (!candidateIngredient) {
      const explicitMatch = combined.match(
        /(?:active\s+ingredient|generic\s+name|composition|المادة\s+الفعالة|الاسم\s+العلمي)\s*[:\-–]\s*([A-Za-z\u0600-\u06FF0-9\s/+.-]{3,60}?)(?:[.;,\n|]|$)/i,
      );
      if (explicitMatch?.[1]) {
        candidateIngredient = cleanSnippetValue(explicitMatch[1], 60);
      }
    }

    if (!candidateIngredient) {
      for (const inn of KNOWN_INNS) {
        if (combined.toLowerCase().includes(inn)) {
          candidateIngredient = inn;
          break;
        }
      }
    }

    if (!candidateIngredient) {
      for (const [arTerm, inn] of Object.entries(ARABIC_TO_INN_MAP)) {
        if (combinedNorm.includes(normalizeArabicText(arTerm))) {
          candidateIngredient = inn;
          break;
        }
      }
    }

    if (!candidateIngredient) {
      const stemMatch = combined.match(INN_STEM_RE);
      if (stemMatch?.[0]) {
        candidateIngredient = stemMatch[0].toLowerCase();
      }
    }

    if (!strength) strength = extractStrength(combined);
    if (!dosageForm) dosageForm = extractDosageForm(combined);

    if (!manufacturer) {
      const mfgMatch = combined.match(
        /(?:manufactured\s+by|manufacturer|company|marketer|الشركة\s+المصنعة|إنتاج\s+شركة|تصنيع\s+شركة)\s*[:\-–]?\s*([A-Za-z\u0600-\u06FF0-9&.,\s-]{3,65}?)(?:[.;\n|]|$)/i,
      );
      if (mfgMatch?.[1]) {
        manufacturer = cleanSnippetValue(mfgMatch[1], 65);
      }
    }

    if (!countryOfOrigin) {
      const countryMatch = combined.match(
        /(?:country\s+of\s+origin|made\s+in|manufactured\s+in|بلد\s+التصنيع|بلد\s+المنشأ|صنع\s+في)\s*[:\-–]?\s*([A-Za-z\u0600-\u06FF\s]{3,40}?)(?:[.;,\n|]|$)/i,
      );
      if (countryMatch?.[1]) {
        countryOfOrigin = cleanSnippetValue(countryMatch[1], 40);
      }
    }
  }

  return {
    matchedResults,
    candidateName,
    candidateIngredient,
    strength,
    dosageForm,
    manufacturer,
    countryOfOrigin,
  };
}

function normalizeToken(val) {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF\s]/g, ' ')
    .replace(/\s+/g, ' ');
}

function tokensShareConcept(a, b) {
  const na = normalizeToken(a);
  const nb = normalizeToken(b);
  if (!na || !nb) return true; // إذا لم يتوفر أحد الطرفين لا نعتبره تعارضًا
  if (na.includes(nb) || nb.includes(na)) return true;
  const wordsA = na.split(' ').filter((w) => w.length >= 4);
  const wordsB = nb.split(' ').filter((w) => w.length >= 4);
  return wordsA.some((w) => wordsB.includes(w));
}

function detectCrossSourceConflicts({
  parsed,
  localMatch,
  webSignals,
  rxnormIdentity,
  fdaLabel,
  dmSpl,
  directBarcodeMatched,
}) {
  const conflicts = [];

  if (parsed.validCheckDigit === false) {
    conflicts.push({
      code: 'invalid_check_digit',
      severity: 'warn',
      fieldLabel: 'رقم التحقق للباركود (Check Digit)',
      message: 'رقم التحقق القياسي (GS1 Check Digit) لهذا الباركود غير مطابق حسابيًا؛ تأكد من صحة قراءة الرقم أو مطبوعات العبوة.',
    });
  }

  const officialIngredient =
    rxnormIdentity?.primaryIngredient ||
    fdaLabel?.genericNames?.[0] ||
    fdaLabel?.substanceNames?.[0] ||
    null;

  // 1) تعارض المادة الفعالة بين المخزون المحلي والمصادر الرسمية عند التطابق
  if (localMatch && officialIngredient) {
    const localSci = localMatch.scientificName || normalizeBilingualDrugInput(localMatch).primaryQueryEn || localMatch.name;
    const fdaGeneric = fdaLabel?.genericNames?.[0] || null;
    if (directBarcodeMatched && fdaGeneric && !tokensShareConcept(localSci, fdaGeneric)) {
      conflicts.push({
        code: 'ingredient_conflict',
        severity: 'danger',
        fieldLabel: 'المادة الفعالة / الاسم العلمي',
        message: `تعارض في المادة الفعالة: سجل الصيدلية المحلي يذكر «${localSci}» بينما تطابق باركود openFDA يشير إلى «${fdaGeneric}».`,
      });
    }
  }

  // 2) تعارض بين ما ورد في صفحات الويب (OpenSERP/SearXNG) وما ورد في المصادر الطبية الرسمية
  if (webSignals?.candidateIngredient && officialIngredient) {
    if (!tokensShareConcept(webSignals.candidateIngredient, officialIngredient)) {
      conflicts.push({
        code: 'web_vs_official_ingredient',
        severity: 'warn',
        fieldLabel: 'المادة الفعالة (ويب مقابل مصدر رسمي)',
        message: `اكتشاف الويب أشار إلى «${webSignals.candidateIngredient}» بينما المرجع الرسمي يعرّف المادة بـ «${officialIngredient}»؛ يُقدّم المرجع الطبي الرسمي مع ضرورة التحقق البصري للعبوة.`,
      });
    }
  }

  // 3) تعارض الشركة المصنعة بين openFDA واكتشاف الويب
  if (fdaLabel?.manufacturer && webSignals?.manufacturer) {
    if (!tokensShareConcept(fdaLabel.manufacturer, webSignals.manufacturer)) {
      conflicts.push({
        code: 'manufacturer_conflict',
        severity: 'warn',
        fieldLabel: 'الشركة المصنعة',
        message: `اختلاف اسم الشركة المصنعة بين النشرة الرسمية («${fdaLabel.manufacturer}») ونتائج الويب («${webSignals.manufacturer}») — قد يعود لتعدد الوكلاء أو اختلاف السوق الإقليمي.`,
      });
    }
  }

  // 4) تعارض التركيز بين السجل المحلي/الويب ومحتوى النشرة الرسمية
  const localStrength = localMatch?.strength ? extractStrength(localMatch.strength) : null;
  const webStrength = webSignals?.strength ? extractStrength(webSignals.strength) : null;
  if (localStrength && webStrength && localStrength.toLowerCase() !== webStrength.toLowerCase()) {
    conflicts.push({
      code: 'strength_mismatch',
      severity: 'warn',
      fieldLabel: 'التركيز',
      message: `اختلاف التركيز المرصود بين السجل المحلي (${localStrength}) ونتائج الويب (${webStrength}).`,
    });
  }

  // 5) تنبيه مطابقة ويب فقط دون ربط باركود رسمي
  if (!directBarcodeMatched && !localMatch && webSignals?.matchedResults?.length > 0) {
    conflicts.push({
      code: 'web_only_barcode_discovery',
      severity: 'warn',
      fieldLabel: 'توثيق الباركود',
      message:
        'ارتباط هذا الباركود بالمنتج استُخلص عبر محرك بحث الويب فقط ولم يتحقق عبر معرف باركود رسمي (UPC/NDC) في openFDA أو المخزون المحلي.',
    });
  }

  return conflicts;
}

function buildCategorizedSources({
  rxnormRes,
  fdaRes,
  dmRes,
  pubmedRes,
  webSearchRes,
  searchEngineStatus,
  localMatch,
}) {
  const sources = [];

  if (localMatch) {
    sources.push({
      id: 'local_inventory',
      name: 'قاعدة بيانات الصيدلية المحلية (قراءة فقط)',
      url: null,
      infoType: 'تطابق محلي في المخزون والدفعات (دون تعديل تلقائي)',
      publishedDate: null,
      verificationStatus: 'local_only',
      verificationLabel: 'بيانات محلية بالصيدلية (لا تثبت الأصالة)',
      category: 'local_inventory',
      clinicallyCertified: false,
      status: 'matched',
    });
  }

  // 1) RxNorm
  sources.push({
    id: 'rxnorm',
    name: 'RxNorm (U.S. National Library of Medicine)',
    url: rxnormRes?.rxnorm?.sourceUrl ?? 'https://rxnav.nlm.nih.gov/',
    infoType: 'توحيد الاسم العلمي والمواد الفعالة (RxCUI)',
    publishedDate: rxnormRes?.rxnorm?.retrievedAt?.slice(0, 10) ?? null,
    verificationStatus: rxnormRes?.rxnorm?.matched ? 'confirmed_official' : rxnormRes?.rxnorm?.ok === false ? 'error' : 'checked_empty',
    verificationLabel: rxnormRes?.rxnorm?.matched
      ? 'مصدر طبي رسمي — مطابق'
      : rxnormRes?.rxnorm?.ok === false
        ? `تعذر الاتصال: ${rxnormRes.rxnorm.error || 'خطأ شبكة'}`
        : 'مصدر طبي رسمي — لم يُعثر على مطابقة',
    category: 'official_medical',
    clinicallyCertified: Boolean(rxnormRes?.rxnorm?.matched),
    status: rxnormRes?.rxnorm?.matched ? 'matched' : rxnormRes?.rxnorm?.ok === false ? 'error' : 'checked_empty',
  });

  // 2) openFDA
  const fdaOk = fdaRes?.ok !== false;
  const fdaFound = Boolean(fdaRes?.found && fdaRes?.primaryLabel);
  sources.push({
    id: 'openfda',
    name: 'openFDA Drug Product Labeling (U.S. FDA)',
    url: fdaRes?.sourceUrl ?? 'https://open.fda.gov/apis/drug/label/',
    infoType: 'النشرة الدوائية الرسمية، دواعي الاستعمال، التحذيرات، الجرعات، الشركة المصنعة',
    publishedDate: fdaRes?.primaryLabel?.effectiveTime ?? null,
    verificationStatus: fdaFound ? 'confirmed_official' : !fdaOk ? 'error' : 'checked_empty',
    verificationLabel: fdaFound
      ? `مصدر تنظيمي رسمي (FDA)${fdaRes.matchedBy ? ` — مطابقة ${fdaRes.matchedBy.toUpperCase()}` : ''}`
      : !fdaOk
        ? `تعذر الاتصال: ${fdaRes?.error || 'خطأ شبكة'}`
        : 'مصدر تنظيمي رسمي — لم تُعثر نشرة مطابقة',
    category: 'official_medical',
    clinicallyCertified: fdaFound,
    status: fdaFound ? 'matched' : !fdaOk ? 'error' : 'checked_empty',
  });

  // 3) DailyMed
  const dmOk = dmRes?.ok !== false;
  const dmFound = Boolean(dmRes?.found);
  sources.push({
    id: 'dailymed',
    name: 'DailyMed SPL (U.S. NLM)',
    url: dmRes?.sourceUrl ?? 'https://dailymed.nlm.nih.gov/dailymed/',
    infoType: 'النشرة المعتمدة SPL XML والتفاصيل السريرية',
    publishedDate: dmRes?.publishedDate ?? null,
    verificationStatus: dmFound ? 'confirmed_official' : !dmOk ? 'error' : 'checked_empty',
    verificationLabel: dmFound
      ? 'مصدر طبي رسمي (NLM SPL)'
      : !dmOk
        ? `تعذر الاتصال: ${dmRes?.error || 'خطأ شبكة'}`
        : 'مصدر طبي رسمي — لم تتوفر نشرة مطابقة',
    category: 'official_medical',
    clinicallyCertified: dmFound,
    status: dmFound ? 'matched' : !dmOk ? 'error' : 'checked_empty',
  });

  // 4) PubMed
  const pmOk = pubmedRes?.ok !== false;
  const pmCount = pubmedRes?.articles?.length ?? 0;
  sources.push({
    id: 'pubmed',
    name: 'PubMed (NCBI E-utilities)',
    url: pubmedRes?.sourceUrl ?? 'https://pubmed.ncbi.nlm.nih.gov/',
    infoType: 'دراسات ومراجعات علمية محكّمة حول المادة الفعالة',
    publishedDate: pubmedRes?.articles?.[0]?.publishedDate ?? null,
    verificationStatus: pmCount > 0 ? 'confirmed_official' : !pmOk ? 'error' : 'checked_empty',
    verificationLabel:
      pmCount > 0
        ? `أبحاث علمية محكّمة (${pmCount} من ${pubmedRes.totalCount || pmCount})`
        : !pmOk
          ? `تعذر الاتصال: ${pubmedRes?.error || 'خطأ شبكة'}`
          : 'لا توجد دراسات مرتبطة بالاستعلام',
    category: 'peer_reviewed',
    clinicallyCertified: pmCount > 0,
    status: pmCount > 0 ? 'matched' : !pmOk ? 'error' : 'checked_empty',
  });

  // 5) OpenSERP / SearXNG (دائمًا مصنف كاكتشاف ويب وليس مرجعًا طبيًا رسميًا)
  if (!searchEngineStatus?.configured) {
    sources.push({
      id: 'web_search_engine',
      name: 'OpenSERP / SearXNG (محرك البحث الخارجي)',
      url: null,
      infoType: 'اكتشاف ويب إضافي للمنتج والباركود والشركة المصنعة — غير معتمد كمصدر طبي رسمي',
      publishedDate: null,
      verificationStatus: 'not_configured',
      verificationLabel: 'غير مُعد (معطّل) — OPENSERP_URL وSEARXNG_URL غير مضبوطين',
      category: 'web_discovery',
      clinicallyCertified: false,
      isWebSearchEngine: true,
      status: 'not_configured',
    });
  } else if (!webSearchRes || webSearchRes.ok === false) {
    sources.push({
      id: 'web_search_engine',
      name: `${webSearchRes?.enginesAttempted?.join(' / ') || 'OpenSERP / SearXNG'} (محرك البحث الخارجي)`,
      url: null,
      infoType: 'اكتشاف ويب إضافي للمنتج والباركود والشركة المصنعة — غير معتمد كمصدر طبي رسمي',
      publishedDate: null,
      verificationStatus: 'error',
      verificationLabel: `تعذر الاتصال (${webSearchRes?.unavailableReason || webSearchRes?.error || 'غير متاح'})`,
      category: 'web_discovery',
      clinicallyCertified: false,
      isWebSearchEngine: true,
      status: 'error',
    });
  } else {
    const webItems = Array.isArray(webSearchRes.results) ? webSearchRes.results : [];
    sources.push({
      id: 'web_search_engine',
      name: `${webSearchRes.engineUsed || 'OpenSERP'} (${webSearchRes.fallbackUsed ? 'تحويل تلقائي إلى SearXNG' : 'محرك البحث الأساسي'})`,
      url: null,
      infoType: 'اكتشاف ويب إضافي للمنتج والباركود والشركة المصنعة — غير معتمد كمصدر طبي رسمي',
      publishedDate: webSearchRes.retrievedAt?.slice(0, 10) ?? null,
      verificationStatus: webItems.length > 0 ? 'web_discovery' : 'checked_empty',
      verificationLabel:
        webItems.length > 0
          ? `اكتشاف ويب إضافي (${webItems.length} رابط) — غير معتمد كمصدر طبي رسمي`
          : 'اكتشاف ويب إضافي — لم يُعد نتائج مطابقة',
      category: 'web_discovery',
      clinicallyCertified: false,
      isWebSearchEngine: true,
      status: webItems.length > 0 ? 'matched' : 'checked_empty',
    });

    for (const item of webItems.slice(0, 5)) {
      if (!item?.url || !/^https?:\/\//i.test(item.url)) continue;
      sources.push({
        id: `web_${sources.length}`,
        name: item.pageTitle || item.title || item.url,
        url: item.url,
        infoType: 'صفحة خارجية مكتشفة عبر محرك البحث (غير معتمدة تلقائيًا كمصدر طبي)',
        publishedDate: item.publishedDate ? String(item.publishedDate).slice(0, 10) : null,
        verificationStatus: 'web_discovery',
        verificationLabel: item.clinicallyCertified
          ? `صفحة مرجعية عبر ${item.searchEngine || 'محرك البحث'}`
          : `اكتشاف ويب عبر ${item.searchEngine || 'محرك البحث'} — غير معتمد سريريًا`,
        category: 'web_discovery',
        clinicallyCertified: false,
        isWebSearchEngine: true,
        status: 'matched',
      });
    }
  }

  return sources;
}

/**
 * ينفذ البحث الذكي الكامل عن الباركود الدوائي عبر جميع المصادر (دون تعديل المخزون أبدًا).
 */
export async function lookupDrugByBarcode(
  { rawCode, zxingFormat = null, localMedicines = [], localBatches = [] } = {},
  {
    fetchImpl = fetch,
    openserpUrl = '',
    searxngUrl = '',
    resolveDns = true,
  } = {},
) {
  const startedAt = Date.now();
  const isLiveFetch = fetchImpl === fetch;
  const parsed = parseBarcodePayload(rawCode, { zxingFormat });

  if (!parsed.barcode) {
    return {
      ok: false,
      error: 'لم يُمرَّر رقم باركود أو رمز GS1 صالح للبحث.',
      barcodeInfo: parsed,
    };
  }

  const searchEngineStatus = getSearchEngineConfigStatus({
    openserpUrl,
    searxngUrl,
    includeLiveTelemetry: isLiveFetch,
  });

  // 1) مطابقة محلية للقراءة فقط مع مخزون الصيدلية (دون أي إضافة أو تعديل)
  const localMedicine = findMedicineByBarcode(localMedicines, parsed);
  const localFefoBatch = localMedicine ? pickFefoBatchForMedicine(localBatches, localMedicine.id) : null;

  // 2) المرحلة الأولى للربط المباشر بالباركود: openFDA (UPC/NDC) + OpenSERP/SearXNG (عند التفعيل)
  const webQueriesPhase1 = [];
  if (searchEngineStatus.configured) {
    webQueriesPhase1.push(`"${parsed.barcode}" medicine OR drug OR tablet OR pharmaceutical`);
    if (parsed.gtin && parsed.gtin !== parsed.barcode) {
      webQueriesPhase1.push(`"${parsed.gtin}" pharmaceutical manufacturer`);
    }
    webQueriesPhase1.push(`"${parsed.barcode}" دواء OR الشركة المصنعة`);
  }

  const [fdaDirectRes, webPhase1Res] = await Promise.all([
    fetchOpenFdaByBarcode(
      {
        gtin: parsed.gtin,
        barcode: parsed.barcode,
        candidates: parsed.candidates,
        ndcCandidates: parsed.ndcCandidates,
      },
      { fetchImpl },
    ),
    searchEngineStatus.configured
      ? searchMedicalWeb(
          { queries: webQueriesPhase1, fetchOriginalPages: true, maxPagesToFetch: 3 },
          { openserpUrl, searxngUrl, fetchImpl, resolveDns },
        )
      : Promise.resolve(null),
  ]);

  trackSourceResult('openfda', fdaDirectRes, { isLiveFetch });

  const webSignals = webPhase1Res?.ok
    ? extractWebProductSignals(webPhase1Res.results ?? [], parsed)
    : { matchedResults: [], candidateName: null, candidateIngredient: null, strength: null, dosageForm: null, manufacturer: null, countryOfOrigin: null };

  // 3) تحديد أفضل اسم دواء مرشح للاستعلام في المصادر الرسمية (RxNorm / DailyMed / PubMed / openFDA)
  const directFdaLabel = fdaDirectRes?.found ? fdaDirectRes.primaryLabel : null;
  const candidateScientific =
    directFdaLabel?.genericNames?.[0] ||
    directFdaLabel?.substanceNames?.[0] ||
    localMedicine?.scientificName ||
    webSignals.candidateIngredient ||
    null;
  const candidateTrade =
    directFdaLabel?.brandNames?.[0] ||
    localMedicine?.name ||
    webSignals.candidateName ||
    null;

  let rxIdentity = null;
  let fdaLabelRes = fdaDirectRes;
  let dmRes = {
    ok: true,
    found: false,
    source: 'DailyMed',
    sourceUrl: null,
    sections: null,
    error: null,
  };
  let pubmedRes = {
    ok: true,
    source: 'PubMed',
    totalCount: 0,
    articles: [],
    sourceUrl: null,
    error: null,
  };
  let webSearchFinal = webPhase1Res;

  if (candidateScientific || candidateTrade) {
    rxIdentity = await resolveMedicineIdentity(
      {
        id: localMedicine?.id ?? null,
        name: candidateTrade || candidateScientific,
        scientificName: candidateScientific || candidateTrade,
        strength: localMedicine?.strength || webSignals.strength || null,
        form: localMedicine?.form || webSignals.dosageForm || null,
      },
      { fetchImpl },
    );

    const resolvedGeneric =
      rxIdentity?.primaryIngredient ||
      rxIdentity?.englishCandidates?.[0] ||
      candidateScientific ||
      candidateTrade;
    const resolvedBrand = candidateTrade || rxIdentity?.originalName || null;
    const resolvedRxcui = rxIdentity?.rxnorm?.rxcui || null;

    const [fdaByName, dailyMedRes, pmDrugRes] = await Promise.all([
      directFdaLabel
        ? Promise.resolve(fdaDirectRes)
        : fetchOpenFdaLabel(
            { rxcui: resolvedRxcui, genericName: resolvedGeneric, brandName: resolvedBrand },
            { fetchImpl },
          ),
      fetchDailyMedSpl(
        {
          drugName: resolvedGeneric,
          rxcui: resolvedRxcui,
          setId: directFdaLabel?.setId ?? null,
          fetchXml: true,
        },
        { fetchImpl },
      ),
      resolvedGeneric
        ? searchPubMedDrug(resolvedGeneric, { fetchImpl, maxResults: 3 })
        : Promise.resolve(pubmedRes),
    ]);

    if (!directFdaLabel) {
      fdaLabelRes = fdaByName;
      trackSourceResult('openfda', fdaLabelRes, { isLiveFetch });
    }
    dmRes = dailyMedRes;
    trackSourceResult('dailymed', dmRes, { isLiveFetch });
    pubmedRes = pmDrugRes;
    if (resolvedGeneric) trackSourceResult('pubmed', pubmedRes, { isLiveFetch });

    // إذا كان OpenSERP/SearXNG مفعّلًا ولم يأتِ المرحلة الأولى بصفحات كافية حول الاسم والشركة، نجري استعلامًا تكميليًا
    if (
      searchEngineStatus.configured &&
      (!webPhase1Res?.results || webPhase1Res.results.length === 0) &&
      (resolvedBrand || resolvedGeneric)
    ) {
      const qDrug = resolvedBrand || resolvedGeneric;
      webSearchFinal = await searchMedicalWeb(
        {
          queries: [
            `"${qDrug}" "${parsed.barcode}" manufacturer country`,
            `"${qDrug}" ${resolvedGeneric !== qDrug ? `"${resolvedGeneric}" ` : ''}manufacturer dosage warnings`,
          ],
          fetchOriginalPages: true,
          maxPagesToFetch: 2,
        },
        { openserpUrl, searxngUrl, fetchImpl, resolveDns },
      );
    }
  }

  const finalFdaLabel = fdaLabelRes?.found ? fdaLabelRes.primaryLabel : null;
  const dmSections = dmRes?.sections ?? null;
  const fdaSections = finalFdaLabel?.sections ?? null;

  // 4) تجميع الحقول التعريفية مع تحديد حالة التوثيق بدقة لكل حقل
  const tradeNameVal =
    finalFdaLabel?.brandNames?.[0] ||
    localMedicine?.name ||
    webSignals.candidateName ||
    null;
  const tradeNameStatus = finalFdaLabel?.brandNames?.[0]
    ? 'confirmed_official'
    : localMedicine?.name
      ? 'local_only'
      : webSignals.candidateName
        ? 'web_discovery'
        : 'unavailable';

  const sciVal =
    rxIdentity?.rxnorm?.canonicalName ||
    finalFdaLabel?.genericNames?.[0] ||
    localMedicine?.scientificName ||
    webSignals.candidateIngredient ||
    null;
  const sciStatus =
    rxIdentity?.rxnorm?.matched || finalFdaLabel?.genericNames?.[0]
      ? 'confirmed_official'
      : localMedicine?.scientificName
        ? 'local_only'
        : webSignals.candidateIngredient
          ? 'web_discovery'
          : 'unavailable';

  const activeIngList =
    rxIdentity?.activeIngredients?.length > 0
      ? rxIdentity.activeIngredients
      : finalFdaLabel?.substanceNames?.length > 0
        ? finalFdaLabel.substanceNames
        : webSignals.candidateIngredient
          ? [webSignals.candidateIngredient]
          : [];
  const activeIngVal = activeIngList.length > 0 ? activeIngList.join(' + ') : null;
  const activeIngStatus =
    rxIdentity?.rxnorm?.matched || finalFdaLabel?.substanceNames?.length > 0
      ? 'confirmed_official'
      : localMedicine?.scientificName && !webSignals.candidateIngredient
        ? 'local_only'
        : activeIngVal
          ? 'web_discovery'
          : 'unavailable';

  const fdaStrengthExtract = extractStrength(
    `${fdaSections?.splProductDataElements || ''} ${fdaSections?.dosageAndAdministration || ''}`,
  );
  const strengthVal = fdaStrengthExtract || localMedicine?.strength || webSignals.strength || null;
  const strengthStatus = fdaStrengthExtract
    ? 'confirmed_official'
    : localMedicine?.strength
      ? 'local_only'
      : webSignals.strength
        ? 'web_discovery'
        : 'unavailable';

  const formVal =
    finalFdaLabel?.dosageForms?.[0] ||
    localMedicine?.form ||
    webSignals.dosageForm ||
    null;
  const formStatus = finalFdaLabel?.dosageForms?.[0]
    ? 'confirmed_official'
    : localMedicine?.form
      ? 'local_only'
      : webSignals.dosageForm
        ? 'web_discovery'
        : 'unavailable';

  const mfgVal = finalFdaLabel?.manufacturer || webSignals.manufacturer || null;
  const mfgStatus = finalFdaLabel?.manufacturer
    ? 'confirmed_official'
    : webSignals.manufacturer
      ? 'web_discovery'
      : 'unavailable';

  // بلد التصنيع لا يُخمن أبدًا من بادئة الباركود؛ يُعرض فقط إذا ورد صراحة في مصدر موثوق
  const countryVal = webSignals.countryOfOrigin || null;
  const countryStatus = countryVal ? 'web_discovery' : 'unavailable';

  // 5) تلخيص الأقسام السريرية باللغة العربية من النشرات الرسمية (openFDA / DailyMed)
  const labelContext = tradeNameVal || sciVal || parsed.barcode;
  const rawDesc = fdaSections?.description || dmSections?.description || null;
  const rawIndications = fdaSections?.indicationsAndUsage || dmSections?.indicationsAndUsage || null;
  const rawWarnings =
    [fdaSections?.boxedWarning, fdaSections?.contraindications, fdaSections?.warningsAndCautions]
      .filter(Boolean)
      .join(' ') ||
    [dmSections?.boxedWarning, dmSections?.contraindications, dmSections?.warningsAndPrecautions]
      .filter(Boolean)
      .join(' ') ||
    null;
  const rawAdverse = fdaSections?.adverseReactions || dmSections?.adverseReactions || null;
  const rawInteractions = fdaSections?.drugInteractions || dmSections?.drugInteractions || null;
  const rawDosage = fdaSections?.dosageAndAdministration || dmSections?.dosageAndAdministration || null;

  const hasFdaOrDmSection = (fdaVal, dmVal) => Boolean(fdaVal || dmVal);
  const sectionSourceTag = finalFdaLabel ? 'openFDA / DailyMed' : dmRes?.found ? 'DailyMed SPL' : null;

  const descriptionAr = synthesizeMonographSectionInArabic(rawDesc, 'description', { contextLabel: labelContext });
  const indicationsAr = synthesizeMonographSectionInArabic(rawIndications, 'indications', { contextLabel: labelContext });
  const warningsAr = synthesizeMonographSectionInArabic(rawWarnings, 'warnings', { contextLabel: labelContext });
  const adverseAr = synthesizeMonographSectionInArabic(rawAdverse, 'adverseReactions', { contextLabel: labelContext });
  const interactionsAr = synthesizeMonographSectionInArabic(rawInteractions, 'drug_interactions', { contextLabel: labelContext });
  const dosageAr = synthesizeMonographSectionInArabic(rawDosage, 'dosage', { contextLabel: labelContext });

  // 6) كشف التعارضات والتحقق عبر المصادر
  const conflicts = detectCrossSourceConflicts({
    parsed,
    localMatch: localMedicine,
    webSignals,
    rxnormIdentity: rxIdentity,
    fdaLabel: finalFdaLabel,
    dmSpl: dmRes,
    directBarcodeMatched: Boolean(fdaDirectRes?.found),
  });

  // 7) حالة التطابق الإجمالية
  let matchStatus = 'not_found';
  let matchStatusLabel = 'لم يُعثر على مطابقة موثوقة لهذا الباركود في المصادر المفحوصة';
  if (fdaDirectRes?.found) {
    matchStatus = conflicts.some((c) => c.severity === 'danger') ? 'matched_with_conflicts' : 'verified_official';
    matchStatusLabel =
      matchStatus === 'verified_official'
        ? 'تم التحقق عبر معرف باركود رسمي (openFDA) والمراجع الطبية'
        : 'تمت المطابقة مع رصد تعارض يتطلب مراجعة الصيدلي';
  } else if (localMedicine || rxIdentity?.rxnorm?.matched || finalFdaLabel || dmRes?.found) {
    matchStatus = 'matched_by_name_or_local';
    matchStatusLabel = localMedicine
      ? 'طابق سجل صيدليتك المحلي وجرى التحقق من مراجع الاسم العلمي (بدون ربط باركود دولي مباشر في openFDA)'
      : 'تم التعرف المبدئي عبر الويب/المصادر الرسمية — يُرجى مطابقة العبوة للتأكد';
  } else if (webSignals.matchedResults.length > 0) {
    matchStatus = 'web_discovery_only';
    matchStatusLabel = 'اكتشاف مبدئي عبر محرك البحث الخارجي فقط — غير متحقق سريريًا';
  }

  const sources = buildCategorizedSources({
    rxnormRes: rxIdentity,
    fdaRes: fdaLabelRes,
    dmRes,
    pubmedRes,
    webSearchRes: webSearchFinal,
    searchEngineStatus,
    localMatch: localMedicine,
  });

  return {
    ok: true,
    outputLanguage: 'ar',
    matchStatus,
    matchStatusLabel,
    inventoryModified: false,
    barcodeInfo: {
      raw: parsed.raw,
      barcode: parsed.barcode,
      gtin: parsed.gtin,
      format: parsed.format,
      formatLabel: parsed.formatLabel,
      batchNumber: parsed.batchNumber,
      expiryDate: parsed.expiryDate,
      serialNumber: parsed.serialNumber,
      validCheckDigit: parsed.validCheckDigit,
      gs1RegistrarHint: getGs1RegistrarNote(parsed.gtin || parsed.barcode),
    },
    localInventory: localMedicine
      ? {
          found: true,
          medicineId: localMedicine.id,
          name: localMedicine.name,
          scientificName: localMedicine.scientificName ?? null,
          strength: localMedicine.strength ?? null,
          form: localMedicine.form ?? null,
          availableUnits: localMedicine.availableUnits ?? 0,
          fefoBatch: localFefoBatch
            ? {
                id: localFefoBatch.id,
                batchNumber: localFefoBatch.batchNumber ?? null,
                expiryDate: localFefoBatch.expiryDate ?? null,
                quantity: localFefoBatch.quantity ?? 0,
              }
            : null,
        }
      : { found: false },
    drugProfile: {
      tradeName: field(tradeNameVal, tradeNameStatus, finalFdaLabel ? 'openFDA' : localMedicine ? 'المخزون المحلي' : 'بحث الويب'),
      scientificName: field(sciVal, sciStatus, rxIdentity?.rxnorm?.matched ? 'RxNorm' : finalFdaLabel ? 'openFDA' : localMedicine ? 'المخزون المحلي' : null),
      activeIngredients: field(activeIngVal, activeIngStatus, rxIdentity?.rxnorm?.matched ? 'RxNorm' : finalFdaLabel ? 'openFDA' : null),
      strength: field(strengthVal, strengthStatus, fdaStrengthExtract ? 'openFDA' : localMedicine?.strength ? 'المخزون المحلي' : null),
      dosageForm: field(formVal, formStatus, finalFdaLabel?.dosageForms?.[0] ? 'openFDA' : localMedicine?.form ? 'المخزون المحلي' : null),
      manufacturer: field(mfgVal, mfgStatus, finalFdaLabel?.manufacturer ? 'openFDA' : webSignals.manufacturer ? 'بحث الويب' : null),
      countryOfOrigin: field(countryVal, countryStatus, countryVal ? 'بحث الويب (غير مؤكد رسميًا)' : null),
      description: field(descriptionAr, hasFdaOrDmSection(fdaSections?.description, dmSections?.description) ? 'confirmed_official' : 'unavailable', sectionSourceTag),
      indications: field(indicationsAr, hasFdaOrDmSection(fdaSections?.indicationsAndUsage, dmSections?.indicationsAndUsage) ? 'confirmed_official' : 'unavailable', sectionSourceTag),
      warnings: field(warningsAr, rawWarnings ? 'confirmed_official' : 'unavailable', sectionSourceTag),
      adverseReactions: field(adverseAr, hasFdaOrDmSection(fdaSections?.adverseReactions, dmSections?.adverseReactions) ? 'confirmed_official' : 'unavailable', sectionSourceTag),
      drugInteractions: field(interactionsAr, hasFdaOrDmSection(fdaSections?.drugInteractions, dmSections?.drugInteractions) ? 'confirmed_official' : 'unavailable', sectionSourceTag),
      dosage: field(dosageAr, hasFdaOrDmSection(fdaSections?.dosageAndAdministration, dmSections?.dosageAndAdministration) ? 'confirmed_official' : 'unavailable', sectionSourceTag),
    },
    conflicts,
    pubmedArticles: (pubmedRes?.articles ?? []).map((art) => ({
      pmid: art.pmid,
      title: art.title,
      journal: art.journal,
      publishedDate: art.publishedDate,
      url: art.sourceUrl,
      summaryAr: art.abstractExcerpt ? synthesizeMonographSectionInArabic(art.abstractExcerpt, 'general') : null,
    })),
    sources,
    searchEngineStatus: {
      configured: searchEngineStatus.configured,
      status: webSearchFinal?.status || searchEngineStatus.status,
      statusLabel: webSearchFinal?.statusLabel || (searchEngineStatus.configured ? searchEngineStatus.statusLabel : 'غير مُعد (معطّل)'),
      engineUsed: webSearchFinal?.engineUsed ?? null,
      fallbackUsed: Boolean(webSearchFinal?.fallbackUsed),
    },
    authenticityDisclaimer: BARCODE_AUTHENTICITY_DISCLAIMER,
    durationMs: Date.now() - startedAt,
    checkedAt: new Date().toISOString(),
  };
}
