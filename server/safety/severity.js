/**
 * وحدة توحيد وتصنيف درجات خطورة التداخلات والتحذيرات الدوائية:
 * - لا تستنتج أبدًا درجة خطورة غير موجودة في المصدر.
 * - توحّد التسمية والوزن واللون بين الوكلاء والواجهة والتقارير.
 */

export function normalizeSeverityCode(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toLowerCase();
  if (!s || s === '—' || s === '-' || s === 'null' || s === 'undefined' || s === 'unknown' || s === 'unspecified') {
    return null;
  }

  if (['contraindicated', 'ممنوع', 'ممنوع الجمع'].includes(s)) return 'contraindicated';
  if (['critical', 'boxed', 'حرج', 'صندوق أسود'].includes(s)) return 'critical';
  if (['high', 'major', 'severe', 'عالي', 'شديد', 'عالي الخطورة'].includes(s)) return 'major';
  if (['moderate', 'medium', 'متوسط', 'متوسط الخطورة'].includes(s)) return 'moderate';
  if (['minor', 'low', 'mild', 'طفيف', 'بسيط', 'منخفض'].includes(s)) return 'minor';

  return s;
}

export function severityWeight(raw) {
  const s = normalizeSeverityCode(raw);
  if (!s) return 4;
  if (['contraindicated', 'critical', 'boxed'].includes(s)) return 0;
  if (['high', 'major', 'severe'].includes(s)) return 1;
  if (['moderate', 'medium'].includes(s)) return 2;
  if (['minor', 'low', 'mild'].includes(s)) return 3;
  return 4;
}

export function severityTier(raw) {
  const w = severityWeight(raw);
  if (w === 0) return 'critical';
  if (w === 1) return 'high';
  if (w === 2) return 'moderate';
  if (w === 3) return 'minor';
  return 'unspecified';
}

export const SEVERITY_ARABIC = Object.freeze({
  contraindicated: 'ممنوع الجمع بينهما (Contraindicated)',
  critical: 'حرج (صندوق أسود / شديد الخطورة)',
  boxed: 'حرج (صندوق أسود)',
  high: 'شديد الخطورة (High)',
  major: 'شديد الخطورة (Major)',
  severe: 'شديد الخطورة (Severe)',
  moderate: 'متوسط الخطورة (Moderate)',
  medium: 'متوسط الخطورة (Medium)',
  minor: 'طفيف الخطورة (Minor)',
  low: 'منخفض الخطورة (Low)',
  mild: 'طفيف الخطورة (Mild)',
});

export function severityArabicLabel(raw) {
  const code = normalizeSeverityCode(raw);
  if (!code) return 'غير محددة في المصدر';
  return SEVERITY_ARABIC[code] ?? String(raw).trim();
}
