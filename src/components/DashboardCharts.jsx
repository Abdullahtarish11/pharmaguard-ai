import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import AnimatedNumber, { formatTabularValue } from './AnimatedNumber.jsx';

const MOVEMENT_TYPE_LABELS = {
  receive: 'استلام',
  dispense: 'صرف',
  adjust: 'تعديل',
  write_off: 'إتلاف',
  return: 'إرجاع',
};

const ALERT_TYPE_META = [
  { key: 'expired_batch', label: 'دفعات منتهية', color: '#dc2626' },
  { key: 'expiring_soon', label: 'قرب انتهاء', color: '#b45309' },
  { key: 'out_of_stock', label: 'نفاد مخزون', color: '#0a526e' },
  { key: 'low_stock', label: 'تحت الحد الأدنى', color: '#0d9488' },
];

export default function DashboardCharts({ summary, alertsList = [], alertCounts = null }) {
  const [activeSegment, setActiveSegment] = useState(null);
  const [hoveredAlertType, setHoveredAlertType] = useState(null);

  const stockSegments = useMemo(() => {
    if (!summary?.units) return [];
    const total = Number(summary.units.total) || 0;
    const sellable = Number(summary.units.sellable) || 0;
    const expired = Number(summary.units.expired) || 0;
    const expiringList = Array.isArray(summary.expiring) ? summary.expiring : [];

    let criticalUnits = 0;
    let warningUnits = 0;
    for (const item of expiringList) {
      const qty = Math.max(0, Number(item.quantity) || 0);
      if (item.bucket === 'critical') criticalUnits += qty;
      else if (item.bucket === 'warning') warningUnits += qty;
    }

    const boundedCritical = Math.min(sellable, criticalUnits);
    const boundedWarning = Math.min(Math.max(0, sellable - boundedCritical), warningUnits);
    const healthyUnits = Math.max(0, sellable - boundedCritical - boundedWarning);

    const raw = [
      {
        id: 'healthy',
        label: 'صالح وآمن (> 90 يومًا)',
        value: healthyUnits,
        color: '#059669',
        hint: 'جاهز للصرف دون مخاطر صلاحية قريبة',
      },
      {
        id: 'warning',
        label: 'قريب الانتهاء (≤ 90 يومًا)',
        value: boundedWarning,
        color: '#0d9488',
        hint: 'يُعطى أولوية ضمن جدول FEFO',
      },
      {
        id: 'critical',
        label: 'حرج (≤ 30 يومًا)',
        value: boundedCritical,
        color: '#b45309',
        hint: 'يتطلب تصريفًا فوريًا أو متابعة عاجلة',
      },
      {
        id: 'expired',
        label: 'منتهي الصلاحية',
        value: expired,
        color: '#dc2626',
        hint: 'محجوب عن الصرف تلقائيًا',
      },
    ];

    const computedTotal = total > 0 ? total : raw.reduce((s, x) => s + x.value, 0);
    return {
      total: computedTotal,
      items: raw.map((seg) => ({
        ...seg,
        pct: computedTotal > 0 ? Math.round((seg.value / computedTotal) * 1000) / 10 : 0,
      })),
    };
  }, [summary]);

  const alertBars = useMemo(() => {
    const grouped = {
      expired_batch: 0,
      expiring_soon: 0,
      out_of_stock: 0,
      low_stock: 0,
    };
    for (const alert of alertsList) {
      if (alert?.type && Object.prototype.hasOwnProperty.call(grouped, alert.type)) {
        grouped[alert.type] += 1;
      }
    }
    const maxVal = Math.max(1, ...Object.values(grouped));
    return ALERT_TYPE_META.map((meta) => ({
      ...meta,
      count: grouped[meta.key] ?? 0,
      ratio: Math.round(((grouped[meta.key] ?? 0) / maxVal) * 100),
    }));
  }, [alertsList]);

  const movementEntries = useMemo(() => {
    const byType = summary?.movementsByType ?? {};
    const entries = Object.entries(byType)
      .map(([type, count]) => ({
        type,
        label: MOVEMENT_TYPE_LABELS[type] ?? type,
        count: Number(count) || 0,
      }))
      .sort((a, b) => b.count - a.count);
    const maxCount = Math.max(1, ...entries.map((e) => e.count));
    return entries.map((e) => ({
      ...e,
      pct: Math.round((e.count / maxCount) * 100),
    }));
  }, [summary]);

  if (!summary) return null;

  const totalUnits = stockSegments.total ?? 0;
  const donutItems = stockSegments.items ?? [];
  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  // Build SVG stroke-dasharray arcs for real values > 0
  let cumulativeOffset = 0;
  const donutArcs = donutItems
    .filter((item) => item.value > 0 && totalUnits > 0)
    .map((item) => {
      const length = (item.value / totalUnits) * circumference;
      const arc = {
        ...item,
        dashArray: `${Math.max(2, length - 2)} ${circumference}`,
        dashOffset: -cumulativeOffset,
      };
      cumulativeOffset += length;
      return arc;
    });

  const focusedSegment =
    donutItems.find((x) => x.id === activeSegment) ??
    donutItems.find((x) => x.value > 0) ??
    donutItems[0] ??
    null;

  const costVal = Number(summary.value?.cost) || 0;
  const sellVal = Number(summary.value?.selling) || 0;
  const marginVal = Math.max(0, sellVal - costVal);
  const marginPct = sellVal > 0 ? Math.round(((sellVal - costVal) / sellVal) * 1000) / 10 : 0;
  const costRatio = sellVal > 0 ? Math.min(100, Math.round((costVal / sellVal) * 100)) : 0;
  const totalAlertsCount = alertCounts?.total ?? alertsList.length;

  return (
    <section className="card analytics-showcase" aria-label="التحليلات والرسوم البيانية التفاعلية للمخزون">
      <div className="card-head">
        <div>
          <h2 className="section-title">التحليلات التفاعلية لصحة المخزون</h2>
          <p className="muted small" style={{ margin: 0 }}>
            قراءة بصرية لحظية من بيانات الدفعات والتنبيهات والحركات الفعلية في صيدليتك.
          </p>
        </div>
        <Link className="btn btn-soft btn-sm" to="/app/reports">
          التقارير التفصيلية
        </Link>
      </div>

      <div className="analytics-grid">
        {/* 1. Interactive Stock Health Donut */}
        <article className="chart-panel">
          <div className="chart-panel-head">
            <div>
              <h3>توزيع صلاحية الوحدات</h3>
              <span className="hint">مرّر المؤشر أو انقر على أي شريحة للتفصيل</span>
            </div>
            <span className="badge badge-muted">{formatTabularValue(totalUnits)} وحدة</span>
          </div>

          {totalUnits > 0 ? (
            <div className="donut-layout">
              <div className="donut-svg-wrap">
                <svg viewBox="0 0 150 150" className="donut-svg" role="img" aria-label="رسم دائري لتوزيع صلاحية وحدات المخزون">
                  <circle
                    cx="75"
                    cy="75"
                    r={radius}
                    fill="none"
                    stroke="rgba(15, 58, 86, 0.08)"
                    strokeWidth="18"
                  />
                  {donutArcs.map((arc) => {
                    const isFocused = activeSegment === arc.id;
                    return (
                      <circle
                        key={arc.id}
                        cx="75"
                        cy="75"
                        r={radius}
                        fill="none"
                        stroke={arc.color}
                        strokeWidth={isFocused ? 21 : 17}
                        strokeDasharray={arc.dashArray}
                        strokeDashoffset={arc.dashOffset}
                        strokeLinecap="butt"
                        transform="rotate(-90 75 75)"
                        className="donut-segment"
                        tabIndex={0}
                        role="button"
                        aria-label={`${arc.label}: ${arc.value} وحدة (${arc.pct}%)`}
                        onMouseEnter={() => setActiveSegment(arc.id)}
                        onMouseLeave={() => setActiveSegment(null)}
                        onFocus={() => setActiveSegment(arc.id)}
                        onBlur={() => setActiveSegment(null)}
                        onClick={() => setActiveSegment((prev) => (prev === arc.id ? null : arc.id))}
                      />
                    );
                  })}
                </svg>
                <div className="donut-center">
                  <span className="donut-center-label">
                    {activeSegment && focusedSegment ? `${focusedSegment.pct}%` : 'إجمالي الوحدات'}
                  </span>
                  <strong className="donut-center-value">
                    <AnimatedNumber value={activeSegment && focusedSegment ? focusedSegment.value : totalUnits} />
                  </strong>
                </div>
              </div>

              <div className="chart-legend">
                {donutItems.map((item) => {
                  const isActive = activeSegment === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`legend-row${isActive ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => setActiveSegment(item.id)}
                      onMouseLeave={() => setActiveSegment(null)}
                      onClick={() => setActiveSegment((prev) => (prev === item.id ? null : item.id))}
                    >
                      <span className="legend-dot" style={{ background: item.color }} aria-hidden="true" />
                      <span className="legend-label">{item.label}</span>
                      <span className="legend-val tabular-num">
                        {formatTabularValue(item.value)} ({item.pct}%)
                      </span>
                    </button>
                  );
                })}
                {focusedSegment && (
                  <p className="chart-focus-note small muted" style={{ margin: '0.25rem 0 0' }}>
                    {focusedSegment.hint}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="state-box">لا توجد وحدات مخزون مسجّلة لعرض التوزيع بعد.</div>
          )}
        </article>

        {/* 2. Interactive Alerts Risk Breakdown */}
        <article className="chart-panel">
          <div className="chart-panel-head">
            <div>
              <h3>تصنيف التنبيهات النشطة</h3>
              <span className="hint">توزيع التنبيهات الحقيقية حسب النوع والشدة</span>
            </div>
            <Link to="/app/alerts" className={totalAlertsCount > 0 ? 'badge badge-warn' : 'badge'}>
              {formatTabularValue(totalAlertsCount)} تنبيه
            </Link>
          </div>

          <div className="bar-chart-list" role="list" aria-label="رسم بياني للتنبيهات حسب النوع">
            {alertBars.map((bar) => {
              const isHover = hoveredAlertType === bar.key;
              return (
                <div
                  key={bar.key}
                  role="listitem"
                  className={`bar-chart-row${isHover ? ' is-hovered' : ''}`}
                  onMouseEnter={() => setHoveredAlertType(bar.key)}
                  onMouseLeave={() => setHoveredAlertType(null)}
                >
                  <div className="bar-row-meta">
                    <span className="bar-row-title">{bar.label}</span>
                    <strong className="bar-row-count tabular-num">{formatTabularValue(bar.count)}</strong>
                  </div>
                  <div className="bar-track" aria-hidden="true">
                    <div
                      className="bar-fill"
                      style={{
                        width: bar.count > 0 ? `${Math.max(8, bar.ratio)}%` : '0%',
                        background: bar.color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="severity-summary-row">
            <span className="badge badge-danger">حرج: {alertCounts?.high ?? 0}</span>
            <span className="badge badge-warn">متوسط: {alertCounts?.medium ?? 0}</span>
            <span className="badge badge-muted">نواقص: {summary.lowStock?.length ?? 0}</span>
          </div>
        </article>

        {/* 3. Financial Valuation & Movement Activity */}
        <article className="chart-panel">
          <div className="chart-panel-head">
            <div>
              <h3>القيمة المالية وحركات المخزون</h3>
              <span className="hint">مقارنة التكلفة مقابل قيمة البيع وحجم الحركات</span>
            </div>
            <span className="badge">{summary.counts?.movements ?? 0} حركة</span>
          </div>

          <div className="valuation-card-box">
            <div className="valuation-pair">
              <div>
                <span className="muted small">إجمالي البيع المتوقع</span>
                <strong className="valuation-num">
                  <AnimatedNumber value={sellVal} decimals={sellVal % 1 !== 0 ? 2 : 0} />
                </strong>
              </div>
              <div>
                <span className="muted small">تكلفة الشراء</span>
                <strong className="valuation-num">
                  <AnimatedNumber value={costVal} decimals={costVal % 1 !== 0 ? 2 : 0} />
                </strong>
              </div>
              <div>
                <span className="muted small">الهامش المقدّر</span>
                <strong className="valuation-num" style={{ color: 'var(--success)' }}>
                  {marginVal > 0 ? `+${formatTabularValue(marginVal, marginVal % 1 !== 0 ? 2 : 0)} (${marginPct}%)` : '—'}
                </strong>
              </div>
            </div>
            <div className="valuation-bar-wrap" aria-label={`نسبة التكلفة إلى سعر البيع ${costRatio}%`}>
              <div className="valuation-bar-track">
                <div className="valuation-bar-cost" style={{ width: `${costRatio}%` }} />
              </div>
              <div className="valuation-bar-caption">
                <span>التكلفة ({costRatio}%)</span>
                <span>الهامش ({Math.max(0, 100 - costRatio)}%)</span>
              </div>
            </div>
          </div>

          {movementEntries.length > 0 ? (
            <div className="bar-chart-list bar-chart-compact">
              {movementEntries.slice(0, 4).map((mv) => (
                <div key={mv.type} className="bar-chart-row">
                  <div className="bar-row-meta">
                    <span className="bar-row-title">{mv.label}</span>
                    <strong className="bar-row-count tabular-num">{formatTabularValue(mv.count)}</strong>
                  </div>
                  <div className="bar-track" aria-hidden="true">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${Math.max(8, mv.pct)}%`,
                        background: mv.type === 'write_off' ? '#dc2626' : mv.type === 'receive' ? '#059669' : '#0a526e',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="state-box" style={{ padding: '0.75rem' }}>
              لا توجد حركات مسجّلة حتى الآن — ابدأ من <Link to="/app/movements" style={{ textDecoration: 'underline', fontWeight: 600 }}>الصرف والحركات</Link>.
            </div>
          )}
        </article>
      </div>
    </section>
  );
}
