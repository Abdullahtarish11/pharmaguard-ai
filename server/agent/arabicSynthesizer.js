/**
 * طبقة التلخيص والتركيب العربي العميق للوكلاء الثلاثة والبحث الخارجي (PharmaGuard AI):
 * - تُصيغ جميع الردود والملخصات باللغة العربية الواضحة افتراضيًا (حتى لو ورد السؤال أو المصدر بالإنجليزية)،
 *   مع الإبقاء على المصطلح العلمي بين قوسين وعرض العنوان والرابط الأصلي وتاريخ النشر لكل مصدر.
 * - تفلتر النتائج الفارغة أو منخفضة الصلة، وتفصل صراحةً بين:
 *   (1) الجهات الصحية الرسمية (FDA / WHO / SFDA / DailyMed / NLM / MOH)
 *   (2) الأبحاث المحكّمة (PubMed / Cochrane / NEJM / Lancet)
 *   (3) نتائج الويب العامة غير المعتمدة تلقائيًا.
 * - لا تصدر أوامر علاجية قاطعة ولا تفترض الأمان عند غياب النتائج، وتكشف أي تعارض أو تعذر اتصال بشفافية.
 */

import { aggregateStock, sortBatchesFefo } from '../inventory.js';
import { severityArabicLabel } from '../safety/severity.js';
import { normalizeArabicText } from '../safety/bilingual.js';

const CLINICAL_TOPIC_SYNTHESIS = [
  {
    pattern: /boxed\s*warning|black\s*box|contraindicat|do\s*not\s*use\s*with|must\s*not\s*be\s*used/i,
    ar: 'يتضمن تحذيرًا مشددًا أو موانع استعمال صريحة في النشرة الرسمية تتطلب التحقق من الحالة السريرية وعدم الجمع غير المراقب (Contraindication / Boxed Warning).',
  },
  {
    pattern: /pregnan|fetal|teratogen|embryo|lactat|breastfeed|nursing\s*mother|milk/i,
    ar: 'يذكر قسم الحمل والرضاعة احتياطات أو مخاطر محتملة على الجنين أو الرضيع (Pregnancy / Lactation)، ما يستدعي تقييم الطبيب للمنفعة مقابل المخاطرة قبل الصرف.',
  },
  {
    pattern: /lactic\s*acidosis/i,
    ar: 'يحذّر المصدر من احتمال نادر لحماض اللاكتيك (Lactic Acidosis)، خصوصًا مع القصور الكلوي أو الجفاف أو أمراض الكبد الشديدة.',
  },
  {
    pattern: /bleed|hemorrhag|anticoagul|inr|prothrombin|thrombocytopen/i,
    ar: 'يشير الدليل إلى ارتفاع خطر النزيف أو اضطراب سيولة الدم ومؤشر التجلط (INR / Bleeding Risk)، ما يتطلب مراقبة سريرية ومخبرية.',
  },
  {
    pattern: /myopath|rhabdomyol|creatine\s*kinase|muscle\s*(?:pain|weakness)/i,
    ar: 'يوضح المرجع زيادة احتمال سمية العضلات أو انحلالها (Myopathy / Rhabdomyolysis) عند ارتفاع التركيز الدوائي.',
  },
  {
    pattern: /cyp3a4|cyp2c9|cyp2c19|cyp2d6|cyp1a2|cytochrome\s*p450|inhibit|induc/i,
    ar: 'يعود السبب الدوائي المسجّل إلى تداخل استقلابي عبر إنزيمات الكبد (Cytochrome P450) يغيّر سرعة تكسير الدواء وتركيزه في الدم.',
  },
  {
    pattern: /renal|kidney|creatinine|egfr|nephrotox/i,
    ar: 'تتطلب وظائف الكلى (Renal Function / eGFR) مراجعة وتعديلًا للجرعة عند القصور الكلوي لتفادي تراكم الدواء أو السمية الكلوية.',
  },
  {
    pattern: /hepatic|liver|transaminase|hepatotox|alt\b|ast\b/i,
    ar: 'يُوصي المرجع بالحذر ومراقبة وظائف الكبد (Hepatic Function) عند وجود قصور كبدي أو ارتفاع إنزيمات الكبد.',
  },
  {
    pattern: /pediatric|children|infant|neonate|geriatric|elderly/i,
    ar: 'يُفصّل الدليل ضوابط الجرعة والعمر للفئات الخاصة مثل الأطفال أو كبار السن (Pediatric / Geriatric Dosing).',
  },
  {
    pattern: /hypersensitiv|anaphylax|allergic|rash|stevens-johnson|angioedema/i,
    ar: 'يتضمن تحذيرًا من تفاعلات فرط التحسس أو الحساسية الشديدة (Hypersensitivity / Anaphylaxis) في حال وجود تحسس سابق.',
  },
  {
    pattern: /hypoglycem|blood\s*glucose|insulin/i,
    ar: 'يشير إلى احتمال تغيّر مستوى سكر الدم أو هبوط السكر (Hypoglycemia) وضرورة مراقبة القراءات.',
  },
  {
    pattern: /qt\s*prolong|arrhythm|torsade|bradycard|hypotension/i,
    ar: 'يحذّر من تأثيرات قلبية محتملة مثل اضطراب نظم القلب أو إطالة موجة QT أو هبوط الضغط.',
  },
  {
    pattern: /gastrointestinal|nausea|diarrhea|vomiting|ulcer|gastric/i,
    ar: 'تشمل الآثار الهضمية الشائعة المذكورة الغثيان أو الإسهال أو تهيّج المعدة (Gastrointestinal Effects).',
  },
  {
    pattern: /cold\s*chain|2\s*°?c\s*(?:to|-)\s*8\s*°?c|refrigerat|store\s*(?:between|at|below)|temperature|excursion|vaccine/i,
    ar: 'يؤكد المرجع الالتزام بشروط التخزين وسلسلة التبريد (Cold Chain: غالبًا 2° إلى 8° مئوية دون تجميد عند المستحضرات المبرّدة) ومراقبة درجات الحرارة باستمرار.',
  },
  {
    pattern: /dose|dosage|maximum\s*daily|overdose|mg\/day|mg\/kg/i,
    ar: 'يحدد المصدر حدود الجرعة اليومية القصوى (Maximum Dosage) ومحاذير تجاوز الجرعة.',
  },
  {
    pattern: /no\s*(?:clinically\s*significant\s*)?interaction|not\s*interact|no\s*effect\s*on/i,
    ar: 'تفيد الدراسة المذكورة بعدم رصد تداخل دوائي مؤثر سريريًا ضمن نطاقها التجريبي، دون تعميم مطلق خارج شروط الدراسة.',
  },
];

