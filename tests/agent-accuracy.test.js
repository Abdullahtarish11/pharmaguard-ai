import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSeverityCode, severityArabicLabel, severityWeight } from '../server/safety/severity.js';
import { findInventoryInteractions } from '../server/agentSweep.js';
import { analyzeDrugPair } from '../server/safety/analyzer.js';
import { extractInteractionEvidenceFromLabel, extractClinicalWarningsFromLabel } from '../server/safety/sources/openfda.js';
import { extractInteractionFromDailyMed } from '../server/safety/sources/dailymed.js';
import { getSourcesTelemetry, trackSourceResult } from '../server/safety/sources/index.js';
import { getSearchEngineConfigStatus, probeSearchEngines } from '../server/safety/sources/openserp.js';
import { executeSafetyResearchTask, getSafetyStatusForPharmacy, __resetSafetyWorkerForTests } from '../server/safety/worker.js';
import { SAFETY_CLASSIFICATION } from '../server/safety/constants.js';

test('1. severity helpers never fabricate missing severity and unify Arabic labels', () => {
  assert.equal(normalizeSeverityCode(null), null);
  assert.equal(normalizeSeverityCode(''), null);
  assert.equal(normalizeSeverityCode('unknown'), null);
  assert.equal(normalizeSeverityCode('HIGH'), 'major');
  assert.equal(normalizeSeverityCode('شديد'), 'major');
  assert.equal(normalizeSeverityCode('Moderate'), 'moderate');
  assert.equal(severityArabicLabel(null), 'غير محددة في المصدر');
  assert.equal(severityArabicLabel('contraindicated'), 'ممنوع الجمع بينهما (Contraindicated)');
  assert.ok(severityWeight('critical') < severityWeight('major'));
  assert.ok(severityWeight('major') < severityWeight('moderate'));
  assert.ok(severityWeight('moderate') < severityWeight(null));
});

test('2. findInventoryInteractions deduplicates medicine pairs, unifies trade+scientific names, and preserves null severity', () => {
  const medicines = [
    { id: '1', name: 'Zocor 20mg', scientificName: 'Simvastatin', isActive: true },
    { id: '2', name: 'Klacid 500mg', scientificName: 'Clarithromycin', isActive: true },
  ];
  const interactionRows = [
    {
      drugA: 'Simvastatin',
      drugB: 'Clarithromycin',
      severity: null,
      description: 'CYP3A4 inhibition increases simvastatin exposure',
      source: 'FDA Label',
    },
    {
      drugA: 'Zocor',
      drugB: 'Klacid',
      severity: null,
      description: 'Same pair matched by brand names',
      source: 'Local Pharmacy Note',
    },
  ];

  const conflicts = findInventoryInteractions(medicines, interactionRows);
  assert.equal(conflicts.length, 1, 'نفس زوج الأدوية يجب ألا يتكرر في نتائج المخزون');
  assert.equal(conflicts[0].severity, null, 'يجب عدم اختلاق moderate عند غياب الشدة');
  assert.equal(conflicts[0].severityLabel, 'غير محددة في المصدر');
  assert.equal(conflicts[0].matchedRulesCount, 2);
  assert.ok(conflicts[0].medicineA.unifiedName.includes('Zocor'));
  assert.ok(conflicts[0].medicineA.unifiedName.includes('Simvastatin'));
  assert.ok(conflicts[0].description.includes('CYP3A4'));
  assert.ok(conflicts[0].description.includes('Same pair matched by brand names'));
});

test('3. openFDA and DailyMed parsers return null severity when source omits explicit clinical severity terms', () => {
  const fdaEvidence = extractInteractionEvidenceFromLabel(
    {
      setId: 'fda-1',
      effectiveTime: '20260101',
      sections: {
        drugInteractions: 'Co-administration with DrugBeta alters pharmacokinetics of DrugAlpha.',
      },
    },
    ['drugbeta'],
  );
  assert.equal(fdaEvidence.mentioned, true);
  assert.equal(fdaEvidence.severity, null, 'لا تُختلق moderate عندما لا يذكر النص درجة خطورة');

  const fdaWarnings = extractClinicalWarningsFromLabel({
    setId: 'fda-2',
    sections: {
      dosageAndAdministration: 'Maximum recommended dosage is 20 mg once daily.',
      pediatricUse: 'Safety in pediatric patients has not been established.',
    },
  });
  assert.equal(fdaWarnings.length, 2);
  assert.equal(fdaWarnings[0].severity, null);
  assert.equal(fdaWarnings[1].severity, null);

  const dmEvidence = extractInteractionFromDailyMed(
    {
      setId: 'dm-1',
      publishedDate: '20260101',
      sourceUrl: 'https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=dm-1',
      sections: {
        drugInteractions: 'Concomitant administration with DrugBeta changes serum concentrations.',
        contraindications: '',
        boxedWarning: '',
      },
    },
    ['drugbeta'],
  );
  assert.equal(dmEvidence.mentioned, true);
  assert.equal(dmEvidence.severity, null);
});

