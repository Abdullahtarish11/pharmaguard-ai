import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { formatDate } from '../labels.js';
import BarcodeScannerModal from './BarcodeScannerModal.jsx';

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

function fieldStatusMeta(status) {
  if (status === 'confirmed_official') return { label: 'مصدر رسمي', className: 'badge' };
  if (status === 'local_only') return { label: 'مخزون محلي', className: 'badge badge-muted' };
  if (status === 'web_discovery') return { label: 'اكتشاف ويب (غير مؤكد)', className: 'badge badge-warn' };
  return { label: 'غير متوفر', className: 'badge badge-muted' };
}

function sourceStatusBadgeClass(src) {
  if (src?.isWebSearchEngine) {
    if (src.status === 'matched') return 'badge badge-warn';
    if (src.status === 'error') return 'badge badge-danger';
    return 'badge badge-muted';
  }
  if (src?.status === 'matched') return 'badge';
  if (src?.status === 'error') return 'badge badge-danger';
  return 'badge badge-muted';
}

export default function SmartBarcodePanel({
  token,
  canRun = false,
  initialCode = '',
}) {
  const [rawCode, setRawCode] = useState(initialCode || '');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const runLookup = useCallback(
    async (codeToLookup, zxingFormat = null) => {
      const cleaned = String(codeToLookup ?? '').trim();
      if (!token || !canRun || cleaned.length < 3) return;
      setBusy(true);
      setError(null);
      try {
        const res = await api.lookupBarcode(token, { rawCode: cleaned, zxingFormat });
        setResult(res);
      } catch (err) {
        setError(err.message);
      } finally {
        setBusy(false);
      }
    },
    [token, canRun],
  );

  useEffect(() => {
    const cleaned = String(initialCode ?? '').trim();
    if (cleaned && cleaned.length >= 3 && token && canRun) {
      setRawCode(cleaned);
      runLookup(cleaned);
    }
  }, [initialCode, token, canRun, runLookup]);

  function handleCameraDetected(detectedText, meta) {
    setScannerOpen(false);
    setRawCode(detectedText);
    runLookup(detectedText, meta?.zxingFormat ?? null);
  }

  function handleManualSubmit(event) {
    event.preventDefault();
    if (!rawCode.trim()) return;
    runLookup(rawCode.trim(), null);
  }

  const barcodeInfo = result?.barcodeInfo;
  const profile = result?.drugProfile;
  const conflicts = result?.conflicts ?? [];
  const pubmedArticles = result?.pubmedArticles ?? [];
  const allSources = result?.sources ?? [];
  const medicalSources = allSources.filter((s) => !s.isWebSearchEngine);
  const webSources = allSources.filter((s) => s.isWebSearchEngine);

  const identityRows = profile
    ? [
        { key: 'tradeName', label: 'اسم الدواء التجاري', field: profile.tradeName },
        { key: 'scientificName', label: 'الاسم العلمي', field: profile.scientificName },
        { key: 'activeIngredients', label: 'المادة الفعالة', field: profile.activeIngredients },
        { key: 'strength', label: 'التركيز', field: profile.strength },
        { key: 'dosageForm', label: 'الشكل الصيدلاني', field: profile.dosageForm },
        { key: 'manufacturer', label: 'الشركة المصنعة', field: profile.manufacturer },
        { key: 'countryOfOrigin', label: 'بلد التصنيع', field: profile.countryOfOrigin },
      ]
    : [];

  const clinicalSections = profile
    ? [
        { key: 'description', title: 'وصف الدواء', field: profile.description },
        { key: 'indications', title: 'دواعي الاستعمال', field: profile.indications },
        { key: 'warnings', title: 'التحذيرات والاحتياطات', field: profile.warnings },
        { key: 'adverseReactions', title: 'الآثار الجانبية', field: profile.adverseReactions },
        { key: 'drugInteractions', title: 'التداخلات الدوائية المعروفة', field: profile.drugInteractions },
        { key: 'dosage', title: 'معلومات الجرعات في النشرة الرسمية', field: profile.dosage },
      ]
    : [];

  return (
    <section className="card" id="smart-barcode-panel">
      <div className="card-head">
        <div>
          <h2 className="section-title">الماسح الذكي للباركود والتحقق الدوائي</h2>
          <p className="muted small" style={{ margin: 0 }}>
            يدعم مسح الكاميرا (EAN-13 وEAN-8 وUPC وGS1 DataMatrix وQR) أو الإدخال اليدوي، وينفذ بحثًا منظمًا عبر
            RxNorm وopenFDA وDailyMed وPubMed ومحرك البحث الإضافي عند تفعيله — دون أي إضافة تلقائية للمخزون.
          </p>
        </div>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button
            className="btn btn-primary"
            type="button"
            disabled={!canRun || busy}
            onClick={() => setScannerOpen(true)}
          >
            📷 مسح باركود بالكاميرا
          </button>
        </div>
      </div>

      {!canRun && (
        <div className="alert alert-warn">
          فحص الباركود متعدد المصادر متاح للمالك والصيدلي ومسؤول المخزون.
        </div>
      )}

      <form className="form" onSubmit={handleManualSubmit}>
        <div className="field">
          <label htmlFor="smart-barcode-input">
            أدخل رقم الباركود (GTIN / EAN / UPC) أو سلسلة GS1 يدويًا أو عبر قارئ USB
          </label>
          <div className="input-with-action">
            <input
              id="smart-barcode-input"
              className="input"
              dir="ltr"
              value={rawCode}
              maxLength={350}
              onChange={(e) => setRawCode(e.target.value)}
              placeholder="مثال: 0300090033018 أو (01)06291000012345(17)270831(10)LOT42(21)SER99"
              disabled={!canRun || busy}
            />
            <button
              className="btn btn-primary"
              type="submit"
              disabled={!canRun || busy || rawCode.trim().length < 3}
            >
              {busy ? 'جارٍ البحث…' : 'بحث وتحليل'}
            </button>
            {rawCode && (
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                disabled={busy}
                onClick={() => {
                  setRawCode('');
                  setResult(null);
                  setError(null);
                }}
              >
                مسح
              </button>
            )}
          </div>
          <span className="hint">
            عند مسح GS1 DataMatrix أو QR، يستخرج النظام تلقائيًا GTIN ورقم التشغيلة وتاريخ الصلاحية والرقم التسلسلي إن وُجدت.
          </span>
        </div>
      </form>

      {busy && (
        <div className="researching-banner" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <div>
            <strong className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              جارٍ تحليل الباركود والاستعلام متعدد المصادر
              <span className="thinking-dots" aria-hidden="true">
                <span /><span /><span />
              </span>
            </strong>
            <span className="muted small" style={{ display: 'block' }}>
              تفكيك GS1 ← فحص openFDA (UPC/NDC) ← توحيد الهوية في RxNorm ← استرجاع DailyMed SPL وأبحاث PubMed.
            </span>
          </div>
        </div>
      )}

      {error && (
        <div className="alert alert-error" style={{ marginTop: '0.9rem', marginBottom: 0 }}>
          {error}
        </div>
      )}

      {result && !busy && (
        <div className="grid result-reveal" style={{ marginTop: '1rem', gap: '0.95rem' }}>
          {/* حالة المطابقة + تنبيه الأصالة الإلزامي */}
          <div
            className={
              result.matchStatus === 'verified_official'
                ? 'verdict-card verdict-muted'
                : result.matchStatus === 'matched_with_conflicts'
                  ? 'verdict-card verdict-danger'
                  : 'verdict-card verdict-warn'
            }
            style={{ marginTop: 0 }}
          >
            <div className="card-head" style={{ marginBottom: 0 }}>
              <strong style={{ fontSize: '1rem' }}>{result.matchStatusLabel}</strong>
              <div className="btn-row" style={{ marginTop: 0 }}>
                <span className="badge badge-muted">قراءة فقط — لم يُضف للمخزون</span>
                {result.durationMs != null && (
                  <span className="badge badge-muted tabular-num">{result.durationMs} مللي ثانية</span>
                )}
              </div>
            </div>

            <div className="alert alert-warn" style={{ margin: 0 }}>
              {result.authenticityDisclaimer}
            </div>
          </div>

          {/* رصد التعارضات بين المصادر (إن وجدت) */}
          {conflicts.length > 0 && (
            <div className="verdict-card verdict-danger" style={{ marginTop: 0 }}>
              <strong className="small" style={{ color: '#991b1b' }}>
                تنبيهات التحقق والتعارضات المرصودة بين المصادر ({conflicts.length})
              </strong>
              <div className="grid" style={{ gap: '0.45rem' }}>
                {conflicts.map((c, idx) => (
                  <div key={`${c.code}-${idx}`} className="live-feed-item">
                    <div className="live-feed-meta">
                      <span className={c.severity === 'danger' ? 'badge badge-danger' : 'badge badge-warn'}>
                        {c.fieldLabel}
                      </span>
                    </div>
                    <p className="small" style={{ margin: '0.2rem 0 0' }}>{c.message}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* بيانات الباركود والعبوة المستخرجة */}
          <div className="chart-panel">
            <div className="chart-panel-head">
              <div>
                <h3>بيانات الباركود والعبوة المستخرجة</h3>
                <span className="muted small">القيم المستخلصة مباشرة من الرمز المقروء</span>
              </div>
              <span className="badge">{barcodeInfo?.formatLabel ?? 'رمز قياسي'}</span>
            </div>

            <div className="grid grid-4">
              <div className="stat">
                <span>رقم الباركود العالمي (GTIN)</span>
                <strong className="ltr-val small" dir="ltr">
                  {barcodeInfo?.gtin || barcodeInfo?.barcode || '—'}
                </strong>
                {barcodeInfo?.barcode && barcodeInfo?.gtin && barcodeInfo.barcode !== barcodeInfo.gtin && (
                  <span className="hint ltr-val" dir="ltr">EAN/UPC: {barcodeInfo.barcode}</span>
                )}
              </div>
              <div className="stat">
                <span>رقم التشغيلة (Lot / Batch)</span>
                <strong className="ltr-val small" dir="ltr">
                  {barcodeInfo?.batchNumber || 'غير وارد في الباركود'}
                </strong>
              </div>
              <div className="stat">
                <span>تاريخ الصلاحية</span>
                <strong className="ltr-val small" dir="ltr">
                  {barcodeInfo?.expiryDate ? formatDate(barcodeInfo.expiryDate) : 'غير وارد في الباركود'}
                </strong>
              </div>
              <div className="stat">
                <span>الرقم التسلسلي (Serial)</span>
                <strong className="ltr-val small" dir="ltr">
                  {barcodeInfo?.serialNumber || 'غير وارد في الباركود'}
                </strong>
              </div>
            </div>

            {(barcodeInfo?.validCheckDigit !== null || barcodeInfo?.gs1RegistrarHint) && (
              <div className="muted small" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem' }}>
                {barcodeInfo?.validCheckDigit === true && (
                  <span>✓ رقم التحقق القياسي (GS1 Check Digit) سليم حسابيًا.</span>
                )}
                {barcodeInfo?.validCheckDigit === false && (
                  <span style={{ color: 'var(--danger)' }}>
                    ✕ رقم التحقق القياسي غير متطابق حسابيًا — يُرجى إعادة المسح أو مراجعة الأرقام.
                  </span>
                )}
                {barcodeInfo?.gs1RegistrarHint && <span>{barcodeInfo.gs1RegistrarHint}</span>}
              </div>
            )}

            {result.localInventory?.found && (
              <div className="scan-result-card" style={{ marginTop: 0 }}>
                <div className="card-head" style={{ marginBottom: 0 }}>
                  <strong className="small">
                    تطابق في مخزون صيدليتك (للعرض فقط): {result.localInventory.name}
                  </strong>
                  <span className="badge">المتاح للصرف: {result.localInventory.availableUnits ?? 0}</span>
                </div>
                {result.localInventory.fefoBatch && (
                  <span className="muted small">
                    أول دفعة للصرف حسب FEFO: {result.localInventory.fefoBatch.batchNumber ?? '—'} (تنتهي{' '}
                    {result.localInventory.fefoBatch.expiryDate ?? '—'} — الكمية{' '}
                    {result.localInventory.fefoBatch.quantity})
                  </span>
                )}
              </div>
            )}
          </div>

          {/* البطاقة التعريفية للدواء بالعربية */}
          <div className="chart-panel">
            <div className="chart-panel-head">
              <div>
                <h3>البطاقة التعريفية للدواء</h3>
                <span className="muted small">توحيد الاسم والمادة الفعالة والتركيز والشركة المصنعة</span>
              </div>
            </div>

            <dl className="kv barcode-identity-kv">
              {identityRows.map((row) => {
                const st = fieldStatusMeta(row.field?.status);
                return (
                  <div key={row.key} className="barcode-kv-row">
                    <dt>{row.label}</dt>
                    <dd>
                      <span dir="auto" style={{ fontWeight: row.field?.available ? 700 : 400 }}>
                        {row.field?.value}
                      </span>
                      <span className={st.className} style={{ marginInlineStart: '0.45rem', fontSize: '0.72rem' }}>
                        {row.field?.sourceName && row.field?.available
                          ? `${st.label} (${row.field.sourceName})`
                          : st.label}
                      </span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>

          {/* المعلومات السريرية والنشرة الرسمية باللغة العربية */}
          <div className="grid grid-2">
            {clinicalSections.map((sec) => {
              const st = fieldStatusMeta(sec.field?.status);
              return (
                <article key={sec.key} className="chart-panel">
                  <div className="chart-panel-head">
                    <h3>{sec.title}</h3>
                    <span className={st.className}>
                      {sec.field?.sourceName && sec.field?.available ? sec.field.sourceName : st.label}
                    </span>
                  </div>
                  <p
                    className={sec.field?.available ? 'agent-answer' : 'muted small'}
                    style={sec.field?.available ? { padding: '0.75rem 0.9rem', fontSize: '0.88rem' } : { margin: 0 }}
                    dir="rtl"
                  >
                    {sec.field?.value}
                  </p>
                </article>
              );
            })}
          </div>

          {/* الأبحاث والدراسات العلمية ذات الصلة من PubMed */}
          {pubmedArticles.length > 0 && (
            <div className="chart-panel">
              <div className="chart-panel-head">
                <div>
                  <h3>الدراسات والأبحاث العلمية ذات الصلة (PubMed)</h3>
                  <span className="muted small">دراسات محكّمة مرتبطة بالمادة الفعالة</span>
                </div>
                <span className="badge">{pubmedArticles.length}</span>
              </div>
              <div className="grid" style={{ gap: '0.55rem' }}>
                {pubmedArticles.map((art) => {
                  const safeUrl = safeExternalUrl(art.url);
                  return (
                    <div key={art.pmid} className="live-feed-item">
                      <div className="live-feed-meta">
                        <span className="badge">PMID {art.pmid}</span>
                        {art.journal && <span className="muted small">{art.journal}</span>}
                        {art.publishedDate && <span className="muted small">{art.publishedDate}</span>}
                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="small"
                            style={{ color: 'var(--accent-dark)', textDecoration: 'underline', fontWeight: 600 }}
                          >
                            فتح الدراسة على PubMed
                          </a>
                        )}
                      </div>
                      <strong className="small" dir="auto">{art.title}</strong>
                      {art.summaryAr && (
                        <p className="muted small" style={{ margin: '0.2rem 0 0' }}>{art.summaryAr}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* تذييل المصادر والمراجع المصنّفة بوضوح */}
          <div className="chart-panel">
            <div className="chart-panel-head">
              <div>
                <h3>المصادر والمراجع المفحوصة</h3>
                <span className="muted small">
                  فصل صريح بين المصادر الطبية الرسمية ونتائج محرك البحث الإضافي (OpenSERP / SearXNG)
                </span>
              </div>
            </div>

            <div className="grid" style={{ gap: '0.5rem' }}>
              <strong className="small" style={{ color: 'var(--accent-dark)' }}>
                1) المصادر الطبية الرسمية والأبحاث المحكّمة والبيانات المحلية
              </strong>
              {medicalSources.map((src) => {
                const safeUrl = safeExternalUrl(src.url);
                return (
                  <div key={src.id} className="live-feed-item">
                    <div className="live-feed-meta">
                      <strong className="small">{src.name}</strong>
                      <span className={sourceStatusBadgeClass(src)}>{src.verificationLabel}</span>
                      {src.publishedDate && <span className="muted small">التاريخ: {src.publishedDate}</span>}
                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="small"
                          style={{ color: 'var(--accent-dark)', textDecoration: 'underline', fontWeight: 600 }}
                        >
                          الرابط الأصلي
                        </a>
                      )}
                    </div>
                    <div className="muted small">نوع المعلومة: {src.infoType}</div>
                  </div>
                );
              })}

              <strong className="small" style={{ color: 'var(--accent-dark)', marginTop: '0.35rem' }}>
                2) البحث الخارجي الإضافي (OpenSERP / SearXNG — اكتشاف ويب غير معتمد كمصدر طبي رسمي)
              </strong>
              {webSources.map((src) => {
                const safeUrl = safeExternalUrl(src.url);
                return (
                  <div key={src.id} className="live-feed-item">
                    <div className="live-feed-meta">
                      <strong className="small" dir="auto">{src.name}</strong>
                      <span className={sourceStatusBadgeClass(src)}>{src.verificationLabel}</span>
                      {src.publishedDate && <span className="muted small">التاريخ: {src.publishedDate}</span>}
                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="small"
                          style={{ color: 'var(--accent-dark)', textDecoration: 'underline', fontWeight: 600 }}
                        >
                          فتح الصفحة
                        </a>
                      )}
                    </div>
                    <div className="muted small">نوع المعلومة: {src.infoType}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <BarcodeScannerModal
        open={scannerOpen}
        title="مسح باركود الدواء للتحقق متعدد المصادر"
        onDetected={handleCameraDetected}
        onClose={() => setScannerOpen(false)}
      />
    </section>
  );
}
