import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { classificationMeta, formatDrugDisplay, formatSeverity } from '../labels.js';
import DrugAutocompleteInput from './DrugAutocompleteInput.jsx';

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function safeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function sourceStatusBadge(src) {
  if (src?.status === 'connected') return { label: 'متصل', className: 'badge' };
  if (src?.status === 'partial') return { label: 'متذبذب', className: 'badge badge-warn' };
  if (src?.status === 'degraded') return { label: 'متعثر', className: 'badge badge-danger' };
  return { label: 'جاهز', className: 'badge badge-muted' };
}

function stepBadgeClass(status) {
  if (status === 'matched' || status === 'executed') return 'badge';
  if (status === 'error') return 'badge badge-danger';
  if (status === 'partial') return 'badge badge-warn';
  return 'badge badge-muted';
}

function stepStatusLabel(status) {
  if (status === 'matched') return 'طابق';
  if (status === 'executed') return 'نُفّذ';
  if (status === 'partial') return 'جزئي';
  if (status === 'error') return 'تعذر';
  if (status === 'miss' || status === 'no_new_data') return 'بلا نتيجة';
  return status || '—';
}

const QUICK_PRESETS = [
  { label: 'Simvastatin × Clarithromycin', drugA: 'Simvastatin', drugB: 'Clarithromycin' },
  { label: 'Warfarin × Aspirin', drugA: 'Warfarin', drugB: 'Aspirin' },
  { label: 'Metformin (فحص دواء واحد)', drugA: 'Metformin', drugB: '' },
];

function verdictCardClass(code) {
  if (code === 'documented_interaction' || code === 'source_access_failed') return 'verdict-card verdict-danger result-reveal';
  if (code === 'source_conflict' || code === 'documented_warning') return 'verdict-card verdict-warn result-reveal';
  return 'verdict-card verdict-muted result-reveal';
}

