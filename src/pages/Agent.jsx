import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useApp } from '../context.jsx';
import { formatDate, formatDrugDisplay } from '../labels.js';
import LiveAgentsMonitor from '../components/LiveAgentsMonitor.jsx';
import SafetyResearchPanel from '../components/SafetyResearchPanel.jsx';
import SmartBarcodePanel from '../components/SmartBarcodePanel.jsx';
import AnimatedNumber from '../components/AnimatedNumber.jsx';
import ProgressiveAnswer from '../components/ProgressiveAnswer.jsx';

const AGENT_GROUPS = [
  {
    agentId: 'inventory_agent',
    agent: 'وكيل إدارة المخزون',
    questions: [
      'ما الأدوية التي نحتاج إلى شرائها؟',
      'ما أكثر الأدوية عرضة للانتهاء؟',
      'قارن حالة المخزون بين الدفعات.',
      'ما الذي يحدث إذا صرفنا الدواء الأقرب انتهاءً أولًا؟',
    ],
  },
  {
    agentId: 'safety_agent',
    agent: 'وكيل سلامة الأدوية',
    questions: [
      'فحص تداخلات المخزون الحالية',
      'هل يوجد تداخل بين Simvastatin و Clarithromycin؟',
    ],
  },
  {
    agentId: 'analytics_agent',
    agent: 'وكيل التحليل والتقارير',
    questions: [
      'لماذا ارتفعت التنبيهات؟',
      'أعطني ملخصًا عن أداء الصيدلية.',
    ],
  },
];

const FACET_LABELS = {
  purchasing_shortage: 'النواقص والشراء',
  shortage: 'النواقص والشراء',
  expiry_risk: 'مخاطر الصلاحية',
  expiry: 'مخاطر الصلاحية',
  batch_comparison: 'مقارنة الدفعات',
  fefo_guidance: 'قاعدة الصرف FEFO',
  fefo: 'قاعدة الصرف FEFO',
  interaction_check: 'فحص التداخلات',
  interaction: 'فحص التداخلات',
  interaction_explanation: 'تفسير آلية التداخل',
  medical_drug_info: 'معلومات وسلامة الدواء',
  safety: 'معلومات وسلامة الدواء',
  external_web_search: 'بحث مرجعي ومصادر',
  alert_diagnosis: 'تشخيص التنبيهات',
  pharmacy_performance: 'أداء الصيدلية',
  report: 'التقرير التحليلي',
  movements_analytics: 'حركات المخزون',
  movements: 'حركات المخزون',
  stock_lookup: 'أرصدة المخزون',
  stock: 'أرصدة المخزون',
  conceptual_help: 'توضيح مفهومي',
  clarification: 'توضيح السؤال',
  general: 'استفسار عام',
};

const FACT_TYPE_LABELS = {
  interaction: 'تداخل دوائي',
  safety_warning: 'تحذير سريري',
  external_search: 'بحث خارجي',
  out_of_stock: 'نفاد مخزون',
  low_stock: 'نقص مخزون',
  expired_batch: 'دفعة منتهية',
  expiring_soon: 'قرب انتهاء',
  fefo_batch: 'ترتيب FEFO',
  fefo_next: 'الأولوية وفق FEFO',
  movement: 'حركة مخزون',
  batch: 'دفعة',
  medicine_total: 'إجمالي صنف',
  inventory_total: 'إجمالي المخزون',
  summary: 'ملخص تحليلي',
};

const FACT_KEY_LABELS = {
  drugA: 'الدواء أ',
  drugB: 'الدواء ب',
  severity: 'الشدة',
  medicine: 'الدواء',
  units: 'الوحدات',
  reorderLevel: 'حد إعادة الطلب',
  suggestedReorder: 'اقتراح إعادة الطلب',
  batchNumber: 'رقم الدفعة',
  expiryDate: 'تاريخ الانتهاء',
  order: 'الترتيب',
  quantity: 'الكمية',
  movementType: 'نوع الحركة',
  total: 'الإجمالي',
  sellable: 'الصالح للصرف',
  medicines: 'الأدوية',
  batches: 'الدفعات',
  totalUnits: 'إجمالي الوحدات',
  sellableUnits: 'الوحدات الصالحة',
  expiredUnits: 'الوحدات المنتهية',
  inbound: 'الوارد',
  outbound: 'الصادر',
  alerts: 'التنبيهات',
  highSeverityAlerts: 'تنبيهات حرجة',
  engine: 'محرك البحث',
  sourcesCount: 'عدد المصادر',
  officialCount: 'المصادر المعتمدة',
};

function expiryStatusBadge(bucket, days) {
  if (bucket === 'expired') return { label: 'منتهية', className: 'badge badge-danger' };
  if (bucket === 'critical') return { label: days != null ? `حرج (${days} ي)` : 'حرج (≤30 يومًا)', className: 'badge badge-danger' };
  if (bucket === 'warning') return { label: days != null ? `قريب (${days} ي)` : 'قريب الانتهاء', className: 'badge badge-warn' };
  if (bucket === 'ok') return { label: days != null ? `صالح (${days} ي)` : 'صالح', className: 'badge' };
  return { label: 'غير محدد', className: 'badge badge-muted' };
}