const WARNING_CATEGORY_AR = Object.freeze({
  boxed_warning: 'تحذير الصندوق الأسود (شديد الأهمية)',
  contraindications: 'موانع الاستعمال',
  dosage: 'الجرعة والاستخدام والحد الأقصى',
  age_population: 'الفئات العمرية والخاصة (الحمل / الرضاعة / الأطفال / المسنون)',
  condition_renal_hepatic: 'الحالات المزمنة والكلى والكبد',
  allergy_hypersensitivity: 'الحساسية وفرط التحسس',
  drug_interactions: 'التداخلات الدوائية في النشرة',
  adverse_reactions: 'الآثار الجانبية المحتملة',
  general: 'تحذير سريري عام',
});

/**
 * تلخّص مقطعًا سريريًا باللغة العربية مع الحفاظ على المصطلحات العلمية الأساسية،
 * وتجنب إغراق المستخدم بنص إنجليزي طويل غير مترجم.
 */
export function summarizeClinicalTextInArabic(rawText) {
  const clean = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  // إذا كان النص عربيًا أصلًا مع قدر معقول من الكلمات العربية
  const arabicChars = (clean.match(/[\u0600-\u06FF]/g) ?? []).length;
  const latinChars = (clean.match(/[A-Za-z]/g) ?? []).length;
  if (arabicChars > 20 && arabicChars >= latinChars * 0.45) {
    return clean.length > 260 ? `${clean.slice(0, 260)}…` : clean;
  }

  const matchedThemes = [];
  for (const theme of CLINICAL_TOPIC_SYNTHESIS) {
    if (theme.pattern.test(clean)) {
      matchedThemes.push(theme.ar);
    }
    if (matchedThemes.length >= 2) break;
  }

  if (matchedThemes.length > 0) {
    return matchedThemes.join(' ');
  }

  // استخلاص أرقام أو أسماء إنزيمات/تراكيز بارزة لصياغة ملخص عربي أمين دون اختلاق
  const salientTerms = [];
  const cypMatches = clean.match(/CYP\d[A-Z]\d+/gi) ?? [];
  for (const c of cypMatches.slice(0, 2)) salientTerms.push(c.toUpperCase());
  const doseMatches = clean.match(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|°C)\b/gi) ?? [];
  for (const d of doseMatches.slice(0, 2)) salientTerms.push(d);

  const termNote = salientTerms.length > 0 ? ` (بذكر: ${[...new Set(salientTerms)].join('، ')})` : '';
  return `مقتطف مرجعي منشور بالإنجليزية${termNote} يتطلب مراجعة النص الأصلي عبر الرابط المرفق عند اتخاذ القرار الصيدلاني.`;
}

