/**
 * طبقة فهم اللغة الطبيعية (NLU) لوكلاء PharmaGuard AI:
 * - تفهم العربية الفصحى، اللهجات العامية (الخليجية/الشامية/المصرية)، الإنجليزية، الاختصارات والأخطاء الإملائية الشائعة.
 * - تحلّل النوايا المتعددة (Multi-intent / Multi-agent) بدلًا من الاكتفاء بكلمة مفتاحية واحدة.
 * - تستخرج الكيانات الدوائية بالربط الثنائي (عربي ↔ علمي INN ↔ تجاري) مع تسامح إملائي مضبوط.
 * - تربط الأسئلة المتتابعة بسياق المحادثة السابقة وتكتشف الغموض الحقيقي لطلب التوضيح.
 * - حتمية ومحلية بالكامل (بدون أي نماذج خارجية مدفوعة أو اختلاق).
 */

import {
  listSupportedArabicMappings,
  matchArabicDrugTerms,
  normalizeArabicText,
  normalizeBilingualDrugInput,
} from '../safety/bilingual.js';

const ARABIC_TO_INN = listSupportedArabicMappings();

export function boundedEditDistance(a, b, maxDist = 2) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j];
  }
  return prev[n];
}

const DIALECT_PHRASE_MAP = [
  [/(^|\s)(?:ما سبب|وش سبب|ايش سبب|ليه|ليش|علشان|عشان كذا)(?=\s|$|[؟?!.,،])/g, '$1لماذا سبب '],
  [/(^|\s)(?:وش|ايش|إيش|شو|شنو|ايه)(?=\s|$|[؟?!.,،])/g, '$1ما '],
  [/(^|\s)(?:قديش|كام|اكم)(?=\s|$|[؟?!.,،])/g, '$1كم '],
  [/(^|\s)(?:ازاي|شلون)(?=\s|$|[؟?!.,،])/g, '$1كيف '],
  [
    /(^|\s)(?:ابغى|أبغى|نبغى|ابي|نبي|عاوز|عايز|بدي|نشتري|نشتريها|تشتري|شراء|شرائها|شراؤها|لشراء|مشتريات|نطلب|نطلبها|طلبيه)(?=\s|$|[؟?!.,،])/g,
    '$1نحتاج شراء طلب ',
  ],
  [/(^|\s)(?:نحتاج|تحتاج|يلزم|لازم)(?=\s|$|[؟?!.,،])/g, '$1نحتاج '],
  [/(^|\s)(?:وش يصير|ايش يصير|شو بصير|ايش يحصل|ما الذي يحدث|ماذا يحدث)(?=\s|$|[؟?!.,،])/g, '$1ماذا يحدث اثر '],
  [/(^|\s)(?:صرفنا|نصرف|نبيع|مبيعات)(?=\s|$|[؟?!.,،])/g, '$1صرف '],
  [/(^|\s)(?:مقارنه|قارن|الفرق بين|مقابل)(?=\s|$|[؟?!.,،])/g, '$1مقارنة '],
  [/(^|\s)(?:عرضه للانتهاء|مهدد بالانتهاء|قرب ينتهي|قارب علي الانتهاء|بتنتهي|ينتهي)(?=\s|$|[؟?!.,،])/g, '$1قرب انتهاء صلاحية '],
  [/(^|\s)(?:تتعارض|يتعارض|يتفاعل|تتفاعل|ينفع اخذ|عادي مع|مع بعض)(?=\s|$|[؟?!.,،])/g, '$1تداخل تعارض '],
  [/(^|\s)(?:اداء|كفاءه|مؤشرات|وضع الصيدليه|صحه الصيدليه)(?=\s|$|[؟?!.,،])/g, '$1اداء ملخص تقرير '],
  [/(^|\s)(?:ارتفعت|زادت|زودت|كثره|ارتفاع|زياده)(?=\s|$|[؟?!.,،])/g, '$1ارتفاع زيادة '],
];

