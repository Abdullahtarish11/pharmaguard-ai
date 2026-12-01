import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BARCODE_AUTHENTICITY_DISCLAIMER,
  UNAVAILABLE_LABEL,
  lookupDrugByBarcode,
} from '../server/safety/barcodeLookup.js';

function makeJsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function makeTextResponse(text, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
    text: async () => text,
  };
}

test('1. المطابقة الرسمية الكاملة بالباركود عبر openFDA وRxNorm وDailyMed وPubMed بالعربية ودون تعديل المخزون', async () => {
  const sampleMedicines = [
    {
      id: 'med-1',
      name: 'ليبيتور 20 مجم',
      scientificName: 'Atorvastatin',
      strength: '20mg',
      form: 'أقراص',
      barcode: '300090033018',
      availableUnits: 42,
    },
  ];
  const sampleBatches = [
    {
      id: 'b-1',
      medicineId: 'med-1',
      batchNumber: 'LOT-404',
      quantity: 42,
      expiryDate: '2027-10-01',
      expiryBucket: 'ok',
      isFefoNext: true,
    },
  ];

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('api.fda.gov/drug/label.json')) {
      return makeJsonResponse({
        results: [
          {
            set_id: 'set-atorva-1',
            effective_time: '20260301',
            openfda: {
              brand_name: ['LIPITOR'],
              generic_name: ['ATORVASTATIN CALCIUM'],
              substance_name: ['ATORVASTATIN CALCIUM PROPYLENE GLYCOLATE'],
              dosage_form: ['TABLET, FILM COATED'],
              manufacturer_name: ['Pfizer Laboratories Div Pfizer Inc'],
              upc: ['300090033018'],
              package_ndc: ['0009-0033-01'],
            },
            spl_product_data_elements: ['ATORVASTATIN 20 mg TABLET'],
            description: ['Lipitor contains atorvastatin calcium, a synthetic lipid-lowering agent.'],
            indications_and_usage: ['Indicated as an adjunct to diet to reduce elevated total-C and LDL-C in hyperlipidemia.'],
            boxed_warning: ['Monitor liver enzymes; myopathy and rhabdomyolysis may occur with potent CYP3A4 inhibitors.'],
            adverse_reactions: ['Most common adverse reactions include myalgia, diarrhea, nausea, and arthralgia.'],
            drug_interactions: ['Concomitant administration with strong CYP3A4 inhibitors such as clarithromycin increases atorvastatin plasma levels.'],
            dosage_and_administration: ['Recommended starting dose is 10 mg or 20 mg once daily; maximum 80 mg daily.'],
          },
        ],
      });
    }

    if (u.includes('rxnav.nlm.nih.gov/REST/rxcui.json')) {
      return makeJsonResponse({ idGroup: { rxnormId: ['83367'] } });
    }
    if (u.includes('rxnav.nlm.nih.gov/REST/rxcui/83367/properties.json')) {
      return makeJsonResponse({ properties: { rxcui: '83367', name: 'atorvastatin', tty: 'IN' } });
    }
    if (u.includes('rxnav.nlm.nih.gov/REST/rxcui/83367/related.json')) {
      return makeJsonResponse({
        relatedGroup: {
          conceptGroup: [
            { tty: 'IN', conceptProperties: [{ name: 'atorvastatin', rxcui: '83367' }] },
            { tty: 'BN', conceptProperties: [{ name: 'Lipitor', rxcui: '153165' }] },
          ],
        },
      });
    }

    if (u.includes('dailymed.nlm.nih.gov') && u.includes('.xml')) {
      return makeTextResponse(
        `<document><component><structuredBody>
          <section><code code="34067-9"/>Indicated for reduction of cardiovascular risk.</section>
          <section><code code="34073-7"/>Avoid coadministration with strong CYP3A4 inhibitors.</section>
        </structuredBody></component></document>`,
      );
    }

    if (u.includes('eutils.ncbi.nlm.nih.gov') && u.includes('esearch.fcgi')) {
      return makeJsonResponse({ esearchresult: { count: '12', idlist: ['39001122'] } });
    }
    if (u.includes('eutils.ncbi.nlm.nih.gov') && u.includes('esummary.fcgi')) {
      return makeJsonResponse({
        result: {
          '39001122': {
            title: 'Clinical pharmacokinetics and safety profile of atorvastatin 20 mg.',
            fulljournalname: 'Journal of Clinical Pharmacology',
            pubdate: '2025 Nov',
          },
        },
      });
    }
    if (u.includes('eutils.ncbi.nlm.nih.gov') && u.includes('efetch.fcgi')) {
      return makeTextResponse(
        `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>39001122</PMID><Article><Abstract><AbstractText>Atorvastatin 20 mg daily showed favorable lipid lowering with rare myalgia.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`,
      );
    }

    return makeJsonResponse({}, 404);
  };

  const result = await lookupDrugByBarcode(
    {
      rawCode: '(01)00300090033018(17)271001(10)LOT-404(21)SN9001',
      localMedicines: sampleMedicines,
      localBatches: sampleBatches,
    },
    { fetchImpl: mockFetch, resolveDns: false },
  );

  assert.equal(result.ok, true);
  assert.equal(result.outputLanguage, 'ar');
  assert.equal(result.inventoryModified, false);
  assert.equal(result.matchStatus, 'verified_official');
  assert.equal(result.authenticityDisclaimer, BARCODE_AUTHENTICITY_DISCLAIMER);

  // بيانات الباركود
  assert.equal(result.barcodeInfo.gtin, '00300090033018');
  assert.equal(result.barcodeInfo.batchNumber, 'LOT-404');
  assert.equal(result.barcodeInfo.expiryDate, '2027-10-01');
  assert.equal(result.barcodeInfo.serialNumber, 'SN9001');

  // المخزون المحلي للقراءة فقط
  assert.equal(result.localInventory.found, true);
  assert.equal(result.localInventory.availableUnits, 42);
  assert.equal(result.localInventory.fefoBatch?.batchNumber, 'LOT-404');

  // البطاقة التعريفية والمونوغراف العربي
  assert.equal(result.drugProfile.tradeName.value, 'LIPITOR');
  assert.equal(result.drugProfile.tradeName.status, 'confirmed_official');
  assert.equal(result.drugProfile.scientificName.status, 'confirmed_official');
  assert.ok(result.drugProfile.manufacturer.value.includes('Pfizer'));
  assert.equal(result.drugProfile.indications.status, 'confirmed_official');
  assert.equal(result.drugProfile.warnings.status, 'confirmed_official');
  assert.equal(result.drugProfile.drugInteractions.status, 'confirmed_official');
  assert.equal(result.drugProfile.dosage.status, 'confirmed_official');

  // الأبحاث
  assert.equal(result.pubmedArticles.length, 1);
  assert.equal(result.pubmedArticles[0].pmid, '39001122');

  // حالة OpenSERP/SearXNG عندما يكون غير مُعد
  const webSource = result.sources.find((s) => s.id === 'web_search_engine');
  assert.ok(webSource);
  assert.equal(webSource.status, 'not_configured');
  assert.match(webSource.verificationLabel, /غير مُعد \(معطّل\)/);
  assert.equal(webSource.clinicallyCertified, false);
});

