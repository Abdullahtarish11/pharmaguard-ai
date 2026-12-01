import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeQuestion } from '../server/agent/nlu.js';
import { orchestrateAgentQuery } from '../server/agent/orchestrator.js';
import {
  buildInventorySummary,
  computeAlerts,
  shapeBatch,
  shapeMedicine,
  shapeMovement,
} from '../server/inventory.js';

const NOW = new Date('2026-02-01T00:00:00Z');
const MED_COLS = {
  id: 'id',
  name: 'name',
  scientificName: 'scientific_name',
  reorderLevel: 'reorder_level',
  isActive: 'is_active',
};
const BATCH_COLS = {
  id: 'id',
  medicine: 'medicine_id',
  batchNumber: 'batch_number',
  quantity: 'quantity',
  expiryDate: 'expiry_date',
  costPrice: 'cost_price',
  sellingPrice: 'selling_price',
};
const MOVE_COLS = {
  id: 'id',
  batch: 'batch_id',
  medicine: 'medicine_id',
  type: 'type',
  quantity: 'quantity',
  createdAt: 'created_at',
};

function createFixtureContext() {
  const medicines = [
    shapeMedicine({ id: 'm1', name: 'Zocor 20mg', scientific_name: 'Simvastatin', reorder_level: 15 }, MED_COLS),
    shapeMedicine({ id: 'm2', name: 'Klacid 500mg', scientific_name: 'Clarithromycin', reorder_level: 10 }, MED_COLS),
    shapeMedicine({ id: 'm3', name: 'Panadol Extra', scientific_name: 'Paracetamol', reorder_level: 20 }, MED_COLS),
    shapeMedicine({ id: 'm4', name: 'Marevan 5mg', scientific_name: 'Warfarin', reorder_level: 12 }, MED_COLS),
  ];

  const batches = [
    // Simvastatin: قريب/حرج + سليم
    shapeBatch(
      { id: 'b1', medicine_id: 'm1', batch_number: 'SIM-CRIT', quantity: 5, expiry_date: '2026-02-15', cost_price: 10, selling_price: 18 },
      BATCH_COLS,
      NOW,
    ),
    shapeBatch(
      { id: 'b2', medicine_id: 'm1', batch_number: 'SIM-OK', quantity: 4, expiry_date: '2026-10-01', cost_price: 10, selling_price: 18 },
      BATCH_COLS,
      NOW,
    ),
    // Clarithromycin: دفعة منتهية فقط -> رصيد صالح 0 (نفاد)
    shapeBatch(
      { id: 'b3', medicine_id: 'm2', batch_number: 'KLA-EXP', quantity: 6, expiry_date: '2026-01-10', cost_price: 12, selling_price: 20 },
      BATCH_COLS,
      NOW,
    ),
    // Paracetamol: سليم وفائض
    shapeBatch(
      { id: 'b4', medicine_id: 'm3', batch_number: 'PAN-OK', quantity: 80, expiry_date: '2027-01-01', cost_price: 3, selling_price: 6 },
      BATCH_COLS,
      NOW,
    ),
    // Warfarin: تحذير (31-90 يوم)
    shapeBatch(
      { id: 'b5', medicine_id: 'm4', batch_number: 'WAR-WARN', quantity: 10, expiry_date: '2026-04-01', cost_price: 8, selling_price: 14 },
      BATCH_COLS,
      NOW,
    ),
  ];

  const movements = [
    shapeMovement({ id: 'mv1', medicine_id: 'm1', type: 'receive', quantity: 20, created_at: '2026-01-05T10:00:00Z' }, MOVE_COLS),
    shapeMovement({ id: 'mv2', medicine_id: 'm1', type: 'dispense', quantity: 11, created_at: '2026-01-20T10:00:00Z' }, MOVE_COLS),
    shapeMovement({ id: 'mv3', medicine_id: 'm2', type: 'dispense', quantity: 15, created_at: '2026-01-25T10:00:00Z' }, MOVE_COLS),
  ];

  const summary = buildInventorySummary({ medicines, batches, movements }, NOW);
  const alerts = computeAlerts({ medicines, batches, now: NOW });

  return { medicines, batches, movements, summary, alerts };
}