const SECTION_SPECIFIC_SYNTHESIS = Object.freeze({
  indications: [
    { pattern: /hypertension|blood\s*pressure/i, ar: 'يُستخدم في ضبط ارتفاع ضغط الدم (Hypertension) وتقليل مضاعفاته القلبية الوعائية.' },
    { pattern: /hyperlipidemia|hypercholesterolemia|cholesterol|triglyceride|ldl|cardiovascular/i, ar: 'يُستخدم لخفض مستويات الكوليسترول والدهون الثلاثية (Hyperlipidemia) وتقليل مخاطر أمراض القلب والأوعية الدموية.' },
    { pattern: /type\s*2\s*diabetes|diabetes\s*mellitus|glycemic|blood\s*sugar/i, ar: 'يُستخدم لتحسين ضبط سكر الدم في مرضى السكري من النوع الثاني (Type 2 Diabetes Mellitus) كجزء من الخطة العلاجية.' },
    { pattern: /bacterial\s*infections?|pneumonia|bronchitis|pharyngitis|tonsillitis|sinusitis|urinary\s*tract|skin\s*infections?|otitis/i, ar: 'مضاد بكتيري يُوصف لعلاج الالتهابات البكتيرية الحساسة للمادة الفعالة مثل عدوى الجهاز التنفسي أو المسالك البولية أو الجلد.' },
    { pattern: /pain|fever|pyrexia|analges|headache|arthrit|inflammation|osteoarthritis/i, ar: 'يُستخدم لتخفيف الآلام الخفيفة إلى المتوسطة وخفض الحرارة (Pain / Fever) أو تقليل الالتهاب وفق الحالة السريرية.' },
    { pattern: /gastroesophageal|gerd|ulcer|reflux|heartburn|gastric\s*acid/i, ar: 'يُستخدم لتقليل إفراز حمض المعدة وعلاج الارتجاع المريئي وقرحة المعدة والاثني عشر (GERD / Peptic Ulcer).' },
    { pattern: /anticoagul|thrombo|embol|atrial\s*fibrillation|deep\s*vein|stroke/i, ar: 'يُستخدم للوقاية من الجلطات الدموية والسكتات الدماغية أو علاج الخثار الوريدي العميق (Thromboembolism Prevention).' },
    { pattern: /asthma|bronchospasm|copd|airway/i, ar: 'يُستخدم لتوسيع الشعب الهوائية والوقاية من ضيق التنفس المصاحب للربو أو داء الانسداد الرئوي المزمن.' },
    { pattern: /depress|anxiety|panic|obsessive|major\s*depressive/i, ar: 'يُستخدم في علاج الاضطرابات النفسية والقلق أو الاكتئاب تحت إشراف طبي متخصص.' },
  ],
  adverseReactions: [
    { pattern: /headache|dizziness|somnolence|fatigue|insomnia/i, ar: 'قد يسبب أعراضًا عصبية شائعة مثل الصداع أو الدوار أو الإعياء أو اضطرابات النوم.' },
    { pattern: /nausea|vomiting|diarrhea|abdominal|dyspepsia|constipation/i, ar: 'قد يسبب أعراضًا هضمية مثل الغثيان أو الإسهال أو آلام البطن أو الإمساك.' },
    { pattern: /rash|pruritus|urticaria|hypersensitivity|allergic/i, ar: 'قد يظهر طفح جلدي أو حكة أو تفاعلات تحسسية تستوجب التوقف ومراجعة الطبيب عند التفاقم.' },
    { pattern: /myalgia|myopathy|muscle|arthralgia|creatine\s*kinase/i, ar: 'يُبلّغ عن احتمال آلام عضلية أو مفصلية (Myalgia / Myopathy)، ويلزم التقييم إذا صاحبها ضعف عضلي شديد.' },
    { pattern: /bleeding|hemorrhage|bruising|epistaxis/i, ar: 'يشمل خطر حدوث نزيف أو كدمات غير معتادة (Bleeding / Hemorrhage) تتطلب مراقبة فورية.' },
    { pattern: /hypotension|edema|palpitation|bradycardia|tachycardia/i, ar: 'قد يسبب هبوط ضغط الدم أو تورم الأطراف أو تغيرًا في نبضات القلب.' },
    { pattern: /hypoglycemia|weight|appetite/i, ar: 'قد يرتبط باضطراب سكر الدم أو تغيّر الوزن والشهية لدى بعض المرضى.' },
    { pattern: /hepatic|transaminase|liver|elevated\s*alt|ast/i, ar: 'قد يؤدي في بعض الحالات إلى ارتفاع إنزيمات الكبد (Elevated Liver Enzymes).' },
  ],
  dosage: [
    { pattern: /once\s*daily|once\s*a\s*day|every\s*24\s*hours/i, ar: 'تشير النشرة الرسمية إلى الجرعة المعتادة غالبًا مرة واحدة يوميًا (Once Daily) وفق الحالة.' },
    { pattern: /twice\s*daily|two\s*times\s*a\s*day|every\s*12\s*hours/i, ar: 'تذكر النشرة نظام إعطاء مقسّم غالبًا مرتين يوميًا (Twice Daily / q12h) حسب شدة الحالة.' },
    { pattern: /three\s*times|every\s*8\s*hours/i, ar: 'تشير النشرة إلى تكرار الجرعة كل 8 ساعات أو 3 مرات يوميًا عند الاستطباب المعتاد.' },
    { pattern: /with\s*meals?|with\s*food|after\s*meals?|evening|bedtime/i, ar: 'تنبه النشرة إلى توقيت الإعطاء مع الطعام أو في المساء (With Food / Bedtime) لتحسين الامتصاص أو التحمل.' },
    { pattern: /maximum(?:\s*recommended)?\s*(?:daily\s*)?dose|not\s*exceed|do\s*not\s*exceed/i, ar: 'تحدد النشرة حدًا أقصى للجرعة اليومية (Maximum Daily Dose) يحظر تجاوزه إلا بتقدير سريري مختص.' },
    { pattern: /renal|creatinine|egfr|hepatic|pediatric|weight/i, ar: 'تتطلب الجرعة تعديلًا خاصًا لدى مرضى قصور الكلى أو الكبد أو الفئات العمرية الصغيرة حسب الوزن.' },
  ],
  description: [
    { pattern: /inhibitor|blocker|agonist|antagonist|receptor|enzyme|reductase|proton\s*pump/i, ar: 'مركب دوائي مصنّف حسب آلية عمله الفارماكولوجية (مثبط/حاصر إنزيمي أو مستقبلي محدد) يُصرف ضمن التركيبات الصيدلانية المعتمدة.' },
    { pattern: /antibiotic|antibacterial|macrolide|penicillin|fluoroquinolone|cephalosporin/i, ar: 'مضاد حيوي/مضاد بكتيري يستهدف تثبيط نمو البكتيريا أو القضاء عليها وفق الطيف المعتمد في النشرة الرسمية.' },
    { pattern: /tablet|capsule|solution|suspension|injection|oral|film-coated/i, ar: 'مستحضر صيدلاني موصوف كيميائيًا وشكلًا دوائيًا في النشرة التنظيمية المعتمدة.' },
  ],
});

