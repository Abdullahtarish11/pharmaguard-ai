export const ROLE_LABELS = {
  owner: 'مالك الصيدلية',
  pharmacist: 'صيدلي',
  inventory_manager: 'مسؤول المخزون',
};

export const SELF_REGISTER_ROLES = [
  { value: 'pharmacist', label: 'صيدلي', hint: 'إدارة الأدوية والمخزون، FEFO، التداخلات والتقارير' },
  { value: 'inventory_manager', label: 'مسؤول المخزون', hint: 'دفعات، حركات، تنبيهات نقص' },
];

export function roleLabel(role) {
  return ROLE_LABELS[role] ?? 'غير محدد';
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' });
}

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

const SEVERITY_META_MAP = {
  contraindicated: { label: 'ممنوع الجمع بينهما (Contraindicated)', shortLabel: 'ممنوع الجمع', weight: 0, tier: 'critical', badgeClass: 'badge badge-danger' },
  critical: { label: 'حرج (صندوق أسود / شديد الخطورة)', shortLabel: 'حرج', weight: 0, tier: 'critical', badgeClass: 'badge badge-danger' },
  boxed: { label: 'حرج (صندوق أسود)', shortLabel: 'صندوق أسود', weight: 0, tier: 'critical', badgeClass: 'badge badge-danger' },
  major: { label: 'شديد الخطورة (Major)', shortLabel: 'شديد', weight: 1, tier: 'high', badgeClass: 'badge badge-danger' },
  high: { label: 'شديد الخطورة (High)', shortLabel: 'شديد', weight: 1, tier: 'high', badgeClass: 'badge badge-danger' },
  severe: { label: 'شديد الخطورة (Severe)', shortLabel: 'شديد', weight: 1, tier: 'high', badgeClass: 'badge badge-danger' },
  moderate: { label: 'متوسط الخطورة (Moderate)', shortLabel: 'متوسط', weight: 2, tier: 'moderate', badgeClass: 'badge badge-warn' },
  medium: { label: 'متوسط الخطورة (Medium)', shortLabel: 'متوسط', weight: 2, tier: 'moderate', badgeClass: 'badge badge-warn' },
  minor: { label: 'طفيف الخطورة (Minor)', shortLabel: 'طفيف', weight: 3, tier: 'minor', badgeClass: 'badge badge-muted' },
  low: { label: 'منخفض الخطورة (Low)', shortLabel: 'منخفض', weight: 3, tier: 'minor', badgeClass: 'badge badge-muted' },
  mild: { label: 'طفيف الخطورة (Mild)', shortLabel: 'طفيف', weight: 3, tier: 'minor', badgeClass: 'badge badge-muted' },
};

/**
 * تنسيق موحّد لدرجة الخطورة دون اختلاق قيمة غير موجودة في المصدر.
 */
export function formatSeverity(raw) {
  const code = normalizeSeverityCode(raw);
  if (!code) {
    return {
      code: 'unspecified',
      label: 'غير محددة في المصدر',
      shortLabel: 'غير محددة',
      weight: 4,
      tier: 'unspecified',
      badgeClass: 'badge badge-muted',
      specified: false,
    };
  }
  const meta = SEVERITY_META_MAP[code];
  if (meta) {
    return {
      code,
      ...meta,
      specified: true,
    };
  }
  return {
    code,
    label: String(raw).trim(),
    shortLabel: String(raw).trim(),
    weight: 4,
    tier: 'unspecified',
    badgeClass: 'badge badge-muted',
    specified: true,
  };
}

/**
 * توحيد عرض الاسم التجاري والعلمي للدواء عند توفر تطابق موثوق.
 */
export function formatDrugDisplay(med) {
  if (!med) return { primary: '—', secondary: null, unified: '—' };
  const trade = String(med.name || med.medicineName || '').trim();
  const sci = String(med.primaryIngredient || med.scientificName || '').trim();
  if (!trade && !sci) return { primary: '—', secondary: null, unified: '—' };
  if (!sci || (trade && trade.toLowerCase().includes(sci.toLowerCase()))) {
    return { primary: trade || sci, secondary: null, unified: trade || sci };
  }
  if (!trade || trade.toLowerCase() === sci.toLowerCase()) {
    return { primary: sci, secondary: null, unified: sci };
  }
  return {
    primary: trade,
    secondary: sci,
    unified: `${trade} (${sci})`,
  };
}

/**
 * توحيد تصنيف النتائج الطبية في ثلاث فئات واضحة:
 * 1) تداخل موثق
 * 2) اشتباه / تعارض / تحذير مرجعي
 * 3) عدم العثور على معلومات أو نقص المصادر (لا يعني الأمان)
 */
export function classificationMeta(code) {
  if (code === 'documented_interaction') {
    return {
      group: 'documented',
      groupLabel: 'تداخل موثق',
      badgeClass: 'badge badge-danger',
      rank: 0,
    };
  }
  if (code === 'source_conflict' || code === 'documented_warning') {
    return {
      group: 'suspected',
      groupLabel: code === 'source_conflict' ? 'اشتباه / تعارض بين المصادر' : 'تحذير مرجعي / اشتباه تكرار',
      badgeClass: 'badge badge-warn',
      rank: code === 'source_conflict' ? 1 : 2,
    };
  }
  if (code === 'source_access_failed') {
    return {
      group: 'unavailable',
      groupLabel: 'تعذر الوصول للمصدر',
      badgeClass: 'badge badge-danger',
      rank: 3,
    };
  }
  return {
    group: 'no_info',
    groupLabel: 'لم يُعثر على معلومات (لا يعني الأمان)',
    badgeClass: 'badge badge-muted',
    rank: code === 'insufficient_information' ? 4 : 5,
  };
}