test('NLU يفهم اللهجات العربية والأخطاء الإملائية والربط ثنائي اللغة والأسئلة الإنجليزية', () => {
  const { medicines } = createFixtureContext();

  // عامية خليجية للشراء/النواقص
  const qBuy = analyzeQuestion('وش الأدوية اللي نحتاج نشتريها؟', { medicines });
  assert.equal(qBuy.primaryFacet, 'purchasing_shortage');

  // عامية لسبب ارتفاع التنبيهات
  const qAlerts = analyzeQuestion('ليش التنبيهات زادت؟', { medicines });
  assert.equal(qAlerts.primaryFacet, 'alert_diagnosis');

  // بحث عربي يتعرف على الدواء الإنجليزي في المخزون عبر الاسم العلمي (وارفرين -> Warfarin)
  const qWarfarin = analyzeQuestion('كم رصيد الوارفرين عندكم؟', { medicines });
  assert.equal(qWarfarin.primaryFacet, 'stock_lookup');
  assert.equal(qWarfarin.mentionedMedicines[0]?.id, 'm4');

  // خطأ إملائي + دوائين عربيين
  const qTypo = analyzeQuestion('تداخخل بين سيمفاستاتين وكلاريثروميسين', { medicines });
  assert.equal(qTypo.primaryFacet, 'interaction_check');
  assert.equal(qTypo.mentionedMedicines.length, 2);

  // إنجليزي
  const qEn = analyzeQuestion('Which medicines are expiring soon?', { medicines });
  assert.equal(qEn.primaryFacet, 'expiry_risk');
});

test('المنسق المركزي يجيب بدقة وجداول على جميع الأسئلة الطبيعية المستهدفة', () => {
  const ctx = createFixtureContext();

  // 1) ما الأدوية التي نحتاج إلى شرائها؟
  const resBuy = orchestrateAgentQuery({
    question: 'ما الأدوية التي نحتاج إلى شرائها؟',
    ...ctx,
    now: NOW,
  });
  assert.equal(resBuy.primaryFacet, 'purchasing_shortage');
  assert.match(resBuy.answer, /Klacid 500mg/);
  assert.match(resBuy.answer, /Zocor 20mg/);
  assert.ok(resBuy.tables.length >= 1);
  assert.equal(resBuy.tables[0].id, 'purchasing_needs');

  // 2) لماذا ارتفعت التنبيهات؟
  const resAlerts = orchestrateAgentQuery({
    question: 'لماذا ارتفعت التنبيهات؟',
    ...ctx,
    now: NOW,
  });
  assert.equal(resAlerts.primaryFacet, 'alert_diagnosis');
  assert.ok(resAlerts.agentsUsed.length >= 2);
  assert.match(resAlerts.answer, /السبب الأول للارتفاع/);
  assert.equal(resAlerts.tables[0].id, 'alert_spike_breakdown');

  // 3) قارن حالة المخزون بين الدفعات.
  const resCompare = orchestrateAgentQuery({
    question: 'قارن حالة المخزون بين الدفعات.',
    ...ctx,
    now: NOW,
  });
  assert.equal(resCompare.primaryFacet, 'batch_comparison');
  assert.equal(resCompare.tables[0].id, 'batch_bucket_comparison');
  assert.equal(resCompare.tables[1].id, 'multi_batch_comparison');
  assert.match(resCompare.answer, /Zocor|مقارنة حالة المخزون/);

  // 4) ما أكثر الأدوية عرضة للانتهاء؟
  const resExpiry = orchestrateAgentQuery({
    question: 'ما أكثر الأدوية عرضة للانتهاء؟',
    ...ctx,
    now: NOW,
  });
  assert.equal(resExpiry.primaryFacet, 'expiry_risk');
  assert.match(resExpiry.answer, /KLA-EXP|SIM-CRIT/);
  assert.equal(resExpiry.tables[0].id, 'expiry_risk_ranking');

  // 5) أعطني ملخصًا عن أداء الصيدلية.
  const resPerf = orchestrateAgentQuery({
    question: 'أعطني ملخصًا عن أداء الصيدلية.',
    ...ctx,
    safetyStatus: {
      pharmacy: {
        counts: { documented_interaction: 1, source_conflict: 0 },
        lastCompletedAt: NOW.toISOString(),
      },
    },
    now: NOW,
  });
  assert.equal(resPerf.primaryFacet, 'pharmacy_performance');
  assert.equal(resPerf.agentsUsed.length, 3);
  assert.equal(resPerf.tables[0].id, 'pharmacy_kpis');
  assert.match(resPerf.answer, /نسبة المخزون الصالح للصرف/);

  // 6) ما الذي يحدث إذا صرفنا الدواء الأقرب انتهاءً أولًا؟
  const resFefoImpact = orchestrateAgentQuery({
    question: 'ما الذي يحدث إذا صرفنا الدواء الأقرب انتهاءً أولًا؟',
    ...ctx,
    now: NOW,
  });
  assert.equal(resFefoImpact.primaryFacet, 'fefo_guidance');
  assert.match(resFefoImpact.answer, /تقليل الهدر المالي/);
  assert.match(resFefoImpact.answer, /سلامة المريض/);
  assert.match(resFefoImpact.answer, /5 وحدة/);
});

