/**
 * محرك البحث والاقتراح التلقائي لأسماء الأدوية (Autocomplete / Typeahead):
 * - يجمع النتائج الحقيقية فقط من:
 *   1) جدول medicines الخاص بالصيدلية في Supabase (معزولًا وفق pharmacy_id).
 *   2) واجهات NIH RxNorm المجانية (drugs / spellingsuggestions / approximateTerm / properties).
 *   3) القاموس الدوائي الثنائي المعتمد (العربي ↔ العلمي INN) للربط والبحث بالعربية.
 * - لا يختلق أي دواء أو تركيز غير حقيقي عند غياب النتائج.
 */

import { scopeToPharmacy, shapeMedicine } from '../inventory.js';
import {
  cleanDrugPhrase,
  extractDosageForm,
  extractStrength,
  matchArabicDrugTerms,
  normalizeArabicText,
} from './bilingual.js';

const RXNORM_BASE = 'https://rxnav.nlm.nih.gov/REST';
const CACHE_TTL_MS = 6 * 3600_000;
const MAX_CACHE_ENTRIES = 400;
const rxnormSuggestCache = new Map();

const FORM_ARABIC_LABELS = Object.freeze({
  tablet: 'أقراص',
  capsule: 'كبسولات',
  syrup: 'شراب',
  suspension: 'معلق',
  injection: 'حقن',
  solution: 'محلول',
  drops: 'قطرة',
  cream: 'كريم',
  ointment: 'مرهم',
  gel: 'جل',
  spray: 'بخاخ',
  suppository: 'تحاميل',
  patch: 'لصقة',
  sachet: 'أكياس',
});

const DISPLAY_NAMES_TTL_MS = 24 * 3600_000;
let displayNamesCache = { at: 0, terms: [], inflight: null };

export function clearAutocompleteCache() {
  rxnormSuggestCache.clear();
  displayNamesCache = { at: 0, terms: [], inflight: null };
}

function formatDisplayTitle(value) {
  const s = String(value ?? '').trim();
  if (!s) return s;
  if (/^[a-z]/.test(s)) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  return s;
}

function setBoundedCache(key, value) {
  if (rxnormSuggestCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = rxnormSuggestCache.keys().next().value;
    if (oldestKey !== undefined) rxnormSuggestCache.delete(oldestKey);
  }
  rxnormSuggestCache.set(key, { at: Date.now(), value });
}