/**
 * تلخيص عربي موجه حسب نوع القسم السريري في بطاقة الباركود الذكية،
 * مع استخلاص القيم الرقمية (الجرعات/التراكيز/إنزيمات CYP) والمحافظة على المصطلحات العلمية المرجعية.
 */
export function synthesizeMonographSectionInArabic(rawText, sectionKey = 'general', { contextLabel = null } = {}) {
  const clean = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  const arabicChars = (clean.match(/[\u0600-\u06FF]/g) ?? []).length;
  const latinChars = (clean.match(/[A-Za-z]/g) ?? []).length;
  if (arabicChars > 24 && arabicChars >= latinChars * 0.45) {
    return clean.length > 360 ? `${clean.slice(0, 360)}…` : clean;
  }

  const hits = [];
  const specificRules = SECTION_SPECIFIC_SYNTHESIS[sectionKey] ?? [];
  for (const rule of specificRules) {
    if (rule.pattern.test(clean)) hits.push(rule.ar);
    if (hits.length >= 2) break;
  }

  for (const theme of CLINICAL_TOPIC_SYNTHESIS) {
    if (hits.length >= 3) break;
    if (theme.pattern.test(clean) && !hits.includes(theme.ar)) {
      hits.push(theme.ar);
    }
  }

  const salient = [];
  const doseMatches = clean.match(/\b\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?\s*(?:mg|mcg|g|ml|iu|%|°C)\b/gi) ?? [];
  for (const d of doseMatches.slice(0, 3)) {
    if (!salient.includes(d)) salient.push(d);
  }
  const cypMatches = clean.match(/CYP\d[A-Z]\d+/gi) ?? [];
  for (const c of cypMatches.slice(0, 2)) {
    const up = c.toUpperCase();
    if (!salient.includes(up)) salient.push(up);
  }

  const numericSuffix = salient.length > 0 ? ` (القيم/المعاملات الواردة بالنص الرسمي: ${salient.join('، ')})` : '';
  if (hits.length > 0) {
    return `${hits.join(' ')}${numericSuffix}`;
  }

  const labelNote = contextLabel ? ` لـ ${contextLabel}` : '';
  return `بيانات موثقة باللغة الإنجليزية في النشرة الرسمية${labelNote}${numericSuffix}؛ يُرجى الرجوع إلى الرابط الرسمي أدناه لقراءة الصياغة الكاملة بدقة.`;
}

/**
 * يبني عبارات البحث الذكية (عربي + إنجليزي + بوابات رسمية) لأسئلة المعرفة العامة والأدوية المفردة.
 */