test('ربط السياق المتتابع يشرح سبب التداخل من الأدلة الفعلية دون اختلاق شدة أو أوامر علاجية', () => {
  const ctx = createFixtureContext();
  const history = [
    { role: 'user', text: 'هل يوجد تداخل بين Simvastatin و Clarithromycin؟', intent: 'interaction_check' },
    {
      role: 'agent',
      text: 'وُجد تداخل موثق بينهما.',
      intent: 'interaction_check',
      drugs: ['Zocor 20mg', 'Klacid 500mg'],
      medicines: ['Zocor 20mg', 'Klacid 500mg'],
    },
  ];

  const externalSafetyResult = {
    medicineA: { name: 'Zocor 20mg', unifiedName: 'Zocor 20mg (Simvastatin)' },
    medicineB: { name: 'Klacid 500mg', unifiedName: 'Klacid 500mg (Clarithromycin)' },
    classification: { code: 'documented_interaction', label: 'تداخل موثق' },
    documentedSeverity: null,
    documentedSeverityLabel: null,
    sameActiveIngredient: false,
    arabicSummary: 'مقتطف رسمي يذكر تثبيط CYP3A4 وخطر myopathy.',
    evidences: [
      {
        sourceName: 'openFDA Drug Label',
        publishedDate: '2025-11-01',
        originalText: 'Concomitant use with strong CYP3A4 inhibitors such as clarithromycin increases simvastatin exposure and risk of myopathy and rhabdomyolysis.',
      },
    ],
    checkedAt: NOW.toISOString(),
  };

  const resExplain = orchestrateAgentQuery({
    question: 'اشرح لي سبب هذا التداخل.',
    history,
    ...ctx,
    interactionData: { available: true, rows: [], pairMatches: [] },
    externalSafetyResult,
    now: NOW,
  });

  assert.equal(resExplain.primaryFacet, 'interaction_explanation');
  assert.equal(resExplain.resolvedContext.resolvedFromHistory, true);
  assert.match(resExplain.answer, /CYP3A4/);
  assert.match(resExplain.answer, /Myopathy|العضلات/);
  assert.match(resExplain.answer, /غير محددة في المصدر/);
  assert.match(resExplain.answer, /لا يُعد أمرًا بتعديل أو إيقاف العلاج/);
  assert.equal(resExplain.tables[0].id, 'interaction_explanation_sources');
});

test('الأسئلة المفاهيمية والغامضة تُعالج بوضوح دون ترديد ملخص عام غير مناسب', () => {
  const ctx = createFixtureContext();

  const resConcept = orchestrateAgentQuery({
    question: 'ما معنى FEFO؟',
    ...ctx,
    now: NOW,
  });
  assert.equal(resConcept.primaryFacet, 'conceptual_help');
  assert.match(resConcept.answer, /الأقرب انتهاءً يُصرف أولًا/);
  assert.match(resConcept.answer, /إجابة معرفية عامة/);

  const resAmbiguous = orchestrateAgentQuery({
    question: 'شوفلي إياه',
    ...ctx,
    now: NOW,
  });
  assert.equal(resAmbiguous.clarificationNeeded, true);
  assert.equal(resAmbiguous.intent, 'clarification');
  assert.ok(resAmbiguous.followUpQuestions.length >= 2);
});