const GENERAL_NON_DRUG_WORDS = new Set([
  // عربية
  'ما', 'ماذا', 'هل', 'كيف', 'لماذا', 'ليش', 'ليه', 'كم', 'اي', 'ايه', 'اين', 'متى', 'من', 'في', 'عن', 'على',
  'الى', 'مع', 'بين', 'هذا', 'هذه', 'ذلك', 'تلك', 'نفسه', 'نفسها', 'هو', 'هي', 'هم', 'الذي', 'التي', 'التى',
  'يوجد', 'توجد', 'يحدث', 'يصير', 'يحصل', 'نحتاج', 'شراء', 'طلب', 'اعاده', 'الطلب', 'حد', 'تحت', 'فوق',
  'دواء', 'ادويه', 'الأدوية', 'الادوية', 'الدواء', 'صنف', 'اصناف', 'الأصناف', 'الصنف', 'مخزون', 'المخزون',
  'رصيد', 'كميه', 'الكمية', 'كميات', 'دفعه', 'دفعات', 'الدفعات', 'الدفعة', 'صلاحيه', 'الصلاحية', 'انتهاء',
  'منتهي', 'منتهية', 'قريب', 'قريبا', 'اقرب', 'عرضه', 'اولا', 'اول', 'ترتيب', 'صرف', 'الصرف', 'حركه', 'حركات',
  'الحركات', 'استلام', 'اتلاف', 'مرتجع', 'ارجاع', 'وارد', 'صادر', 'مبيعات', 'تنبيه', 'تنبيهات', 'التنبيهات',
  'تحذير', 'تحذيرات', 'ارتفاع', 'زياده', 'سبب', 'السبب', 'اسباب', 'اشرح', 'شرح', 'وضح', 'فسر', 'تفسير',
  'مقارنه', 'قارن', 'فرق', 'الفرق', 'حاله', 'ملخص', 'تقرير', 'تحليل', 'اداء', 'الصيدليه', 'صيدليه', 'وكيل',
  'وكلاء', 'تداخل', 'تداخلات', 'التداخل', 'التداخلات', 'تفاعل', 'تفاعلات', 'تعارض', 'سلامه', 'امان', 'امن',
  'خطر', 'خطوره', 'درجه', 'شديد', 'متوسط', 'طفيف', 'مؤكد', 'موثق', 'اشتباه', 'مصدر', 'مصادر', 'مراجع',
  'ممكن', 'اعطني', 'عطني', 'وريني', 'قلي', 'قل', 'ابغى', 'اريد', 'لو', 'اذا', 'كل', 'جميع', 'اكثر', 'اقل',
  'الاخيره', 'الاخير', 'اليوم', 'شامل', 'سريع', 'مفصل', 'جدول', 'اثر', 'تاثير', 'فائده', 'نتيجه', 'معنى',
  'يعني', 'مفهوم', 'قاعده', 'نظام', 'منصه', 'الوكلاء', 'الثلاثه', 'عندي', 'عندنا', 'بالمخزن', 'متوفر', 'موجود',
  'انواع', 'نوع', 'مستوى', 'مستويات', 'قيمة', 'خسارة', 'خسائر', 'تكلفة', 'بيع', 'ربح', 'وحدة', 'وحدات',
  'غير', 'بدون', 'فقط', 'جدا', 'حالي', 'حاليا', 'بشكل', 'قبل', 'بعد', 'عنها', 'عنه', 'منها', 'منه', 'عليها',
  // إنجليزية
  'what', 'which', 'why', 'how', 'when', 'where', 'who', 'is', 'are', 'do', 'does', 'can', 'could', 'would',
  'should', 'the', 'and', 'or', 'with', 'between', 'for', 'from', 'to', 'in', 'of', 'on', 'at', 'by', 'this',
  'that', 'it', 'they', 'them', 'drug', 'drugs', 'medicine', 'medicines', 'medication', 'medications',
  'inventory', 'stock', 'batch', 'batches', 'lot', 'lots', 'compare', 'comparison', 'status', 'expiry',
  'expire', 'expiring', 'expired', 'shortage', 'shortages', 'reorder', 'buy', 'purchase', 'need', 'needs',
  'alert', 'alerts', 'increase', 'increased', 'spike', 'reason', 'cause', 'why', 'explain', 'explanation',
  'mechanism', 'interaction', 'interactions', 'conflict', 'safe', 'safety', 'check', 'verify', 'fefo',
  'dispense', 'first', 'happens', 'impact', 'movement', 'movements', 'report', 'summary', 'analytics',
  'performance', 'pharmacy', 'agent', 'agents', 'meaning', 'mean', 'about', 'tell', 'give', 'show', 'list',
  'top', 'most', 'all', 'current', 'recent', 'latest', 'please', 'help',
]);

