/**
 * طبقة فهم اللغة الطبيعية (NLU) لوكلاء PharmaGuard AI:
 * - تفهم العربية الفصحى، اللهجات العامية (الخليجية واليمنية والشامية والمصرية)، الإنجليزية، الاختصارات والأخطاء الإملائية الشائعة.
 * - تحلّل النوايا المتعددة (Multi-intent / Multi-agent) بما يشمل: المخزون، سلامة الأدوية، المعلومات الدوائية المفردة، والبحث العام الخارجي.
 * - تستخرج الكيانات الدوائية بالربط الثنائي (عربي ↔ علمي INN ↔ تجاري) مع معالجة السوابق العربية (للـ، والـ، بالـ) والتسامح الإملائي.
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
const NORMALIZED_ARABIC_TO_INN = Object.freeze(
  Object.entries(ARABIC_TO_INN).reduce((acc, [ar, inn]) => {
    const k = normalizeArabicText(ar);
    acc[k] = inn;
    if (k.startsWith('ال') && k.length > 4) acc[k.slice(2)] = inn;
    return acc;
  }, {}),
);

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
  // طلبات الشراء والنواقص (مع التمييز عن "أشتي أعرف..." أو "أبغى أسأل...")
  [
    /(^|\s)(?:نشتي نشتري|نشتي نطلب|اشتي اشتري|اشتي اطلب|شتي شراء|ابغي اشتري|ابغي اطلب|نبغي نطلب|محتاجين نطلب|محتاجين شراء)(?=\s|$|[؟?!.,،])/g,
    '$1نحتاج شراء طلب ',
  ],
  [
    /(^|\s)(?:نشتري|نشتريها|تشتري|شراء|شرائها|شراؤها|لشراء|مشتريات|نطلب|نطلبها|طلبيه)(?=\s|$|[؟?!.,،])/g,
    '$1نحتاج شراء طلب ',
  ],
  // عبارات الرغبة والاستفهام (يمنية / خليجية / مصرية / شامية)
  [/(^|\s)(?:اشتي|أشتي|شتي|مشتي|ابغي|أبغي|نبغي|ابي|نبي|عاوز|عايز|بدي)(?=\s|$|[؟?!.,،])/g, '$1اريد '],
  [/(^|\s)(?:لايش يستخدم|لايش يستعمل|حق ايش|حق أيش|ليش يستخدم|لشو يستخدم|عشان ايش)(?=\s|$|[؟?!.,،])/g, '$1ما استخدامات دواعي استعمال '],
  [/(^|\s)(?:ما سبب|وش سبب|ايش سبب|ليه|ليش|ليشيه|علشان|عشان كذا)(?=\s|$|[؟?!.,،])/g, '$1لماذا سبب '],
  [/(^|\s)(?:وش|ايش|إيش|شو|شنو|ايه)(?=\s|$|[؟?!.,،])/g, '$1ما '],
  [/(^|\s)(?:مابه|ما به|مافيش|ما فيش|مابش)(?=\s|$|[؟?!.,،])/g, '$1هل يوجد '],
  [/(^|\s)(?:قديش|كام|اكم)(?=\s|$|[؟?!.,،])/g, '$1كم '],
  [/(^|\s)(?:ازاي|شلون)(?=\s|$|[؟?!.,،])/g, '$1كيف '],
  [/(^|\s)(?:فين|وين)(?=\s|$|[؟?!.,،])/g, '$1اين '],
  [/(^|\s)(?:نحتاج|تحتاج|يلزم|لازم)(?=\s|$|[؟?!.,،])/g, '$1نحتاج '],
  // المخزون والصلاحية بالعامية واليمنية
  [/(^|\s)(?:خلص|خلصت|معدشي|ما عاد شي|ماعدشي|انقطع|مش موجود)(?=\s|$|[؟?!.,،])/g, '$1نفاد نقص '],
  [/(^|\s)(?:كم عاد باقي|قد ايش باقي|كم متبقي|عاد فيه|هل عاد شي)(?=\s|$|[؟?!.,،])/g, '$1كم رصيد متبقي '],
  [
    /(^|\s)(?:قرب تخرب|قريب تخرب|قربت تخرب|بتخرب|تخرب|قرب يخرب|بيخرب|يخرب|خربان|خرب|تالف|عرضه للانتهاء|مهدد بالانتهاء|قرب ينتهي|قربت تنتهي|قارب علي الانتهاء|بتنتهي|ينتهي)(?=\s|$|[؟?!.,،])/g,
    '$1قرب انتهاء صلاحية منتهي ',
  ],
  [/(^|\s)(?:وش يصير|ايش يصير|شو بصير|ايش يحصل|ما الذي يحدث|ماذا يحدث)(?=\s|$|[؟?!.,،])/g, '$1ماذا يحدث اثر '],
  [/(^|\s)(?:صرفنا|نصرف|نبيع|مبيعات)(?=\s|$|[؟?!.,،])/g, '$1صرف '],
  [/(^|\s)(?:مقارنه|قارن|الفرق بين|مقابل)(?=\s|$|[؟?!.,،])/g, '$1مقارنة '],
  // التداخل والسلامة والحمل باللهجات
  [/(^|\s)(?:تتعارض|يتعارض|يتفاعل|تتفاعل|يتضارب|تتضارب|يضارب|يضر مع|ينفع مع|عادي مع|مع بعض)(?=\s|$|[؟?!.,،])/g, '$1تداخل تعارض '],
  [/(^|\s)(?:عادي للحامل|ينفع للحامل|يضر الحامل|امن للحامل|للحامل|للمرضع|للرضاعه|للاطفال)(?=\s|$|[؟?!.,،])/g, '$1سلامة حمل رضاعة اطفال موانع اعراض جانبيه '],
  [/(^|\s)(?:اداء|كفاءه|مؤشرات|وضع الصيدليه|صحه الصيدليه)(?=\s|$|[؟?!.,،])/g, '$1اداء ملخص تقرير '],
  [/(^|\s)(?:ارتفعت|زادت|زودت|كثره|ارتفاع|زياده)(?=\s|$|[؟?!.,،])/g, '$1ارتفاع زيادة '],
];

const GENERAL_NON_DRUG_WORDS = new Set([
  // عربية فصحى وعامية (بما فيها اليمنية)
  'ما', 'ماذا', 'هل', 'كيف', 'لماذا', 'ليش', 'ليه', 'ليشيه', 'كم', 'اي', 'ايه', 'اين', 'فين', 'وين', 'متى',
  'من', 'في', 'عن', 'على', 'الى', 'مع', 'بين', 'هذا', 'هذه', 'ذلك', 'تلك', 'نفسه', 'نفسها', 'هو', 'هي', 'هم',
  'الذي', 'التي', 'التى', 'يوجد', 'توجد', 'يحدث', 'يصير', 'يحصل', 'نحتاج', 'شراء', 'طلب', 'اعاده', 'الطلب',
  'حد', 'تحت', 'فوق', 'دواء', 'ادويه', 'الأدوية', 'الادوية', 'الدواء', 'صنف', 'اصناف', 'الأصناف', 'الصنف',
  'مخزون', 'المخزون', 'رصيد', 'كميه', 'الكمية', 'كميات', 'دفعه', 'دفعات', 'الدفعات', 'الدفعة', 'صلاحيه', 'الصلاحية',
  'انتهاء', 'منتهي', 'منتهية', 'قريب', 'قريبا', 'اقرب', 'عرضه', 'اولا', 'اول', 'ترتيب', 'صرف', 'الصرف',
  'حركه', 'حركات', 'الحركات', 'استلام', 'اتلاف', 'مرتجع', 'ارجاع', 'وارد', 'صادر', 'مبيعات', 'تنبيه', 'تنبيهات',
  'التنبيهات', 'تحذير', 'تحذيرات', 'ارتفاع', 'زياده', 'سبب', 'السبب', 'اسباب', 'اشرح', 'شرح', 'وضح', 'فسر', 'تفسير',
  'مقارنه', 'قارن', 'فرق', 'الفرق', 'حاله', 'ملخص', 'تقرير', 'تحليل', 'اداء', 'الصيدليه', 'صيدليه', 'وكيل', 'وكلاء',
  'تداخل', 'تداخلات', 'التداخل', 'التداخلات', 'تفاعل', 'تفاعلات', 'تعارض', 'يتضارب', 'سلامه', 'امان', 'امن',
  'خطر', 'خطوره', 'درجه', 'شديد', 'متوسط', 'طفيف', 'مؤكد', 'موثق', 'اشتباه', 'مصدر', 'مصادر', 'مراجع',
  'ممكن', 'اعطني', 'عطني', 'وريني', 'قلي', 'قل', 'ابغى', 'ابغي', 'اريد', 'اشتي', 'أشتي', 'شتي', 'مابه', 'مافيش', 'مابش',
  'خلص', 'معدشي', 'خرب', 'خربان', 'يخرب', 'لايش', 'حق', 'لو', 'اذا', 'كل', 'جميع', 'اكثر', 'اقل',
  'الاخيره', 'الاخير', 'اليوم', 'شامل', 'سريع', 'مفصل', 'جدول', 'اثر', 'تاثير', 'فائده', 'نتيجه', 'معنى',
  'يعني', 'مفهوم', 'قاعده', 'نظام', 'منصه', 'الوكلاء', 'الثلاثه', 'عندي', 'عندنا', 'بالمخزن', 'متوفر', 'موجود',
  'انواع', 'نوع', 'مستوى', 'مستويات', 'قيمة', 'خسارة', 'خسائر', 'تكلفة', 'بيع', 'ربح', 'وحدة', 'وحدات',
  'غير', 'بدون', 'فقط', 'جدا', 'حالي', 'حاليا', 'بشكل', 'قبل', 'بعد', 'عنها', 'عنه', 'منها', 'منه', 'عليها',
  'اعرف', 'معرفه', 'معلومات', 'نبذه', 'تفاصيل', 'استخدام', 'استخدامات', 'يستخدم', 'يستعمل', 'دواعي', 'استعمال',
  'اعراض', 'اثار', 'جانبيه', 'موانع', 'حامل', 'للحامل', 'حمل', 'مرضع', 'رضاعه', 'اطفال', 'كلى', 'كبد',
  'جرعه', 'جرعات', 'تخزين', 'حفظ', 'تبريد', 'ثلاجه', 'سلسله', 'لقاح', 'لقاحات', 'منظمه', 'الصحه', 'العالميه',
  'هيئه', 'الغذاء', 'والدواء', 'العليا', 'ارشادات', 'بروتوكول', 'تحديثات', 'احدث', 'علاج', 'سحب', 'ابحث', 'بحث',
  'عادي', 'ينفع', 'يضر', 'اخذ', 'انجليزي', 'بالانجليزي', 'بالانجليزيه', 'عربي', 'بالعربي', 'عاد', 'باقي', 'متبقي',
  // إنجليزية
  'what', 'which', 'why', 'how', 'when', 'where', 'who', 'is', 'are', 'do', 'does', 'can', 'could', 'would',
  'should', 'the', 'and', 'or', 'with', 'between', 'for', 'from', 'to', 'in', 'of', 'on', 'at', 'by', 'this',
  'that', 'it', 'they', 'them', 'drug', 'drugs', 'medicine', 'medicines', 'medication', 'medications',
  'inventory', 'stock', 'batch', 'batches', 'lot', 'lots', 'compare', 'comparison', 'status', 'expiry',
  'expire', 'expiring', 'expired', 'shortage', 'shortages', 'reorder', 'buy', 'purchase', 'need', 'needs',
  'alert', 'alerts', 'increase', 'increased', 'spike', 'reason', 'cause', 'explain', 'explanation',
  'mechanism', 'interaction', 'interactions', 'conflict', 'safe', 'safety', 'check', 'verify', 'fefo',
  'dispense', 'first', 'happens', 'impact', 'movement', 'movements', 'report', 'summary', 'analytics',
  'performance', 'pharmacy', 'agent', 'agents', 'meaning', 'mean', 'about', 'tell', 'give', 'show', 'list',
  'top', 'most', 'all', 'current', 'recent', 'latest', 'please', 'help',
  'side', 'effect', 'effects', 'adverse', 'indication', 'indications', 'use', 'uses', 'used',
  'contraindication', 'contraindications', 'warning', 'warnings', 'pregnancy', 'pregnant', 'lactation',
  'breastfeeding', 'pediatric', 'renal', 'hepatic', 'dose', 'dosage', 'storage', 'store', 'cold', 'chain',
  'vaccine', 'vaccines', 'who', 'fda', 'sfda', 'sbdma', 'ema', 'guidelines', 'guideline', 'protocol',
  'recall', 'recalls', 'update', 'updates', 'search', 'web', 'english', 'arabic', 'only', 'reply', 'answer',
]);

const TYPO_LEXICON = [
  'تداخل', 'تداخلات', 'تعارض', 'تفاعل', 'صلاحيه', 'انتهاء', 'منتهي', 'مخزون', 'رصيد', 'كميه',
  'نواقص', 'نقص', 'نفاد', 'شراء', 'طلب', 'دفعه', 'دفعات', 'مقارنه', 'قارن', 'تنبيهات', 'تنبيه',
  'تحذيرات', 'ارتفاع', 'سبب', 'اسباب', 'اشرح', 'شرح', 'ملخص', 'تقرير', 'تحليل', 'اداء', 'صيدليه',
  'حركات', 'حركه', 'مبيعات', 'صرف', 'استلام', 'اتلاف', 'مرتجع', 'مصادر', 'موثق', 'اشتباه',
  'استخدام', 'استخدامات', 'اعراض', 'جانبيه', 'موانع', 'حامل', 'رضاعه', 'جرعه', 'تخزين', 'ارشادات',
  'interaction', 'interactions', 'shortage', 'expiry', 'expiring', 'batch', 'batches', 'compare',
  'alerts', 'performance', 'summary', 'movements', 'explain', 'stock', 'reorder', 'fefo',
  'effects', 'warnings', 'contraindications', 'pregnancy', 'dosage', 'storage', 'guidelines',
];

function stripArabicAl(word) {
  return word.startsWith('ال') && word.length > 3 ? word.slice(2) : word;
}

function getArabicStemVariants(rawWord) {
  const norm = normalizeArabicText(rawWord);
  if (!norm) return [];
  const variants = new Set([norm]);
  if (norm.startsWith('ال') && norm.length > 3) variants.add(norm.slice(2));
  for (const prefix of ['وال', 'بال', 'كال', 'فال']) {
    if (norm.startsWith(prefix) && norm.length - prefix.length >= 4) {
      variants.add(norm.slice(prefix.length));
    }
  }
  if (norm.startsWith('لل') && norm.length - 2 >= 4) {
    variants.add(norm.slice(2));
    variants.add(`ال${norm.slice(2)}`);
  }
  for (const shortPrefix of ['و', 'ب', 'ل', 'ك', 'ف']) {
    if (norm.startsWith(shortPrefix) && norm.length - 1 >= 5) {
      variants.add(norm.slice(1));
    }
  }
  return [...variants];
}

function lookupArabicInnDirect(word) {
  const raw = String(word ?? '').trim();
  if (ARABIC_TO_INN[raw]) return ARABIC_TO_INN[raw];
  for (const variant of getArabicStemVariants(raw)) {
    if (NORMALIZED_ARABIC_TO_INN[variant]) return NORMALIZED_ARABIC_TO_INN[variant];
  }
  return null;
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

export function detectRequestedOutputLanguage(text) {
  const raw = String(text ?? '');
  if (
    /\b(?:in english only|answer in english|reply in english|respond in english|english only)\b|بالإنجليزي(?:ة)? فقط|بالانجليزي(?:ة)? فقط|اجب بالانجليزيه فقط|أجب بالإنجليزية فقط/i.test(
      raw,
    )
  ) {
    return 'en';
  }
  return 'ar';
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
    id: 'medical_drug_info',
    backCompatIntent: 'safety',
    agentId: 'safety_agent',
    phrases: [
      'دواعي استعمال', 'دواعي الاستخدام', 'استخدامات دواء', 'الاعراض الجانبيه', 'الاثار الجانبيه', 'موانع الاستعمال',
      'موانع الاستخدام', 'تحذيرات الحمل', 'تحذيرات الرضاعه', 'الجرعه القصوى', 'شروط التخزين', 'طريقه الحفظ',
      'معلومات عن دواء', 'نبذه عن دواء', 'ما استخدامات', 'حمل رضاعه اطفال', 'side effects', 'adverse effects',
      'indications', 'contraindications', 'drug information', 'pregnancy warning', 'breastfeeding', 'lactation',
      'pediatric dose', 'renal dose', 'hepatic dose', 'storage conditions', 'how to store',
    ],
    tokens: [
      'استخدام', 'استخدامات', 'دواعي', 'اعراض', 'اثار', 'جانبيه', 'موانع', 'حامل', 'حمل', 'مرضع', 'رضاعه',
      'اطفال', 'جرعه', 'تخزين', 'حفظ', 'كلى', 'كبد', 'حساسيه', 'تحسس', 'side', 'effects', 'contraindications',
      'pregnancy', 'lactation', 'dosage', 'storage', 'warnings', 'سلامه', 'محاذير',
    ],
  },
  {
    id: 'external_web_search',
    backCompatIntent: 'general',
    agentId: 'safety_agent',
    phrases: [
      'منظمه الصحه العالميه', 'هيئه الغذاء والدواء', 'الهيئه العليا للادويه', 'سلسله التبريد', 'تخزين اللقاحات',
      'سحب دواء', 'تحذير رسمي', 'احدث التحديثات', 'ابحث في الويب', 'بحث عام', 'بروتوكول علاج', 'ارشادات سريريه',
      'world health organization', 'who guidelines', 'fda recall', 'safety alert', 'cold chain', 'clinical guidelines',
      'search the web', 'latest update', 'antimicrobial stewardship',
    ],
    tokens: [
      'منظمه', 'العالميه', 'هيئه', 'لقاح', 'لقاحات', 'تبريد', 'ثلاجه', 'سحب', 'ارشادات', 'بروتوكول', 'تحديثات',
      'اخبار', 'تعاميم', 'who', 'guidelines', 'guideline', 'recall', 'excursion', 'protocol', 'sfda', 'sbdma', 'ema',
    ],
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
    tokens: ['كميه', 'كميات', 'مخزون', 'رصيد', 'متوفر', 'باقي', 'متبقي', 'stock', 'quantity', 'units'],
  },
  {
    id: 'conceptual_help',
    backCompatIntent: 'general',
    agentId: 'analytics_agent',
    phrases: [
      'ما معنى', 'ما هو fefo', 'كيف يعمل الوكلاء', 'الفرق بين التداخل الموثق والاشتباه', 'ما هي المصادر الرسميه',
      'ما هي rxnorm', 'ما هو openfda', 'ما هو dailymed', 'ما هو pubmed', 'ما هو openserp', 'ما هو searxng',
      'what is fefo', 'how do the agents work', 'difference between documented and suspected',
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
 * - المعادل العربي <-> العلمي INN (مع معالجة السوابق للـ، والـ، بالـ)
 * - تحمل إملائي مضبوط (Edit distance <= 1/2)
 */