test('4. RxNorm shared active ingredient warning never fabricates moderate severity and uses non-prescriptive phrasing', async () => {
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('rxnav.nlm.nih.gov')) {
      const isAlpha = u.toLowerCase().includes('brandalpha');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          idGroup: { rxnormId: [isAlpha ? '111' : '222'] },
          properties: { rxcui: isAlpha ? '111' : '222', name: 'Amoxicillin', tty: 'IN' },
          relatedGroup: {
            conceptGroup: [{ tty: 'IN', conceptProperties: [{ rxcui: '723', name: 'Amoxicillin', tty: 'IN' }] }],
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ results: [], data: [], esearchresult: { count: '0', idlist: [] } }),
    };
  };

  const result = await analyzeDrugPair(
    { id: 'm1', name: 'BrandAlpha' },
    { id: 'm2', name: 'BrandBeta' },
    { fetchImpl: mockFetch },
  );

  assert.equal(result.sameActiveIngredient, true);
  assert.equal(result.classification.code, SAFETY_CLASSIFICATION.DOCUMENTED_WARNING.code);
  assert.equal(result.documentedSeverity, null, 'تطابق المادة الفعالة لا يختلق moderate من تلقاء نفسه');
  assert.equal(result.documentedSeverityLabel, null);
  assert.ok(result.arabicSummary.includes('تطابق في المادة الفعالة'));
  assert.ok(result.arabicSummary.includes('دون تعديل أو استبدال تلقائي'));
});

test('5. trackSourceResult handles live telemetry transitions and PubMed recovery cleanly', () => {
  trackSourceResult('pubmed', { ok: false, error: 'HTTP 429' }, { isLiveFetch: true });
  trackSourceResult('pubmed', { ok: true }, { isLiveFetch: true });
  const afterRecovery = getSourcesTelemetry().officialSources.find((s) => s.id === 'pubmed');
  assert.equal(afterRecovery.status, 'connected', 'يجب أن تتعافى حالة PubMed إلى متصل فور نجاح جولة لاحقة');

  // تعثر واحد بعد نجاح سابق -> partial (متذبذب) وليس degraded فورًا
  trackSourceResult('pubmed', { ok: false, error: 'HTTP 503' }, { isLiveFetch: true });
  const afterSingleFail = getSourcesTelemetry().officialSources.find((s) => s.id === 'pubmed');
  assert.equal(afterSingleFail.status, 'partial');

  // تعثران متتاليان -> degraded (متعثر)
  trackSourceResult('pubmed', { ok: false, error: 'HTTP 503' }, { isLiveFetch: true });
  const afterDoubleFail = getSourcesTelemetry().officialSources.find((s) => s.id === 'pubmed');
  assert.equal(afterDoubleFail.status, 'degraded');

  // إرجاع الحالة إلى متصل للنظافة بعد الاختبار
  trackSourceResult('pubmed', { ok: true }, { isLiveFetch: true });
});

test('6. OpenSERP and SearXNG report not_configured when URLs are unset', async () => {
  const cfg = getSearchEngineConfigStatus({ openserpUrl: '', searxngUrl: '' });
  assert.equal(cfg.configured, false);
  assert.equal(cfg.status, 'not_configured');
  assert.equal(cfg.primary.status, 'not_configured');
  assert.equal(cfg.fallback.status, 'not_configured');

  const probed = await probeSearchEngines({ openserpUrl: '', searxngUrl: '' });
  assert.equal(probed.configured, false);
  assert.equal(probed.tested, false);
  assert.equal(probed.status, 'not_configured');
});

test('7. safety worker keeps pair counts consistent with pairFindings and separates single-medicine warnings', async () => {
  __resetSafetyWorkerForTests();

  const mockAdmin = {
    from(table) {
      const rowsByTable = {
        medicines: [
          { id: 'm1', name: 'DrugOne', scientific_name: 'DrugOne', pharmacy_id: 'p1', is_active: true },
          { id: 'm2', name: 'DrugTwo', scientific_name: 'DrugTwo', pharmacy_id: 'p1', is_active: true },
        ],
        drug_interactions: [],
      };
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        or() { return builder; },
        is() { return builder; },
        limit() { return builder; },
        then(resolve, reject) {
          return Promise.resolve({ data: rowsByTable[table] ?? [], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };

  const mockColumns = async () => ({
    schemaOk: true,
    medicines: { id: 'id', name: 'name', scientificName: 'scientific_name', pharmacy: 'pharmacy_id', isActive: 'is_active' },
    interactions: { id: 'id', drugA: 'drug_a', drugB: 'drug_b', severity: 'severity', description: 'description', source: 'source', pharmacy: 'pharmacy_id' },
    agentRuns: {},
    reports: {},
    alerts: {},
  });

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('rxnav.nlm.nih.gov')) {
      const isOne = u.toLowerCase().includes('drugone') || u.includes('/1001');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          idGroup: { rxnormId: [isOne ? '1001' : '1002'] },
          properties: { rxcui: isOne ? '1001' : '1002', name: isOne ? 'DrugOne' : 'DrugTwo', tty: 'IN' },
          relatedGroup: { conceptGroup: [] },
        }),
      };
    }
    if (u.includes('api.fda.gov')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              set_id: 'fda-single-warn',
              effective_time: '20260101',
              dosage_and_administration: ['Do not exceed maximum daily dose of 10 mg.'],
            },
          ],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [], esearchresult: { count: '0', idlist: [] } }),
    };
  };

  await executeSafetyResearchTask(
    { pharmacyId: 'p1', trigger: 'manual', force: true },
    { getAdmin: () => mockAdmin, inventoryColumns: mockColumns, fetchImpl: mockFetch },
  );

  const status = getSafetyStatusForPharmacy('p1');
  const pairCountsSum = Object.values(status.pharmacy.counts).reduce((sum, v) => sum + v, 0);
  assert.equal(pairCountsSum, status.pharmacy.pairFindings.length, 'مجموع تصنيفات الأزواج يجب أن يطابق تمامًا عدد pairFindings');
  assert.equal(status.pharmacy.counts.documented_warning, 0, 'تحذيرات الدواء المفرد لا تزيد عداد أزواج documented_warning');
  assert.ok(status.pharmacy.singleMedicineWarningsCount >= 2, 'تحذيرات الدواء المفرد تُحسب في حقلها المستقل');
});