const TYPO_LEXICON = [
  'تداخل', 'تداخلات', 'تعارض', 'تفاعل', 'صلاحيه', 'انتهاء', 'منتهي', 'مخزون', 'رصيد', 'كميه',
  'نواقص', 'نقص', 'نفاد', 'شراء', 'طلب', 'دفعه', 'دفعات', 'مقارنه', 'قارن', 'تنبيهات', 'تنبيه',
  'تحذيرات', 'ارتفاع', 'سبب', 'اسباب', 'اشرح', 'شرح', 'ملخص', 'تقرير', 'تحليل', 'اداء', 'صيدليه',
  'حركات', 'حركه', 'مبيعات', 'صرف', 'استلام', 'اتلاف', 'مرتجع', 'مصادر', 'موثق', 'اشتباه',
  'interaction', 'interactions', 'shortage', 'expiry', 'expiring', 'batch', 'batches', 'compare',
  'alerts', 'performance', 'summary', 'movements', 'explain', 'stock', 'reorder', 'fefo',
];

function stripArabicAl(word) {
  return word.startsWith('ال') && word.length > 3 ? word.slice(2) : word;
}

export function normalizeQuestion(text) {
  let norm = normalizeArabicText(text);
  for (const [pattern, replacement] of DIALECT_PHRASE_MAP) {
    norm = norm.replace(pattern, replacement);
  }
  return norm.replace(/\s+/g, ' ').trim();
}