test('2. التحويل التلقائي من OpenSERP إلى SearXNG عند التعطل وفصل نتائج الويب عن المراجع الطبية الرسمية', async () => {
  let openserpAttempts = 0;
  let searxngAttempts = 0;

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://openserp.example.org')) {
      openserpAttempts += 1;
      return makeTextResponse('Service Unavailable', 503);
    }
    if (u.startsWith('https://searxng.example.org')) {
      searxngAttempts += 1;
      return makeJsonResponse({
        results: [
          {
            title: 'Panadol Advance 500mg Tablets - GTIN 6291000012345',
            url: 'https://example-pharma.org/product-6291000012345',
            content: 'Barcode 6291000012345 Active ingredient: Paracetamol 500 mg tablet. Manufactured by: Haleon Pharma. Country of Origin: Ireland.',
          },
        ],
      });
    }
    if (u.startsWith('https://example-pharma.org/product-6291000012345')) {
      return makeTextResponse(
        '<html><head><title>Panadol Advance 500mg - 6291000012345</title></head><body>Active ingredient: Paracetamol 500 mg tablet. Manufactured by: Haleon Pharma. Country of Origin: Ireland.</body></html>',
      );
    }
    if (u.includes('rxnav.nlm.nih.gov/REST/rxcui.json')) {
      return makeJsonResponse({ idGroup: { rxnormId: ['161'] } });
    }
    if (u.includes('rxnav.nlm.nih.gov/REST/rxcui/161/properties.json')) {
      return makeJsonResponse({ properties: { rxcui: '161', name: 'acetaminophen', tty: 'IN' } });
    }
    if (u.includes('rxnav.nlm.nih.gov/REST/rxcui/161/related.json')) {
      return makeJsonResponse({
        relatedGroup: {
          conceptGroup: [{ tty: 'IN', conceptProperties: [{ name: 'acetaminophen', rxcui: '161' }] }],
        },
      });
    }
    if (u.includes('api.fda.gov/drug/label.json') && u.includes('upc')) {
      return makeJsonResponse({}, 404);
    }
    if (u.includes('api.fda.gov/drug/label.json')) {
      return makeJsonResponse({
        results: [
          {
            set_id: 'dm-para',
            effective_time: '20260110',
            openfda: {
              brand_name: ['TYLENOL'],
              generic_name: ['ACETAMINOPHEN'],
              substance_name: ['ACETAMINOPHEN'],
            },
            warnings_and_cautions: ['Hepatotoxicity warning: do not exceed 4000 mg daily.'],
          },
        ],
      });
    }
    if (u.includes('dailymed.nlm.nih.gov')) {
      return makeJsonResponse({ data: [] });
    }
    if (u.includes('eutils.ncbi.nlm.nih.gov')) {
      return makeJsonResponse({ esearchresult: { count: '0', idlist: [] } });
    }
    return makeJsonResponse({}, 404);
  };

  const result = await lookupDrugByBarcode(
    { rawCode: '6291000012345' },
    {
      fetchImpl: mockFetch,
      openserpUrl: 'https://openserp.example.org',
      searxngUrl: 'https://searxng.example.org',
      resolveDns: false,
    },
  );

  assert.ok(openserpAttempts >= 1);
  assert.ok(searxngAttempts >= 1);
  assert.equal(result.searchEngineStatus.configured, true);
  assert.equal(result.searchEngineStatus.engineUsed, 'SearXNG');
  assert.equal(result.searchEngineStatus.fallbackUsed, true);

  // اكتشاف الويب يملأ الشركة المصنعة وبلد المنشأ مع وسمهما غير مؤكد رسميًا
  assert.equal(result.drugProfile.manufacturer.status, 'web_discovery');
  assert.match(result.drugProfile.manufacturer.value, /Haleon/);
  assert.equal(result.drugProfile.countryOfOrigin.status, 'web_discovery');

  // وجود تنبيه صريح بأن ارتباط الباركود استُخلص من الويب فقط
  assert.ok(result.conflicts.some((c) => c.code === 'web_only_barcode_discovery'));

  // كل مصادر الويب تظل clinicallyCertified: false و isWebSearchEngine: true
  const webEntries = result.sources.filter((s) => s.isWebSearchEngine);
  assert.ok(webEntries.length >= 2);
  assert.equal(webEntries.every((s) => s.clinicallyCertified === false), true);
});