export function buildGeneralSearchQueries(question, effectiveDrugs = [], analysis = null) {
  const qRaw = String(question ?? '').trim();
  const qNorm = normalizeArabicText(qRaw);
  const queries = [];

  if (effectiveDrugs.length > 0) {
    const d0 = effectiveDrugs[0];
    const sci = d0.scientificName || d0.name;
    const arName = /[\u0600-\u06FF]/.test(d0.name) ? d0.name : null;

    let topicEn = 'indications side effects contraindications warnings dosage';
    let topicAr = 'استخدامات الآثار الجانبية موانع الاستعمال';
    if (/حامل|حمل|pregnan/i.test(qNorm)) {
      topicEn = 'pregnancy lactation warning fda label';
      topicAr = 'للحامل والمرضع تحذيرات';
    } else if (/تخزين|حفظ|تبريد|cold|stor/i.test(qNorm)) {
      topicEn = 'storage conditions temperature stability who fda';
      topicAr = 'شروط التخزين والحفظ';
    } else if (/جرع|dosage|dose/i.test(qNorm)) {
      topicEn = 'dosage administration maximum dose renal';
      topicAr = 'الجرعة الموصى بها';
    }

    if (sci) {
      queries.push(`"${sci}" ${topicEn} site:fda.gov OR site:dailymed.nlm.nih.gov OR site:nlm.nih.gov OR site:who.int`);
      queries.push(`"${sci}" clinical information`);
    }
    if (arName || sci) {
      queries.push(`${arName || sci} ${topicAr} site:sfda.gov.sa OR site:moh.gov.sa`);
    }
  } else {
    // سؤال عام (WHO, cold chain, guidelines, clinical recalls, antibiotic stewardship)
    const isArabic = /[\u0600-\u06FF]/.test(qRaw);
    if (/تبريد|سلسله|لقاح|ثلاجه|cold\s*chain|vaccine/i.test(qNorm)) {
      queries.push('WHO vaccine cold chain storage 2 to 8 degrees guidelines site:who.int OR site:cdc.gov');
      queries.push('إرشادات منظمة الصحة العالمية سلسلة التبريد وتخزين اللقاحات');
    } else if (/fda|سحب|recall|تحديثات|sfda|sbdma|هيئه/i.test(qNorm)) {
      queries.push(`${qRaw} site:fda.gov OR site:sfda.gov.sa OR site:who.int OR site:ema.europa.eu`);
      queries.push(qRaw);
    } else if (isArabic) {
      queries.push(`${qRaw} site:who.int OR site:moh.gov.sa OR site:sfda.gov.sa`);
      queries.push(qRaw);
    } else {
      queries.push(`${qRaw} site:who.int OR site:fda.gov OR site:nih.gov`);
      queries.push(qRaw);
    }
  }

  return [...new Set(queries.map((q) => q.trim()).filter(Boolean))].slice(0, 3);
}

/**
 * يفلتر نتائج البحث الويب لضمان الصلة وجودة المحتوى وتفادي الروابط الفارغة أو العشوائية.
 */