function tokenize(text) {
  return String(text ?? '')
    .split(/[\s،,.;:!?؟/\\()[\]{}"'+<>-]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** تصحيح إملائي مضبوط للكلمات الدلالية في السؤال دون تحريف أسماء الأدوية. */
function expandTokensWithFuzzyKeywords(tokens) {
  const expanded = new Set();
  for (const rawTok of tokens) {
    const tok = stripArabicAl(rawTok.toLowerCase());
    expanded.add(rawTok.toLowerCase());
    expanded.add(tok);
    if (tok.length < 4) continue;
    const maxDist = tok.length >= 7 ? 2 : 1;
    for (const kw of TYPO_LEXICON) {
      const kwNorm = stripArabicAl(kw.toLowerCase());
      if (tok === kwNorm) {
        expanded.add(kwNorm);
        continue;
      }
      if (Math.abs(tok.length - kwNorm.length) <= maxDist) {
        const dist = boundedEditDistance(tok, kwNorm, maxDist);
        if (dist <= maxDist) {
          expanded.add(kwNorm);
        }
      }
    }
  }
  return expanded;
}

const DOMAIN_RULES = [
  {
    id: 'purchasing_shortage',
    backCompatIntent: 'shortage',
    agentId: 'inventory_agent',
    phrases: [
      'نحتاج شراء', 'نحتاج الي شراء', 'نشتري', 'يجب شراؤها', 'تحتاج شراء', 'شراء ادويه', 'شرائها', 'طلب شراء', 'اعاده الطلب', 'اعادة الطلب',
      'تحت الحد', 'قارب علي النفاد', 'نفاد', 'نقص', 'نواقص', 'low stock', 'out of stock', 'reorder', 'purchase', 'need to buy',
    ],
    tokens: ['شراء', 'نحتاج', 'نشتري', 'نقص', 'نواقص', 'نفاد', 'اعاده', 'الطلب', 'reorder', 'shortage', 'purchase', 'buy'],
  },
  {
    id: 'expiry_risk',
    backCompatIntent: 'expiry',
    agentId: 'inventory_agent',
    phrases: [
      'عرضه للانتهاء', 'اكثر الادويه عرضه', 'تنتهي قريبا', 'قرب انتهاء', 'قريب الانتهاء', 'منتهيه الصلاحيه',
      'تنتهي صلاحيتها', 'صلاحيه', 'most at risk', 'about to expire', 'expiring soon', 'expired',
    ],
    tokens: ['صلاحيه', 'انتهاء', 'منتهي', 'منتهيه', 'تنتهي', 'عرضه', 'expiry', 'expire', 'expiring', 'expired'],
  },
  {
    id: 'batch_comparison',
    backCompatIntent: 'stock',
    agentId: 'inventory_agent',
    phrases: [
      'قارن حاله المخزون', 'قارن بين الدفعات', 'مقارنه الدفعات', 'بين الدفعات', 'حاله الدفعات',
      'توزيع الدفعات', 'مقارنه المخزون', 'compare batch', 'compare batches', 'batch comparison',
    ],
    tokens: ['مقارنه', 'قارن', 'دفعات', 'الدفعات', 'compare', 'comparison'],
  },
  {
    id: 'fefo_guidance',
    backCompatIntent: 'fefo',
    agentId: 'inventory_agent',
    phrases: [
      'fefo', 'الاقرب انتهاء', 'صرفنا الدواء الاقرب', 'الاقرب اولا', 'ترتيب الصرف', 'اول دفعه', 'اي دفعه اصرف',
      'ماذا يحدث اذا صرفنا', 'اذا صرفنا الاقرب', 'قاعده fefo', 'first expired first out', 'dispense nearest',
    ],
    tokens: ['fefo', 'الاقرب', 'اولا', 'ترتيب', 'صرفنا'],
  },
  {
    id: 'interaction_explanation',
    backCompatIntent: 'interaction',
    agentId: 'safety_agent',
    phrases: [
      'سبب هذا التداخل', 'سبب التداخل', 'اشرح سبب التداخل', 'اشرح لي سبب', 'لماذا يتداخل', 'لماذا يتعارض',
      'اليه التداخل', 'كيف يحدث التداخل', 'فسر التداخل', 'وضح سبب', 'why does this interaction', 'explain interaction', 'mechanism',
    ],
    tokens: ['سبب', 'اليه', 'اشرح', 'فسر', 'لماذا', 'mechanism'],
    requiresInteractionCueOrHistory: true,
  },
  {
    id: 'interaction_check',
    backCompatIntent: 'interaction',
    agentId: 'safety_agent',
    phrases: [
      'هل يوجد تداخل', 'فحص تداخلات', 'تداخلات المخزون', 'تداخل دوائي', 'تعارض دوائي', 'تعارض بين',
      'تداخل بين', 'مع بعض', 'drug interaction', 'check interaction', 'safe together',
    ],
    tokens: ['تداخل', 'تداخلات', 'تعارض', 'تفاعل', 'تفاعلات', 'interaction', 'interactions', 'conflict'],
  },
  {
    id: 'alert_diagnosis',
    backCompatIntent: 'report',
    agentId: 'analytics_agent',
    phrases: [
      'لماذا ارتفعت التنبيهات', 'سبب ارتفاع التنبيهات', 'لماذا زادت التنبيهات', 'سبب التنبيهات',
      'تحليل التنبيهات', 'مصدر التنبيهات', 'why did alerts', 'alerts increased', 'alert spike', 'explain alerts',
    ],
    tokens: ['تنبيهات', 'التنبيهات', 'تنبيه', 'تحذيرات', 'ارتفاع', 'زادت', 'alerts', 'alert', 'spike'],
  },
  {
    id: 'pharmacy_performance',
    backCompatIntent: 'report',
    agentId: 'analytics_agent',
    phrases: [
      'اداء الصيدليه', 'ملخص عن اداء', 'ملخص اداء', 'تقرير شامل', 'صحه المخزون', 'كفاءه الصيدليه',
      'الوضع العام', 'نظره عامه', 'pharmacy performance', 'overall summary', 'kpi', 'health summary',
    ],
    tokens: ['اداء', 'الصيدليه', 'تقرير', 'ملخص', 'تحليل', 'كفاءه', 'قيمة', 'اجمالي', 'performance', 'summary', 'report', 'analytics'],
  },
  {
    id: 'movements_analytics',
    backCompatIntent: 'movements',
    agentId: 'analytics_agent',
    phrases: [
      'حركات المخزون', 'ملخص الحركات', 'اخر الحركات', 'الوارد والصادر', 'معدل الصرف', 'حركه الصرف',
      'stock movements', 'inbound outbound',
    ],
    tokens: ['حركه', 'حركات', 'استلام', 'اتلاف', 'مرتجع', 'ارجاع', 'وارد', 'صادر', 'مبيعات', 'movement', 'movements', 'dispense'],
  },
  {
    id: 'stock_lookup',
    backCompatIntent: 'stock',
    agentId: 'inventory_agent',
    phrases: ['كميه المخزون', 'اجمالي الوحدات', 'رصيد الدواء', 'كم باقي', 'متوفر لدينا', 'stock level', 'how much stock'],
    tokens: ['كميه', 'كميات', 'مخزون', 'رصيد', 'متوفر', 'باقي', 'stock', 'quantity', 'units'],
  },
  {
    id: 'conceptual_help',
    backCompatIntent: 'general',
    agentId: 'analytics_agent',
    phrases: [
      'ما معنى', 'ما هو', 'ما هي', 'كيف يعمل الوكلاء', 'الفرق بين التداخل الموثق والاشتباه', 'ما هي المصادر الرسميه',
      'ما هي rxnorm', 'ما هو openfda', 'ما هو dailymed', 'ما هو pubmed', 'ما هو openserp', 'ما هو searxng',
      'what is fefo', 'what does', 'how do the agents work', 'difference between documented and suspected',
    ],
    tokens: ['معنى', 'مفهوم', 'rxnorm', 'openfda', 'dailymed', 'pubmed', 'openserp', 'searxng', 'cyp3a4', 'cyp2c9', 'الوكلاء'],
  },
];

function extractHistoryContext(history = []) {
  if (!Array.isArray(history) || history.length === 0) {
    return { lastMedicines: [], lastDrugPair: [], lastIntent: null, lastTopic: null };
  }
  let lastMedicines = [];
  let lastDrugPair = [];
  let lastIntent = null;
  let lastTopic = null;

  for (let i = history.length - 1; i >= 0; i -= 1) {
    const turn = history[i];
    if (!turn || typeof turn !== 'object') continue;
    if (!lastIntent && turn.intent) lastIntent = String(turn.intent);
    if (!lastTopic && turn.topic) lastTopic = String(turn.topic);

    const turnMeds = Array.isArray(turn.medicines) ? turn.medicines.filter(Boolean).map(String) : [];
    const turnDrugs = Array.isArray(turn.drugs) ? turn.drugs.filter(Boolean).map(String) : [];
    if (lastDrugPair.length === 0 && turnDrugs.length >= 2) {
      lastDrugPair = turnDrugs.slice(0, 2);
    }
    if (lastMedicines.length === 0 && (turnMeds.length > 0 || turnDrugs.length > 0)) {
      lastMedicines = turnMeds.length > 0 ? turnMeds : turnDrugs;
    }
    if (lastMedicines.length > 0 && lastIntent) break;
  }

  return { lastMedicines, lastDrugPair, lastIntent, lastTopic };
}

/**
 * استخراج الأدوية من المخزون بمطابقة ذكية ثنائية اللغة:
 * - الاسم التجاري أو العلمي المباشر
 * - المعادل العربي <-> العلمي INN (مثل وارفارين <-> Warfarin)
 * - تحمل إملائي مضبوط (Edit distance <= 1/2)
 */
export function resolveInventoryMedicines(rawQuestion, medicines = []) {
  if (!Array.isArray(medicines) || medicines.length === 0) return [];
  const rawLower = String(rawQuestion ?? '').toLowerCase();
  const normQuestion = normalizeArabicText(rawQuestion);
  const questionTokens = tokenize(normQuestion);

  // استخراج أي مصطلحات علمية مكافئة من القاموس العربي داخل السؤال
  const translatedInns = new Set();
  for (const tok of questionTokens) {
    const clean = stripArabicAl(tok);
    if (clean.length < 3 || GENERAL_NON_DRUG_WORDS.has(clean) || GENERAL_NON_DRUG_WORDS.has(tok)) continue;
    const minScore = clean.length >= 5 ? 45 : 80;
    const matched = matchArabicDrugTerms(clean, 3);
    if (matched.length > 0 && matched[0].score >= minScore) {
      for (const word of matched[0].inn.toLowerCase().split(/\s+/)) {
        if (word.length >= 3) translatedInns.add(word);
      }
    }
    const directInn = ARABIC_TO_INN[tok] ?? ARABIC_TO_INN[clean] ?? null;
    if (directInn) {
      for (const word of directInn.toLowerCase().split(/\s+/)) {
        if (word.length >= 3) translatedInns.add(word);
      }
    }
  }

  const matches = [];
  const seen = new Set();

  for (const med of medicines) {
    if (!med) continue;
    let bestScore = 0;
    let bestTerm = '';

    for (const candidate of [med.name, med.scientificName]) {
      const rawCand = String(candidate ?? '').toLowerCase().trim();
      const normCand = normalizeArabicText(candidate);
      if (rawCand.length < 3) continue;

      if (rawLower.includes(rawCand) || (normCand.length >= 3 && normQuestion.includes(normCand))) {
        const sc = 100 + rawCand.length;
        if (sc > bestScore) {
          bestScore = sc;
          bestTerm = rawCand;
        }
        continue;
      }

      // مطابقة عبر الاسم العلمي المترجم من العربي
      const candWords = tokenize(normCand).map((w) => stripArabicAl(w)).filter((w) => w.length >= 3);
      for (const cw of candWords) {
        if (translatedInns.has(cw)) {
          const sc = 90 + cw.length;
          if (sc > bestScore) {
            bestScore = sc;
            bestTerm = cw;
          }
        }
      }

      // مطابقة إملائية مرنة على الكلمات الطويلة فقط (>= 5 حروف) لتجنب الإيجابيات الكاذبة
      for (const qTok of questionTokens) {
        const cleanQ = stripArabicAl(qTok);
        if (cleanQ.length < 5 || GENERAL_NON_DRUG_WORDS.has(cleanQ)) continue;
        for (const cw of candWords) {
          if (cw.length < 5) continue;
          const maxD = cleanQ.length >= 7 && cw.length >= 7 ? 2 : 1;
          if (Math.abs(cleanQ.length - cw.length) <= maxD && boundedEditDistance(cleanQ, cw, maxD) <= maxD) {
            const sc = 70 + cw.length - maxD;
            if (sc > bestScore) {
              bestScore = sc;
              bestTerm = cw;
            }
          }
        }
      }
    }

    const key = String(med.id ?? med.name);
    if (bestScore > 0 && !seen.has(key)) {
      seen.add(key);
      matches.push({ medicine: med, score: bestScore, term: bestTerm });
    }
  }

  matches.sort((a, b) => b.score - a.score);
  return matches.map((m) => m.medicine);
}

/**
 * استخراج أسماء أدوية خارج المخزون (سواء بالعربية من القاموس أو بالإنجليزية).
 */
export function extractExternalDrugNames(rawQuestion, matchedMedicines = []) {
  const covered = new Set();
  for (const med of matchedMedicines) {
    const bi = normalizeBilingualDrugInput(med);
    for (const c of [...bi.englishCandidates, ...bi.arabicTerms]) {
      for (const tok of tokenize(normalizeArabicText(c))) {
        covered.add(stripArabicAl(tok));
      }
    }
  }

  const found = [];
  const seen = new Set();
  const rawTokens = tokenize(String(rawQuestion ?? ''));

  for (const tok of rawTokens) {
    const norm = normalizeArabicText(tok);
    const clean = stripArabicAl(norm);
    if (clean.length < 3) continue;
    if (GENERAL_NON_DRUG_WORDS.has(clean) || GENERAL_NON_DRUG_WORDS.has(norm)) continue;
    if (covered.has(clean) || covered.has(norm)) continue;
    if (/^\d+$/.test(clean)) continue;

    // 1) اسم عربي في القاموس الطبي
    const dictHit = ARABIC_TO_INN[tok] ?? ARABIC_TO_INN[norm] ?? ARABIC_TO_INN[clean] ?? null;
    if (dictHit) {
      const key = dictHit.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ display: tok, canonicalEn: dictHit });
      }
      continue;
    }

    const fuzzyDict = /[\u0600-\u06FF]/.test(clean) && clean.length >= 5 ? matchArabicDrugTerms(clean, 1) : [];
    if (fuzzyDict.length > 0 && fuzzyDict[0].score >= 45) {
      const key = fuzzyDict[0].inn.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ display: tok, canonicalEn: fuzzyDict[0].inn });
      }
      continue;
    }

    // 2) اسم لاتيني مرشح ليس كلمة شائعة
    if (/^[a-zA-Z][a-zA-Z0-9-]{2,}$/.test(tok)) {
      const key = tok.toLowerCase();
      if (!GENERAL_NON_DRUG_WORDS.has(key) && !seen.has(key)) {
        seen.add(key);
        found.push({ display: tok, canonicalEn: key });
      }
    }
  }

  return found;
}

