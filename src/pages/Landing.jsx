import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useApp } from '../context.jsx';
import ExpiryAlertsPanel from '../components/ExpiryAlertsPanel.jsx';

export default function Landing() {
  const { config, session, me } = useApp();
  const [status, setStatus] = useState(null);
  const [expiryData, setExpiryData] = useState({ summary: null, alerts: [], loading: false });

  const token = session?.access_token;
  const isLinked = Boolean(me?.pharmacyId);

  const loadExpiryAlerts = useCallback(async () => {
    if (!token || !isLinked) return;
    setExpiryData((prev) => ({ ...prev, loading: true }));
    try {
      const [summaryRes, alertsRes] = await Promise.all([
        api.reportSummary(token).catch(() => null),
        api.alerts(token).catch(() => null),
      ]);
      setExpiryData({
        summary: summaryRes?.summary ?? null,
        alerts: Array.isArray(alertsRes?.alerts) ? alertsRes.alerts : [],
        loading: false,
      });
    } catch {
      setExpiryData((prev) => ({ ...prev, loading: false }));
    }
  }, [token, isLinked]);

  useEffect(() => {
    let alive = true;
    api
      .bootstrapStatus()
      .then((data) => {
        if (alive) setStatus(data);
      })
      .catch(() => {
        if (alive) setStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!token || !isLinked) return undefined;
    loadExpiryAlerts();
    const timer = setInterval(loadExpiryAlerts, 60_000);
    return () => clearInterval(timer);
  }, [token, isLinked, loadExpiryAlerts]);

  const keysReady = Boolean(config?.anonKeyPresent && config?.serviceRolePresent);

  return (
    <div className="grid">
      <section className="hero-panel">
        <div className="hero">
          <div>
            <span className="eyebrow">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
              منصة ذكية لإدارة الصيدلية وسلامة الدواء
            </span>
            <h1>قرارات دوائية أدق، وصرف آمن بدون مفاجآت</h1>
            <p className="lead">
              تجمع PharmaGuard AI بين مراقبة المخزون والصلاحية بالترتيب الزمني (FEFO) وبين وكيل سلامة الأدوية
              المعتمد على المراجع السريرية الرسمية والأبحاث الطبية الموثوقة.
            </p>
            <div className="btn-row btn-row-mobile-stack">
              {session ? (
                <>
                  <Link className="btn btn-primary" to="/app">
                    الانتقال إلى لوحة التحكم
                  </Link>
                  <Link className="btn btn-soft" to="/app/agent">
                    فحص تداخلات الأدوية
                  </Link>
                </>
              ) : (
                <>
                  <Link className="btn btn-primary" to="/login">
                    تسجيل الدخول
                  </Link>
                  <Link className="btn btn-soft" to="/register">
                    إنشاء حساب موظف
                  </Link>
                  <Link className="btn btn-ghost" to="/setup">
                    تهيئة أول مالك
                  </Link>
                </>
              )}
            </div>
          </div>

          <div className="grid">
            <div className="feature-card">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </div>
              <h3>فحص سلامة الأدوية</h3>
              <p className="muted small" style={{ marginBottom: 0 }}>
                تحليل التداخلات الدوائية والتحذيرات السريرية مع فصل واضح بين المراجع الرسمية والأبحاث ونتائج الويب.
              </p>
            </div>

            <div className="feature-card">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <path d="M7 8h10M7 12h6M7 16h4" />
                </svg>
              </div>
              <h3>صرف ذكي حسب FEFO</h3>
              <p className="muted small" style={{ marginBottom: 0 }}>
                اقتراح الدفعة الأقرب لانتهاء الصلاحية تلقائيًا مع قراءة الباركود بالكاميرا وتحديث فوري للكميات.
              </p>
            </div>

            <div className="feature-card">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
              </div>
              <h3>تنبيهات استباقية</h3>
              <p className="muted small" style={{ marginBottom: 0 }}>
                رصد الدفعات المنتهية أو القريبة من الانتهاء ونقص المخزون لحماية المرضى وتقليل الهدر الدوائي.
              </p>
            </div>
          </div>
        </div>
      </section>

      <div className="sources-strip">
        <span className="small muted" style={{ fontWeight: 600 }}>
          مصادر التحقق الدوائي المعتمدة:
        </span>
        <span className="badge">RxNorm (NIH)</span>
        <span className="badge">openFDA</span>
        <span className="badge">DailyMed</span>
        <span className="badge badge-muted">PubMed</span>
        <span className="badge badge-muted">OpenSERP / SearXNG</span>
      </div>

      {isLinked && (
        <ExpiryAlertsPanel
          summary={expiryData.summary}
          alerts={expiryData.alerts}
          loading={expiryData.loading}
          onRefresh={loadExpiryAlerts}
        />
      )}

      <details className="card tech-details">
        <summary>
          <span>حالة الربط والإعداد التقني للخادم</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
            <span className={keysReady ? 'badge' : 'badge badge-warn'}>
              {keysReady ? 'النظام مهيّأ ومتصل' : 'بانتظار إكمال الإعداد'}
            </span>
            <span className="details-chevron" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div style={{ marginTop: '0.9rem' }}>
          <dl className="kv">
            <dt>مشروع Supabase</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {config?.supabaseUrl || '—'}
              </span>
            </dd>
            <dt>المفتاح العام</dt>
            <dd>{config?.anonKeyPresent ? 'مضبوط (آمن للمتصفح)' : 'غير مضبوط'}</dd>
            <dt>مفتاح الخدمة</dt>
            <dd>{config?.serviceRolePresent ? 'مضبوط على السيرفر فقط' : 'غير مضبوط'}</dd>
            <dt>رمز التهيئة</dt>
            <dd>{config?.bootstrapTokenPresent ? 'مضبوط' : 'غير مضبوط'}</dd>
            <dt>مالك الصيدلية</dt>
            <dd>
              {status?.ownerExists === true
                ? 'موجود'
                : status?.ownerExists === false
                  ? 'لا يوجد بعد'
                  : 'غير معروف'}
            </dd>
          </dl>
          {config?.missing?.length > 0 && (
            <div className="alert alert-warn" style={{ marginTop: '0.9rem', marginBottom: 0 }}>
              متغيرات ناقصة: <span className="ltr-val" dir="ltr">{config.missing.join(' , ')}</span> — تُضاف من
              Settings → Environment variables.
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