export function filterRelevantWebResults(results = [], question = '', effectiveDrugs = []) {
  if (!Array.isArray(results)) return [];
  const keywords = new Set(
    [
      ...normalizeArabicText(question)
        .split(/[\s،,.;:!?؟/\\()[\]{}"'+<>-]+/)
        .filter((w) => w.length >= 3),
      ...effectiveDrugs.flatMap((d) =>
        [d?.name, d?.scientificName]
          .filter(Boolean)
          .flatMap((s) => normalizeArabicText(s).split(/\s+/))
          .filter((w) => w.length >= 3),
      ),
    ].map((s) => s.toLowerCase()),
  );

  return results
    .filter((r) => r && r.url && (r.title || r.pageTitle || r.snippet || r.pageText))
    .map((r) => {
      const hay = normalizeArabicText(`${r.pageTitle || r.title || ''} ${r.pageText || r.snippet || ''} ${r.url || ''}`);
      let overlap = 0;
      for (const kw of keywords) {
        if (hay.includes(kw)) overlap += 1;
      }
      return { item: r, overlap };
    })
    .filter(({ item, overlap }) => item.clinicallyCertified || overlap > 0 || String(item.snippet || '').length >= 20)
    .sort((a, b) => (b.item.score ?? 0) - (a.item.score ?? 0) || b.overlap - a.overlap)
    .map(({ item }) => item);
}

function buildSearchEngineStatusLine(webSearchResult) {
  if (!webSearchResult) return null;
  if (webSearchResult.configured === false || webSearchResult.status === 'not_configured') {
    return 'حالة البحث الخارجي: غير مُعد حاليًا في بيئة التشغيل (OpenSERP وSearXNG غير مضبوطين؛ تم الاعتماد على المصادر الطبية الرسمية المدمجة وبيانات الصيدلية).';
  }
  if (!webSearchResult.ok || webSearchResult.status === 'unreachable') {
    return `حالة البحث الخارجي: تعذر الوصول إلى ${webSearchResult.enginesAttempted?.join(' و') || 'محركات البحث الخارجية'} (${webSearchResult.unavailableReason || webSearchResult.error || 'خطأ اتصال'}).`;
  }
  const latencyText = typeof webSearchResult.durationMs === 'number' ? ` خلال ${webSearchResult.durationMs} مللي ثانية` : '';
  if (webSearchResult.fallbackUsed && webSearchResult.engineUsed) {
    return `محرك البحث المستخدَم: تم التحويل التلقائي إلى المحرك الاحتياطي (${webSearchResult.engineUsed}) بعد تعذر المحرك الأساسي${latencyText}.`;
  }
  if (webSearchResult.engineUsed) {
    return `محرك البحث المستخدَم: ${webSearchResult.engineUsed}${latencyText}.`;
  }
  return null;
}

/**
 * تجميع مصادر بصيغة غنية ومنظمة للعرض التفاعلي في الواجهة (العنوان + الرابط الأصلي + التاريخ + درجة الموثوقية).
 */
export function buildStructuredSourcesFromWeb(results = [], maxCount = 6) {
  const out = [];
  const seen = new Set();
  for (const r of results) {
    if (!r?.url || seen.has(r.url)) continue;
    seen.add(r.url);
    out.push({
      name: r.pageTitle || r.title || r.url,
      title: r.pageTitle || r.title || r.url,
      url: r.url,
      publishedDate: r.publishedDate ?? null,
      tier: r.tier ?? 'general_web',
      tierLabel: r.tierLabel ?? 'مصدر خارجي',
      engine: r.searchEngine ?? null,
      clinicallyCertified: Boolean(r.clinicallyCertified),
      category: r.clinicallyCertified ? 'official_medical' : 'external_web',
      updatedAt: r.fetchedAt || r.publishedDate || null,
    });
    if (out.length >= maxCount) break;
  }
  return out;
}

/**
 * بناء قسم معلومات الدواء المفرد (مخزون محلي إن وُجد + هوية RxNorm + تحذيرات openFDA/DailyMed بالعربية + بحث خارجي).
 */
export function buildMedicalDrugInfoSection({
  question,
  effectiveDrugs = [],
  medicines = [],
  batches = [],
  singleMedicineResult = null,
  externalSearchResult = null,
  now = new Date(),
}) {
  const lines = [];
  const facts = [];
  const tables = [];
  const richSources = [];

  const target = effectiveDrugs[0] ?? null;
  if (!target) {
    lines.push('يرجى ذكر اسم الدواء (بالعربية أو الإنجليزية) حتى أتمكن من عرض استخداماته وتحذيراته الرسمية وحالته في المخزون.');
    return { lines, facts, tables, richSources, clarificationNeeded: true };
  }

  const displayTitle =
    target.scientificName && !String(target.name).toLowerCase().includes(String(target.scientificName).toLowerCase())
      ? `${target.name} (${target.scientificName})`
      : target.name;

  lines.push(`المعلومات السريرية والتنظيمية لدواء «${displayTitle}»:`);

  // 1) الربط مع مخزون الصيدلية (التنسيق المتكامل بين وكيل المخزون ووكيل السلامة)
  if (target.inInventory && target.medicine) {
    const stockMap = aggregateStock(batches, now);
    const st = stockMap.get(String(target.medicine.id)) ?? { sellableUnits: 0, expiredUnits: 0 };
    const medBatches = sortBatchesFefo(
      batches.filter((b) => String(b.medicineId) === String(target.medicine.id)),
      now,
    );
    const fefoNote =
      medBatches.length > 0
        ? ` — أقرب دفعة صالحة حسب FEFO: ${medBatches[0].batchNumber ?? medBatches[0].id} (تنتهي ${medBatches[0].expiryDate ?? '—'})`
        : '';
    lines.push(
      `• التوفر في صيدليتك: متاح ${st.sellableUnits} وحدة صالحة للصرف (منتهي: ${st.expiredUnits})${fefoNote}.`,
    );
    facts.push({
      type: 'medicine_total',
      medicine: target.medicine.name,
      sellable: st.sellableUnits,
      total: st.sellableUnits + st.expiredUnits,
    });
  } else if (medicines.length > 0) {
    lines.push('• التوفر في صيدليتك: هذا الدواء غير مسجّل حاليًا في مخزون صيدليتك (الرصيد: 0).');
  }

  // 2) توحيد الهوية والمادة الفعالة (RxNorm / singleMedicineResult)
  const idInfo = singleMedicineResult?.identity;
  if (idInfo) {
    const ingredients = idInfo.activeIngredients?.length ? idInfo.activeIngredients.join('، ') : idInfo.primaryIngredient;
    const parts = [];
    if (ingredients) parts.push(`المادة الفعالة الموحدة: ${ingredients}`);
    if (idInfo.strength) parts.push(`التركيز: ${idInfo.strength}`);
    if (idInfo.dosageForm) parts.push(`الشكل الدوائي: ${idInfo.dosageForm}`);
    if (idInfo.rxnorm?.rxcui) parts.push(`معرّف RxCUI: ${idInfo.rxnorm.rxcui}`);
    if (parts.length > 0) {
      lines.push(`• الهوية الصيدلانية: ${parts.join(' — ')}.`);
    }
    if (idInfo.rxnorm?.sourceUrl) {
      richSources.push({
        name: `RxNorm (${ingredients || target.name})`,
        title: `RxNorm Concept ${idInfo.rxnorm.rxcui ?? ''}`.trim(),
        url: idInfo.rxnorm.sourceUrl,
        publishedDate: idInfo.rxnorm.retrievedAt?.slice(0, 10) ?? null,
        category: 'official_medical',
        tierLabel: 'جهة صحية/تنظيمية رسمية (NIH)',
      });
    }
  }

  // 3) التحذيرات والأدلة الرسمية من openFDA و DailyMed مصاغة بالعربية
  const warnings = singleMedicineResult?.warnings ?? [];
  const monographMeta = singleMedicineResult?.monographs ?? {};

  if (monographMeta.openfdaUrl) {
    richSources.push({
      name: 'نشرة openFDA الرسمية',
      title: `openFDA Drug Label (${target.scientificName || target.name})`,
      url: monographMeta.openfdaUrl,
      publishedDate: monographMeta.openfdaDate ?? null,
      category: 'official_medical',
      tierLabel: 'جهة تنظيمية رسمية (FDA)',
    });
  }
  if (monographMeta.dailymedUrl) {
    richSources.push({
      name: 'نشرة DailyMed SPL الرسمية',
      title: `DailyMed SPL (${target.scientificName || target.name})`,
      url: monographMeta.dailymedUrl,
      publishedDate: monographMeta.dailymedDate ?? null,
      category: 'official_medical',
      tierLabel: 'جهة صحية رسمية (NLM)',
    });
  }

  if (warnings.length > 0) {
    lines.push('• أبرز المحاذير والضوابط المستخلصة من النشرة الرسمية:');
    const warningRows = [];
    for (const w of warnings.slice(0, 5)) {
      const catLabel = WARNING_CATEGORY_AR[w.category] ?? WARNING_CATEGORY_AR.general;
      const sevLabel = w.severity ? severityArabicLabel(w.severity) : 'غير محددة في المصدر';
      const arSummary = summarizeClinicalTextInArabic(w.originalText || w.summary || '');
      lines.push(`  - ${catLabel} (${sevLabel}): ${arSummary}`);
      warningRows.push([catLabel, sevLabel, arSummary]);
      facts.push({
        type: 'safety_warning',
        medicine: target.name,
        severity: sevLabel,
      });
    }
    tables.push({
      id: 'single_drug_official_warnings',
      title: `خلاصة التحذيرات الرسمية لـ ${displayTitle}`,
      columns: ['الفئة السريرية', 'الشدة في المصدر', 'الملخص العربي المرجعي'],
      rows: warningRows,
    });
  } else if (singleMedicineResult) {
    if (monographMeta.openfdaError && monographMeta.dailymedError) {
      lines.push(
        `• تعذر جلب النشرة الرسمية من openFDA وDailyMed حاليًا (${monographMeta.openfdaError || monographMeta.dailymedError}).`,
      );
    } else {
      lines.push(
        '• لم تتوفر في النشرات الرسمية المفحوصة تحذيرات مطابقة مباشرة لصياغة السؤال، ولا يعني غياب التحذير خلو الدواء من المخاطر لجميع الفئات.',
      );
    }
  }

  // 4) نتائج البحث الخارجي عبر OpenSERP / SearXNG (إن أُجري)
  if (externalSearchResult) {
    const engineLine = buildSearchEngineStatusLine(externalSearchResult);
    if (engineLine) lines.push(`• ${engineLine}`);

    const filtered = filterRelevantWebResults(externalSearchResult.results ?? [], question, effectiveDrugs);
    if (filtered.length > 0) {
      const certified = filtered.filter((r) => r.clinicallyCertified);
      const general = filtered.filter((r) => !r.clinicallyCertified);

      if (certified.length > 0) {
        lines.push('• خلاصة النتائج الرسمية والمحكّمة من محرك البحث:');
        for (const item of certified.slice(0, 3)) {
          const arDigest = summarizeClinicalTextInArabic(item.pageText || item.snippet || item.title);
          const dateTag = item.publishedDate ? ` [${String(item.publishedDate).slice(0, 10)}]` : '';
          lines.push(`  - (${item.tierLabel})${dateTag}: ${arDigest}`);
        }
      }
      if (general.length > 0 && certified.length === 0) {
        lines.push('• نتائج ويب عامة (للاسترشاد فقط ولا تُعد دليلًا سريريًا معتمدًا):');
        for (const item of general.slice(0, 2)) {
          const arDigest = summarizeClinicalTextInArabic(item.pageText || item.snippet || item.title);
          lines.push(`  - ${arDigest}`);
        }
      }
      richSources.push(...buildStructuredSourcesFromWeb(filtered, 4));
    }
  }

  lines.push('تنبيه سريري: هذه المعلومات للتوعية والمراجعة الصيدلانية فقط، ولا تُعد وصفة أو أمرًا ببدء الدواء أو إيقافه أو استبداله تلقائيًا.');
  return { lines, facts, tables, richSources, clarificationNeeded: false };
}

/**
 * بناء قسم البحث العام الخارجي (OpenSERP أساسي ← SearXNG احتياطي) مع تلخيص عربي موثّق بالروابط والتواريخ.
 */
export function buildExternalSearchSection({ question, externalSearchResult, analysis }) {
  const lines = [];
  const facts = [];
  const tables = [];
  const richSources = [];

  if (!externalSearchResult || externalSearchResult.configured === false || externalSearchResult.status === 'not_configured') {
    lines.push('تعذر إجراء البحث الخارجي العام لأن محركي البحث الخارجي (OpenSERP وSearXNG) غير مُعدّين حاليًا في بيئة التشغيل.');
    lines.push('• ما المتاح حاليًا؟ يمكنك السؤال عن بيانات صيدليتك المحلية أو فحص تداخل/معلومات دواء محدد عبر المصادر الطبية الرسمية المدمجة (RxNorm وopenFDA وDailyMed وPubMed).');
    lines.push('• بمجرد ربط الخادم الخارجي وضبط OPENSERP_URL أو SEARXNG_URL وتأكيد الاتصال الحي، سيعمل البحث الشامل تلقائيًا.');
    return { lines, facts, tables, richSources };
  }

  if (!externalSearchResult.ok || externalSearchResult.status === 'unreachable') {
    const engineList = externalSearchResult.enginesAttempted?.join(' ثم ') || 'OpenSERP وSearXNG';
    lines.push(`تعذر إتمام البحث الخارجي عبر (${engineList}) في الوقت الحالي.`);
    lines.push(`• السبب المبلّغ: ${externalSearchResult.unavailableReason || externalSearchResult.error || 'تعذر الوصول للمحرك'}.`);
    lines.push('• لا توجد نتائج ويب قابلة للتحقق في هذه المحاولة، ولن يتم اختلاق إجابة بديلة. يمكنك إعادة المحاولة لاحقًا أو الاستفسار عن دواء محدد عبر المصادر الرسمية المدمجة.');
    return { lines, facts, tables, richSources };
  }

  const filtered = filterRelevantWebResults(
    externalSearchResult.results ?? [],
    question,
    analysis?.effectiveDrugs ?? [],
  );

  const engineNote = buildSearchEngineStatusLine(externalSearchResult);
  if (engineNote) lines.push(engineNote);

  if (filtered.length === 0) {
    lines.push('لم تُعد محركات البحث نتائج موثوقة وذات صلة كافية بسؤالك في هذه الجولة.');
    lines.push('• تذكير: عدم العثور على نتائج لا يثبت سلامة أو صحة أي ممارسة طبية؛ حاول إعادة صياغة السؤال بمصطلح أكثر تحديدًا.');
    return { lines, facts, tables, richSources };
  }

  const official = filtered.filter((r) => r.tier === 'official_authority');
  const peerReviewed = filtered.filter((r) => r.tier === 'peer_reviewed');
  const generalWeb = filtered.filter((r) => !r.clinicallyCertified);

  lines.push(`ملخص البحث العميق عبر ${filtered.length} مصدرًا مصفّى حسب الموثوقية:`);

  if (official.length > 0) {
    lines.push('1) خلاصة الجهات الصحية والتنظيمية الرسمية:');
    for (const item of official.slice(0, 3)) {
      const arDigest = summarizeClinicalTextInArabic(item.pageText || item.snippet || item.pageTitle || item.title);
      const dateStr = item.publishedDate ? ` (تاريخ: ${String(item.publishedDate).slice(0, 10)})` : '';
      lines.push(`• [${item.pageTitle || item.title || 'مرجع رسمي'}]${dateStr}: ${arDigest}`);
    }
  }

  if (peerReviewed.length > 0) {
    lines.push(`${official.length > 0 ? '2' : '1'}) خلاصة الأبحاث والدوريات المحكّمة:`);
    for (const item of peerReviewed.slice(0, 2)) {
      const arDigest = summarizeClinicalTextInArabic(item.pageText || item.snippet || item.pageTitle || item.title);
      const dateStr = item.publishedDate ? ` (تاريخ: ${String(item.publishedDate).slice(0, 10)})` : '';
      lines.push(`• [${item.pageTitle || item.title || 'دراسة محكّمة'}]${dateStr}: ${arDigest}`);
    }
  }

  if (generalWeb.length > 0) {
    const idx = official.length > 0 && peerReviewed.length > 0 ? '3' : official.length > 0 || peerReviewed.length > 0 ? '2' : '1';
    lines.push(`${idx}) نتائج ويب عامة (للاسترشاد ولا تُعتمد سريريًا دون مصدر رسمي):`);
    for (const item of generalWeb.slice(0, 2)) {
      const arDigest = summarizeClinicalTextInArabic(item.pageText || item.snippet || item.pageTitle || item.title);
      lines.push(`• [${item.pageTitle || item.title || 'صفحة ويب'}]: ${arDigest}`);
    }
  }

  const structured = buildStructuredSourcesFromWeb(filtered, 6);
  richSources.push(...structured);

  tables.push({
    id: 'external_search_sources',
    title: 'المصادر المستخلصة وترتيب موثوقيتها',
    columns: ['عنوان المصدر', 'التصنيف', 'التاريخ', 'المحرك'],
    rows: structured.map((s) => [
      s.title,
      s.tierLabel,
      s.publishedDate ? String(s.publishedDate).slice(0, 10) : 'غير محدد',
      s.engine ?? externalSearchResult.engineUsed ?? '—',
    ]),
  });

  facts.push({
    type: 'external_search',
    engine: externalSearchResult.engineUsed,
    sourcesCount: structured.length,
    officialCount: official.length + peerReviewed.length,
  });

  if (official.length === 0 && peerReviewed.length === 0) {
    lines.push('تنبيه موثوقية: النتائج المعروضة من مواقع ويب عامة ولم تتوفر مطابقة مباشرة من جهة تنظيمية رسمية، لذا يلزم التحقق من نشرة رسمية قبل الاعتماد.');
  }

  return { lines, facts, tables, richSources };
}