const FOLLOW_UP_PATTERN =
  /هذا التداخل|هذه الدفعه|هذا الدواء|نفس الدواء|نفس التداخل|نفسه|نفسها|عنه|عنها|منه|منها|لهذا|لهذه|اشرح لي سبب|ما سببه|وش وضعه|ايش وضعه|كم باقي|صلاحيته|تاريخه|طيب و|وماذا عن|\bit\b|\bthat interaction\b|\bthis interaction\b|\bsame drug\b|\bwhy\b/i;

export function analyzeQuestion(question, { history = [], medicines = [] } = {}) {
  const raw = String(question ?? '').trim();
  const normalized = normalizeQuestion(raw);
  const rawNorm = normalizeArabicText(raw);
  const tokens = tokenize(normalized);
  const expandedTokens = expandTokensWithFuzzyKeywords(tokens);

  const hist = extractHistoryContext(history);
  const hasFollowUpCue = FOLLOW_UP_PATTERN.test(rawNorm) || FOLLOW_UP_PATTERN.test(normalized);

  // 1) استخراج الأدوية المذكورة في السؤال الحالي
  const mentionedMedicines = resolveInventoryMedicines(raw, medicines);
  const externalDrugs = extractExternalDrugNames(raw, mentionedMedicines);

  // 2) ربط السياق السابق عند الأسئلة المتتابعة أو الإشارية
  let resolvedFromHistory = false;
  let effectiveDrugs = [
    ...mentionedMedicines.map((m) => ({
      id: m.id,
      name: m.name,
      scientificName: m.scientificName,
      inInventory: true,
      medicine: m,
    })),
    ...externalDrugs.map((d) => ({
      id: null,
      name: d.display,
      scientificName: d.canonicalEn,
      inInventory: false,
      medicine: null,
    })),
  ];

  const mentionsExplicitInteractionOrExplain =
    expandedTokens.has('تداخل') ||
    expandedTokens.has('تداخلات') ||
    expandedTokens.has('تعارض') ||
    expandedTokens.has('تفاعل') ||
    expandedTokens.has('interaction') ||
    expandedTokens.has('سبب') ||
    expandedTokens.has('اشرح');

  if (
    effectiveDrugs.length === 0 &&
    (hasFollowUpCue || (mentionsExplicitInteractionOrExplain && hist.lastDrugPair.length > 0))
  ) {
    const inheritedNames = hist.lastDrugPair.length > 0 ? hist.lastDrugPair : hist.lastMedicines;
    if (inheritedNames.length > 0) {
      resolvedFromHistory = true;
      effectiveDrugs = inheritedNames.map((drugName) => {
        const invMed =
          medicines.find(
            (m) =>
              normalizeArabicText(m.name) === normalizeArabicText(drugName) ||
              normalizeArabicText(m.scientificName) === normalizeArabicText(drugName),
          ) ?? null;
        return {
          id: invMed?.id ?? null,
          name: invMed?.name ?? drugName,
          scientificName: invMed?.scientificName ?? ARABIC_TO_INN[normalizeArabicText(drugName)] ?? drugName,
          inInventory: Boolean(invMed),
          medicine: invMed,
        };
      });
    }
  }

  // 3) حساب درجات النوايا المتعددة
  const facetScores = new Map();
  const hasInteractionContext =
    expandedTokens.has('تداخل') ||
    expandedTokens.has('تداخلات') ||
    expandedTokens.has('تعارض') ||
    expandedTokens.has('interaction') ||
    hist.lastIntent === 'interaction' ||
    hist.lastIntent === 'interaction_explanation';

  for (const rule of DOMAIN_RULES) {
    if (rule.requiresInteractionCueOrHistory && !hasInteractionContext) continue;

    let score = 0;
    for (const phrase of rule.phrases) {
      const pNorm = normalizeArabicText(phrase);
      if (normalized.includes(pNorm) || rawNorm.includes(pNorm)) {
        score += 12 + Math.min(pNorm.length, 15) * 0.4;
      }
    }
    for (const tok of rule.tokens) {
      const tNorm = stripArabicAl(normalizeArabicText(tok));
      if (expandedTokens.has(tNorm)) {
        score += 5;
      }
    }

    if (score > 0) {
      facetScores.set(rule.id, Math.round(score * 10) / 10);
    }
  }

  // تعزيزات سياقية ذكية (Semantic Disambiguation)
  // أ) "ما الذي يحدث إذا صرفنا الدواء الأقرب انتهاءً أولًا؟" -> FEFO
  if (
    (normalized.includes('صرف') || expandedTokens.has('صرف')) &&
    (normalized.includes('الاقرب') || expandedTokens.has('الاقرب') || normalized.includes('fefo'))
  ) {
    facetScores.set('fefo_guidance', (facetScores.get('fefo_guidance') ?? 0) + 18);
  }

  // ب) "ما أكثر الأدوية عرضة للانتهاء؟" -> expiry_risk أعلى من general stock
  if (facetScores.has('expiry_risk') && (normalized.includes('اكثر') || normalized.includes('عرضه'))) {
    facetScores.set('expiry_risk', (facetScores.get('expiry_risk') ?? 0) + 12);
  }

  // ج) "لماذا ارتفعت التنبيهات؟" -> alert_diagnosis
  if (facetScores.has('alert_diagnosis')) {
    facetScores.set('alert_diagnosis', (facetScores.get('alert_diagnosis') ?? 0) + 10);
  }

  // د) "اشرح لي سبب هذا التداخل" -> interaction_explanation تتفوق على interaction_check البسيط
  if (facetScores.has('interaction_explanation')) {
    facetScores.set('interaction_explanation', (facetScores.get('interaction_explanation') ?? 0) + 14);
  }

  // هـ) إذا ذكر المستخدم دوائين بدون تحديد نية واضحة ("وارفارين وإيبوبروفين؟" أو "Simvastatin and Clarithromycin") -> فحص تداخل تلقائيًا!
  if (facetScores.size === 0 && effectiveDrugs.length >= 2) {
    facetScores.set('interaction_check', 14);
  }

  // و) إذا ذكر دواءً واحدًا فقط مع سؤال عام ("وش وضع بنادول؟" / "كيف بنادول؟" / "بنادول") أو متابعة لدواء من السجل -> stock_lookup
  if (facetScores.size === 0 && effectiveDrugs.length === 1) {
    facetScores.set('stock_lookup', 10);
  }

  // ز) إذا سأل سؤال متابعة بدون كلمات نية واضحة لكن هناك نية سابقة + سياق
  if (facetScores.size === 0 && hasFollowUpCue && hist.lastIntent) {
    if (hist.lastIntent === 'interaction' || hist.lastIntent === 'interaction_explanation') {
      facetScores.set('interaction_explanation', 10);
    } else if (hist.lastIntent === 'shortage') {
      facetScores.set('purchasing_shortage', 10);
    } else if (hist.lastIntent === 'expiry') {
      facetScores.set('expiry_risk', 10);
    }
  }

  // ح) استفسار مفاهيمي صرف ("ما معنى FEFO؟" / "الفرق بين التداخل الموثق والاشتباه")
  if (
    (normalized.includes('ما معنى') ||
      normalized.includes('ما هو') ||
      normalized.includes('ما هي') ||
      normalized.includes('الفرق بين') ||
      normalized.includes('what is') ||
      normalized.includes('what does')) &&
    !normalized.includes('ما هي الادويه') &&
    !normalized.includes('ما الادويه') &&
    !normalized.includes('ما هو رصيد') &&
    !normalized.includes('ما هي الدفعات') &&
    effectiveDrugs.length === 0
  ) {
    if (facetScores.has('fefo_guidance') && !normalized.includes('اذا') && !normalized.includes('لو') && !normalized.includes('ترتيب')) {
      facetScores.set('conceptual_help', (facetScores.get('conceptual_help') ?? 0) + 16);
    } else if (facetScores.has('conceptual_help')) {
      facetScores.set('conceptual_help', (facetScores.get('conceptual_help') ?? 0) + 12);
    }
  }

  const rankedFacets = Array.from(facetScores.entries())
    .map(([id, score]) => ({
      id,
      score,
      rule: DOMAIN_RULES.find((r) => r.id === id),
    }))
    .sort((a, b) => b.score - a.score);

  // كشف الغموض الحقيقي: جملة قصيرة جدًا أو مبهمة دون أي هدف أو دواء أو سياق
  const nonNoiseWords = tokens.filter((t) => {
    const clean = stripArabicAl(t.toLowerCase());
    return clean.length >= 2 && !GENERAL_NON_DRUG_WORDS.has(clean) && !GENERAL_NON_DRUG_WORDS.has(t.toLowerCase());
  });

  const isAmbiguous =
    rankedFacets.length === 0 &&
    effectiveDrugs.length === 0 &&
    (tokens.length <= 4 || nonNoiseWords.length === 0 || hasFollowUpCue);

  let primaryFacet = rankedFacets[0]?.id ?? (isAmbiguous ? 'clarification' : 'pharmacy_performance');
  const topScore = rankedFacets[0]?.score ?? 0;

  // استخلاص النوايا الثانوية المهمة عند وجود سؤال مركب (Multi-part / Multi-agent)
  const activeFacets = rankedFacets.filter((f, idx) => idx === 0 || f.score >= Math.max(8, topScore * 0.55));
  const agentSet = new Set();
  for (const f of activeFacets) {
    if (f.rule?.agentId) agentSet.add(f.rule.agentId);
  }
  if (primaryFacet === 'pharmacy_performance' || primaryFacet === 'alert_diagnosis') {
    agentSet.add('inventory_agent');
    agentSet.add('safety_agent');
    agentSet.add('analytics_agent');
  }
  if (agentSet.size === 0) {
    agentSet.add(isAmbiguous ? 'analytics_agent' : 'inventory_agent');
  }

  // التوافق الخلفي مع أسماء النوايا السبعة التقليدية
  const primaryRule = DOMAIN_RULES.find((r) => r.id === primaryFacet);
  const backCompatIntent = primaryRule?.backCompatIntent ?? 'general';

  // هل السؤال مركب أو عام يستحق تنسيقًا متعدّد الوكلاء؟
  const isMultiAgent = agentSet.size > 1;

  return {
    rawQuestion: raw,
    normalizedQuestion: normalized,
    primaryFacet,
    backCompatIntent,
    activeFacets: activeFacets.map((f) => ({ id: f.id, score: f.score })),
    agentsToRun: Array.from(agentSet),
    isMultiAgent,
    isAmbiguous,
    resolvedFromHistory,
    mentionedMedicines,
    externalDrugs,
    effectiveDrugs,
    historyContext: hist,
  };
}