export function resolveInventoryMedicines(rawQuestion, medicines = []) {
  if (!Array.isArray(medicines) || medicines.length === 0) return [];
  const rawLower = String(rawQuestion ?? '').toLowerCase();
  const normQuestion = normalizeArabicText(rawQuestion);
  const questionTokens = tokenize(normQuestion);

  const translatedInns = new Set();
  for (const tok of questionTokens) {
    const clean = stripArabicAl(tok);
    if (clean.length < 3 || GENERAL_NON_DRUG_WORDS.has(clean) || GENERAL_NON_DRUG_WORDS.has(tok)) continue;

    const directInn = lookupArabicInnDirect(tok);
    if (directInn) {
      for (const word of directInn.toLowerCase().split(/\s+/)) {
        if (word.length >= 3) translatedInns.add(word);
      }
      continue;
    }

    for (const variant of getArabicStemVariants(tok)) {
      if (variant.length < 4 || GENERAL_NON_DRUG_WORDS.has(variant)) continue;
      const minScore = variant.length >= 5 ? 45 : 80;
      const matched = matchArabicDrugTerms(variant, 2);
      if (matched.length > 0 && matched[0].score >= minScore) {
        for (const word of matched[0].inn.toLowerCase().split(/\s+/)) {
          if (word.length >= 3) translatedInns.add(word);
        }
        break;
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
    if (/^\d+$/.test(clean)) continue;

    const variants = getArabicStemVariants(tok);
    if (variants.some((v) => covered.has(v) || GENERAL_NON_DRUG_WORDS.has(v))) continue;

    const dictHit = lookupArabicInnDirect(tok);
    if (dictHit) {
      const key = dictHit.toLowerCase();
      if (!covered.has(key) && !seen.has(key)) {
        seen.add(key);
        const cleanDisplay = /^[\u0600-\u06FF]+$/.test(tok)
          ? (getArabicStemVariants(tok).find((v) => NORMALIZED_ARABIC_TO_INN[v]) ?? tok)
          : tok;
        found.push({ display: cleanDisplay, canonicalEn: dictHit });
      }
      continue;
    }

    if (/[\u0600-\u06FF]/.test(clean) && clean.length >= 5) {
      let fuzzyHit = null;
      for (const variant of variants) {
        if (variant.length < 5 || GENERAL_NON_DRUG_WORDS.has(variant)) continue;
        const fuzzyDict = matchArabicDrugTerms(variant, 1);
        if (fuzzyDict.length > 0 && fuzzyDict[0].score >= 60) {
          fuzzyHit = fuzzyDict[0];
          break;
        }
      }
      if (fuzzyHit) {
        const key = fuzzyHit.inn.toLowerCase();
        if (!covered.has(key) && !seen.has(key)) {
          seen.add(key);
          found.push({ display: tok, canonicalEn: fuzzyHit.inn });
        }
        continue;
      }
    }

    if (/^[a-zA-Z][a-zA-Z0-9-]{2,}$/.test(tok)) {
      const key = tok.toLowerCase();
      if (!GENERAL_NON_DRUG_WORDS.has(key) && !covered.has(key) && !seen.has(key)) {
        seen.add(key);
        found.push({ display: tok, canonicalEn: key });
      }
    }
  }

  return found;
}

const FOLLOW_UP_PATTERN =
  /هذا التداخل|هذه الدفعه|هذا الدواء|نفس الدواء|نفس التداخل|نفسه|نفسها|عنه|عنها|منه|منها|لهذا|لهذه|اشرح لي سبب|ما سببه|وش وضعه|ايش وضعه|كم باقي|رصيده|كم رصيده|هل هو موجود|عادي للحامل|للمرضع|اثاره الجانبيه|صلاحيته|تاريخه|طيب و|وماذا عن|\bit\b|\bthat interaction\b|\bthis interaction\b|\bsame drug\b|\bits side effects\b|\bwhy\b/i;

export function analyzeQuestion(question, { history = [], medicines = [] } = {}) {
  const raw = String(question ?? '').trim();
  const normalized = normalizeQuestion(raw);
  const rawNorm = normalizeArabicText(raw);
  const tokens = tokenize(normalized);
  const expandedTokens = expandTokensWithFuzzyKeywords(tokens);
  const requestedOutputLanguage = detectRequestedOutputLanguage(raw);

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

  const mentionsExplicitFollowUpTopic =
    expandedTokens.has('تداخل') ||
    expandedTokens.has('تداخلات') ||
    expandedTokens.has('تعارض') ||
    expandedTokens.has('تفاعل') ||
    expandedTokens.has('interaction') ||
    expandedTokens.has('سبب') ||
    expandedTokens.has('اشرح') ||
    expandedTokens.has('حامل') ||
    expandedTokens.has('رضاعه') ||
    expandedTokens.has('اعراض') ||
    expandedTokens.has('اثار') ||
    expandedTokens.has('رصيد') ||
    expandedTokens.has('صلاحيه');

  if (
    effectiveDrugs.length === 0 &&
    (hasFollowUpCue || (mentionsExplicitFollowUpTopic && (hist.lastDrugPair.length > 0 || hist.lastMedicines.length > 0)))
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
          scientificName: invMed?.scientificName ?? lookupArabicInnDirect(drugName) ?? drugName,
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
    hist.lastIntent === 'interaction_check' ||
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
  if (
    (normalized.includes('صرف') || expandedTokens.has('صرف')) &&
    (normalized.includes('الاقرب') || expandedTokens.has('الاقرب') || normalized.includes('fefo'))
  ) {
    facetScores.set('fefo_guidance', (facetScores.get('fefo_guidance') ?? 0) + 18);
  }

  if (facetScores.has('expiry_risk') && (normalized.includes('اكثر') || normalized.includes('عرضه'))) {
    facetScores.set('expiry_risk', (facetScores.get('expiry_risk') ?? 0) + 12);
  }

  if (facetScores.has('alert_diagnosis')) {
    facetScores.set('alert_diagnosis', (facetScores.get('alert_diagnosis') ?? 0) + 10);
  }

  if (facetScores.has('interaction_explanation')) {
    facetScores.set('interaction_explanation', (facetScores.get('interaction_explanation') ?? 0) + 14);
  }

  // التفريق بين فحص تداخل بين دواءين وبين سؤال معلومة طبية عن دواء واحد
  if (facetScores.has('medical_drug_info') && effectiveDrugs.length === 1 && !facetScores.has('interaction_check')) {
    facetScores.set('medical_drug_info', (facetScores.get('medical_drug_info') ?? 0) + 8);
  }
  if (facetScores.has('interaction_check') && effectiveDrugs.length >= 2) {
    facetScores.set('interaction_check', (facetScores.get('interaction_check') ?? 0) + 8);
  }

  // إذا ذكر المستخدم دوائين بدون نية واضحة: مقارنة دوائية أم تداخل؟
  if (facetScores.size === 0 && effectiveDrugs.length >= 2) {
    facetScores.set('interaction_check', 14);
  }

  // إذا ذكر دواءً واحدًا فقط مع سؤال عام ("وش وضع بنادول؟" / "هل يوجد باراسيتامول؟"):
  if (facetScores.size === 0 && effectiveDrugs.length === 1) {
    const asksClinical = /استخدام|استعمال|اعراض|اثار|حامل|مرضع|جرعه|موانع|معلومات|effect|use|safe|warning/i.test(
      normalized,
    );
    facetScores.set(asksClinical ? 'medical_drug_info' : 'stock_lookup', 10);
  }

  // متابعة من السجل
  if (facetScores.size === 0 && hasFollowUpCue && hist.lastIntent) {
    if (hist.lastIntent === 'interaction' || hist.lastIntent === 'interaction_check' || hist.lastIntent === 'interaction_explanation') {
      facetScores.set('interaction_explanation', 10);
    } else if (hist.lastIntent === 'medical_drug_info' || hist.lastIntent === 'safety') {
      facetScores.set('medical_drug_info', 10);
    } else if (hist.lastIntent === 'shortage' || hist.lastIntent === 'purchasing_shortage') {
      facetScores.set('purchasing_shortage', 10);
    } else if (hist.lastIntent === 'expiry' || hist.lastIntent === 'expiry_risk') {
      facetScores.set('expiry_risk', 10);
    } else if (hist.lastIntent === 'stock' || hist.lastIntent === 'stock_lookup') {
      facetScores.set('stock_lookup', 10);
    }
  }

  // استفسار مفاهيمي داخلي ثابت فقط للمفاهيم المعروفة في النظام، بينما الأسئلة المعرفية العامة المفتوحة تتجه للبحث الخارجي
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

  const nonNoiseWords = tokens.filter((t) => {
    const clean = stripArabicAl(t.toLowerCase());
    return clean.length >= 2 && !GENERAL_NON_DRUG_WORDS.has(clean) && !GENERAL_NON_DRUG_WORDS.has(t.toLowerCase());
  });

  // إذا لم يطابق أي قاعدة محلية ولكنه سؤال حقيقي واضح (وليس كلمة عائمة أو إشارة مبهمة مثل "شوفلي إياه") -> بحث عام خارجي
  const looksLikeOpenQuestion =
    raw.includes('؟') ||
    raw.includes('?') ||
    /^(?:ما |كيف |لماذا |هل |متى |اين |اشرح |ابحث |what |how |why |when |where |explain |search )/i.test(normalized);

  if (
    facetScores.size === 0 &&
    effectiveDrugs.length === 0 &&
    !hasFollowUpCue &&
    tokens.length >= 4 &&
    nonNoiseWords.length >= 2 &&
    looksLikeOpenQuestion
  ) {
    facetScores.set('external_web_search', 11);
  }

  const rankedFacets = Array.from(facetScores.entries())
    .map(([id, score]) => ({
      id,
      score,
      rule: DOMAIN_RULES.find((r) => r.id === id),
    }))
    .sort((a, b) => b.score - a.score);

  const isAmbiguous =
    rankedFacets.length === 0 &&
    effectiveDrugs.length === 0 &&
    (tokens.length <= 4 || nonNoiseWords.length === 0 || hasFollowUpCue);

  const primaryFacet = rankedFacets[0]?.id ?? (isAmbiguous ? 'clarification' : 'external_web_search');
  const topScore = rankedFacets[0]?.score ?? 0;

  // استخلاص النوايا الثانوية عند الأسئلة المركبة (Multi-part / Multi-agent)
  const activeFacets = rankedFacets.filter((f, idx) => idx === 0 || f.score >= Math.max(8, topScore * 0.52));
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
    agentSet.add(isAmbiguous ? 'analytics_agent' : 'safety_agent');
  }

  const primaryRule = DOMAIN_RULES.find((r) => r.id === primaryFacet);
  const backCompatIntent = primaryRule?.backCompatIntent ?? 'general';
  const isMultiAgent = agentSet.size > 1;

  return {
    rawQuestion: raw,
    normalizedQuestion: normalized,
    requestedOutputLanguage,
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