test('NLU يفهم اللهجة اليمنية بدقة دون الخلط بين "أشتي أعرف" وطلبات الشراء', () => {
  const { medicines } = createFixtureContext();

  const qSideEffects = analyzeQuestion('أشتي أعرف الآثار الجانبية للأموكسيسيلين', { medicines });
  assert.equal(qSideEffects.primaryFacet, 'medical_drug_info');
  assert.equal(qSideEffects.externalDrugs[0]?.canonicalEn, 'amoxicillin');
  assert.notEqual(qSideEffects.primaryFacet, 'purchasing_shortage');

  const qStockYemeni = analyzeQuestion('كم عاد باقي من الوارفارين؟', { medicines });
  assert.equal(qStockYemeni.primaryFacet, 'stock_lookup');
  assert.equal(qStockYemeni.mentionedMedicines[0]?.id, 'm4');

  const qConflictYemeni = analyzeQuestion('مابه تداخل بين سيمفاستاتين وكلاريثروميسين؟', { medicines });
  assert.equal(qConflictYemeni.primaryFacet, 'interaction_check');
  assert.equal(qConflictYemeni.mentionedMedicines.length, 2);

  const qExpireYemeni = analyzeQuestion('إيش الأدوية اللي قرب تخرب؟', { medicines });
  assert.equal(qExpireYemeni.primaryFacet, 'expiry_risk');
});

test('المنسّق المركزي يفرض الإجابة العربية على الاستعلامات الإنجليزية والمركبة ويعرض روابط وتواريخ المصادر', async () => {
  const { orchestrateAgentQueryWithTools } = await import('../server/agent/orchestrator.js');
  const ctx = createFixtureContext();

  // 1) سؤال طبي بالإنجليزية لدواء مفرد -> إخراج عربي إلزامي + تحذيرات ملخصة بالعربية + روابط وتواريخ
  const enMedicalRes = await orchestrateAgentQueryWithTools({
    question: 'What are the pregnancy and lactic acidosis warnings of metformin?',
    ...ctx,
    analyzeSingleMedicineFn: async (med) => ({
      medicine: { name: med.name, scientificName: 'metformin' },
      identity: {
        originalName: med.name,
        primaryIngredient: 'metformin',
        activeIngredients: ['metformin'],
        strength: '500 mg',
        dosageForm: 'tablet',
        rxnorm: {
          rxcui: '6809',
          sourceUrl: 'https://rxnav.nlm.nih.gov/REST/rxcui/6809/properties.json',
          retrievedAt: '2026-02-01T00:00:00Z',
        },
      },
      monographs: {
        openfdaFound: true,
        openfdaDate: '2025-10-01',
        openfdaUrl: 'https://api.fda.gov/drug/label.json?search=metformin',
        dailymedFound: true,
        dailymedDate: '2025-11-12',
        dailymedUrl: 'https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1234',
      },
      warnings: [
        {
          category: 'boxed_warning',
          severity: 'contraindicated',
          originalText: 'Lactic acidosis can occur with metformin accumulation especially in renal impairment.',
        },
        {
          category: 'age_population',
          severity: 'moderate',
          originalText: 'Published pregnancy studies have not established clear fetal risk; evaluate benefit vs risk.',
        },
      ],
      disclaimer: 'تنويه سريري: للمراجعة الصيدلانية فقط.',
      analyzedAt: NOW.toISOString(),
    }),
    now: NOW,
  });

  assert.equal(enMedicalRes.primaryFacet, 'medical_drug_info');
  assert.equal(enMedicalRes.outputLanguage, 'ar');
  assert.match(enMedicalRes.answer, /المعلومات السريرية والتنظيمية/);
  assert.match(enMedicalRes.answer, /حماض اللاكتيك/);
  assert.match(enMedicalRes.answer, /الحمل والرضاعة/);
  assert.doesNotMatch(enMedicalRes.answer, /أوقف الدواء فورًا/);
  assert.ok(enMedicalRes.sources.some((s) => s.url?.includes('dailymed.nlm.nih.gov') && s.publishedDate === '2025-11-12'));

  // 2) سؤال مركب (مخزون + سلامة دواء) ينسّق بين وكيل المخزون ووكيل السلامة معًا
  const compositeRes = await orchestrateAgentQueryWithTools({
    question: 'كم رصيد الوارفرين وهل له تحذيرات للحامل؟',
    ...ctx,
    analyzeSingleMedicineFn: async () => ({
      identity: {
        primaryIngredient: 'warfarin',
        activeIngredients: ['warfarin'],
        strength: '5 mg',
        dosageForm: 'tablet',
      },
      monographs: {},
      warnings: [
        {
          category: 'boxed_warning',
          severity: 'major',
          originalText: 'Can cause fatal bleeding and pregnancy teratogenicity.',
        },
      ],
      analyzedAt: NOW.toISOString(),
    }),
    now: NOW,
  });

  const usedIds = compositeRes.agentsUsed.map((a) => a.id);
  assert.ok(usedIds.includes('inventory_agent'));
  assert.ok(usedIds.includes('safety_agent'));
  assert.match(compositeRes.answer, /10 وحدة/);
  assert.match(compositeRes.answer, /النزيف|الحمل/);
});