function ResearchTraceBlock({ trace }) {
  if (!trace) return null;
  const plan = trace.plan;
  const rounds = trace.rounds ?? [];

  return (
    <details className="tech-details" style={{ marginTop: '0.25rem' }}>
      <summary className="details-summary-row small" style={{ color: 'var(--accent-dark)' }}>
        <span>
          خطوات البحث والتفكير التشغيلي ({trace.roundsExecuted ?? rounds.length} جولة • {trace.totalDurationMs ?? 0} مللي ثانية
          {trace.reSearchTriggered ? ' • أُعيد البحث تلقائيًا' : ''})
        </span>
        <span className="details-chevron" aria-hidden="true">▾</span>
      </summary>

      <div className="grid" style={{ gap: '0.5rem', marginTop: '0.6rem' }}>
        {plan && (
          <div className="live-feed-item">
            <div className="live-feed-meta">
              <span className="badge">خطة البحث</span>
              <span className="badge badge-muted">{plan.languageProfile?.label ?? '—'}</span>
              <span className="badge badge-muted">الحد الأقصى: {plan.maxRounds} جولات</span>
              <span className="badge badge-muted">البحث الإضافي: {plan.webSearchStatusLabel ?? 'غير مُعد'}</span>
            </div>
            <p className="small" style={{ margin: '0.25rem 0 0' }}>{plan.goal}</p>
            {Array.isArray(plan.plannedTools) && plan.plannedTools.length > 0 && (
              <div className="muted small" style={{ marginTop: '0.25rem' }}>
                الأدوات المختارة: {plan.plannedTools.map((t) => t.name).join(' ← ')}
              </div>
            )}
          </div>
        )}

        {trace.reSearchTriggered && Array.isArray(trace.reSearchReasons) && trace.reSearchReasons.length > 0 && (
          <div className="alert alert-warn" style={{ margin: 0, padding: '0.5rem 0.75rem' }}>
            <strong>سبب إعادة البحث:</strong> {trace.reSearchReasons.join(' • ')}
          </div>
        )}

        {rounds.map((r) => (
          <div key={r.round} className="live-feed-item">
            <div className="live-feed-meta">
              <span className="badge">الجولة {r.round}</span>
              <strong className="small">{r.phase}</strong>
              <span className="muted small">{r.durationMs ?? 0} مللي ثانية</span>
            </div>
            {r.reason && <p className="muted small" style={{ margin: '0.2rem 0' }}>{r.reason}</p>}
            <div className="grid" style={{ gap: '0.3rem', marginTop: '0.3rem' }}>
              {(r.steps ?? []).map((step, sIdx) => (
                <div key={sIdx} className="small" style={{ display: 'flex', gap: '0.45rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <span className={stepBadgeClass(step.status)}>{stepStatusLabel(step.status)}</span>
                  <strong>{step.tool}:</strong>
                  <span>{step.detail}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function EvidenceItemCard({ ev }) {
  const safeUrl = safeExternalUrl(ev.sourceUrl);
  const sev = ev.severity ? formatSeverity(ev.severity) : null;
  return (
    <div className="live-feed-item">
      <div className="live-feed-meta">
        <span className="badge">{ev.sourceName}</span>
        {sev && <span className={sev.badgeClass}>{sev.label}</span>}
        {ev.direction === 'negated' && <span className="badge badge-muted">ينفي التداخل</span>}
        {ev.direction === 'warning' && <span className="badge badge-warn">تنبيه / اشتباه تكرار</span>}
        {ev.publishedDate && <span className="muted small">تاريخ المصدر: {ev.publishedDate}</span>}
        {ev.issuer && <span className="muted small">{ev.issuer}</span>}
        {safeUrl && (
          <a
            href={safeUrl}
            target="_blank"
            rel="noreferrer"
            className="small"
            style={{ color: 'var(--accent-dark)', textDecoration: 'underline', fontWeight: 600 }}
          >
            فتح المصدر الأصلي
          </a>
        )}
      </div>
      <p className="small" dir="auto" style={{ margin: '0.25rem 0 0' }}>
        {ev.originalText}
      </p>
    </div>
  );
}

function pairLookupKey(itemA, itemB) {
  const idA = itemA?.id != null ? String(itemA.id) : null;
  const idB = itemB?.id != null ? String(itemB.id) : null;
  if (idA && idB) return [idA, idB].sort().join('::');
  const nA = String(itemA?.primaryIngredient || itemA?.scientificName || itemA?.name || '').trim().toLowerCase();
  const nB = String(itemB?.primaryIngredient || itemB?.scientificName || itemB?.name || '').trim().toLowerCase();
  return [nA, nB].sort().join('::');
}

export default function SafetyResearchPanel({
  token,
  canRun = false,
  safetyConflicts = [],
  onSafetyStatusChange = null,
}) {
  const [status, setStatus] = useState(null);
  const [drugA, setDrugA] = useState('Simvastatin');
  const [drugB, setDrugB] = useState('Clarithromycin');
  const [selectedDrugA, setSelectedDrugA] = useState(null);
  const [selectedDrugB, setSelectedDrugB] = useState(null);
  const [checkResult, setCheckResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [inventoryBusy, setInventoryBusy] = useState(false);
  const [probeBusy, setProbeBusy] = useState(false);
  const [statusLoading, setStatusLoading] = useState(true);
  const [error, setError] = useState(null);

  // فلاتر وفرز جدول سلامة المخزون الموحّد
  const [searchTerm, setSearchTerm] = useState('');
  const [groupFilter, setGroupFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [sortBy, setSortBy] = useState('severity');
  const [expandedRowKey, setExpandedRowKey] = useState(null);

  const loadStatus = useCallback(async ({ probe = false } = {}) => {
    if (!token) return;
    setStatusLoading(true);
    try {
      const data = await api.safetyStatus(token, { probe });
      setStatus(data);
      onSafetyStatusChange?.(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setStatusLoading(false);
    }
  }, [token, onSafetyStatusChange]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  async function runCheck(firstDrug, secondDrug) {
    const a = (firstDrug ?? drugA).trim();
    const b = (secondDrug ?? drugB).trim();
    if (!token || !canRun || !a) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.runSafetyCheck(token, {
        drugA: a,
        drugB: b || undefined,
      });
      setCheckResult(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handlePairCheck(event) {
    event.preventDefault();
    await runCheck();
  }

  async function handlePreset(preset) {
    setDrugA(preset.drugA);
    setDrugB(preset.drugB);
    setSelectedDrugA(null);
    setSelectedDrugB(null);
    if (canRun && !busy) {
      await runCheck(preset.drugA, preset.drugB);
    }
  }

  async function handleInventoryResearch() {
    if (!token || !canRun) return;
    setInventoryBusy(true);
    setError(null);
    try {
      const res = await api.runSafetyCheck(token, { fullScan: true });
      if (res?.safety) {
        setStatus(res.safety);
        onSafetyStatusChange?.(res.safety);
      } else {
        await loadStatus();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setInventoryBusy(false);
    }
  }

  async function handleProbeSearchEngines() {
    if (!token) return;
    setProbeBusy(true);
    setError(null);
    try {
      await loadStatus({ probe: true });
    } finally {
      setProbeBusy(false);
    }
  }

  const worker = status?.worker;
  const telemetry = status?.telemetry;
  const pharmacy = status?.pharmacy;
  const pairFindings = pharmacy?.pairFindings ?? [];
  const medicineWarnings = pharmacy?.medicineWarnings ?? [];
  const searchEngine = telemetry?.searchEngine ?? {};
  const searchEngineConfigured = Boolean(searchEngine.configured);

  // دمج وتوحيد نتائج المصادر الرسمية مع تعارضات المخزون المحلية في جدول واحد خالٍ من التكرار
  const unifiedRows = useMemo(() => {
    const mergedMap = new Map();

    for (const item of pairFindings) {
      const key = item.inventoryPairKey || pairLookupKey(item.medicineA, item.medicineB) || item.pairKey;
      const medA = formatDrugDisplay(item.medicineA);
      const medB = formatDrugDisplay(item.medicineB);
      const classCode = item.classification?.code ?? 'no_interaction_found';
      const classMeta = classificationMeta(classCode);
      const sevInfo = formatSeverity(item.documentedSeverity);

      mergedMap.set(key, {
        key,
        medA,
        medB,
        classificationCode: classCode,
        classificationLabel: item.classification?.label ?? classMeta.groupLabel,
        classMeta,
        sevInfo,
        summary: item.arabicSummary || '—',
        evidences: item.evidences ?? [],
        clinicalWarnings: item.clinicalWarnings ?? [],
        researchTrace: item.researchTrace ?? null,
        localRule: null,
        hasOfficialResearch: true,
        hasLocalConflict: (item.evidenceGroups?.local?.length ?? 0) > 0,
      });
    }

    for (const conflict of safetyConflicts) {
      const key = conflict.pairKey || pairLookupKey(conflict.medicineA, conflict.medicineB);
      const existing = mergedMap.get(key);
      const conflictSev = formatSeverity(conflict.severity);

      if (existing) {
        existing.hasLocalConflict = true;
        existing.localRule = conflict;
        if (!existing.sevInfo.specified || conflictSev.weight < existing.sevInfo.weight) {
          existing.sevInfo = conflictSev;
        }
        if (existing.classificationCode === 'no_interaction_found' || existing.classificationCode === 'insufficient_information') {
          existing.classificationCode = 'documented_interaction';
          existing.classificationLabel = 'مسجّل في قاعدة الصيدلية المحلية';
          existing.classMeta = classificationMeta('documented_interaction');
        }
        if (conflict.description && !existing.summary.includes(conflict.description)) {
          existing.summary = `${existing.summary} | سجل الصيدلية: ${conflict.description}`;
        }
      } else {
        const medA = formatDrugDisplay(conflict.medicineA);
        const medB = formatDrugDisplay(conflict.medicineB);
        const classMeta = classificationMeta('documented_interaction');
        mergedMap.set(key, {
          key,
          medA,
          medB,
          classificationCode: 'local_recorded_interaction',
          classificationLabel: 'تداخل مسجّل في جدول الصيدلية',
          classMeta,
          sevInfo: conflictSev,
          summary: conflict.description || `${conflict.drugA ?? medA.primary} × ${conflict.drugB ?? medB.primary}`,
          evidences: [
            {
              sourceName: conflict.source || 'قاعدة الصيدلية (drug_interactions)',
              severity: conflict.severity,
              originalText: conflict.description || `${conflict.drugA} + ${conflict.drugB}`,
            },
          ],
          clinicalWarnings: [],
          researchTrace: null,
          localRule: conflict,
          hasOfficialResearch: false,
          hasLocalConflict: true,
        });
      }
    }

    return [...mergedMap.values()];
  }, [pairFindings, safetyConflicts]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = unifiedRows.filter((row) => {
      if (q) {
        const haystack = [
          row.medA.unified,
          row.medB.unified,
          row.summary,
          row.classificationLabel,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (groupFilter !== 'all' && row.classMeta.group !== groupFilter) {
        return false;
      }
      if (severityFilter !== 'all' && row.sevInfo.tier !== severityFilter) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'severity') {
        const sevDiff = a.sevInfo.weight - b.sevInfo.weight;
        if (sevDiff !== 0) return sevDiff;
        const rankDiff = a.classMeta.rank - b.classMeta.rank;
        if (rankDiff !== 0) return rankDiff;
      } else if (sortBy === 'classification') {
        const rankDiff = a.classMeta.rank - b.classMeta.rank;
        if (rankDiff !== 0) return rankDiff;
        const sevDiff = a.sevInfo.weight - b.sevInfo.weight;
        if (sevDiff !== 0) return sevDiff;
      }
      return a.medA.primary.localeCompare(b.medA.primary, 'ar');
    });

    return list;
  }, [unifiedRows, searchTerm, groupFilter, severityFilter, sortBy]);

  const result = checkResult?.result;
  const resultClassMeta = classificationMeta(result?.classification?.code);
  const resultSeverity = formatSeverity(result?.documentedSeverity);
  const evidenceGroups = result?.evidenceGroups;
  const officialList = evidenceGroups
    ? [...(evidenceGroups.official ?? []), ...(evidenceGroups.local ?? [])]
    : (result?.evidences ?? []).filter((e) => e.sourceName !== 'PubMed');
  const literatureList = evidenceGroups
    ? (evidenceGroups.literature ?? [])
    : (result?.evidences ?? []).filter((e) => e.sourceName === 'PubMed');
  const webList = evidenceGroups?.webSearch ?? result?.webSearchResults ?? [];

  return (
    <section className="card" id="safety-research">
      <div className="card-head">
        <div>
          <h2 className="section-title">فحص سلامة الأدوية والتداخلات الدوائية</h2>
          <p className="muted small" style={{ margin: 0 }}>
            {searchEngineConfigured
              ? 'فحص عبر المراجع الطبية الرسمية (RxNorm وopenFDA وDailyMed وPubMed) ومحرك البحث الإضافي.'
              : 'فحص عبر المراجع الطبية الرسمية المدمجة (RxNorm وopenFDA وDailyMed وPubMed) وقاعدة الصيدلية المحلية.'}
          </p>
        </div>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <span className={worker?.active ? 'badge' : 'badge badge-muted'}>
            {worker?.statusLabel ?? 'بانتظار التحميل'}
          </span>
          {searchEngineConfigured && (
            <button
              className="btn btn-soft btn-sm"
              type="button"
              onClick={handleProbeSearchEngines}
              disabled={probeBusy}
            >
              {probeBusy ? 'جارٍ الاختبار…' : 'اختبار اتصال OpenSERP/SearXNG'}
            </button>
          )}
          <button
            className="btn btn-soft btn-sm"
            type="button"
            onClick={handleInventoryResearch}
            disabled={!canRun || inventoryBusy}
          >
            {inventoryBusy ? 'جارٍ فحص المخزون…' : 'فحص مصادر أدوية المخزون الآن'}
          </button>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadStatus()}>
            إعادة المحاولة
          </button>
        </div>
      )}

      {statusLoading && !status && (
        <div className="researching-banner" role="status" aria-live="polite" style={{ marginBottom: '0.9rem' }}>
          <div className="spinner" aria-hidden="true" />
          <span className="small">جارٍ تحميل حالة المصادر الطبية ونتائج فحص السلامة…</span>
        </div>
      )}

      <div className="grid grid-3" style={{ marginBottom: '1rem' }}>
        <div className="stat">
          <span>حالة الباحث الخلفي</span>
          <strong style={{ fontSize: '0.96rem' }}>
            {worker?.running ? 'يفحص المصادر الآن…' : worker?.active ? 'يعمل تلقائيًا على الخادم' : 'متوقف'}
          </strong>
          <span className="hint">آخر فحص: {formatDateTime(pharmacy?.lastCheckedAt || worker?.lastRunAt)}</span>
        </div>

        <div className="stat">
          <span>محركات البحث الإضافية (OpenSERP / SearXNG)</span>
          <strong style={{ fontSize: '0.96rem' }}>
            {searchEngineConfigured ? (searchEngine.statusLabel ?? 'مُعد') : 'غير مُعد (معطّل)'}
          </strong>
          <span className="hint">
            {searchEngineConfigured
              ? `OpenSERP: ${searchEngine.primary?.statusLabel ?? 'غير مُعد'} • SearXNG: ${searchEngine.fallback?.statusLabel ?? 'غير مُعد'}`
              : 'المتغيران OPENSERP_URL وSEARXNG_URL غير مضبوطين — يُعتمد على المصادر الرسمية فقط'}
          </span>
        </div>

        <div className="stat">
          <span>تغطية وإحصاءات الفحص الخلفي</span>
          <strong style={{ fontSize: '0.96rem' }}>
            نجح {worker?.stats?.succeededChecks ?? 0} • تعذر {worker?.stats?.failedChecks ?? 0}
          </strong>
          <span className="hint">
            أزواج مفحوصة: {pharmacy?.totalPairFindings ?? pairFindings.length} • تحذيرات فردية: {pharmacy?.singleMedicineWarningsCount ?? 0}
          </span>
        </div>
      </div>

      {telemetry?.officialSources?.length > 0 && (
        <div className="sources-health-grid" role="region" aria-label="حالة المصادر الطبية ومحركات البحث">
          {telemetry.officialSources.map((src) => {
            const st = sourceStatusBadge(src);
            const titleDetails = [
              src.name,
              `ناجح: ${src.successes ?? 0}`,
              `متعثر: ${src.failures ?? 0}`,
              src.lastError ? `آخر خطأ: ${src.lastError}` : null,
            ]
              .filter(Boolean)
              .join(' | ');
            return (
              <div key={src.id} className="source-health-card" title={titleDetails}>
                <div>
                  <span className="source-health-name">{src.name}</span>
                  {(src.successes > 0 || src.failures > 0) && (
                    <div className="hint tabular-num">
                      {src.successes ?? 0} ناجح • {src.failures ?? 0} متعثر
                    </div>
                  )}
                </div>
                <span className={st.className}>{st.label}</span>
              </div>
            );
          })}
          <div className="source-health-card">
            <span className="source-health-name">OpenSERP</span>
            <span
              className={
                searchEngine.primary?.status === 'connected'
                  ? 'badge'
                  : searchEngine.primary?.status === 'unreachable'
                    ? 'badge badge-danger'
                    : searchEngine.primary?.status === 'configured_untested'
                      ? 'badge badge-warn'
                      : 'badge badge-muted'
              }
            >
              {searchEngine.primary?.configured ? searchEngine.primary.statusLabel : 'غير مُعد (معطّل)'}
            </span>
          </div>
          <div className="source-health-card">
            <span className="source-health-name">SearXNG</span>
            <span
              className={
                searchEngine.fallback?.status === 'connected'
                  ? 'badge'
                  : searchEngine.fallback?.status === 'unreachable'
                    ? 'badge badge-danger'
                    : searchEngine.fallback?.status === 'configured_untested'
                      ? 'badge badge-warn'
                      : 'badge badge-muted'
              }
            >
              {searchEngine.fallback?.configured ? searchEngine.fallback.statusLabel : 'غير مُعد (معطّل)'}
            </span>
          </div>
          {(telemetry.excludedSources ?? []).map((ex) => (
            <div key={ex.id} className="source-health-card" title={ex.reason}>
              <span className="source-health-name">{ex.name}</span>
              <span className="badge badge-muted">مستبعد</span>
            </div>
          ))}
        </div>
      )}

      {/* دليل التمييز السريري الثلاثي الواضح */}
      <div className="clinical-legend" aria-label="دليل التمييز بين نتائج التداخل">
        <span className="legend-item">
          <span className="badge badge-danger">تداخل موثق</span>
          <span className="small muted">مؤكد في نشرة رسمية أو سجل تداخلات معتمد</span>
        </span>
        <span className="legend-item">
          <span className="badge badge-warn">اشتباه / تعارض / تحذير</span>
          <span className="small muted">تعارض بين المصادر أو تطابق مادة فعالة يتطلب مراجعة</span>
        </span>
        <span className="legend-item">
          <span className="badge badge-muted">عدم العثور على معلومات</span>
          <span className="small muted">لا يثبت الأمان السريري؛ يلزم التحقق المهني قبل الصرف</span>
        </span>
      </div>

      <div style={{ marginBottom: '0.85rem' }}>
        <span className="hint" style={{ display: 'block', marginBottom: '0.4rem' }}>
          أمثلة سريعة للتجربة الفورية (نقرة واحدة):
        </span>
        <div className="pill-list">
          {QUICK_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="chip-btn"
              onClick={() => handlePreset(preset)}
              disabled={!canRun || busy}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <form className="safety-search-form" onSubmit={handlePairCheck}>
        <div className="field">
          <label htmlFor="safety-drug-a">الدواء الأول (عربي أو إنجليزي)</label>
          <DrugAutocompleteInput
            id="safety-drug-a"
            token={token}
            value={drugA}
            onChange={(val) => {
              setDrugA(val);
              setSelectedDrugA(null);
            }}
            onSelectSuggestion={(item) => {
              setDrugA(item.tradeName || item.scientificName || '');
              setSelectedDrugA(item);
            }}
            placeholder="مثال: Simvastatin أو سيمفاستاتين أو Zocor"
            disabled={!canRun || busy}
            required
          />
          {selectedDrugA && (selectedDrugA.scientificName || selectedDrugA.activeIngredient || selectedDrugA.strength || selectedDrugA.dosageForm) && (
            <div className="selected-drug-chip" aria-label="بيانات الدواء الأول المختار">
              {selectedDrugA.scientificName && (
                <span>
                  العلمي: <strong dir="auto">{selectedDrugA.scientificName}</strong>
                </span>
              )}
              {selectedDrugA.activeIngredient && (
                <span>
                  المادة الفعالة: <strong dir="auto">{selectedDrugA.activeIngredient}</strong>
                </span>
              )}
              {selectedDrugA.strength && (
                <span>
                  التركيز: <strong dir="ltr">{selectedDrugA.strength}</strong>
                </span>
              )}
              {selectedDrugA.dosageForm && <span>الشكل: {selectedDrugA.dosageForm}</span>}
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="safety-drug-b">الدواء الثاني (اختياري لفحص التداخل)</label>
          <DrugAutocompleteInput
            id="safety-drug-b"
            token={token}
            value={drugB}
            onChange={(val) => {
              setDrugB(val);
              setSelectedDrugB(null);
            }}
            onSelectSuggestion={(item) => {
              setDrugB(item.tradeName || item.scientificName || '');
              setSelectedDrugB(item);
            }}
            placeholder="مثال: Clarithromycin أو كلاريثروميسين"
            disabled={!canRun || busy}
          />
          {selectedDrugB && (selectedDrugB.scientificName || selectedDrugB.activeIngredient || selectedDrugB.strength || selectedDrugB.dosageForm) && (
            <div className="selected-drug-chip" aria-label="بيانات الدواء الثاني المختار">
              {selectedDrugB.scientificName && (
                <span>
                  العلمي: <strong dir="auto">{selectedDrugB.scientificName}</strong>
                </span>
              )}
              {selectedDrugB.activeIngredient && (
                <span>
                  المادة الفعالة: <strong dir="auto">{selectedDrugB.activeIngredient}</strong>
                </span>
              )}
              {selectedDrugB.strength && (
                <span>
                  التركيز: <strong dir="ltr">{selectedDrugB.strength}</strong>
                </span>
              )}
              {selectedDrugB.dosageForm && <span>الشكل: {selectedDrugB.dosageForm}</span>}
            </div>
          )}
        </div>
        <div className="field safety-search-submit">
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn btn-primary" type="submit" disabled={!canRun || busy || !drugA.trim()}>
              {busy ? 'جارٍ التخطيط والبحث…' : 'بدء الفحص الدوائي'}
            </button>
            {(drugA || drugB) && (
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDrugA('');
                  setDrugB('');
                  setSelectedDrugA(null);
                  setSelectedDrugB(null);
                  setCheckResult(null);
                }}
              >
                مسح
              </button>
            )}
          </div>
        </div>
      </form>

      {(busy || inventoryBusy) && (
        <div className="researching-banner" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <div>
            <strong className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              {inventoryBusy ? 'جارٍ فحص أدوية المخزون عبر المصادر الطبية' : 'جارٍ الاستقصاء من المراجع الطبية الرسمية'}
              <span className="thinking-dots" aria-hidden="true">
                <span /><span /><span />
              </span>
            </strong>
            <span className="muted small" style={{ display: 'block' }}>
              يُطابق الاسم مع RxNorm، ثم يتحقق من النشرات الرسمية في openFDA وDailyMed والأبحاث في PubMed.
            </span>
          </div>
        </div>
      )}

      {result && !busy && (
        <div className={verdictCardClass(result.classification?.code)}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <strong style={{ fontSize: '1.05rem' }}>
              {checkResult.mode === 'pair'
                ? `${formatDrugDisplay(result.medicineA).unified} × ${formatDrugDisplay(result.medicineB).unified}`
                : formatDrugDisplay(result.medicine).unified}
            </strong>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <span className={resultClassMeta.badgeClass}>
                {result.classification?.label}
              </span>
              {checkResult.mode === 'pair' && (
                <span className={resultSeverity.badgeClass}>
                  الخطورة: {resultSeverity.label}
                </span>
              )}
            </div>
          </div>

          {checkResult.mode === 'pair' ? (
            <>
              <p style={{ margin: 0, fontWeight: 500 }}>{result.arabicSummary}</p>
              <div className="pill-list">
                <span className="pill">
                  المادة الفعالة 1: <strong style={{ marginInlineStart: '0.25rem' }}>{result.medicineA?.primaryIngredient ?? '—'}</strong>
                </span>
                <span className="pill">
                  المادة الفعالة 2: <strong style={{ marginInlineStart: '0.25rem' }}>{result.medicineB?.primaryIngredient ?? '—'}</strong>
                </span>
                <span className="pill">
                  التصنيف السريري: <strong style={{ marginInlineStart: '0.25rem' }}>{resultClassMeta.groupLabel}</strong>
                </span>
              </div>

              {officialList.length > 0 && (
                <details className="tech-details" open>
                  <summary className="details-summary-row small">
                    <span>1) الأدلة الطبية الرسمية وقاعدة الصيدلية ({officialList.length})</span>
                    <span className="details-chevron" aria-hidden="true">▾</span>
                  </summary>
                  <div className="grid" style={{ gap: '0.45rem', marginTop: '0.5rem' }}>
                    {officialList.map((ev, idx) => (
                      <EvidenceItemCard key={`off-${idx}`} ev={ev} />
                    ))}
                  </div>
                </details>
              )}

              {literatureList.length > 0 && (
                <details className="tech-details">
                  <summary className="details-summary-row small">
                    <span>2) الأبحاث العلمية المحكّمة — PubMed ({literatureList.length})</span>
                    <span className="details-chevron" aria-hidden="true">▾</span>
                  </summary>
                  <div className="grid" style={{ gap: '0.45rem', marginTop: '0.5rem' }}>
                    {literatureList.map((ev, idx) => (
                      <EvidenceItemCard key={`lit-${idx}`} ev={ev} />
                    ))}
                  </div>
                </details>
              )}

              {webList.length > 0 && (
                <details className="tech-details">
                  <summary className="details-summary-row small">
                    <span>3) نتائج محرك البحث الإضافي ({webList.length})</span>
                    <span className="details-chevron" aria-hidden="true">▾</span>
                  </summary>
                  <div className="grid" style={{ gap: '0.45rem', marginTop: '0.5rem' }}>
                    {webList.map((item, idx) => {
                      const safeItemUrl = safeExternalUrl(item.url);
                      return (
                        <div key={`web-${idx}`} className="live-feed-item">
                          <div className="live-feed-meta">
                            <span className={item.clinicallyCertified ? 'badge' : 'badge badge-warn'}>
                              {item.tierLabel}
                            </span>
                            <span className="badge badge-muted">{item.engine}</span>
                            {item.publishedDate && <span className="muted small">{item.publishedDate}</span>}
                            {safeItemUrl && (
                              <a
                                href={safeItemUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="small"
                                style={{ color: 'var(--accent-dark)', textDecoration: 'underline', fontWeight: 600 }}
                              >
                                فتح الصفحة الأصلية
                              </a>
                            )}
                          </div>
                          <p className="small" dir="auto" style={{ margin: '0.25rem 0 0' }}>
                            <strong>{item.pageTitle || item.title}</strong>
                            {(item.pageText || item.snippet) ? ` — ${(item.pageText || item.snippet).slice(0, 320)}` : ''}
                          </p>
                          {item.nonAuthoritativeNotice && (
                            <p className="muted small" style={{ margin: '0.2rem 0 0' }}>{item.nonAuthoritativeNotice}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}

              {result.clinicalWarnings?.length > 0 && (
                <details className="tech-details">
                  <summary className="details-summary-row small">
                    <span>تحذيرات الجرعة والعمر والحالة والحساسية الموثقة ({result.clinicalWarnings.length})</span>
                    <span className="details-chevron" aria-hidden="true">▾</span>
                  </summary>
                  <div className="grid" style={{ gap: '0.45rem', marginTop: '0.5rem' }}>
                    {result.clinicalWarnings.map((w, idx) => (
                      <div key={idx} className="live-feed-item">
                        <div className="live-feed-meta">
                          <span className="badge badge-warn">{w.medicine}</span>
                          <strong className="small">{w.categoryLabel}</strong>
                          <span className={formatSeverity(w.severity).badgeClass}>{formatSeverity(w.severity).shortLabel}</span>
                          <span className="muted small">{w.sourceName} ({w.publishedDate || '—'})</span>
                        </div>
                        <p className="small" dir="auto" style={{ margin: '0.2rem 0 0' }}>{w.originalText}</p>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              <ResearchTraceBlock trace={result.researchTrace} />
            </>
          ) : (
            <div className="grid" style={{ gap: '0.55rem' }}>
              <div className="pill-list">
                <span className="pill">
                  المادة الفعالة (RxNorm): <strong style={{ marginInlineStart: '0.25rem' }}>{result.identity?.primaryIngredient ?? '—'}</strong>
                </span>
                {result.identity?.strength && <span className="pill">التركيز: {result.identity.strength}</span>}
                {result.identity?.dosageForm && <span className="pill">الشكل: {result.identity.dosageForm}</span>}
              </div>
              {(result.warnings ?? []).map((w, idx) => {
                const safeWarnUrl = safeExternalUrl(w.sourceUrl);
                const wSev = formatSeverity(w.severity);
                return (
                  <div key={idx} className="live-feed-item">
                    <div className="live-feed-meta">
                      <span className="badge badge-warn">{w.categoryLabel}</span>
                      <span className={wSev.badgeClass}>{wSev.label}</span>
                      {w.publishedDate && <span className="muted small">{w.publishedDate}</span>}
                      {safeWarnUrl && (
                        <a href={safeWarnUrl} target="_blank" rel="noreferrer" className="small" style={{ textDecoration: 'underline', fontWeight: 600 }}>
                          النشرة الرسمية
                        </a>
                      )}
                    </div>
                    <p className="small" dir="auto" style={{ margin: '0.2rem 0 0' }}>{w.originalText}</p>
                  </div>
                );
              })}
              <ResearchTraceBlock trace={result.researchTrace} />
            </div>
          )}

          <div className="alert alert-warn" style={{ marginBottom: 0 }}>
            {result.disclaimer}
          </div>
        </div>
      )}

      {/* الجدول الموحد الخالي من التكرار لنتائج سلامة أدوية المخزون */}
      <div style={{ marginTop: '1.25rem' }}>
        <div className="card-head" style={{ marginBottom: '0.6rem' }}>
          <div>
            <h3 className="section-title" style={{ fontSize: '0.98rem', marginBottom: '0.15rem' }}>
              سجل نتائج السلامة والتداخلات لأدوية المخزون ({filteredRows.length} من أصل {unifiedRows.length})
            </h3>
            <p className="muted small" style={{ margin: 0 }}>
              دمج موحّد لنتائج المصادر الرسمية وسجل التداخلات المحلي دون تكرار للأزواج، مع توحيد الأسماء التجارية والعلمية.
            </p>
          </div>
          {(searchTerm || groupFilter !== 'all' || severityFilter !== 'all') && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setSearchTerm('');
                setGroupFilter('all');
                setSeverityFilter('all');
              }}
            >
              إعادة ضبط الفلاتر
            </button>
          )}
        </div>

        {unifiedRows.length > 0 ? (
          <>
            <div className="safety-filter-bar" role="region" aria-label="تصفية وفرز نتائج السلامة">
              <input
                type="search"
                className="input search-input"
                placeholder="بحث باسم الدواء التجاري أو العلمي…"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                aria-label="بحث في أزواج الأدوية"
              />
              <select
                className="select select-inline"
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                aria-label="تصفية حسب التصنيف"
              >
                <option value="all">كل التصنيفات</option>
                <option value="documented">تداخل موثق</option>
                <option value="suspected">اشتباه / تعارض / تحذير</option>
                <option value="no_info">عدم العثور على معلومات</option>
                <option value="unavailable">تعذر الوصول للمصدر</option>
              </select>
              <select
                className="select select-inline"
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                aria-label="تصفية حسب درجة الخطورة"
              >
                <option value="all">كل درجات الخطورة</option>
                <option value="critical">حرج / ممنوع الجمع</option>
                <option value="high">شديد الخطورة (Major/High)</option>
                <option value="moderate">متوسط الخطورة</option>
                <option value="minor">طفيف الخطورة</option>
                <option value="unspecified">غير محددة في المصدر</option>
              </select>
              <select
                className="select select-inline"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                aria-label="ترتيب النتائج"
              >
                <option value="severity">ترتيب: الأشد خطورة أولًا</option>
                <option value="classification">ترتيب: حسب التصنيف السريري</option>
                <option value="name">ترتيب: أبجدي حسب الدواء</option>
              </select>
            </div>

            {filteredRows.length > 0 ? (
              <div className="table-wrap table-mobile-cards">
                <table>
                  <thead>
                    <tr>
                      <th>الدواء الأول (تجاري / علمي)</th>
                      <th>الدواء الثاني (تجاري / علمي)</th>
                      <th>التصنيف السريري</th>
                      <th>الخطورة الموثقة</th>
                      <th>الملخص والمصادر</th>
                      <th>التفاصيل</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((row) => {
                      const isExpanded = expandedRowKey === row.key;
                      return (
                        <tr key={row.key}>
                          <td data-label="الدواء الأول">
                            <strong>{row.medA.primary}</strong>
                            {row.medA.secondary && (
                              <span className="muted small" style={{ display: 'block' }} dir="auto">
                                {row.medA.secondary}
                              </span>
                            )}
                          </td>
                          <td data-label="الدواء الثاني">
                            <strong>{row.medB.primary}</strong>
                            {row.medB.secondary && (
                              <span className="muted small" style={{ display: 'block' }} dir="auto">
                                {row.medB.secondary}
                              </span>
                            )}
                          </td>
                          <td data-label="التصنيف السريري">
                            <span className={row.classMeta.badgeClass}>
                              {row.classificationLabel}
                            </span>
                          </td>
                          <td data-label="الخطورة الموثقة">
                            <span className={row.sevInfo.badgeClass}>{row.sevInfo.label}</span>
                          </td>
                          <td data-label="الملخص والمصادر" className="small col-wrap">
                            <div>{row.summary}</div>
                            {isExpanded && (
                              <div className="expanded-row-drawer">
                                {row.evidences.length > 0 ? (
                                  <div className="grid" style={{ gap: '0.4rem' }}>
                                    {row.evidences.slice(0, 5).map((ev, idx) => (
                                      <EvidenceItemCard key={idx} ev={ev} />
                                    ))}
                                  </div>
                                ) : (
                                  <span className="muted small">لا توجد مقتطفات إضافية مسجّلة لهذا الزوج.</span>
                                )}
                                {row.researchTrace && <ResearchTraceBlock trace={row.researchTrace} />}
                              </div>
                            )}
                          </td>
                          <td data-label="التفاصيل" className="td-actions">
                            <button
                              type="button"
                              className="btn btn-soft btn-sm"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedRowKey(isExpanded ? null : row.key)}
                            >
                              {isExpanded ? 'إخفاء' : 'عرض التفاصيل'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="state-box">لا توجد نتائج مطابقة للفلاتر المختارة.</div>
            )}
          </>
        ) : (
          <div className="state-box">
            لم تُرصد تداخلات أو أزواج مفحوصة بعد — استخدم «فحص مصادر أدوية المخزون الآن» أو ابدأ بفحص دوائين أعلاه.
          </div>
        )}
      </div>

      {medicineWarnings.length > 0 && (
        <details className="tech-details" style={{ marginTop: '1rem' }}>
          <summary className="details-summary-row small">
            <span>تحذيرات الأدوية الفردية في المخزون ({medicineWarnings.length} دواءً مفحوصًا • {pharmacy?.singleMedicineWarningsCount ?? 0} تحذيرًا)</span>
            <span className="details-chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="grid" style={{ gap: '0.5rem', marginTop: '0.6rem' }}>
            {medicineWarnings.map((item, idx) => {
              const disp = formatDrugDisplay(item.medicine);
              return (
                <div key={item.medicine?.id || idx} className="live-feed-item">
                  <div className="live-feed-meta">
                    <strong className="small">{disp.unified}</strong>
                    <span className={classificationMeta(item.classification?.code).badgeClass}>
                      {item.classification?.label ?? '—'}
                    </span>
                    <span className="muted small">({item.warnings?.length ?? 0} تحذير)</span>
                  </div>
                  {(item.warnings ?? []).slice(0, 3).map((w, wIdx) => {
                    const wSev = formatSeverity(w.severity);
                    return (
                      <div key={wIdx} className="small" style={{ marginTop: '0.2rem' }}>
                        <span className={wSev.badgeClass} style={{ marginInlineEnd: '0.4rem' }}>{wSev.shortLabel}</span>
                        <strong>{w.categoryLabel}:</strong> {String(w.originalText ?? '').slice(0, 180)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </details>
      )}

      {pharmacy?.coverage?.note && (
        <p className="muted small" style={{ marginTop: '0.75rem', marginBottom: 0 }}>
          {pharmacy.coverage.note}
        </p>
      )}

      {worker?.hostingContinuityNote && (
        <p className="muted small" style={{ marginTop: '0.4rem', marginBottom: 0 }}>
          {worker.hostingContinuityNote}
        </p>
      )}
    </section>
  );
}
