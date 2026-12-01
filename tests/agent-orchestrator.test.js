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
