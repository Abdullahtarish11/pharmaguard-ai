import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

const CAMERA_ERROR_MESSAGES = {
  NotAllowedError: 'تم رفض إذن الكاميرا. اسمح للمتصفح بالوصول إلى الكاميرا أو استخدم الإدخال اليدوي أدناه.',
  PermissionDeniedError: 'تم رفض إذن الكاميرا. اسمح للمتصفح بالوصول إلى الكاميرا أو استخدم الإدخال اليدوي أدناه.',
  NotFoundError: 'لم يُعثر على كاميرا متصلة بهذا الجهاز. يمكنك استخدام قارئ USB أو كتابة الرمز أدناه.',
  NotReadableError: 'الكاميرا مستخدمة من تطبيق آخر حاليًا.',
  OverconstrainedError: 'تعذر تشغيل الكاميرا بالإعدادات المطلوبة.',
};

function formatZxingSymbology(result) {
  const fmt = result?.getBarcodeFormat?.();
  if (fmt == null) return null;
  if (typeof fmt === 'string') return fmt;
  return BarcodeFormat[fmt] ?? String(fmt);
}

export default function BarcodeScannerModal({ open, title = 'مسح الباركود بالكاميرا', onDetected, onClose }) {
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const detectedOnceRef = useRef(false);

  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [cameraError, setCameraError] = useState(null);
  const [starting, setStarting] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    detectedOnceRef.current = false;
    setCameraError(null);
    setTorchSupported(false);
    setTorchOn(false);
    setManualCode('');

    let cancelled = false;

    async function startScanner() {
      if (!navigator?.mediaDevices?.getUserMedia) {
        setCameraError('المتصفح أو السياق الحالي لا يدعم تشغيل الكاميرا (تأكد من فتح التطبيق عبر HTTPS).');
        return;
      }
      setStarting(true);
      try {
        const hints = new Map();
        hints.set(DecodeHintType.TRY_HARDER, true);
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.DATA_MATRIX,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
        ]);
        const reader = new BrowserMultiFormatReader(hints);

        const videoInputs = await BrowserMultiFormatReader.listVideoInputDevices().catch(() => []);
        if (!cancelled && videoInputs.length > 0) {
          setDevices(videoInputs);
        }

        const constraints = selectedDeviceId
          ? {
              video: {
                deviceId: { exact: selectedDeviceId },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
            }
          : {
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
            };

        const controls = await reader.decodeFromConstraints(constraints, videoRef.current, (result) => {
          if (cancelled || detectedOnceRef.current) return;
          if (result) {
            const text = result.getText?.();
            if (text && text.trim()) {
              detectedOnceRef.current = true;
              const zxingFormat = formatZxingSymbology(result);
              try {
                controlsRef.current?.stop();
              } catch {
                // ignore stop errors
              }
              onDetected(text.trim(), { zxingFormat });
            }
          }
        });

        if (cancelled) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;

        // فحص دعم الفلاش/الكشاف في الكاميرا الخلفية للهواتف
        try {
          const stream = videoRef.current?.srcObject;
          const track = stream?.getVideoTracks?.()?.[0];
          const caps = track?.getCapabilities?.();
          if (!cancelled && caps?.torch) {
            setTorchSupported(true);
          }
        } catch {
          // تجاهل في المتصفحات التي لا تدعم getCapabilities
        }
      } catch (err) {
        if (!cancelled) {
          const friendly = CAMERA_ERROR_MESSAGES[err?.name] ?? err?.message ?? 'تعذر تشغيل الكاميرا.';
          setCameraError(friendly);
        }
      } finally {
        if (!cancelled) setStarting(false);
      }
    }

    startScanner();

    return () => {
      cancelled = true;
      try {
        controlsRef.current?.stop();
      } catch {
        // ignore stop errors
      }
      controlsRef.current = null;
    };
  }, [open, selectedDeviceId, onDetected]);

  if (!open) return null;

  async function toggleTorch() {
    try {
      if (controlsRef.current?.switchTorch) {
        const next = !torchOn;
        await controlsRef.current.switchTorch(next);
        setTorchOn(next);
        return;
      }
      const stream = videoRef.current?.srcObject;
      const track = stream?.getVideoTracks?.()?.[0];
      if (track?.applyConstraints) {
        const next = !torchOn;
        await track.applyConstraints({ advanced: [{ torch: next }] });
        setTorchOn(next);
      }
    } catch {
      setTorchSupported(false);
    }
  }

  function submitManual(event) {
    event.preventDefault();
    const cleaned = manualCode.trim();
    if (!cleaned) return;
    onDetected(cleaned, { zxingFormat: null });
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card scanner-modal">
        <div className="card-head">
          <div>
            <h3 className="section-title" style={{ marginBottom: '0.15rem' }}>{title}</h3>
            <span className="muted small">
              يدعم EAN-13 وEAN-8 وUPC وGS1 DataMatrix وQR
            </span>
          </div>
          <div className="btn-row" style={{ marginTop: 0 }}>
            {torchSupported && (
              <button
                className={torchOn ? 'btn btn-primary btn-sm' : 'btn btn-soft btn-sm'}
                type="button"
                onClick={toggleTorch}
              >
                {torchOn ? 'إطفاء الكشاف' : 'تشغيل الكشاف'}
              </button>
            )}
            <button className="btn btn-ghost btn-sm" type="button" onClick={onClose}>
              ✕ إغلاق
            </button>
          </div>
        </div>

        {devices.length > 1 && (
          <div className="field" style={{ marginBottom: '0.75rem' }}>
            <label htmlFor="cam-select">اختيار الكاميرا</label>
            <select
              id="cam-select"
              className="select"
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
            >
              <option value="">الكاميرا الخلفية التلقائية</option>
              {devices.map((cam, index) => (
                <option key={cam.deviceId || index} value={cam.deviceId}>
                  {cam.label || `كاميرا ${index + 1}`}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="scanner-viewport">
          <video ref={videoRef} className="scanner-video" muted playsInline autoPlay />
          <div className="scanner-reticle" aria-hidden="true">
            <span className="scanner-line" />
          </div>
          {starting && <span className="scanner-status">جارٍ تشغيل الكاميرا…</span>}
        </div>

        {cameraError && (
          <div className="alert alert-warn" style={{ marginTop: '0.75rem', marginBottom: 0 }}>
            {cameraError}
          </div>
        )}

        <form className="form" style={{ marginTop: '0.9rem' }} onSubmit={submitManual}>
          <div className="field">
            <label htmlFor="manual-scan-code">أو مرّر قارئ USB / أدخل الرمز يدويًا</label>
            <div className="input-with-action">
              <input
                id="manual-scan-code"
                className="input"
                dir="ltr"
                placeholder="مثال: 6291000012345 أو (01)06291000012345(17)270831(10)LOT1(21)SER1"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
              />
              <button className="btn btn-primary" type="submit" disabled={!manualCode.trim()}>
                تطبيق
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
