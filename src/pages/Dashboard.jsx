import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useApp } from '../context.jsx';
import { SELF_REGISTER_ROLES, roleLabel } from '../labels.js';
import CompleteProfile from './CompleteProfile.jsx';
import AnimatedNumber from '../components/AnimatedNumber.jsx';
import DashboardCharts from '../components/DashboardCharts.jsx';
import ExpiryAlertsPanel from '../components/ExpiryAlertsPanel.jsx';
import LiveAgentsMonitor from '../components/LiveAgentsMonitor.jsx';

export default function Dashboard() {
  const { me, meError, session, config } = useApp();
  const [report, setReport] = useState(null);
  const [staff, setStaff] = useState(null);
  const [summary, setSummary] = useState(null);
  const [alertsList, setAlertsList] = useState([]);
  const [alertCounts, setAlertCounts] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [updatingId, setUpdatingId] = useState(null);

  const token = session?.access_token;
  const isOwner = me?.role === 'owner';
  const hasProfile = me?.hasProfile === true;
  const isLinked = Boolean(me?.pharmacyId);
  const canRunAgents = me?.role === 'owner' || me?.role === 'pharmacist' || me?.role === 'inventory_manager';

  const loadDashboardData = useCallback(async () => {
    if (!token || !hasProfile) return;
    setBusy(true);
    setError(null);
    try {
      const tasks = [];
      if (isOwner) {
        tasks.push(
          api.diagnostics(token).catch((err) => ({ error: err.message })),
          api.staff(token).catch((err) => ({ error: err.message })),
        );
      } else {
        tasks.push(Promise.resolve(null), Promise.resolve(null));
      }

      if (isLinked) {
        tasks.push(
          api.reportSummary(token).catch(() => null),
          api.alerts(token).catch(() => null),
        );
      } else {
        tasks.push(Promise.resolve(null), Promise.resolve(null));
      }

      const [diagnostics, staffList, summaryData, alertsData] = await Promise.all(tasks);
      if (isOwner) {
        setReport(diagnostics);
        setStaff(staffList);
      }
      setSummary(summaryData?.summary ?? null);
      setAlertsList(Array.isArray(alertsData?.alerts) ? alertsData.alerts : []);
      setAlertCounts(alertsData?.counts ? { total: alertsData.total, ...alertsData.counts } : null);
    } finally {
      setBusy(false);
    }
  }, [token, hasProfile, isOwner, isLinked]);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  useEffect(() => {
    if (!token || !hasProfile || !isLinked) return undefined;
    const timer = setInterval(loadDashboardData, 60_000);
    const onFocus = () => loadDashboardData();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [token, hasProfile, isLinked, loadDashboardData]);

  async function handleStaffUpdate(memberId, payload, successMessage) {
    if (!token || !memberId) return;
    setUpdatingId(memberId);
    setError(null);
    setNotice(null);
    try {
      await api.updateStaff(token, memberId, payload);
      setNotice(successMessage);
      await loadDashboardData();
    } catch (err) {
      setError(err.message);
    } finally {
      setUpdatingId(null);
    }
  }

  if (meError) {
    return (
      <div className="card">
        <h1 className="section-title">تعذر تحميل الحساب</h1>
        <div className="alert alert-error">{meError}</div>
        <p className="muted small">
          تحقق من إعدادات Supabase في متغيرات البيئة، ومن وجود ملف شخصي مرتبط بحسابك في جدول profiles.
        </p>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="centered">
        <div className="spinner" />
        <p className="muted">جارٍ تحميل الحساب…</p>
      </div>
    );
  }

  if (!hasProfile) return <CompleteProfile />;

  const connection = report?.connection;
  const write = report?.write;
  const rls = report?.rls;
  const tables = Array.isArray(report?.tables) ? report.tables : [];
  const totalRows = tables.reduce((sum, table) => sum + (table.rowCount ?? 0), 0);

  return (
    <div className="grid">
      <section className="card page-header-card">
        <div className="card-head" style={{ marginBottom: isLinked && summary ? '0.9rem' : 0 }}>
          <div>
            <h1 className="section-title">مرحبًا {me.profile?.fullName || 'بك'} في PharmaGuard AI</h1>
            <p className="muted small" style={{ margin: 0 }}>
              {isLinked
                ? 'وصول سريع لأهم المهام اليومية: فحص التداخلات الدوائية، إدارة المخزون بالباركود، الصرف الذكي FEFO، والتنبيهات.'
                : 'حسابك مسجّل بنجاح — بانتظار ربطك بالصيدلية من قِبل المالك لتفعيل المخزون والتنبيهات الحية.'}
            </p>
          </div>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <span className="badge">{roleLabel(me.role)}</span>
            <span className={isLinked ? 'badge' : 'badge badge-warn'}>
              {isLinked ? 'مرتبط بالصيدلية' : 'بانتظار الربط'}
            </span>
          </div>
        </div>

        {isLinked && summary && (
          <div className="grid grid-4" style={{ marginBottom: '1rem' }}>
            <div className="stat kpi-stat-card">
              <span>الأصناف المسجّلة</span>
              <strong>
                <AnimatedNumber value={summary.counts?.medicines ?? 0} />
              </strong>
              <span className="hint">الدفعات: {summary.counts?.batches ?? 0}</span>
            </div>
            <div className="stat kpi-stat-card">
              <span>الوحدات القابلة للصرف</span>
              <strong>
                <AnimatedNumber value={summary.units?.sellable ?? 0} />
              </strong>
              <span className="hint">منتهية: {summary.units?.expired ?? 0}</span>
            </div>
            <div className={`stat kpi-stat-card ${(alertCounts?.high ?? 0) > 0 ? 'kpi-danger' : (alertCounts?.total ?? 0) > 0 ? 'kpi-warn' : ''}`}>
              <span>التنبيهات النشطة</span>
              <strong>
                <AnimatedNumber value={alertCounts?.total ?? 0} />
              </strong>
              <span className="hint">حرجة: {alertCounts?.high ?? 0}</span>
            </div>
            <div className="stat kpi-stat-card kpi-dark">
              <span>قيمة المخزون (بيع)</span>
              <strong>
                <AnimatedNumber
                  value={summary.value?.selling ?? 0}
                  decimals={(Number(summary.value?.selling) || 0) % 1 !== 0 ? 2 : 0}
                />
              </strong>
              <span className="hint">التكلفة: {summary.value?.cost ?? 0}</span>
            </div>
          </div>
        )}

        {isLinked && (
          <div className="grid grid-3">
            <Link className="quick-action-card" to="/app/agent">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </div>
              <div>
                <strong>فحص سلامة الأدوية</strong>
                <span className="muted">تداخلات ونشرات رسمية وأبحاث</span>
              </div>
            </Link>

            <Link className="quick-action-card" to="/app/inventory">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                </svg>
              </div>
              <div>
                <strong>المخزون والباركود</strong>
                <span className="muted">إضافة أدوية ودفعات ومسح GS1</span>
              </div>
            </Link>

            <Link className="quick-action-card" to="/app/movements">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 3v18M10 18l-7-7 7-7M10 11h11" />
                </svg>
              </div>
              <div>
                <strong>الصرف الذكي (FEFO)</strong>
                <span className="muted">صرف الأقرب انتهاءً وحركات المخزون</span>
              </div>
            </Link>

            <Link className="quick-action-card" to="/app/alerts">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
              </div>
              <div>
                <strong>التنبيهات ({alertCounts?.total ?? 0})</strong>
                <span className="muted">نقص الكمية والدفعات القريبة من الانتهاء</span>
              </div>
            </Link>

            <Link className="quick-action-card" to="/app/reports">
              <div className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 3v18h18" />
                  <path d="m19 9-5 5-4-4-3 3" />
                </svg>
              </div>
              <div>
                <strong>التقارير والتحليل</strong>
                <span className="muted">ملخص مالي ولقطات قابلة للطباعة</span>
              </div>
            </Link>

            {isOwner && (
              <Link className="quick-action-card" to="/app/diagnostics">
                <div className="feature-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </div>
                <div>
                  <strong>تشخيص الربط وRLS</strong>
                  <span className="muted">فحص قاعدة البيانات والصلاحيات</span>
                </div>
              </Link>
            )}
          </div>
        )}
      </section>

      {isLinked && summary && (
        <DashboardCharts
          summary={summary}
          alertsList={alertsList}
          alertCounts={alertCounts}
        />
      )}

      {isLinked && (
        <LiveAgentsMonitor
          token={token}
          canRun={canRunAgents}
          onLiveSweep={loadDashboardData}
        />
      )}

      {isLinked && (
        <ExpiryAlertsPanel
          summary={summary}
          alerts={alertsList}
          loading={busy}
          onRefresh={loadDashboardData}
        />
      )}

      <section className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2 className="section-title">بطاقة الحساب</h2>
            <span className="badge">{roleLabel(me.role)}</span>
          </div>
          <dl className="kv">
            <dt>الاسم</dt>
            <dd>{me.profile?.fullName || '—'}</dd>
            <dt>البريد</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {me.user?.email || me.profile?.email || '—'}
              </span>
            </dd>
            <dt>الدور</dt>
            <dd>{roleLabel(me.role)}</dd>
            <dt>معرّف الصيدلية</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {me.pharmacyId || 'غير مرتبط بعد'}
              </span>
            </dd>
            <dt>حالة الربط</dt>
            <dd>
              {config?.ready ? (
                <span className="badge">المفاتيح مكتملة</span>
              ) : (
                <span className="badge badge-warn">ناقص: {config?.missing?.join(' , ') || 'مفاتيح'}</span>
              )}
            </dd>
          </dl>
          {me.role !== 'owner' && !me.pharmacyId && (
            <div className="alert alert-warn" style={{ marginTop: '0.9rem', marginBottom: 0 }}>
              حسابك غير مرتبط بصيدلية بعد. اطلب من مالك الصيدلية ربط حسابك من جدول الموظفين في لوحة التحكم.
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h2 className="section-title">{isOwner ? 'حالة قاعدة البيانات' : 'ملخص الصيدلية'}</h2>
            <button className="btn btn-soft btn-sm" type="button" onClick={loadDashboardData} disabled={busy}>
              {busy ? 'جارٍ التحديث…' : 'تحديث'}
            </button>
          </div>
          {!isOwner && !isLinked && (
            <div className="state-box">ستظهر إحصائيات المخزون والتنبيهات فور ربط حسابك بالصيدلية.</div>
          )}
          {!isOwner && isLinked && summary && (
            <div className="grid grid-3">
              <div className="stat">
                <span>الأدوية</span>
                <strong>
                  <AnimatedNumber value={summary.counts?.medicines ?? 0} />
                </strong>
              </div>
              <div className="stat">
                <span>وحدات صالحة</span>
                <strong>
                  <AnimatedNumber value={summary.units?.sellable ?? 0} />
                </strong>
              </div>
              <div className="stat">
                <span>التنبيهات</span>
                <strong>
                  <AnimatedNumber value={alertCounts?.total ?? 0} />
                </strong>
                <span className="hint">حرجة: {alertCounts?.high ?? 0}</span>
              </div>
            </div>
          )}
          {isOwner && report?.error && <div className="alert alert-error">{report.error}</div>}
          {isOwner && connection && (
            <div className="grid grid-2">
              <div className="stat">
                <span>الاتصال</span>
                <strong>{connection.ok ? 'ناجح' : 'فاشل'}</strong>
                <span className="hint">{connection.latencyMs} ms</span>
              </div>
              <div className="stat">
                <span>RLS</span>
                <strong>{rls?.installed ? 'مثبّت' : 'غير مثبّت'}</strong>
                <span className="hint">{rls?.installed ? `${rls.tables?.length ?? 0} جدول` : 'شغّل ملف السياسات'}</span>
              </div>
              <div className="stat">
                <span>اختبار الكتابة</span>
                <strong>{write?.ok ? 'ناجح' : 'لم ينجح'}</strong>
                <span className="hint">{write?.method ?? '—'}</span>
              </div>
              <div className="stat">
                <span>الجداول</span>
                <strong>{tables.length}</strong>
                <span className="hint">صفوف: {totalRows}</span>
              </div>
            </div>
          )}
          {isOwner && connection && !connection.ok && (
            <div className="alert alert-error" style={{ marginTop: '0.9rem', marginBottom: 0 }}>
              {connection.error}
            </div>
          )}
          {isOwner && (
            <div className="btn-row">
              <Link className="btn btn-primary btn-sm" to="/app/diagnostics">
                تقرير التشخيص الكامل
              </Link>
            </div>
          )}
        </div>
      </section>

      {isOwner && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="section-title">إدارة الموظفين</h2>
              <p className="muted small" style={{ margin: 0 }}>
                اربط الموظفين المسجلين بصيدليتك أو عدّل أدوارهم الوظيفية فورًا.
              </p>
            </div>
            <span className="badge badge-muted">{staff?.staff?.length ?? 0} حساب</span>
          </div>
          {staff?.error && <div className="alert alert-error">{staff.error}</div>}
          {error && <div className="alert alert-error">{error}</div>}
          {notice && <div className="alert alert-success">{notice}</div>}
          {staff?.staff?.length ? (
            <div className="table-wrap table-mobile-cards">
              <table>
                <thead>
                  <tr>
                    <th>الاسم</th>
                    <th>البريد</th>
                    <th>الدور</th>
                    <th>الحالة</th>
                    <th>إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {staff.staff.map((member) => (
                    <tr key={member.id}>
                      <td data-label="الاسم">{member.fullName || '—'}</td>
                      <td data-label="البريد">
                        <span className="ltr-val" dir="ltr">
                          {member.email || '—'}
                        </span>
                      </td>
                      <td data-label="الدور">
                        {member.isSelf || member.role === 'owner' ? (
                          member.roleLabel
                        ) : (
                          <select
                            className="select select-compact"
                            value={member.role ?? 'pharmacist'}
                            disabled={updatingId === member.id}
                            onChange={(event) =>
                              handleStaffUpdate(
                                member.id,
                                { role: event.target.value },
                                `تم تحديث دور ${member.fullName || member.email} إلى ${roleLabel(event.target.value)}.`,
                              )
                            }
                          >
                            {SELF_REGISTER_ROLES.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td data-label="الحالة">
                        <span className={member.linked ? 'badge' : 'badge badge-warn'}>
                          {member.linked ? 'مرتبط بالصيدلية' : 'بانتظار الربط'}
                        </span>
                      </td>
                      <td data-label="إجراءات" className="td-actions">
                        {member.isSelf || member.role === 'owner' ? (
                          <span className="muted small">—</span>
                        ) : !member.linked ? (
                          <button
                            className="btn btn-primary btn-sm"
                            type="button"
                            disabled={updatingId === member.id}
                            onClick={() =>
                              handleStaffUpdate(
                                member.id,
                                { linkToMyPharmacy: true },
                                `تم ربط ${member.fullName || member.email} بصيدليتك.`,
                              )
                            }
                          >
                            {updatingId === member.id ? 'جارٍ الربط…' : 'ربط بصيدليتي'}
                          </button>
                        ) : (
                          <button
                            className="btn btn-ghost btn-sm"
                            type="button"
                            disabled={updatingId === member.id}
                            onClick={() =>
                              handleStaffUpdate(
                                member.id,
                                { unlinkFromPharmacy: true },
                                `تم فك ربط ${member.fullName || member.email} من الصيدلية.`,
                              )
                            }
                          >
                            فك الربط
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="state-box">لا يوجد موظفون مسجّلون بعد.</div>
          )}
        </section>
      )}
    </div>
  );
}