test('المنسّق يدير OpenSERP أساسي ← SearXNG احتياطي ← فشل المحركين ← المحادثة المتتابعة باللهجة اليمنية', async () => {
  const { orchestrateAgentQueryWithTools } = await import('../server/agent/orchestrator.js');
  const { searchMedicalWeb } = await import('../server/safety/sources/openserp.js');
  const ctx = createFixtureContext();

  // 1) نجاح OpenSERP الأساسي + تلخيص عربي + توثيق المصادر الرسمية وفلترة الضعيف
  const primarySearchRes = await orchestrateAgentQueryWithTools({
    question: 'ما هي إرشادات منظمة الصحة العالمية لتخزين اللقاحات في سلسلة التبريد؟',
    ...ctx,
    openserpUrl: 'https://openserp.test',
    searxngUrl: 'https://searxng.test',
    searchMedicalWebFn: (queries) =>
      searchMedicalWeb(
        { queries, fetchOriginalPages: true, maxPagesToFetch: 2 },
        {
          openserpUrl: 'https://openserp.test',
          searxngUrl: 'https://searxng.test',
          resolveDns: false,
          fetchImpl: async (url) => {
            const u = String(url);
            if (u.startsWith('https://openserp.test')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  results: [
                    {
                      title: 'WHO Cold Chain Vaccine Guidelines',
                      url: 'https://www.who.int/immunization/cold-chain',
                      description: 'Vaccines must be stored between 2°C and 8°C in cold chain.',
                      date: '2025-09-10',
                    },
                    {
                      title: 'Unrelated Empty Ad',
                      url: 'https://ads.example.org/promo',
                      description: '',
                    },
                  ],
                }),
              };
            }
            return {
              ok: true,
              status: 200,
              text: async () =>
                '<html><head><title>WHO Vaccine Cold Chain</title><meta property="article:published_time" content="2025-09-10"></head><body>Maintain vaccine cold chain storage between 2C and 8C without freezing.</body></html>',
            };
          },
        },
      ),
    now: NOW,
  });

  assert.equal(primarySearchRes.primaryFacet, 'external_web_search');
  assert.equal(primarySearchRes.webSearchMeta?.engineUsed, 'OpenSERP');
  assert.equal(primarySearchRes.webSearchMeta?.fallbackUsed, false);
  assert.match(primarySearchRes.answer, /سلسلة التبريد/);
  assert.ok(primarySearchRes.sources.some((s) => s.url?.includes('who.int') && s.publishedDate === '2025-09-10'));

  // 2) فشل OpenSERP (مهلة/خطأ) -> تحويل تلقائي إلى SearXNG
  const failoverRes = await orchestrateAgentQueryWithTools({
    question: 'ما هي أحدث تحديثات الهيئة العليا للأدوية SBDMA؟',
    ...ctx,
    openserpUrl: 'https://openserp.test',
    searxngUrl: 'https://searxng.test',
    searchMedicalWebFn: (queries) =>
      searchMedicalWeb(
        { queries, fetchOriginalPages: false },
        {
          openserpUrl: 'https://openserp.test',
          searxngUrl: 'https://searxng.test',
          resolveDns: false,
          fetchImpl: async (url) => {
            const u = String(url);
            if (u.startsWith('https://openserp.test')) {
              const err = new Error('timed out');
              err.name = 'TimeoutError';
              throw err;
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                results: [
                  {
                    title: 'SBDMA Official Circular',
                    url: 'https://sbdma.gov.ye/circulars/2026',
                    content: 'تعميم رسمي بشأن متابعة حفظ المستحضرات الطبية وسلسلة التبريد.',
                    publishedDate: '2026-01-18',
                  },
                ],
              }),
            };
          },
        },
      ),
    now: NOW,
  });

  assert.equal(failoverRes.webSearchMeta?.engineUsed, 'SearXNG');
  assert.equal(failoverRes.webSearchMeta?.fallbackUsed, true);
  assert.equal(failoverRes.webSearchMeta?.primaryFailed, true);
  assert.match(failoverRes.answer, /التحويل التلقائي إلى المحرك الاحتياطي \(SearXNG\)/);
  assert.ok(failoverRes.sources.some((s) => s.url === 'https://sbdma.gov.ye/circulars/2026'));

  // 3) فشل المحركين معًا -> صراحة تامة بالعربية وعدم تسريب روابط داخلية
  const bothFailRes = await orchestrateAgentQueryWithTools({
    question: 'أحدث إرشادات منظمة الصحة العالمية للمضادات الحيوية',
    ...ctx,
    openserpUrl: 'http://10.0.0.5:7000',
    searxngUrl: 'http://10.0.0.6:8080',
    searchMedicalWebFn: (queries) =>
      searchMedicalWeb(
        { queries, fetchOriginalPages: false },
        {
          openserpUrl: 'http://10.0.0.5:7000',
          searxngUrl: 'http://10.0.0.6:8080',
          resolveDns: false,
          fetchImpl: async () => {
            throw new Error('connect ECONNREFUSED 10.0.0.5:7000');
          },
        },
      ),
    now: NOW,
  });

  assert.equal(bothFailRes.webSearchMeta?.ok, false);
  assert.equal(bothFailRes.webSearchMeta?.status, 'unreachable');
  assert.match(bothFailRes.answer, /تعذر إتمام البحث الخارجي/);
  assert.doesNotMatch(bothFailRes.answer, /10\.0\.0\.5/);

  // 4) متابعة محادثة باللهجة اليمنية عبر الأدوار المتتابعة
  const followUpRes = await orchestrateAgentQueryWithTools({
    question: 'وكم رصيده بالمخزون وهل هو عادي للحامل؟',
    history: [
      { role: 'user', text: 'أشتي أعرف الآثار الجانبية للأموكسيسيلين', intent: 'medical_drug_info' },
      {
        role: 'agent',
        text: 'معلومات أموكسيسيلين',
        intent: 'medical_drug_info',
        drugs: ['للأموكسيسيلين'],
        medicines: ['للأموكسيسيلين'],
      },
    ],
    ...ctx,
    analyzeSingleMedicineFn: async () => ({
      identity: { primaryIngredient: 'amoxicillin', activeIngredients: ['amoxicillin'] },
      monographs: {},
      warnings: [
        {
          category: 'age_population',
          severity: 'minor',
          originalText: 'Pregnancy studies show use only when clearly needed.',
        },
      ],
      analyzedAt: NOW.toISOString(),
    }),
    now: NOW,
  });

  assert.equal(followUpRes.resolvedContext.resolvedFromHistory, true);
  assert.match(followUpRes.answer, /غير مسجّل حاليًا في مخزون صيدليتك/);
  assert.match(followUpRes.answer, /الحمل والرضاعة/);
  assert.doesNotMatch(followUpRes.answer, /الجمع آمن|دواء آمن تمامًا/);
});