test('3. كشف التعارضات بين المخزون المحلي والويب والمصادر الرسمية ورقم التحقق غير الصحيح', async () => {
  const localMedicines = [
    {
      id: 'med-conflict',
      name: 'Zocor 20mg',
      scientificName: 'Simvastatin',
      strength: '20mg',
      barcode: '6291000012349', // رقم تحقق خاطئ عمدًا (آخر رقم 9 بدل 5)
    },
  ];

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('api.fda.gov/drug/label.json') && u.includes('upc')) {
      return makeJsonResponse({
        results: [
          {
            set_id: 'set-conflict',
            openfda: {
              brand_name: ['LIPITOR'],
              generic_name: ['ATORVASTATIN CALCIUM'],
              substance_name: ['ATORVASTATIN CALCIUM'],
              manufacturer_name: ['Pfizer Inc'],
              upc: ['6291000012349'],
            },
          },
        ],
      });
    }
    if (u.startsWith('https://openserp.example.org')) {
      return makeJsonResponse([
        {
          title: 'Zocor Simvastatin 40mg - 6291000012349',
          url: 'https://example-pharma.org/conflict-page',
          snippet: 'Barcode 6291000012349 Active ingredient: Simvastatin 40 mg Manufactured by: Organon Pharma',
        },
      ]);
    }
    if (u.startsWith('https://example-pharma.org/conflict-page')) {
      return makeTextResponse(
        '<html><title>Zocor Simvastatin 40mg 6291000012349</title><body>Active ingredient: Simvastatin 40 mg Manufactured by: Organon Pharma</body></html>',
      );
    }
    if (u.includes('rxnav.nlm.nih.gov')) {
      return makeJsonResponse({ idGroup: { rxnormId: [] } });
    }
    if (u.includes('dailymed.nlm.nih.gov')) {
      return makeJsonResponse({ data: [] });
    }
    if (u.includes('eutils.ncbi.nlm.nih.gov')) {
      return makeJsonResponse({ esearchresult: { count: '0', idlist: [] } });
    }
    return makeJsonResponse({}, 404);
  };

  const result = await lookupDrugByBarcode(
    { rawCode: '6291000012349', localMedicines },
    {
      fetchImpl: mockFetch,
      openserpUrl: 'https://openserp.example.org',
      resolveDns: false,
    },
  );

  const conflictCodes = result.conflicts.map((c) => c.code);
  assert.ok(conflictCodes.includes('invalid_check_digit'), 'يجب رصد خطأ Check Digit');
  assert.ok(conflictCodes.includes('ingredient_conflict'), 'يجب رصد تعارض المادة الفعالة مع المخزون المحلي');
  assert.ok(conflictCodes.includes('web_vs_official_ingredient'), 'يجب رصد تعارض الويب مقابل المرجع الرسمي');
  assert.ok(conflictCodes.includes('manufacturer_conflict'), 'يجب رصد اختلاف الشركة المصنعة');
  assert.ok(conflictCodes.includes('strength_mismatch'), 'يجب رصد اختلاف التركيز');
  assert.equal(result.matchStatus, 'matched_with_conflicts');
});

test('4. عدم الاختلاق عند غياب أي تطابق لباركود مجهول', async () => {
  const mockFetch = async () => makeJsonResponse({ idGroup: { rxnormId: [] }, data: [], results: [] }, 404);

  const result = await lookupDrugByBarcode(
    { rawCode: '9999999999999' },
    { fetchImpl: mockFetch, resolveDns: false },
  );

  assert.equal(result.ok, true);
  assert.equal(result.matchStatus, 'not_found');
  assert.equal(result.inventoryModified, false);
  assert.equal(result.drugProfile.tradeName.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.scientificName.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.activeIngredients.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.manufacturer.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.countryOfOrigin.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.indications.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.warnings.value, UNAVAILABLE_LABEL);
  assert.equal(result.drugProfile.dosage.value, UNAVAILABLE_LABEL);
  assert.equal(result.authenticityDisclaimer, BARCODE_AUTHENTICITY_DISCLAIMER);
});