function isQaRun(run) {
  if (!run) return false;
  if (run.type === 'autonomous_sweep' || run.type === 'all_agents') return false;
  if (typeof run.input === 'object' && run.input?.kind === 'autonomous_sweep') return false;
  const qText = typeof run.input === 'string' ? run.input : run.input?.question ?? '';
  if (String(qText).includes('مراقبة شاملة للوكلاء الثلاثة') || String(qText).includes('فحص تلقائي شامل')) return false;
  return Boolean(qText && run.answer);
}

export default function Agent() {
  const { session, me } = useApp();
  const token = session?.access_token;
  const [searchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const urlBarcodeCode = searchParams.get('code') ?? '';

  const [activeTab, setActiveTab] = useState(() =>
    ['overview', 'safety', 'fefo', 'barcode', 'chat'].includes(urlTab) ? urlTab : 'overview',
  );
  const [liveState, setLiveState] = useState(null);
  const [safetyState, setSafetyState] = useState(null);

  useEffect(() => {
    if (['overview', 'safety', 'fefo', 'barcode', 'chat'].includes(urlTab)) {
      setActiveTab(urlTab);
    }
  }, [urlTab]);

  // محادثة الوكلاء الثلاثة
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState([]);
  const [runs, setRuns] = useState(null);
  const [selectedRun, setSelectedRun] = useState(null);
  const [error, setError] = useState(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState(null);
  const [busy, setBusy] = useState(false);
  const chatEndRef = useRef(null);

  // بحث وتصفية جدول الصرف FEFO
  const [fefoSearch, setFefoSearch] = useState('');
  const [fefoBucketFilter, setFefoBucketFilter] = useState('all');

  const canRun = me?.role === 'owner' || me?.role === 'pharmacist' || me?.role === 'inventory_manager';

  const loadRuns = useCallback(async () => {
    if (!token) return;
    try {
      const runsRes = await api.agentRuns(token);
      setRuns(runsRes);
    } catch (err) {
      setRuns({ error: err.message, runs: [] });
    }
  }, [token]);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (activeTab === 'chat' && messages.length > 0) {
      chatEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, [messages.length, busy, activeTab]);

  async function ask(text) {
    const value = (text ?? question).trim();
    if (!token || value.length < 2) return;

    const compactHistory = messages.slice(-6).map((m) => ({
      role: m.role,
      text: String(m.text ?? '').slice(0, 500),
      intent: m.primaryFacet || m.intent || null,
      drugs: m.resolvedDrugs ?? [],
      medicines: m.resolvedDrugs ?? [],
    }));

    const userMsgId = `u-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        text: value,
        at: new Date().toISOString(),
      },
    ]);
    if (!text) setQuestion('');
    setBusy(true);
    setError(null);
    setLastFailedQuestion(null);

    try {
      const response = await api.askAgent(token, value, { history: compactHistory });
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'agent',
          text: response.answer,
          agent: response.agent,
          agentsUsed: response.agentsUsed ?? (response.agent ? [response.agent] : []),
          intent: response.intent,
          primaryFacet: response.primaryFacet ?? response.intent,
          facts: response.facts ?? [],
          tables: response.tables ?? [],
          sources: response.sources ?? [],
          followUpQuestions: response.followUpQuestions ?? [],
          clarificationNeeded: Boolean(response.clarificationNeeded),
          resolvedDrugs: response.resolvedContext?.drugs ?? [],
          resolvedFromHistory: Boolean(response.resolvedContext?.resolvedFromHistory),
          externalSafetyResult: response.externalSafetyResult ?? null,
          webSearchMeta: response.webSearchMeta ?? null,
          disclaimer: response.disclaimer ?? null,
          isFresh: true,
          at: response.generatedAt || new Date().toISOString(),
        },
      ]);
      await loadRuns();
    } catch (err) {
      setError(err.message);
      setLastFailedQuestion(value);
    } finally {
      setBusy(false);
    }
  }

  const audit = liveState?.latest?.audit ?? null;
  const invAgent = audit?.agents?.inventory_agent ?? null;
  const safetyAgent = audit?.agents?.safety_agent ?? null;
  const analyticsAgent = audit?.agents?.analytics_agent ?? null;

  const fefoQueue = audit?.fefoTop ?? [];
  const safetyConflicts = safetyAgent?.conflicts ?? [];
  const pairCounts = safetyState?.pharmacy?.counts ?? {};
  const documentedTotal =
    (pairCounts.documented_interaction ?? 0) + safetyConflicts.length;
  const suspectedTotal =
    (pairCounts.source_conflict ?? 0) + (pairCounts.documented_warning ?? 0);
  const safetyHeadlineCount = documentedTotal > 0 ? documentedTotal : suspectedTotal;

  const filteredFefo = useMemo(() => {
    const q = fefoSearch.trim().toLowerCase();
    return fefoQueue.filter((row) => {
      if (fefoBucketFilter !== 'all' && row.expiryBucket !== fefoBucketFilter) return false;
      if (q) {
        const hay = `${row.unifiedName || ''} ${row.medicineName || ''} ${row.scientificName || ''} ${row.firstBatch || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fefoQueue, fefoSearch, fefoBucketFilter]);

  const historicalQaRuns = useMemo(
    () => (runs?.runs ?? []).filter(isQaRun),
    [runs?.runs],
  );

  const searchEngineInfo = safetyState?.telemetry?.searchEngine ?? {};
  const searchEngineStatusText = searchEngineInfo.configured
    ? (searchEngineInfo.statusLabel ?? 'مُعد')
    : safetyAgent?.externalResearch?.searchEngineConfigured
      ? (safetyAgent.externalResearch.searchEngineStatusLabel ?? 'مُعد')
      : 'غير مُعد';

  const tabs = [
    { id: 'overview', label: 'المراقبة الحية للوكلاء', badge: liveState?.streamStatus === 'connected' ? 'مباشر' : null },
    { id: 'safety', label: 'سلامة الأدوية والتداخلات', badge: safetyHeadlineCount > 0 ? safetyHeadlineCount : null },
    { id: 'fefo', label: 'جدول الصرف (FEFO)', badge: fefoQueue.length > 0 ? fefoQueue.length : null },
    { id: 'barcode', label: 'الماسح الذكي للباركود', badge: null },
    { id: 'chat', label: 'محادثة الوكلاء الثلاثة', badge: messages.length > 0 ? messages.length : null },
  ];

  return (
    <div className="grid">
      <section className="card page-header-card">
        <div className="card-head" style={{ marginBottom: '0.65rem' }}>
          <div>
            <h1 className="section-title">الوكلاء الذكيون الثلاثة وسلامة الأدوية</h1>
            <p className="muted small" style={{ margin: 0 }}>
              مراقبة حية للمخزون، تحليل التداخلات الدوائية عبر المراجع الرسمية، ترتيب الصرف FEFO، ومحادثة مباشرة مع الوكلاء.
            </p>
          </div>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <span className={liveState?.streamStatus === 'connected' ? 'badge' : 'badge badge-muted'}>
              <span className={liveState?.streamStatus === 'connected' ? 'dot-live' : 'dot-warn'} />
              {liveState?.streamStatus === 'connected' ? 'مراقبة حية متصلة' : 'جارٍ الاتصال'}
            </span>
          </div>
        </div>

        {/* بطاقات ملخص الوكلاء الثلاثة المختصرة */}
        <div className="agents-summary-grid" aria-label="ملخص الوكلاء الثلاثة">
          <article className="agent-summary-card">
            <div className="agent-live-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="agent-icon-badge" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                  </svg>
                </span>
                <strong>1. وكيل المخزون وFEFO</strong>
              </span>
              <span className={invAgent?.highSeverityAlerts > 0 ? 'badge badge-danger' : 'badge'}>
                {liveState?.activeAgent === 'inventory_agent'
                  ? 'يفحص الآن'
                  : invAgent?.alertsDetected > 0
                    ? `${invAgent.alertsDetected} تنبيه`
                    : 'مستقر'}
              </span>
            </div>
            <div className="agent-summary-metrics">
              <span>
                الأصناف:{' '}
                <strong>{invAgent?.medicinesScanned != null ? <AnimatedNumber value={invAgent.medicinesScanned} /> : '—'}</strong>
              </span>
              <span>
                الدفعات:{' '}
                <strong>{invAgent?.batchesScanned != null ? <AnimatedNumber value={invAgent.batchesScanned} /> : '—'}</strong>
              </span>
              <span>
                جاهز FEFO:{' '}
                <strong><AnimatedNumber value={invAgent?.fefoReadyMedicines ?? fefoQueue.length} /></strong>
              </span>
            </div>
            <div className="agent-summary-footer">
              <span className="muted small tabular-num">حرجة: {invAgent?.highSeverityAlerts ?? 0}</span>
              <button type="button" className="btn btn-soft btn-sm" onClick={() => setActiveTab('fefo')}>
                جدول FEFO
              </button>
            </div>
          </article>

          <article className="agent-summary-card">
            <div className="agent-live-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="agent-icon-badge" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                </span>
                <strong>2. وكيل سلامة الأدوية</strong>
              </span>
              <span
                className={
                  documentedTotal > 0
                    ? 'badge badge-danger'
                    : suspectedTotal > 0
                      ? 'badge badge-warn'
                      : 'badge'
                }
              >
                {documentedTotal > 0
                  ? `${documentedTotal} موثق`
                  : suspectedTotal > 0
                    ? `${suspectedTotal} تحذير/تعارض`
                    : (safetyState?.worker?.statusLabel ?? 'جاهز')}
              </span>
            </div>
            <div className="agent-summary-metrics">
              <span>تداخل موثق (رسمي): <strong><AnimatedNumber value={pairCounts.documented_interaction ?? 0} /></strong></span>
              <span>محلي بالمخزون: <strong><AnimatedNumber value={safetyConflicts.length} /></strong></span>
              <span>البحث الإضافي: <strong>{searchEngineStatusText}</strong></span>
            </div>
            <div className="agent-summary-footer">
              <span className="muted small tabular-num">
                تحذيرات فردية: {safetyState?.pharmacy?.singleMedicineWarningsCount ?? 0}
              </span>
              <button type="button" className="btn btn-soft btn-sm" onClick={() => setActiveTab('safety')}>
                فحص السلامة
              </button>
            </div>
          </article>

          <article className="agent-summary-card">
            <div className="agent-live-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="agent-icon-badge" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 3v18h18" />
                    <path d="m19 9-5 5-4-4-3 3" />
                  </svg>
                </span>
                <strong>3. وكيل التحليل والتقارير</strong>
              </span>
              <span className="badge">
                {liveState?.activeAgent === 'analytics_agent' ? 'يحلل الآن' : 'محدّث'}
              </span>
            </div>
            <div className="agent-summary-metrics">
              <span>
                الحركات:{' '}
                <strong>{analyticsAgent?.movementsScanned != null ? <AnimatedNumber value={analyticsAgent.movementsScanned} /> : '—'}</strong>
              </span>
              <span>الوارد / الصادر: <strong>{analyticsAgent ? `${analyticsAgent.inboundUnits} / ${analyticsAgent.outboundUnits}` : '—'}</strong></span>
              <span>
                قيمة البيع:{' '}
                <strong>
                  {analyticsAgent?.sellingValue != null ? (
                    <AnimatedNumber
                      value={analyticsAgent.sellingValue}
                      decimals={(Number(analyticsAgent.sellingValue) || 0) % 1 !== 0 ? 2 : 0}
                    />
                  ) : '—'}
                </strong>
              </span>
            </div>
            <div className="agent-summary-footer">
              <span className="muted small tabular-num">خسارة منتهي: {analyticsAgent?.expiredCostLoss ?? 0}</span>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => {
                  setActiveTab('chat');
                }}
              >
                اسأل الوكلاء
              </button>
            </div>
          </article>
        </div>

        {/* شريط التبويبات المنظّم */}
        <div className="agent-tabs" role="tablist" aria-label="أقسام صفحة الوكلاء الذكيين">
          {tabs.map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isSelected}
                aria-controls={`panel-${tab.id}`}
                id={`tab-${tab.id}`}
                className={`agent-tab-btn${isSelected ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                <span>{tab.label}</span>
                {tab.badge !== null && (
                  <span className={isSelected ? 'badge' : 'badge badge-muted'}>{tab.badge}</span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* التبويب 1: المراقبة الحية للوكلاء الثلاثة */}
      <div
        id="panel-overview"
        role="tabpanel"
        aria-labelledby="tab-overview"
        hidden={activeTab !== 'overview'}
        className="grid"
      >
        <LiveAgentsMonitor
          token={token}
          canRun={canRun}
          showDetails
          showSafetyTable={false}
          showFefoTable={false}
          onLiveSweep={loadRuns}
          onStateChange={setLiveState}
        />

        {audit?.alerts?.length > 0 && (
          <section className="card">
            <div className="card-head">
              <div>
                <h2 className="section-title" style={{ fontSize: '1rem' }}>
                  ملخص تنبيهات المخزون المرصودة ({audit.totalAlertsCount ?? audit.alerts.length})
                </h2>
                <p className="muted small" style={{ margin: 0 }}>
                  أبرز تنبيهات النقص والصلاحية المتزامنة من آخر دورة مراقبة.
                </p>
              </div>
              <button type="button" className="btn btn-soft btn-sm" onClick={() => setActiveTab('fefo')}>
                مراجعة جدول FEFO
              </button>
            </div>
            <div className="grid" style={{ gap: '0.45rem' }}>
              {audit.alerts.slice(0, 8).map((alert, idx) => (
                <div key={`${alert.type}-${alert.batchId || alert.medicineId}-${idx}`} className="live-feed-item">
                  <div className="live-feed-meta">
                    <span className={alert.severity === 'high' ? 'badge badge-danger' : 'badge badge-warn'}>
                      {alert.severity === 'high' ? 'حرج' : 'متوسط'}
                    </span>
                    <strong className="small">{alert.medicineName || 'صنف بالمخزون'}</strong>
                    {alert.batchNumber && <span className="muted small ltr-val" dir="ltr">#{alert.batchNumber}</span>}
                  </div>
                  <div className="small">{alert.message}</div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* التبويب 2: سلامة الأدوية والتداخلات */}
      <div
        id="panel-safety"
        role="tabpanel"
        aria-labelledby="tab-safety"
        hidden={activeTab !== 'safety'}
        className="grid"
      >
        <SafetyResearchPanel
          token={token}
          canRun={canRun}
          safetyConflicts={safetyConflicts}
          onSafetyStatusChange={setSafetyState}
        />
      </div>

      {/* التبويب 3: جدول الصرف الموحّد حسب FEFO */}
      <div
        id="panel-fefo"
        role="tabpanel"
        aria-labelledby="tab-fefo"
        hidden={activeTab !== 'fefo'}
        className="grid"
      >
        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="section-title">
                جدول أولوية الصرف وفق FEFO ({filteredFefo.length} من أصل {audit?.fefoTotalCount ?? fefoQueue.length})
              </h2>
              <p className="muted small" style={{ margin: 0 }}>
                الأقرب انتهاءً يُصرف أولًا — مع توضيح رقم الدفعة، الأيام المتبقية، وعدد الدفعات الصالحة لكل صنف.
              </p>
            </div>
            {liveState?.runNow && (
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={liveState.runNow}
                disabled={!canRun || liveState.isScanning}
              >
                {liveState.isScanning ? 'جارٍ التحديث…' : 'تحديث الجدول الآن'}
              </button>
            )}
          </div>

          {fefoQueue.length > 0 ? (
            <>
              <div className="safety-filter-bar" role="region" aria-label="تصفية جدول FEFO">
                <input
                  type="search"
                  className="input search-input"
                  placeholder="بحث باسم الدواء أو رقم الدفعة…"
                  value={fefoSearch}
                  onChange={(e) => setFefoSearch(e.target.value)}
                  aria-label="بحث في جدول FEFO"
                />
                <select
                  className="select select-inline"
                  value={fefoBucketFilter}
                  onChange={(e) => setFefoBucketFilter(e.target.value)}
                  aria-label="تصفية حسب حالة الصلاحية"
                >
                  <option value="all">كل حالات الصلاحية</option>
                  <option value="critical">حرج (≤ 30 يومًا)</option>
                  <option value="warning">قريب الانتهاء (≤ 90 يومًا)</option>
                  <option value="ok">صالح (&gt; 90 يومًا)</option>
                </select>
              </div>

              {filteredFefo.length > 0 ? (
                <div className="table-wrap table-mobile-cards">
                  <table>
                    <thead>
                      <tr>
                        <th>الأولوية</th>
                        <th>الدواء (تجاري / علمي)</th>
                        <th>أول دفعة للصرف</th>
                        <th>تاريخ الانتهاء</th>
                        <th>حالة الصلاحية</th>
                        <th>كمية الدفعة</th>
                        <th>الدفعات الصالحة (إجمالي الوحدات)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredFefo.map((row, idx) => {
                        const disp = formatDrugDisplay({
                          name: row.medicineName,
                          scientificName: row.scientificName,
                        });
                        const expBadge = expiryStatusBadge(row.expiryBucket, row.daysToExpiry);
                        return (
                          <tr key={row.medicineId}>
                            <td data-label="الأولوية">
                              <span className="badge badge-muted">#{idx + 1}</span>
                            </td>
                            <td data-label="الدواء">
                              <strong>{disp.primary}</strong>
                              {disp.secondary && (
                                <span className="muted small" style={{ display: 'block' }} dir="auto">
                                  {disp.secondary}
                                </span>
                              )}
                            </td>
                            <td data-label="أول دفعة للصرف">
                              <span className="ltr-val" dir="ltr">
                                {row.firstBatch ?? '—'}
                              </span>
                            </td>
                            <td data-label="تاريخ الانتهاء">
                              <span className="ltr-val" dir="ltr">
                                {row.firstExpiry ? formatDate(row.firstExpiry) : '—'}
                              </span>
                            </td>
                            <td data-label="حالة الصلاحية">
                              <span className={expBadge.className}>{expBadge.label}</span>
                            </td>
                            <td data-label="كمية الدفعة">{row.firstQuantity}</td>
                            <td data-label="الدفعات الصالحة">
                              {row.validBatches} دفعة
                              {row.totalValidUnits != null && (
                                <span className="muted small"> ({row.totalValidUnits} وحدة)</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="state-box">لا توجد أصناف مطابقة للبحث في جدول FEFO.</div>
              )}
            </>
          ) : (
            <div className="state-box">
              لا توجد دفعات صالحة للصرف مرصودة بعد — تأكد من إضافة دفعات بكمية موجبة وتاريخ صلاحية سارٍ.
            </div>
          )}
        </section>
      </div>

      {/* التبويب 4: الماسح الذكي للباركود والتحقق متعدد المصادر */}
      <div
        id="panel-barcode"
        role="tabpanel"
        aria-labelledby="tab-barcode"
        hidden={activeTab !== 'barcode'}
        className="grid"
      >
        <SmartBarcodePanel token={token} canRun={canRun} initialCode={urlBarcodeCode} />
      </div>

      {/* التبويب 5: محادثة الوكلاء الثلاثة وسجل الأسئلة */}
      <div
        id="panel-chat"
        role="tabpanel"
        aria-labelledby="tab-chat"
        hidden={activeTab !== 'chat'}
        className="grid"
      >
        <section className="card" id="ask-agents">
          <div className="card-head">
            <div>
              <h2 className="section-title">المساعد الذكي والوكلاء الثلاثة</h2>
              <p className="muted small" style={{ margin: 0 }}>
                اكتب أي سؤال بالعربية الفصحى أو العامية أو الإنجليزية، أو تابع الحديث عن سؤال سابق؛ يُنسّق الرد تلقائيًا بين الوكلاء الثلاثة.
              </p>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setMessages([]);
                  setError(null);
                  setLastFailedQuestion(null);
                }}
              >
                محادثة جديدة
              </button>
            )}
          </div>

          {!canRun && (
            <div className="alert alert-warn">
              المحادثة متاحة للمالك والصيدلي ومسؤول المخزون.
            </div>
          )}

          {/* أمثلة استرشادية مصنفة حسب الوكيل (اختيارية) */}
          <div className="grid grid-3" style={{ marginBottom: '1rem' }}>
            {AGENT_GROUPS.map((group) => (
              <div key={group.agentId} className="stat" style={{ gap: '0.45rem' }}>
                <span style={{ color: 'var(--accent)', fontWeight: 700 }}>{group.agent}</span>
                <div className="pill-list">
                  {group.questions.map((suggestion) => (
                    <button
                      key={suggestion}
                      className="pill"
                      type="button"
                      style={{ cursor: canRun && !busy ? 'pointer' : 'not-allowed', color: 'var(--text)' }}
                      onClick={() => ask(suggestion)}
                      disabled={!canRun || busy}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* نافذة المحادثة الحديثة */}
          <div className="agent-chat-shell" aria-live="polite">
            {messages.length === 0 && !busy ? (
              <div className="agent-chat-empty">
                <strong className="small">اسأل المساعد الذكي بأسلوبك الطبيعي</strong>
                <span className="muted small">
                  جرّب مثلًا: «وش الأدوية اللي نحتاج نشتريها؟»، «لماذا ارتفعت التنبيهات؟»، «قارن حالة الدفعات»، أو اسأل عن تداخل ثم قل: «اشرح لي سبب هذا التداخل».
                </span>
              </div>
            ) : (
              <div className="agent-chat-messages">
                {messages.map((msg, msgIndex) =>
                  msg.role === 'user' ? (
                    <div key={msg.id} className="chat-row chat-row-user">
                      <div className="chat-bubble chat-bubble-user">
                        <div className="small" dir="auto">{msg.text}</div>
                        <span className="chat-time">{formatDate(msg.at)}</span>
                      </div>
                    </div>
                  ) : (
                    <div key={msg.id} className="chat-row chat-row-agent result-reveal">
                      <div className="chat-bubble chat-bubble-agent">
                        <div className="chat-bubble-head">
                          {(msg.agentsUsed?.length > 0 ? msg.agentsUsed : msg.agent ? [msg.agent] : []).map((ag) => (
                            <span key={ag.id} className="badge">{ag.label}</span>
                          ))}
                          <span className="badge badge-muted">
                            {FACET_LABELS[msg.primaryFacet ?? msg.intent] ?? msg.intent ?? 'استفسار'}
                          </span>
                          {msg.resolvedFromHistory && (
                            <span className="badge badge-muted">مرتبط بالسياق السابق</span>
                          )}
                        </div>

                        <ProgressiveAnswer text={msg.text} animate={Boolean(msg.isFresh)} />

                        {Array.isArray(msg.tables) && msg.tables.length > 0 && (
                          <div className="grid" style={{ gap: '0.6rem', marginTop: '0.35rem' }}>
                            {msg.tables.map((tbl, tIdx) => (
                              <div key={tbl.id || tIdx} className="chat-table-block">
                                {tbl.title && (
                                  <div className="small" style={{ fontWeight: 700, marginBottom: '0.35rem', color: 'var(--accent-dark)' }}>
                                    {tbl.title}
                                  </div>
                                )}
                                <div className="table-wrap table-mobile-cards chat-table-wrap">
                                  <table>
                                    <thead>
                                      <tr>
                                        {(tbl.columns ?? []).map((col, cIdx) => (
                                          <th key={cIdx}>{col}</th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {(tbl.rows ?? []).map((row, rIdx) => (
                                        <tr key={rIdx}>
                                          {(row ?? []).map((cell, cIdx) => (
                                            <td key={cIdx} data-label={tbl.columns?.[cIdx] ?? ''}>
                                              <span dir="auto">{cell ?? '—'}</span>
                                            </td>
                                          ))}
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.externalSafetyResult?.researchTrace && (
                          <details className="tech-details" style={{ marginTop: '0.45rem' }}>
                            <summary className="details-summary-row small" style={{ color: 'var(--accent-dark)' }}>
                              <span>
                                خطوات البحث المرجعي ({msg.externalSafetyResult.researchTrace.roundsExecuted} جولة)
                              </span>
                              <span className="details-chevron" aria-hidden="true">▾</span>
                            </summary>
                            <div className="grid" style={{ gap: '0.45rem', marginTop: '0.5rem' }}>
                              {(msg.externalSafetyResult.researchTrace.rounds ?? []).map((round) => (
                                <div key={round.round} className="live-feed-item">
                                  <div className="live-feed-meta">
                                    <span className="badge">الجولة {round.round}</span>
                                    <strong className="small">{round.phase}</strong>
                                  </div>
                                  <p className="muted small" style={{ margin: '0.2rem 0' }}>{round.reason}</p>
                                  {(round.steps ?? []).map((st, idx) => (
                                    <div key={idx} className="small">
                                      <strong>{st.tool}:</strong> {st.detail}
                                    </div>
                                  ))}
                                </div>
                              ))}
                            </div>
                          </details>
                        )}

                        {Array.isArray(msg.facts) && msg.facts.length > 0 && (
                          <details className="tech-details" style={{ marginTop: '0.35rem' }}>
                            <summary className="details-summary-row small">
                              <span>عرض الحقائق المستخدمة ({msg.facts.length})</span>
                              <span className="details-chevron" aria-hidden="true">▾</span>
                            </summary>
                            <div className="table-wrap table-mobile-cards" style={{ marginTop: '0.5rem' }}>
                              <table>
                                <thead>
                                  <tr>
                                    <th>النوع</th>
                                    <th>التفصيل</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {msg.facts.map((fact, index) => (
                                    <tr key={`${fact.type}-${index}`}>
                                      <td data-label="النوع">{FACT_TYPE_LABELS[fact.type] ?? fact.type}</td>
                                      <td data-label="التفصيل" className="col-wrap">
                                        <span dir="auto">
                                          {Object.entries(fact)
                                            .filter(([key]) => key !== 'type')
                                            .map(([key, value]) => `${FACT_KEY_LABELS[key] ?? key}: ${value ?? '—'}`)
                                            .join(' • ')}
                                        </span>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </details>
                        )}

                        {((Array.isArray(msg.sources) && msg.sources.length > 0) || msg.webSearchMeta) && (
                          <div className="chat-sources-bar" aria-label="مصادر الإجابة">
                            <span className="muted" style={{ fontSize: '0.74rem' }}>المصادر:</span>
                            {msg.webSearchMeta && (
                              <span
                                className={
                                  msg.webSearchMeta.ok && msg.webSearchMeta.engineUsed
                                    ? msg.webSearchMeta.fallbackUsed
                                      ? 'badge badge-warn'
                                      : 'badge'
                                    : 'badge badge-muted'
                                }
                                style={{ fontSize: '0.72rem' }}
                              >
                                {msg.webSearchMeta.ok && msg.webSearchMeta.engineUsed
                                  ? `${msg.webSearchMeta.fallbackUsed ? 'تحويل تلقائي ← ' : 'بحث: '}${msg.webSearchMeta.engineUsed}${
                                      msg.webSearchMeta.durationMs != null ? ` (${msg.webSearchMeta.durationMs}ms)` : ''
                                    }`
                                  : msg.webSearchMeta.statusLabel || 'بحث خارجي غير متاح'}
                              </span>
                            )}
                            {(msg.sources ?? []).map((src, sIdx) => {
                              const safeUrl =
                                typeof src.url === 'string' && /^https?:\/\//i.test(src.url) ? src.url : null;
                              const label = `${src.name}${
                                src.publishedDate && !String(src.name).includes(String(src.publishedDate).slice(0, 10))
                                  ? ` (${String(src.publishedDate).slice(0, 10)})`
                                  : ''
                              }`;
                              return safeUrl ? (
                                <a
                                  key={sIdx}
                                  href={safeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="badge badge-muted"
                                  style={{ fontSize: '0.72rem', textDecoration: 'underline' }}
                                  title={src.tierLabel || src.title || safeUrl}
                                >
                                  {label}
                                </a>
                              ) : (
                                <span key={sIdx} className="badge badge-muted" style={{ fontSize: '0.72rem' }}>
                                  {label}
                                </span>
                              );
                            })}
                          </div>
                        )}

                        {Array.isArray(msg.followUpQuestions) &&
                          msg.followUpQuestions.length > 0 &&
                          msgIndex === messages.length - 1 && (
                            <div className="chat-followups" aria-label="أسئلة متابعة مقترحة">
                              <span className="muted" style={{ fontSize: '0.76rem', fontWeight: 600 }}>
                                أسئلة متابعة مقترحة:
                              </span>
                              <div className="pill-list">
                                {msg.followUpQuestions.map((fq) => (
                                  <button
                                    key={fq}
                                    type="button"
                                    className="chip-btn"
                                    onClick={() => ask(fq)}
                                    disabled={!canRun || busy}
                                  >
                                    {fq}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                        {msg.disclaimer && (
                          <div className="alert alert-warn" style={{ marginTop: '0.45rem', marginBottom: 0, fontSize: '0.79rem' }}>
                            {msg.disclaimer}
                          </div>
                        )}
                      </div>
                    </div>
                  ),
                )}

                {busy && (
                  <div className="chat-row chat-row-agent" role="status" aria-live="polite">
                    <div className="chat-bubble chat-bubble-agent chat-typing">
                      <div className="spinner" aria-hidden="true" />
                      <span className="small">جارٍ تحليل سؤالك وفحص المخزون والمصادر الرسمية</span>
                      <span className="thinking-dots" aria-hidden="true">
                        <span /><span /><span />
                      </span>
                    </div>
                  </div>
                )}

                <div ref={chatEndRef} />
              </div>
            )}

            {error && (
              <div className="alert alert-error" style={{ margin: '0.75rem 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <span>{error}</span>
                {lastFailedQuestion && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => ask(lastFailedQuestion)}
                    disabled={busy}
                  >
                    إعادة إرسال السؤال
                  </button>
                )}
              </div>
            )}

            <form
              className="chat-composer"
              onSubmit={(event) => {
                event.preventDefault();
                ask();
              }}
            >
              <label htmlFor="agent-question" className="sr-only">
                اكتب سؤالك للوكلاء الثلاثة
              </label>
              <input
                id="agent-question"
                className="input"
                value={question}
                maxLength={600}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="اكتب أي سؤال بالعربية الفصحى أو العامية أو الإنجليزية… مثال: وش الأدوية اللي نحتاج نشتريها؟ أو لماذا ارتفعت التنبيهات؟"
                disabled={!canRun || busy}
              />
              <button
                className="btn btn-primary"
                type="submit"
                disabled={!canRun || busy || question.trim().length < 2}
              >
                {busy ? 'جارٍ الإرسال…' : 'إرسال'}
              </button>
            </form>
          </div>
        </section>

        {/* سجل التشغيلات والأسئلة السابقة في agent_runs */}
        <section className="card" id="agent-history">
          <details className="tech-details" open={historicalQaRuns.length > 0 && messages.length === 0}>
            <summary className="details-summary-row">
              <span>سجل المحادثات والتشغيلات السابقة ({runs?.runs?.length ?? 0})</span>
              <span className="details-chevron" aria-hidden="true">▾</span>
            </summary>

            <div style={{ marginTop: '0.85rem' }}>
              {runs?.error && <div className="alert alert-warn">{runs.error}</div>}
              {runs?.available === false && (
                <p className="muted small">جدول agent_runs غير متاح للتسجيل، لكن المحادثات تعمل بشكل طبيعي.</p>
              )}
              {runs?.runs?.length ? (
                <div className="table-wrap table-mobile-cards">
                  <table>
                    <thead>
                      <tr>
                        <th>السؤال / المهمة</th>
                        <th>الحالة</th>
                        <th>التاريخ</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {runs.runs.map((run) => (
                        <tr key={run.id}>
                          <td data-label="السؤال" className="col-wrap">
                            <span dir="auto">
                              {typeof run.input === 'string' ? run.input : run.input?.question ?? '—'}
                            </span>
                          </td>
                          <td data-label="الحالة">{run.status === 'completed' ? 'مكتمل' : run.status ?? '—'}</td>
                          <td data-label="التاريخ">{formatDate(run.createdAt)}</td>
                          <td data-label="الإجابة" className="td-actions">
                            {run.answer ? (
                              <button
                                className="btn btn-soft btn-sm"
                                type="button"
                                onClick={() => setSelectedRun(run)}
                              >
                                عرض الإجابة
                              </button>
                            ) : (
                              <span className="muted small">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="state-box">لا توجد سجلات محادثة محفوظة بعد.</div>
              )}
            </div>
          </details>
        </section>
      </div>

      {selectedRun && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="تفاصيل المحادثة السابقة"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedRun(null);
          }}
        >
          <div className="modal-card">
            <h3 className="section-title">سؤال سابق</h3>
            <p className="small">
              {typeof selectedRun.input === 'string' ? selectedRun.input : selectedRun.input?.question ?? '—'}
            </p>
            <pre className="agent-answer">
              {typeof selectedRun.answer === 'string'
                ? selectedRun.answer
                : selectedRun.answer?.answer ?? JSON.stringify(selectedRun.answer, null, 2)}
            </pre>
            <div className="btn-row">
              <button className="btn btn-primary" type="button" onClick={() => setSelectedRun(null)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
