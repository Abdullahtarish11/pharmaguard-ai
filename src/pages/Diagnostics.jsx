import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../context.jsx';

export default function Diagnostics() {
  const { session, me } = useApp();
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sql, setSql] = useState(null);
  const [copied, setCopied] = useState(false);

  const token = session?.access_token;
  const isOwner = me?.role === 'owner';

  const run = useCallback(async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.diagnostics(token);
      setReport(data);
    } catch (err) {
      setError(err.message);
      setReport(null);
    } finally {
      setBusy(false);
    }
  }, [token]);

  useEffect(() => {
    if (isOwner) run();
  }, [isOwner, run]);

  async function loadSql() {
    try {
      const text = await api.setupSql();
      setSql(text);
    } catch (err) {
      setError(err.message);
    }
  }

  async function copySql() {
    try {
      const text = sql ?? (await api.setupSql());
      setSql(text);
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (err) {
      setError(`تعذر النسخ التلقائي: ${err.message}. انسخ النص يدويًا.`);
    }
  }

  if (!isOwner) {
    return (
      <div className="card">
        <h1 className="section-title">تشخيص الربط</h1>
        <div className="alert alert-warn">
          هذا التقرير متاح لمالك الصيدلية فقط، لأنه يعرض بنية المخطط وحالة RLS وأسماء الجداول.
        </div>
      </div>
    );
  }

  return (
    <div className="grid">
      <div className="card page-header-card">
        <div className="card-head">
          <div>
            <h1 className="section-title">تشخيص الربط والصلاحيات</h1>
            <p className="muted small" style={{ margin: 0 }}>
              أداة مالك الصيدلية لفحص اتصال Supabase، حالة الجداول، وسياسات الأمان RLS.
            </p>
          </div>
          <div className="btn-row" style={{ margin: 0 }}>
            <button className="btn btn-primary" type="button" onClick={run} disabled={busy}>
              {busy ? 'جارٍ الفحص…' : 'إعادة الفحص'}
            </button>
          </div>
        </div>
        {error && <div className="alert alert-error">{error}</div>}
        {report && (
          <dl className="kv">
            <dt>المشروع</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {report.project?.url || '—'}
              </span>
            </dd>
            <dt>وقت الفحص</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {report.checkedAt}
              </span>
            </dd>
            <dt>مفتاح الخدمة</dt>
            <dd>{report.connection?.usingServiceRole ? 'مستخدم على السيرفر' : 'غير مضبوط'}</dd>
            <dt>المفتاح العام</dt>
            <dd>{report.connection?.usingAnonKey ? 'مضبوط' : 'غير مضبوط'}</dd>
            <dt>زمن الاستجابة</dt>
            <dd>{report.connection?.latencyMs ?? '—'} ms</dd>
          </dl>
        )}
      </div>

      {report?.schema && (
        <div className="card">
          <div className="card-head">
            <h2 className="section-title">المخطط</h2>
            <span className={report.schema.ok ? 'badge' : 'badge badge-warn'}>
              {report.schema.ok ? `${report.schema.tableCount} جدول` : report.schema.reason || 'غير مقروء'}
            </span>
          </div>
          {report.schema.missingTables?.length > 0 && (
            <div className="alert alert-warn">
              جداول غير موجودة: <span dir="ltr">{report.schema.missingTables.join(' , ')}</span>
            </div>
          )}
          {report.schema.error && <div className="alert alert-error">{report.schema.error}</div>}
        </div>
      )}

      {report?.tables?.length > 0 && (
        <div className="card">
          <h2 className="section-title">الجداول والقراءة</h2>
          <div className="table-wrap table-mobile-cards">
            <table>
              <thead>
                <tr>
                  <th>الجدول</th>
                  <th>موجود</th>
                  <th>أعمدة</th>
                  <th>صفوف</th>
                  <th>ملاحظة</th>
                </tr>
              </thead>
              <tbody>
                {report.tables.map((table) => {
                  const colNames = report.schema?.tables?.[table.name]?.columnNames ?? [];
                  return (
                    <tr key={table.name}>
                      <td data-label="الجدول">
                        <span className="ltr-val" dir="ltr">
                          {table.name}
                        </span>
                      </td>
                      <td data-label="موجود">{table.exists === null ? '—' : table.exists ? 'نعم' : 'لا'}</td>
                      <td data-label="أعمدة">{table.columnCount}</td>
                      <td data-label="صفوف">{table.rowCount ?? '—'}</td>
                      <td data-label="ملاحظة" className="small col-wrap">
                        <span className="ltr-val" dir="ltr">
                          {table.error || (colNames.length ? colNames.join(', ') : '—')}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {report?.safetyStorageCompat?.tables?.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2 className="section-title">توافق جداول تخزين الوكيل (agent_runs / reports / inventory_alerts)</h2>
            <span className={report.safetyStorageCompat.allCompatible ? 'badge' : 'badge badge-warn'}>
              {report.safetyStorageCompat.allCompatible ? 'الأعمدة متوافقة' : 'يتطلب مراجعة'}
            </span>
          </div>
          <div className="grid">
            {report.safetyStorageCompat.tables.map((tbl) => (
              <div key={tbl.table} className="stat" style={{ gap: '0.5rem' }}>
                <div className="card-head" style={{ marginBottom: 0 }}>
                  <strong dir="ltr" style={{ fontSize: '0.96rem' }}>{tbl.table}</strong>
                  <span className={tbl.compatible ? 'badge' : 'badge badge-warn'}>
                    {tbl.compatible ? 'جاهز دون تعديل' : 'تحقق من الإلزامية'}
                  </span>
                </div>
                <div className="table-wrap table-mobile-cards">
                  <table>
                    <thead>
                      <tr>
                        <th>العمود</th>
                        <th>النوع</th>
                        <th>إلزامي</th>
                        <th>القيود / القيم المسموحة</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tbl.columns.map((col) => (
                        <tr key={col.name}>
                          <td data-label="العمود">
                            <span className="ltr-val" dir="ltr">
                              {col.name}
                            </span>
                          </td>
                          <td data-label="النوع">
                            <span className="ltr-val" dir="ltr">
                              {col.type}
                            </span>
                          </td>
                          <td data-label="إلزامي">{col.required ? 'NOT NULL' : 'اختياري'}</td>
                          <td data-label="القيود" className="small col-wrap">
                            <span className="ltr-val" dir="ltr">
                              {[
                                col.primaryKey ? 'PK' : null,
                                col.foreignKey ? 'FK' : null,
                                col.enumValues?.length ? `ENUM(${col.enumValues.join(', ')})` : null,
                              ]
                                .filter(Boolean)
                                .join(' • ') || '—'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {tbl.notes?.map((note, idx) => (
                  <p key={idx} className="muted small" style={{ margin: 0 }}>{note}</p>
                ))}
              </div>
            ))}
          </div>
          {report.safetyStorageCompat.sqlInspectionQuery && (
            <details style={{ marginTop: '0.8rem' }}>
              <summary className="details-summary-row small">
                <span>استعلام SQL قرائي لفحص قيود CHECK في محرر Supabase (دون أي تعديل)</span>
                <span className="details-chevron" aria-hidden="true">▾</span>
              </summary>
              <pre className="code" style={{ marginTop: '0.5rem' }}>
                {report.safetyStorageCompat.sqlInspectionQuery}
              </pre>
            </details>
          )}
        </div>
      )}

      <section className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2 className="section-title">RLS</h2>
            <span className={report?.rls?.installed ? 'badge' : 'badge badge-warn'}>
              {report?.rls?.installed ? 'مثبّت' : 'غير مثبّت'}
            </span>
          </div>
          {report?.rls?.error && <div className="alert alert-warn">{report.rls.error}</div>}
          {report?.rls?.installed && (
            <div className="table-wrap table-mobile-cards">
              <table>
                <thead>
                  <tr>
                    <th>الجدول</th>
                    <th>RLS</th>
                    <th>سياسات</th>
                  </tr>
                </thead>
                <tbody>
                  {(report.rls.tables ?? []).map((row) => (
                    <tr key={row.table_name}>
                      <td data-label="الجدول">
                        <span className="ltr-val" dir="ltr">
                          {row.table_name}
                        </span>
                      </td>
                      <td data-label="RLS">{row.rls_enabled ? 'مفعّل' : 'معطّل'}</td>
                      <td data-label="سياسات">{row.policy_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h2 className="section-title">الكتابة والصلاحيات</h2>
          <dl className="kv">
            <dt>اختبار الكتابة</dt>
            <dd>{report?.write?.ok ? 'ناجح (بدون بقايا)' : report?.write?.error || '—'}</dd>
            <dt>طريقة الاختبار</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {report?.write?.method || '—'}
              </span>
            </dd>
            <dt>قراءة كهوية المستخدم</dt>
            <dd>
              <span className="ltr-val" dir="ltr">
                {report?.permissions?.userScopedReads
                  ? Object.entries(report.permissions.userScopedReads)
                      .map(([table, value]) => `${table}: ${value.rowsVisible ?? value.denied ? 'ممنوع' : value.error ?? '—'}`)
                      .join(' | ')
                  : '—'}
              </span>
            </dd>
            <dt>المجهول محجوب</dt>
            <dd>{report?.permissions?.anonymousBlockedFromDiagnostics ? 'نعم' : 'غير مؤكد'}</dd>
          </dl>
        </div>
      </section>

      <div className="card">
        <div className="card-head">
          <h2 className="section-title">ملف سياسات RLS</h2>
          <div className="btn-row" style={{ margin: 0 }}>
            <button className="btn btn-soft" type="button" onClick={loadSql}>
              عرض الملف
            </button>
            <button className="btn btn-primary" type="button" onClick={copySql}>
              {copied ? 'تم النسخ ✓' : 'نسخ كل السياسات'}
            </button>
          </div>
        </div>
        {sql && <pre className="code">{sql}</pre>}
      </div>
    </div>
  );
}