function sanitizePostgrest(value) {
  return String(value ?? '')
    .replace(/[,%()*\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatFormLabel(form) {
  if (!form) return null;
  const lower = String(form).trim().toLowerCase();
  return FORM_ARABIC_LABELS[lower] ?? String(form).trim();
}

/**
 * يستخلص الاسم التجاري والعلمي والمادة الفعالة والتركيز والشكل الدوائي من نص RxNorm قياسي.
 * أمثلة:
 * - "Simvastatin 20 MG Oral Tablet [Zocor]" => tradeName: "Zocor", scientificName: "Simvastatin", strength: "20 MG"
 * - "Simvastatin 20 MG Oral Tablet"         => tradeName: "Simvastatin", scientificName: "Simvastatin", strength: "20 MG"
 */
export function parseRxNormConcept(concept, fallbackIngredient = null) {
  const rawName = String(concept?.name ?? '').trim();
  if (!rawName) return null;

  const tty = String(concept?.tty ?? '').toUpperCase() || null;
  const synonym = String(concept?.synonym ?? '').trim();
  const bracketMatch = rawName.match(/\[([^\]]+)\]\s*$/);
  const bracketBrand = bracketMatch ? bracketMatch[1].trim() : null;
  const withoutBracket = bracketMatch ? rawName.slice(0, bracketMatch.index).trim() : rawName;

  const strength = extractStrength(withoutBracket) || extractStrength(synonym);
  const rawForm = extractDosageForm(withoutBracket) || extractDosageForm(synonym);
  const dosageForm = formatFormLabel(rawForm);

  // استخلاص الجزء الأساسي قبل التركيز/الشكل الدوائي
  let baseSubstance = cleanDrugPhrase(withoutBracket);
  if (!baseSubstance && fallbackIngredient) {
    baseSubstance = String(fallbackIngredient).trim();
  }

  let tradeName = formatDisplayTitle(bracketBrand || baseSubstance || rawName);
  let scientificName = formatDisplayTitle(baseSubstance || fallbackIngredient || tradeName);
  let activeIngredient = formatDisplayTitle(fallbackIngredient || scientificName);

  // في حال كان المفهوم نفسه اسماً تجارياً فقط (BN)
  if (tty === 'BN') {
    tradeName = formatDisplayTitle(cleanDrugPhrase(rawName) || rawName);
    if (fallbackIngredient && fallbackIngredient.toLowerCase() !== tradeName.toLowerCase()) {
      scientificName = formatDisplayTitle(fallbackIngredient);
      activeIngredient = formatDisplayTitle(fallbackIngredient);
    } else {
      scientificName = null;
      activeIngredient = null;
    }
  } else if (tty === 'SBD' && !bracketBrand && synonym) {
    const synClean = cleanDrugPhrase(synonym);
    if (synClean) tradeName = formatDisplayTitle(synClean);
  }

  return {
    rxcui: concept?.rxcui ? String(concept.rxcui) : null,
    tty,
    rawRxNormName: rawName,
    tradeName,
    scientificName: scientificName || null,
    activeIngredient: activeIngredient || null,
    strength: strength || null,
    dosageForm: dosageForm || null,
  };
}

async function fetchRxJson(url, fetchImpl, timeoutMs) {
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'PharmaGuardAI/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const err = new Error(`RxNorm HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function getRxNormDisplayTerms(fetchImpl, timeoutMs) {
  if (fetchImpl !== fetch) return [];
  if (displayNamesCache.terms.length > 0 && Date.now() - displayNamesCache.at < DISPLAY_NAMES_TTL_MS) {
    return displayNamesCache.terms;
  }
  if (!displayNamesCache.inflight) {
    displayNamesCache.inflight = fetchRxJson(`${RXNORM_BASE}/displaynames.json`, fetchImpl, Math.min(timeoutMs, 3000))
      .then((data) => {
        const list = Array.isArray(data?.displayTermsList?.term) ? data.displayTermsList.term : [];
        const cleanList = list.filter((t) => typeof t === 'string' && t.length >= 2 && !t.includes('/'));
        if (cleanList.length > 0) {
          displayNamesCache = { at: Date.now(), terms: cleanList, inflight: null };
        } else {
          displayNamesCache.inflight = null;
        }
        return displayNamesCache.terms;
      })
      .catch(() => {
        displayNamesCache.inflight = null;
        return displayNamesCache.terms;
      });
  }
  return displayNamesCache.inflight;
}

function matchDisplayPrefix(terms, cleanQuery, limit = 6) {
  if (!Array.isArray(terms) || terms.length === 0 || cleanQuery.length < 2) return [];
  const qLower = cleanQuery.toLowerCase();
  const starts = [];
  const contains = [];
  for (const t of terms) {
    const tLower = t.toLowerCase();
    if (tLower.startsWith(qLower)) {
      starts.push(t);
      if (starts.length >= limit) break;
    } else if (qLower.length >= 3 && contains.length < limit && tLower.includes(qLower)) {
      contains.push(t);
    }
  }
  return [...starts, ...contains].slice(0, limit);
}

async function resolveApproxIds(candidates, query, fetchImpl, timeoutMs, limit = 4) {
  const qLower = String(query ?? '').trim().toLowerCase();
  const uniqueIds = [];
  const seen = new Set();
  for (const cand of candidates) {
    const id = cand?.rxcui ? String(cand.rxcui) : null;
    const candName = cand?.name ? String(cand.name).trim() : null;
    const score = Number(cand?.score ?? 0);
    if (!id || seen.has(id)) continue;
    const textRelevant = candName && qLower.length >= 2 && candName.toLowerCase().includes(qLower);
    if (cand?.score !== undefined && score < 5 && !textRelevant) continue;
    seen.add(id);
    uniqueIds.push({ rxcui: id, score, name: candName });
    if (uniqueIds.length >= limit) break;
  }

  const withNames = uniqueIds.filter((c) => c.name);
  const needProps = uniqueIds.filter((c) => !c.name);
  if (needProps.length === 0) return withNames.map((c) => ({ rxcui: c.rxcui, name: c.name, tty: 'IN' }));

  const settled = await Promise.allSettled(
    needProps.map((item) => fetchRxJson(`${RXNORM_BASE}/rxcui/${encodeURIComponent(item.rxcui)}/properties.json`, fetchImpl, timeoutMs)),
  );

  const resolved = [...withNames.map((c) => ({ rxcui: c.rxcui, name: c.name, tty: 'IN' }))];
  for (const res of settled) {
    if (res.status === 'fulfilled' && res.value?.properties?.name) {
      resolved.push(res.value.properties);
    }
  }
  return resolved;
}

function isPackOrCombo(conceptName, searchedTerm) {
  const lower = String(conceptName ?? '').toLowerCase();
  const cleanSearch = String(searchedTerm ?? '').toLowerCase();
  if (lower.includes(' pack') || lower.includes(' / ')) {
    return !cleanSearch.includes(' ');
  }
  return false;
}

/**
 * يستعلم من RxNorm عن مصطلح إنجليزي (طول ≥ 2) باستخدام drugs + spellingsuggestions + approximateTerm + displaynames.
 */
async function queryRxNormSuggestions(term, { fetchImpl = fetch, timeoutMs = 3500, limit = 8 } = {}) {
  const clean = String(term ?? '').trim();
  if (clean.length < 2) return { ok: true, items: [], sourceUrl: null };

  const cacheKey = `${clean.toLowerCase()}::${limit}`;
  if (fetchImpl === fetch) {
    const cached = rxnormSuggestCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const drugsUrl = `${RXNORM_BASE}/drugs.json?name=${encodeURIComponent(clean)}`;
  const spellUrl = `${RXNORM_BASE}/spellingsuggestions.json?name=${encodeURIComponent(clean)}`;
  const approxUrl = `${RXNORM_BASE}/approximateTerm.json?term=${encodeURIComponent(clean)}&maxEntries=${limit}`;

  try {
    const [drugsRes, spellRes, approxRes, displayTerms] = await Promise.all([
      fetchRxJson(drugsUrl, fetchImpl, timeoutMs).then((v) => ({ status: 'fulfilled', value: v }), (e) => ({ status: 'rejected', reason: e })),
      fetchRxJson(spellUrl, fetchImpl, timeoutMs).then((v) => ({ status: 'fulfilled', value: v }), (e) => ({ status: 'rejected', reason: e })),
      fetchRxJson(approxUrl, fetchImpl, timeoutMs).then((v) => ({ status: 'fulfilled', value: v }), (e) => ({ status: 'rejected', reason: e })),
      getRxNormDisplayTerms(fetchImpl, timeoutMs),
    ]);

    const rawConcepts = [];
    const seenRxCui = new Set();

    const pushConcept = (concept, fallbackIngredient = null, rankHint = 0) => {
      if (!concept?.name) return;
      const id = concept.rxcui ? String(concept.rxcui) : concept.name.toLowerCase();
      if (seenRxCui.has(id)) return;
      seenRxCui.add(id);
      const parsed = parseRxNormConcept(concept, fallbackIngredient);
      if (parsed) {
        const comboPenalty = isPackOrCombo(concept.name, fallbackIngredient || clean) ? -18 : 0;
        rawConcepts.push({ ...parsed, rankHint: rankHint + comboPenalty });
      }
    };

    const collectDrugsGroups = (groups, baseIngredient = null) => {
      for (const group of Array.isArray(groups) ? groups : []) {
        const tty = String(group?.tty ?? '').toUpperCase();
        const concepts = Array.isArray(group?.conceptProperties) ? group.conceptProperties : [];
        const sortedConcepts = [...concepts].sort((a, b) => {
          const aCombo = isPackOrCombo(a?.name, baseIngredient || clean) ? 1 : 0;
          const bCombo = isPackOrCombo(b?.name, baseIngredient || clean) ? 1 : 0;
          if (aCombo !== bCombo) return aCombo - bCombo;
          const aTab = /tablet|capsule/i.test(a?.name ?? '') ? 0 : 1;
          const bTab = /tablet|capsule/i.test(b?.name ?? '') ? 0 : 1;
          return aTab - bTab;
        });
        const priority = tty === 'SBD' ? 32 : tty === 'SCD' ? 28 : 16;
        for (const c of sortedConcepts.slice(0, 5)) {
          pushConcept({ ...c, tty }, baseIngredient, priority);
        }
      }
    };

    // 1) نتائج drugs.json المباشرة (تحمل التركيز والشكل والاسم التجاري والعلمي)
    if (drugsRes.status === 'fulfilled') {
      collectDrugsGroups(drugsRes.value?.drugGroup?.conceptGroup, null);
    }

    // 2) مطابقة البداية الجزئية عبر فهرس displaynames الرسمي (مثل simv -> simvastatin)
    const displayHits = matchDisplayPrefix(displayTerms, clean, 4);
    if (rawConcepts.length < 4 && displayHits.length > 0) {
      const topTerm = displayHits[0];
      if (topTerm.toLowerCase() !== clean.toLowerCase()) {
        try {
          const hitDrugs = await fetchRxJson(
            `${RXNORM_BASE}/drugs.json?name=${encodeURIComponent(topTerm)}`,
            fetchImpl,
            timeoutMs,
          );
          collectDrugsGroups(hitDrugs?.drugGroup?.conceptGroup, topTerm);
        } catch {
          // تجاهل
        }
      }
      for (const hit of displayHits) {
        pushConcept({ rxcui: null, name: hit, tty: 'IN' }, hit, 22);
      }
    }

    // 3) في حال قلة النتائج المباشرة (مثل خطأ إملائي أو كتابة جزئية)، نستفيد من spellingsuggestions
    const spellingSuggestions =
      spellRes.status === 'fulfilled'
        ? spellRes.value?.suggestionGroup?.suggestionList?.suggestion ?? []
        : [];
    const firstSpell = Array.isArray(spellingSuggestions) && spellingSuggestions[0]
      ? String(spellingSuggestions[0]).trim()
      : null;

    if (rawConcepts.length < 3 && firstSpell && firstSpell.toLowerCase() !== clean.toLowerCase()) {
      try {
        const correctedDrugs = await fetchRxJson(
          `${RXNORM_BASE}/drugs.json?name=${encodeURIComponent(firstSpell)}`,
          fetchImpl,
          timeoutMs,
        );
        collectDrugsGroups(correctedDrugs?.drugGroup?.conceptGroup, firstSpell);
      } catch {
        // تجاهل فشل الاستعلام التصحيحي الإضافي
      }
    }

    // 4) نتائج approximateTerm (لتغطية البدايات الجزئية أو التطابق التقريبي)
    if (rawConcepts.length < limit && approxRes.status === 'fulfilled') {
      const candidates = approxRes.value?.approximateGroup?.candidate ?? [];
      if (Array.isArray(candidates) && candidates.length > 0) {
        const resolved = await resolveApproxIds(candidates, clean, fetchImpl, timeoutMs, 5);
        for (const prop of resolved) {
          pushConcept(prop, firstSpell || prop.name, 18);
        }
      }
    }

    rawConcepts.sort((a, b) => (b.rankHint ?? 0) - (a.rankHint ?? 0));

    const anyFulfilled =
      drugsRes.status === 'fulfilled' || spellRes.status === 'fulfilled' || approxRes.status === 'fulfilled';

    const payload = {
      ok: anyFulfilled,
      items: rawConcepts.slice(0, limit),
      sourceUrl: drugsUrl,
      correctedSpelling: firstSpell,
    };

    if (fetchImpl === fetch && anyFulfilled) {
      setBoundedCache(cacheKey, payload);
    }
    return payload;
  } catch {
    return { ok: false, items: [], sourceUrl: drugsUrl, correctedSpelling: null };
  }
}

async function queryPharmacyInventory(query, bilingualMatches, { admin, columns, profile, limit = 8 }) {
  if (!admin || !columns?.tables?.medicines) return [];
  const cols = columns.medicines;
  if (!cols.name && !cols.scientificName && !cols.barcode) return [];

  const sanitized = sanitizePostgrest(query);
  const terms = new Set();
  if (sanitized) terms.add(sanitized);

  for (const match of bilingualMatches.slice(0, 4)) {
    const en = sanitizePostgrest(match.inn);
    if (en) terms.add(en);
    for (const ar of match.arabicTerms.slice(0, 2)) {
      const cleanAr = sanitizePostgrest(ar);
      if (cleanAr) terms.add(cleanAr);
    }
  }

  if (terms.size === 0) return [];

  const searchableCols = [cols.name, cols.scientificName, cols.barcode].filter(Boolean);
  const filters = [];
  for (const term of Array.from(terms).slice(0, 6)) {
    for (const col of searchableCols) {
      filters.push(`${col}.ilike.%${term}%`);
    }
  }

  let dbQuery = admin.from('medicines').select('*').limit(40);
  dbQuery = scopeToPharmacy(dbQuery, columns, 'medicines', profile);
  if (cols.isActive) dbQuery = dbQuery.eq(cols.isActive, true);
  if (filters.length > 0) {
    dbQuery = dbQuery.or(filters.join(','));
  }
  if (cols.name) dbQuery = dbQuery.order(cols.name, { ascending: true });

  const { data, error } = await dbQuery;
  if (error || !Array.isArray(data)) return [];

  return data.slice(0, limit).map((row) => shapeMedicine(row, cols));
}

function scoreMatch(text, query) {
  const a = normalizeArabicText(text);
  const b = normalizeArabicText(query);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (a.startsWith(b)) return 85;
  if (a.includes(b)) return 65;
  return 25;
}

/**
 * نقطة الدخول الرئيسية للإكمال التلقائي للأدوية.
 */
export async function searchDrugAutocomplete(rawQuery, options = {}) {
  const query = String(rawQuery ?? '').trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!query) {
    return {
      query: '',
      suggestions: [],
      meta: { total: 0, inventoryCount: 0, rxnormCount: 0, rxnormStatus: 'idle' },
    };
  }

  const maxResults = Math.min(Math.max(Number(options.maxResults ?? 10) || 10, 1), 20);
  const fetchImpl = options.fetchImpl ?? fetch;
  const rxnormTimeoutMs = options.rxnormTimeoutMs ?? 3500;

  const isPureDigits = /^\d+$/.test(query);
  const hasArabic = /[\u0600-\u06FF]/.test(query);
  const hasLatin = /[A-Za-z]/.test(query);

  // 1) مطابقة القاموس الثنائي (عربي ↔ علمي INN)
  const bilingualMatches = isPureDigits ? [] : matchArabicDrugTerms(query, 8);
  const innToArabic = new Map();
  for (const m of bilingualMatches) {
    innToArabic.set(m.inn.toLowerCase(), m.primaryArabic);
  }

  // 2) تحضير استعلامات RxNorm الحقيقية (للإنجليزية مباشرةً أو عبر الاسم العلمي المطابق للعربية/الاختصار)
  const rxnormTerms = [];
  if (!isPureDigits) {
    if (hasLatin && query.length >= 2) {
      rxnormTerms.push(query);
    }
    if (hasArabic || (hasLatin && query.length >= 2)) {
      for (const m of bilingualMatches.slice(0, 2)) {
        const primaryToken = m.inn.split(/\s+/)[0];
        if (primaryToken && !rxnormTerms.some((t) => t.toLowerCase() === primaryToken.toLowerCase())) {
          rxnormTerms.push(primaryToken);
        }
      }
    }
  }

  // 3) تنفيذ البحث في مخزون الصيدلية و RxNorm بالتوازي
  const [inventoryRows, ...rxResults] = await Promise.all([
    queryPharmacyInventory(query, bilingualMatches, {
      admin: options.admin,
      columns: options.columns,
      profile: options.profile,
      limit: maxResults,
    }),
    ...rxnormTerms.map((term) =>
      queryRxNormSuggestions(term, { fetchImpl, timeoutMs: rxnormTimeoutMs, limit: 8 }),
    ),
  ]);

  const merged = [];
  const seenKeys = new Set();

  const makeDedupeKey = (tradeName, scientificName, strength) => {
    const t = String(tradeName ?? '').trim().toLowerCase();
    const s = String(scientificName ?? '').trim().toLowerCase();
    const st = String(strength ?? '').trim().toLowerCase();
    return `${t}|${s}|${st}`;
  };

  // أ) أولوية لأدوية مخزون الصيدلية الحقيقي
  for (const med of inventoryRows) {
    const tradeName = med.name;
    const scientificName = med.scientificName || null;
    const strength = med.strength || extractStrength(med.name) || null;
    const dosageForm = formatFormLabel(med.form || extractDosageForm(med.name));
    const arabicMatch = scientificName ? innToArabic.get(scientificName.toLowerCase()) : null;
    const key = makeDedupeKey(tradeName, scientificName, strength);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const matchBoost = Math.max(
      scoreMatch(tradeName, query),
      scoreMatch(scientificName, query),
      med.barcode && String(med.barcode) === query ? 110 : 0,
    );

    merged.push({
      id: `inv:${med.id}`,
      medicineId: med.id,
      tradeName,
      scientificName,
      activeIngredient: scientificName,
      strength,
      dosageForm,
      arabicName: /[\u0600-\u06FF]/.test(tradeName) ? tradeName : arabicMatch || null,
      rxcui: null,
      inInventory: true,
      source: 'inventory',
      sourceLabel: 'من مخزون الصيدلية',
      _score: 200 + matchBoost,
    });
  }

  // ب) نتائج RxNorm الموثقة
  let rxnormReachable = rxnormTerms.length === 0 ? null : false;
  let rxnormCount = 0;

  for (let i = 0; i < rxResults.length; i += 1) {
    const rxRes = rxResults[i];
    if (rxRes?.ok) rxnormReachable = true;
    const sourceArabic = hasArabic ? bilingualMatches[i]?.primaryArabic ?? null : null;

    for (const item of rxRes?.items ?? []) {
      const key = makeDedupeKey(item.tradeName, item.scientificName, item.strength);
      const sciKey = String(item.scientificName ?? '').trim().toLowerCase();
      const matchedArabic =
        sourceArabic || innToArabic.get(sciKey) || null;

      if (seenKeys.has(key)) {
        // إثراء عنصر المخزون برقم RxCUI إن تطابق
        const existing = merged.find(
          (m) => makeDedupeKey(m.tradeName, m.scientificName, m.strength) === key,
        );
        if (existing && !existing.rxcui && item.rxcui) {
          existing.rxcui = item.rxcui;
        }
        continue;
      }

      seenKeys.add(key);
      rxnormCount += 1;

      const textScore = Math.max(
        scoreMatch(item.tradeName, query),
        scoreMatch(item.scientificName, query),
        hasArabic && matchedArabic ? 82 : 0,
      );

      merged.push({
        id: `rx:${item.rxcui ?? key}`,
        medicineId: null,
        tradeName: item.tradeName,
        scientificName: item.scientificName,
        activeIngredient: item.activeIngredient,
        strength: item.strength,
        dosageForm: item.dosageForm,
        arabicName: matchedArabic,
        rxcui: item.rxcui,
        inInventory: false,
        source: 'rxnorm',
        sourceLabel: 'RxNorm',
        _score: 100 + (item.rankHint ?? 20) + textScore,
      });
    }
  }

  // ج) إذا لم يعد RxNorm نتائج لاسم عربي موجود فعليًا في القاموس العلمي المعتمد (مثل بحث بحرف واحد أو تعذر الشبكة)،
  // نعرض التطابق العربي↔العلمي المعتمد في القاموس دون اختلاق أي تركيز أو اسم تجاري غير حقيقي.
  for (const match of bilingualMatches) {
    const alreadyCovered = merged.some(
      (item) =>
        String(item.scientificName ?? '').toLowerCase() === match.inn.toLowerCase() ||
        String(item.activeIngredient ?? '').toLowerCase() === match.inn.toLowerCase(),
    );
    if (alreadyCovered) continue;

    const formattedInn = match.inn.replace(/\b\w/g, (ch) => ch.toUpperCase());
    const key = makeDedupeKey(match.primaryArabic, formattedInn, null);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    merged.push({
      id: `bi:${match.inn}`,
      medicineId: null,
      tradeName: match.primaryArabic,
      scientificName: formattedInn,
      activeIngredient: formattedInn,
      strength: null,
      dosageForm: null,
      arabicName: match.primaryArabic,
      rxcui: null,
      inInventory: false,
      source: 'bilingual_inn',
      sourceLabel: 'مرجع عربي ↔ علمي',
      _score: 90 + match.score,
    });
  }

  merged.sort((a, b) => b._score - a._score || String(a.tradeName).localeCompare(String(b.tradeName)));

  const suggestions = merged.slice(0, maxResults).map(({ _score, ...clean }) => clean);

  return {
    query,
    suggestions,
    meta: {
      total: suggestions.length,
      inventoryCount: inventoryRows.length,
      rxnormCount,
      rxnormStatus: rxnormReachable === null ? 'skipped' : rxnormReachable ? 'ok' : 'unavailable',
    },
  };
}
