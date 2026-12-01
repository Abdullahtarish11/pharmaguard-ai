import test from 'node:test';
import assert from 'node:assert/strict';
import { matchArabicDrugTerms, normalizeArabicText } from '../server/safety/bilingual.js';
import {
  clearAutocompleteCache,
  parseRxNormConcept,
  searchDrugAutocomplete,
} from '../server/safety/autocomplete.js';

function createMockAdmin(rowsByPharmacy = {}) {
  const queries = [];
  return {
    queries,
    from(table) {
      const state = { table, filters: [], ors: [] };
      const chain = {
        select() {
          return chain;
        },
        limit() {
          return chain;
        },
        eq(col, val) {
          state.filters.push({ col, val });
          return chain;
        },
        or(expr) {
          state.ors.push(expr);
          return chain;
        },
        order() {
          return chain;
        },
        then(resolve) {
          queries.push(state);
          const phFilter = state.filters.find((f) => f.col === 'pharmacy_id');
          const rows = phFilter ? (rowsByPharmacy[phFilter.val] ?? []) : [];
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return chain;
    },
  };
}

const SAMPLE_COLUMNS = {
  schemaOk: true,
  tables: { medicines: { columnNames: ['id', 'name', 'scientific_name', 'form', 'strength', 'barcode', 'is_active', 'pharmacy_id'] } },
  medicines: {
    id: 'id',
    name: 'name',
    scientificName: 'scientific_name',
    form: 'form',
    strength: 'strength',
    barcode: 'barcode',
    isActive: 'is_active',
    pharmacy: 'pharmacy_id',
  },
};

test('تطبيع النص العربي والبحث الجزئي ثنائي اللغة يتجاوز اختلاف الهمزات والألف واللام والأخطاء الطفيفة', () => {
  assert.equal(normalizeArabicText('الإسبرين'), 'الاسبرين');

  const partialSimva = matchArabicDrugTerms('سمف', 5);
  assert.ok(partialSimva.some((m) => m.inn === 'simvastatin'));

  const brandZocor = matchArabicDrugTerms('زوك', 5);
  assert.ok(brandZocor.some((m) => m.inn === 'simvastatin'));

  const hamzaVariant = matchArabicDrugTerms('اوميبرا', 5);
  assert.ok(hamzaVariant.some((m) => m.inn === 'omeprazole'));

  const typoMatch = matchArabicDrugTerms('كلاريثروميسن', 5);
  assert.ok(typoMatch.some((m) => m.inn === 'clarithromycin'));

  const nothing = matchArabicDrugTerms('دواء_غير_موجود_نهائيا_xyz', 5);
  assert.deepEqual(nothing, []);
});

test('parseRxNormConcept يستخرج الاسم التجاري والعلمي والتركيز والشكل بدقة', () => {
  const branded = parseRxNormConcept({
    rxcui: '198211',
    tty: 'SBD',
    name: 'Simvastatin 20 MG Oral Tablet [Zocor]',
  });
  assert.equal(branded.rxcui, '198211');
  assert.equal(branded.tradeName, 'Zocor');
  assert.equal(branded.scientificName, 'Simvastatin');
  assert.equal(branded.activeIngredient, 'Simvastatin');
  assert.equal(branded.strength, '20 MG');
  assert.equal(branded.dosageForm, 'أقراص');

  const generic = parseRxNormConcept({
    rxcui: '312961',
    tty: 'SCD',
    name: 'Simvastatin 40 MG Oral Tablet',
  });
  assert.equal(generic.tradeName, 'Simvastatin');
  assert.equal(generic.scientificName, 'Simvastatin');
  assert.equal(generic.strength, '40 MG');
  assert.equal(generic.dosageForm, 'أقراص');
});

test('searchDrugAutocomplete يدمج مخزون الصيدلية المعزول مع RxNorm وتصحيح الإملاء دون اختلاق نتائج', async () => {
  clearAutocompleteCache();

  const mockAdmin = createMockAdmin({
    'ph-1': [
      {
        id: 'm-1',
        name: 'Zocor 20mg',
        scientific_name: 'Simvastatin',
        form: 'tablet',
        strength: '20 mg',
        barcode: '629000111',
        is_active: true,
        pharmacy_id: 'ph-1',
      },
    ],
    'ph-2': [
      {
        id: 'm-secret',
        name: 'Secret Pharmacy 2 Drug',
        scientific_name: 'Simvastatin',
        is_active: true,
        pharmacy_id: 'ph-2',
      },
    ],
  });

  const mockFetch = async (url) => {
    if (url.includes('/drugs.json?name=simvastatn')) {
      return new Response(JSON.stringify({ drugGroup: { conceptGroup: [] } }), { status: 200 });
    }
    if (url.includes('/spellingsuggestions.json?name=simvastatn')) {
      return new Response(
        JSON.stringify({
          suggestionGroup: { suggestionList: { suggestion: ['simvastatin'] } },
        }),
        { status: 200 },
      );
    }
    if (url.includes('/drugs.json?name=simvastatin')) {
      return new Response(
        JSON.stringify({
          drugGroup: {
            conceptGroup: [
              {
                tty: 'SCD',
                conceptProperties: [
                  { rxcui: '312961', name: 'Simvastatin 40 MG Oral Tablet' },
                ],
              },
              {
                tty: 'SBD',
                conceptProperties: [
                  { rxcui: '198211', name: 'Simvastatin 20 MG Oral Tablet [Zocor]' },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes('/approximateTerm.json')) {
      return new Response(JSON.stringify({ approximateGroup: { candidate: [] } }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };

  // 1) خطأ إملائي إنجليزي يعزل مخزون الصيدلية 1 ويجلب من RxNorm
  const typoRes = await searchDrugAutocomplete('simvastatn', {
    admin: mockAdmin,
    columns: SAMPLE_COLUMNS,
    profile: { pharmacy_id: 'ph-1' },
    fetchImpl: mockFetch,
  });

  assert.ok(typoRes.suggestions.length >= 2);
  assert.equal(typoRes.suggestions[0].inInventory, true);
  assert.equal(typoRes.suggestions[0].tradeName, 'Zocor 20mg');
  assert.equal(typoRes.suggestions.some((s) => s.tradeName === 'Secret Pharmacy 2 Drug'), false);
  assert.ok(typoRes.suggestions.some((s) => s.source === 'rxnorm' && s.rxcui === '312961'));
  assert.ok(mockAdmin.queries.every((q) => q.filters.some((f) => f.col === 'pharmacy_id' && f.val === 'ph-1')));

  // 2) بحث بالعربية من أول حرفين (سم) يطابق مخزون الصيدلية وRxNorm بالاسم العلمي المرتبط
  const arRes = await searchDrugAutocomplete('سم', {
    admin: mockAdmin,
    columns: SAMPLE_COLUMNS,
    profile: { pharmacy_id: 'ph-1' },
    fetchImpl: mockFetch,
  });
  assert.ok(arRes.suggestions.some((s) => s.inInventory && s.tradeName === 'Zocor 20mg'));
  assert.ok(arRes.suggestions.some((s) => s.source === 'rxnorm' && s.arabicName));

  // 3) غياب النتائج لا يختلق أي دواء
  const emptyRes = await searchDrugAutocomplete('notarealmedicine999', {
    admin: createMockAdmin({ 'ph-1': [] }),
    columns: SAMPLE_COLUMNS,
    profile: { pharmacy_id: 'ph-1' },
    fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
  });
  assert.deepEqual(emptyRes.suggestions, []);
});

test('searchDrugAutocomplete يستمر بالعمل إذا تعطل RxNorm ويعيد نتائج المخزون والقاموس المعتمد', async () => {
  clearAutocompleteCache();

  const failingFetch = async () => {
    throw new Error('network_down');
  };

  const res = await searchDrugAutocomplete('بناد', {
    admin: createMockAdmin({
      'ph-1': [
        {
          id: 'm-pan',
          name: 'Panadol Extra',
          scientific_name: 'Acetaminophen',
          form: 'tablet',
          strength: '500 mg',
          is_active: true,
          pharmacy_id: 'ph-1',
        },
      ],
    }),
    columns: SAMPLE_COLUMNS,
    profile: { pharmacy_id: 'ph-1' },
    fetchImpl: failingFetch,
  });

  assert.equal(res.meta.rxnormStatus, 'unavailable');
  assert.ok(res.suggestions.some((s) => s.inInventory && s.tradeName === 'Panadol Extra'));
});
