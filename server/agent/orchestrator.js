/**
 * المنسّق المركزي للوكلاء الثلاثة في PharmaGuard AI:
 * 1) وكيل إدارة المخزون وFEFO (inventory_agent)
 * 2) وكيل سلامة الأدوية والتداخلات (safety_agent)
 * 3) وكيل التحليل والتقارير والتنبيهات (analytics_agent)
 *
 * يدعم:
 * - التنسيق أحادي الوكيل ومتعدد الوكلاء (Multi-Agent Synthesis) للأسئلة المركبة والملخصات الشاملة.
 * - الإجابة المباشرة بالجداول المنظمة والأرقام الحقيقية من Supabase والمصادر الطبية الرسمية.
 * - شرح آليات التداخلات الدوائية بالاعتماد على نصوص الأدلة الفعلية فقط دون اختلاق أو تشخيص.
 * - توضيح المفاهيم العلمية والنظامية وطلب التوضيح عند الغموض الحقيقي.
 */

import {
  DECREASING_MOVEMENTS,
  INCREASING_MOVEMENTS,
  MOVEMENT_TYPE_LABELS,
  aggregateStock,
  sortBatchesFefo,
} from '../inventory.js';
import { severityArabicLabel } from '../safety/severity.js';
import { CLINICAL_DISCLAIMER } from '../safety/constants.js';
import { normalizeArabicText } from '../safety/bilingual.js';
import { analyzeQuestion } from './nlu.js';
import {
  buildExternalSearchSection,
  buildGeneralSearchQueries,
  buildMedicalDrugInfoSection,
  buildStructuredSourcesFromWeb,
  summarizeClinicalTextInArabic,
} from './arabicSynthesizer.js';

export const AGENT_META_MAP = Object.freeze({
  inventory_agent: {
    id: 'inventory_agent',
    label: 'وكيل إدارة المخزون',
    roleSummary: 'الأرصدة، النواقص، الصلاحية، وترتيب FEFO',
  },
  safety_agent: {
    id: 'safety_agent',
    label: 'وكيل سلامة الأدوية',
    roleSummary: 'التداخلات المحلية والمصادر الطبية الرسمية',
  },
  analytics_agent: {
    id: 'analytics_agent',
    label: 'وكيل التحليل والتقارير',
    roleSummary: 'الحركات المالية، تشخيص التنبيهات، ومؤشرات الأداء',
  },
});

const CONCEPT_GUIDES = [
  {
    match: /fefo|first expired|ترتيب الصرف/i,
    title: 'قاعدة FEFO (الأقرب انتهاءً يُصرف أولًا)',
    body: [
      'تعني قاعدة FEFO (First-Expired, First-Out) صرف الدفعات الصالحة ذات تاريخ الانتهاء الأقرب قبل الدفعات الأبعد صلاحيةً، مع استبعاد وعزل أي دفعة منتهية تمامًا.',
      'تختلف عن FIFO (الوارد أولًا يُصرف أولًا) لأن دفعة وصلت حديثًا قد تكون أقرب انتهاءً من دفعة أقدم ورودًا، لذلك تحمي FEFO المريض وتقلّل الهدر الدوائي والمالي.',
    ],
  },
  {
    match: /موثق|اشتباه|تعارض|تصنيف/i,
    title: 'الفرق بين التداخل الموثق والاشتباه والتعارض المصدري',
    body: [
      '• تداخل موثق (Documented Interaction): تداخل دوائي ورد صراحةً في مصدر رسمي معتمد (openFDA / DailyMed) أو سجل محلي موثّق أو ورقة علمية واضحة (PubMed).',
      '• تحذير موثق لدواء مفرد: تحذير مهم يخص دواءً واحدًا (الجرعة، العمر، الحمل، الكلى/الكبد، أو التحسس) وليس تداخلًا بين دوائين.',
      '• تعارض/اشتباه بين المصادر: ظهور إشارة محتملة في أحد المصادر بينما لم تؤكدها مصادر أخرى، أو وجود تكرار لنفس المادة الفعالة بأسماء تجارية مختلفة — ويتطلب مراجعة صيدلانية.',
      '• لم يُعثر على معلومات: لا يثبت «أمان» الجمع أبدًا، بل يعني عدم العثور على سجل مطابق في المصادر المفحوصة وقت الاستعلام.',
    ],
  },
  {
    match: /rxnorm|openfda|dailymed|pubmed|openserp|searxng|مصادر/i,
    title: 'المصادر الطبية ومحركات البحث في PharmaGuard AI',
    body: [
      '• RxNorm (NLM/NIH): توحيد الأسماء التجارية والعلمية واستخراج المادة الفعالة والـ RxCUI.',
      '• openFDA & DailyMed: النشرات الدوائية الرسمية المعتمدة للتحذيرات السريرية والتداخلات والجرعات.',
      '• PubMed (NCBI): الأبحاث والدراسات السريرية المنشورة لتدعيم الأدلة.',
      '• OpenSERP / SearXNG: محركات بحث ويب إضافية اختيارية تُفعّل فقط عند ضبط روابطها في الخادم.',
    ],
  },
  {
    match: /الوكلاء|كيف يعمل/i,
    title: 'آلية عمل الوكلاء الذكيين الثلاثة',
    body: [
      '1. وكيل إدارة المخزون: يفحص الدفعات، الصلاحيات، النواقص، ويفرض ترتيب FEFO.',
      '2. وكيل سلامة الأدوية: يوحّد أسماء الأدوية ويفحص جدول drug_interactions المحلي والمصادر الرسمية (RxNorm / openFDA / DailyMed / PubMed).',
      '3. وكيل التحليل والتقارير: يحسب القيمة المالية، الحركات، خسائر الانتهاء، وأسباب ارتفاع التنبيهات.',
      'جميع الوكلاء للتحليل والاستشارة فقط ولا يجرون أي تعديل تلقائي على المخزون ولا يصدرون أوامر علاجية.',
    ],
  },
];

const MECHANISM_PATTERNS = [
  {
    pattern: /cyp3a4|cytochrome\s*p450\s*3a4|inhibit.*3a4|3a4\s*inhibit/i,
    arabic: 'تثبيط إنزيم الكبد CYP3A4 المسؤول عن تكسير الدواء الآخر، مما قد يرفع تركيزه في الدم ويزيد احتمالية الآثار الجانبية أو السمية.',
  },
  {
    pattern: /cyp2c9|cyp2c19|cyp2d6|cyp1a2|cytochrome/i,
    arabic: 'تداخل استقلابي عبر إنزيمات الكبد (Cytochrome P450) يؤثر على سرعة تكسير الدواء في الجسم وقد يغيّر مستواه العلاجي.',
  },
  {
    pattern: /bleed|hemorrhag|anticoagul|inr|antiplatelet|prothrombin|نزيف|تجلط|تميع/i,
    arabic: 'تأثير تآزري على سيولة الدم وتثبيط التجلط، ما قد يرفع خطر النزيف أو يغيّر مؤشر السيولة (INR).',
  },
  {
    pattern: /myopath|rhabdomyol|muscle|creatine kinase|عضل|انحلال/i,
    arabic: 'زيادة خطر تأثر العضلات (Myopathy / Rhabdomyolysis) نتيجة ارتفاع تراكم الدواء في الجسم.',
  },
  {
    pattern: /qt\s*prolong|arrhythm|torsade|نظم القلب/i,
    arabic: 'تأثير مضاف على كهربائية القلب (إطالة موجة QT)، ما قد يزيد احتمالية اضطراب نظم القلب.',
  },
  {
    pattern: /renal|nephrotox|kidney|creatinine|كلى|كلوي/i,
    arabic: 'زيادة العبء أو السمية المحتملة على وظائف الكلى عند الجمع بينهما، خصوصًا مع الجفاف أو الجرعات العالية.',
  },
  {
    pattern: /hyperkal|potassium|بوتاسيوم/i,
    arabic: 'احتمال ارتفاع مستوى البوتاسيوم في الدم نتيجة اجتماع تأثير الدواءين على توازن الأملاح.',
  },
  {
    pattern: /cns\s*depress|sedat|respiratory\s*depress|drows|تثبيط.*عصب|نعاس/i,
    arabic: 'تأثير مثبّط مضاف على الجهاز العصبي المركزي قد يسبب زيادة النعاس أو بطء التنفس.',
  },
  {
    pattern: /serotonin|serotonergic|سيروتونين/i,
    arabic: 'زيادة تراكم الناقل العصبي السيروتونين عند الجمع، ما يرفع خطر متلازمة السيروتونين.',
  },
  {
    pattern: /absorpt|chelat|bioavailab|امتصاص/i,
    arabic: 'تداخل في الامتصاص داخل الجهاز الهضمي قد يقلل من كمية الدواء الواصلة إلى الدم ويضعف فعاليته.',
  },
];

function explainMechanismFromTexts(texts = [], sameActiveIngredient = false, sharedIngredient = null) {
  const explanations = [];
  if (sameActiveIngredient) {
    explanations.push(
      `تكرار المادة الفعالة نفسها (${sharedIngredient ?? 'نفس المكون النشط'}) تحت اسمين تجاريين أو أكثر، ما قد يؤدي إلى جرعة مزدوجة غير مقصودة عند صرفهما معًا.`,
    );
  }
  const combined = texts.filter(Boolean).join('\n');
  for (const entry of MECHANISM_PATTERNS) {
    if (entry.pattern.test(combined)) {
      explanations.push(entry.arabic);
    }
  }
  return [...new Set(explanations)];
}

function round2(n) {
  return Number((Number(n) || 0).toFixed(2));
}

function buildMedLabel(med) {
  if (!med) return '—';
  const trade = String(med.name ?? '').trim();
  const sci = String(med.scientificName ?? '').trim();
  if (!sci || trade.toLowerCase().includes(sci.toLowerCase())) return trade || sci || '—';
  return `${trade} (${sci})`;
}

function buildPurchasingSection({ medicines, batches, now }) {
  const stock = aggregateStock(batches, now);
  const rows = [];
  const criticalWatch = [];

  for (const med of medicines) {
    if (!med?.id) continue;
    const st = stock.get(String(med.id)) ?? {
      sellableUnits: 0,
      expiredUnits: 0,
      expiringUnits: 0,
      batches: 0,
    };
    const reorder = Number(med.reorderLevel) || 0;
    const sellable = st.sellableUnits;

    if (sellable <= 0) {
      const suggested = reorder > 0 ? Math.max(reorder * 2, 10) : 'يُحدّد حسب معدل الاستهلاك';
      rows.push({
        priority: 0,
        medicine: buildMedLabel(med),
        medicineName: med.name,
        sellable,
        reorder,
        status: 'نفاد كامل (صفر صالح)',
        suggested,
        type: 'out_of_stock',
      });
    } else if (reorder > 0 && sellable <= reorder) {
      const suggested = Math.max(reorder * 2 - sellable, 1);
      rows.push({
        priority: sellable <= reorder / 2 ? 1 : 2,
        medicine: buildMedLabel(med),
        medicineName: med.name,
        sellable,
        reorder,
        status: sellable <= reorder / 2 ? 'نقص حرج تحت الحد' : 'منخفض عند/تحت الحد',
        suggested,
        type: 'low_stock',
      });
    } else if (sellable > 0 && st.expiringUnits === sellable) {
      criticalWatch.push({
        medicine: buildMedLabel(med),
        sellable,
        expiringUnits: st.expiringUnits,
      });
    }
  }

  rows.sort((a, b) => a.priority - b.priority || a.sellable - b.sellable);

  const lines = [];
  const facts = [];
  const tables = [];

  if (medicines.length === 0) {
    lines.push('لا توجد أدوية مسجّلة في المخزون حاليًا، لذا لا يمكن تحديد احتياجات الشراء.');
  } else if (rows.length === 0) {
    lines.push('لا توجد أصناف نافدة أو تحت حد إعادة الطلب حاليًا وفق الأرصدة الصالحة للصرف وحدود الطلب المسجّلة.');
    if (criticalWatch.length > 0) {
      lines.push(
        `تنبيه استباقي: ${criticalWatch.length} صنفًا كل رصيده المتبقي قريب الانتهاء (منها: ${criticalWatch
          .slice(0, 4)
          .map((c) => `${c.medicine} [${c.sellable} وحدة]`)
          .join('، ')}), يُنصح بتجهيز بديل شراء قبل نفاد الصلاحية.`,
      );
    }
  } else {
    const outCount = rows.filter((r) => r.type === 'out_of_stock').length;
    const lowCount = rows.filter((r) => r.type === 'low_stock').length;
    lines.push(
      `الأصناف التي تحتاج إلى شراء/إعادة طلب: ${rows.length} صنفًا (${outCount} نافد تمامًا، و${lowCount} تحت حد إعادة الطلب).`,
    );
    for (const r of rows.slice(0, 12)) {
      const sugTxt = typeof r.suggested === 'number' ? `${r.suggested} وحدة` : r.suggested;
      lines.push(`• ${r.medicine}: المتاح الصالح ${r.sellable} — الحد ${r.reorder || 'غير محدد'} — المقترح: ${sugTxt}`);
      facts.push({
        type: r.type,
        medicine: r.medicineName,
        units: r.sellable,
        reorderLevel: r.reorder || null,
        suggestedReorder: typeof r.suggested === 'number' ? r.suggested : null,
      });
    }
    if (criticalWatch.length > 0) {
      lines.push(
        `ملاحظة: يوجد أيضًا ${criticalWatch.length} صنفًا جميع وحداته قريبة الانتهاء وتستلزم متابعة الشراء الوقائي.`,
      );
    }
    tables.push({
      id: 'purchasing_needs',
      title: 'الأصناف المطلوب شراؤها وإعادة طلبها',
      columns: ['الدواء', 'المتاح الصالح', 'حد إعادة الطلب', 'الحالة', 'الكمية المقترحة'],
      rows: rows.slice(0, 20).map((r) => [
        r.medicine,
        r.sellable,
        r.reorder > 0 ? r.reorder : 'غير محدد',
        r.status,
        typeof r.suggested === 'number' ? `${r.suggested} وحدة` : r.suggested,
      ]),
    });
  }

  return { lines, facts, tables, count: rows.length };
}

function buildExpiryRiskSection({ medicines, batches }) {
  const medById = new Map(medicines.filter((m) => m?.id != null).map((m) => [String(m.id), m]));
  const atRisk = batches
    .filter((b) => (Number(b.quantity) || 0) > 0 && ['expired', 'critical', 'warning'].includes(b.expiryBucket))
    .map((b) => {
      const med = b.medicineId ? medById.get(String(b.medicineId)) : null;
      const qty = Number(b.quantity) || 0;
      const costVal = round2(qty * (Number(b.costPrice) || 0));
      const rankWeight = b.expiryBucket === 'expired' ? 0 : b.expiryBucket === 'critical' ? 1 : 2;
      return {
        batch: b,
        medName: med ? buildMedLabel(med) : b.medicineId ?? 'صنف غير محدد',
        shortName: med?.name ?? b.medicineId ?? 'صنف',
        qty,
        costVal,
        rankWeight,
        days: b.daysToExpiry,
      };
    })
    .sort((a, b) => {
      if (a.rankWeight !== b.rankWeight) return a.rankWeight - b.rankWeight;
      return (a.days ?? 9999) - (b.days ?? 9999) || b.costVal - a.costVal;
    });

  const lines = [];
  const facts = [];
  const tables = [];

  if (atRisk.length === 0) {
    lines.push('لا توجد دفعات منتهية أو قريبة الانتهاء (خلال ≤ 90 يومًا) بكمية موجبة حاليًا.');
  } else {
    const expiredCount = atRisk.filter((x) => x.batch.expiryBucket === 'expired').length;
    const criticalCount = atRisk.filter((x) => x.batch.expiryBucket === 'critical').length;
    const warningCount = atRisk.filter((x) => x.batch.expiryBucket === 'warning').length;
    const totalRiskUnits = atRisk.reduce((s, x) => s + x.qty, 0);
    const totalRiskCost = round2(atRisk.reduce((s, x) => s + x.costVal, 0));

    lines.push(
      `الأدوية والدفعات الأكثر عرضة للانتهاء: ${atRisk.length} دفعة بإجمالي ${totalRiskUnits} وحدة (بقيمة تكلفة ${totalRiskCost}): ${expiredCount} منتهية، ${criticalCount} حرجة (≤ 30 يومًا)، و${warningCount} قريبة الانتهاء (31–90 يومًا).`,
    );

    const statusLabel = (bucket, days) => {
      if (bucket === 'expired') return `منتهية منذ ${Math.abs(days ?? 0)} ي`;
      if (bucket === 'critical') return `حرج (${days} يومًا)`;
      return `قريب (${days} يومًا)`;
    };

    for (const item of atRisk.slice(0, 10)) {
      const st = statusLabel(item.batch.expiryBucket, item.days);
      lines.push(
        `• ${item.medName} — دفعة ${item.batch.batchNumber ?? item.batch.id}: ${item.qty} وحدة — ${st} (${item.batch.expiryDate ?? '—'})`,
      );
      facts.push({
        type: item.batch.expiryBucket === 'expired' ? 'expired_batch' : 'expiring_soon',
        medicine: item.shortName,
        batchNumber: item.batch.batchNumber ?? item.batch.id,
        expiryDate: item.batch.expiryDate,
        units: item.qty,
      });
    }

    tables.push({
      id: 'expiry_risk_ranking',
      title: 'ترتيب الأدوية والدفعات الأكثر عرضة لانتهاء الصلاحية',
      columns: ['الدواء', 'رقم الدفعة', 'الكمية', 'تاريخ الانتهاء', 'الحالة', 'قيمة التكلفة'],
      rows: atRisk.slice(0, 20).map((item) => [
        item.medName,
        item.batch.batchNumber ?? item.batch.id ?? '—',
        item.qty,
        item.batch.expiryDate ?? '—',
        statusLabel(item.batch.expiryBucket, item.days),
        item.costVal,
      ]),
    });
  }

  return { lines, facts, tables, atRisk };
}

function buildBatchComparisonSection({ medicines, batches }) {
  const medById = new Map(medicines.filter((m) => m?.id != null).map((m) => [String(m.id), m]));
  const buckets = {
    ok: { label: 'صالحة (> 90 يومًا)', batches: 0, units: 0, cost: 0, selling: 0 },
    warning: { label: 'قريبة الانتهاء (31–90 يومًا)', batches: 0, units: 0, cost: 0, selling: 0 },
    critical: { label: 'حرجة (≤ 30 يومًا)', batches: 0, units: 0, cost: 0, selling: 0 },
    expired: { label: 'منتهية الصلاحية', batches: 0, units: 0, cost: 0, selling: 0 },
    unknown: { label: 'بدون تاريخ صلاحية', batches: 0, units: 0, cost: 0, selling: 0 },
  };

  let totalUnits = 0;
  const byMed = new Map();

  for (const b of batches) {
    const qty = Number(b.quantity) || 0;
    const bucket = buckets[b.expiryBucket] ? b.expiryBucket : 'unknown';
    buckets[bucket].batches += 1;
    buckets[bucket].units += qty;
    buckets[bucket].cost += qty * (Number(b.costPrice) || 0);
    buckets[bucket].selling += qty * (Number(b.sellingPrice) || 0);
    totalUnits += qty;

    if (b.medicineId && qty > 0) {
      const list = byMed.get(String(b.medicineId)) ?? [];
      list.push(b);
      byMed.set(String(b.medicineId), list);
    }
  }

  const lines = [];
  const facts = [];
  const tables = [];

  if (batches.length === 0) {
    lines.push('لا توجد دفعات مخزون مسجّلة للمقارنة حاليًا.');
    return { lines, facts, tables };
  }

  lines.push(`مقارنة حالة المخزون عبر ${batches.length} دفعة بإجمالي ${totalUnits} وحدة:`);
  const bucketRows = [];
  for (const key of ['ok', 'warning', 'critical', 'expired', 'unknown']) {
    const entry = buckets[key];
    if (entry.batches === 0 && key === 'unknown') continue;
    const pct = totalUnits > 0 ? Math.round((entry.units / totalUnits) * 1000) / 10 : 0;
    lines.push(
      `• ${entry.label}: ${entry.batches} دفعة (${entry.units} وحدة — ${pct}%) — تكلفة: ${round2(entry.cost)} | بيع: ${round2(entry.selling)}`,
    );
    bucketRows.push([entry.label, entry.batches, entry.units, `${pct}%`, round2(entry.cost), round2(entry.selling)]);
    facts.push({
      type: 'batch',
      batchNumber: entry.label,
      quantity: entry.units,
      total: entry.batches,
    });
  }

  tables.push({
    id: 'batch_bucket_comparison',
    title: 'مقارنة الدفعات حسب حالة الصلاحية',
    columns: ['تصنيف الصلاحية', 'عدد الدفعات', 'إجمالي الوحدات', 'النسبة', 'قيمة التكلفة', 'قيمة البيع'],
    rows: bucketRows,
  });

  // مقارنة الأدوية متعددة الدفعات (الأقدم انتهاءً مقابل الأحدث)
  const multiBatchRows = [];
  for (const [medId, list] of byMed.entries()) {
    if (list.length < 2) continue;
    const sorted = list
      .slice()
      .sort((a, b) => String(a.expiryDate ?? '9999').localeCompare(String(b.expiryDate ?? '9999')));
    const oldest = sorted[0];
    const newest = sorted[sorted.length - 1];
    const med = medById.get(medId);
    const totalMedUnits = list.reduce((s, x) => s + (Number(x.quantity) || 0), 0);
    const expiredMedUnits = list
      .filter((x) => x.expiryBucket === 'expired')
      .reduce((s, x) => s + (Number(x.quantity) || 0), 0);
    multiBatchRows.push([
      med ? buildMedLabel(med) : medId,
      list.length,
      totalMedUnits,
      `${oldest.batchNumber ?? oldest.id} (${oldest.expiryDate ?? '—'})`,
      `${newest.batchNumber ?? newest.id} (${newest.expiryDate ?? '—'})`,
      expiredMedUnits > 0 ? `${expiredMedUnits} منتهية` : oldest.expiryBucket === 'critical' ? 'دفعة أولى حرجة' : 'متوازن',
    ]);
  }

  if (multiBatchRows.length > 0) {
    lines.push(`كما يوجد ${multiBatchRows.length} صنفًا يمتلك أكثر من دفعة ويتطلب التزامًا بترتيب الصرف FEFO بين دفعاته.`);
    tables.push({
      id: 'multi_batch_comparison',
      title: 'مقارنة الأصناف ذات الدفعات المتعددة',
      columns: ['الدواء', 'الدفعات النشطة', 'إجمالي الوحدات', 'أقرب دفعة انتهاءً', 'أبعد دفعة انتهاءً', 'الملاحظة'],
      rows: multiBatchRows.slice(0, 15),
    });
  }

  return { lines, facts, tables };
}

function buildFefoImpactSection({ medicines, batches, targetMedicine, question, now }) {
  const medById = new Map(medicines.filter((m) => m?.id != null).map((m) => [String(m.id), m]));
  const isImpactSimulation = /ماذا يحدث|وش يصير|ايش يصير|اذا صرفنا|لو صرفنا|اثر|تأثير|فائدة|impact|happens/i.test(
    normalizeArabicText(question),
  );

  const lines = [];
  const facts = [];
  const tables = [];

  if (targetMedicine) {
    const related = batches.filter((b) => String(b.medicineId) === String(targetMedicine.id));
    const fefoOrder = sortBatchesFefo(related, now);
    if (fefoOrder.length === 0) {
      lines.push(`لا توجد دفعات صالحة للصرف لـ«${targetMedicine.name}» وفق قاعدة FEFO.`);
    } else {
      lines.push(`ترتيب الصرف الإلزامي (FEFO) لـ«${buildMedLabel(targetMedicine)}»:`);
      fefoOrder.forEach((b, idx) => {
        lines.push(`${idx + 1}. دفعة ${b.batchNumber ?? b.id} — كمية ${b.quantity} — تنتهي في ${b.expiryDate ?? 'بلا تاريخ'}`);
        facts.push({
          type: 'fefo_batch',
          order: idx + 1,
          medicine: targetMedicine.name,
          batchNumber: b.batchNumber ?? b.id,
          quantity: b.quantity,
          expiryDate: b.expiryDate ?? null,
        });
      });
      tables.push({
        id: 'fefo_medicine_batches',
        title: `تسلسل صرف دفعات ${targetMedicine.name}`,
        columns: ['الأولوية', 'رقم الدفعة', 'الكمية', 'تاريخ الانتهاء', 'الأيام المتبقية'],
        rows: fefoOrder.map((b, idx) => [
          `#${idx + 1}`,
          b.batchNumber ?? b.id ?? '—',
          b.quantity,
          b.expiryDate ?? '—',
          b.daysToExpiry != null ? `${b.daysToExpiry} يومًا` : '—',
        ]),
      });
    }
    return { lines, facts, tables };
  }

  // أولويات FEFO عبر الصيدلية + حساب الأثر المالي والتشغيلي إذا طُلب "ماذا يحدث إذا صرفنا الأقرب انتهاءً أولًا؟"
  const grouped = new Map();
  for (const b of batches) {
    if (!b.medicineId) continue;
    const list = grouped.get(String(b.medicineId)) ?? [];
    list.push(b);
    grouped.set(String(b.medicineId), list);
  }

  const priorities = [];
  let protectedCriticalUnits = 0;
  let protectedCriticalCost = 0;
  let protectedWarningUnits = 0;
  let protectedWarningCost = 0;

  for (const [medId, list] of grouped.entries()) {
    const sorted = sortBatchesFefo(list, now);
    if (sorted.length > 0) {
      const first = sorted[0];
      const med = medById.get(medId);
      const totalSellable = sorted.reduce((s, x) => s + (Number(x.quantity) || 0), 0);
      priorities.push({
        medicine: med ? buildMedLabel(med) : medId,
        shortName: med?.name ?? medId,
        first,
        totalSellableBatches: sorted.length,
        totalSellableUnits: totalSellable,
      });
      if (sorted.length >= 2 && (first.expiryBucket === 'critical' || first.expiryBucket === 'warning')) {
        const qty = Number(first.quantity) || 0;
        const cost = qty * (Number(first.costPrice) || 0);
        if (first.expiryBucket === 'critical') {
          protectedCriticalUnits += qty;
          protectedCriticalCost += cost;
        } else {
          protectedWarningUnits += qty;
          protectedWarningCost += cost;
        }
      }
    }
  }
  priorities.sort((a, b) => String(a.first.expiryDate ?? '9999').localeCompare(String(b.first.expiryDate ?? '9999')));

  if (isImpactSimulation) {
    lines.push('عند صرف الدواء الأقرب انتهاءً أولًا (تطبيق قاعدة FEFO) يحدث التالي مباشرةً:');
    lines.push('1. تقليل الهدر المالي: يتم تصريف الدفعات الحرجة وقريبة الانتهاء قبل تلفها بدل بقائها في الرف وصرف الدفعات الجديدة.');
    lines.push('2. رفع سلامة المريض: تخرج الوحدات الأقرب انتهاءً ضمن مدة صلاحيتها السارية، مع منع النظام صرف أي دفعة منتهية أو تجاوز دفعة أقرب انتهاءً.');
    lines.push('3. تقليص التنبيهات المستقبلية: تنخفض تنبيهات قرب الانتهاء وتنخفض خسارة الإتلاف في التقارير.');

    const atRiskMultiTotalUnits = protectedCriticalUnits + protectedWarningUnits;
    const atRiskMultiTotalCost = round2(protectedCriticalCost + protectedWarningCost);
    if (atRiskMultiTotalUnits > 0) {
      lines.push(
        `أثر رقمي مباشر على مخزونك الحالي: توجد ${atRiskMultiTotalUnits} وحدة قريبة/حرجة الانتهاء ضمن أصناف متعددة الدفعات (بقيمة تكلفة ${atRiskMultiTotalCost})؛ الالتزام بصرفها أولًا يحمي هذه القيمة من التحول إلى خسائر انتهاء صلاحية.`,
      );
    } else if (priorities.length > 0) {
      lines.push(
        `على مخزونك الحالي: أول دفعة يجب صرفها أولًا عبر ${priorities.length} صنفًا جاهزة، ومنها «${priorities[0].medicine}» (دفعة ${priorities[0].first.batchNumber ?? priorities[0].first.id} تنتهي ${priorities[0].first.expiryDate ?? '—'}).`,
      );
    }
  } else {
    if (priorities.length === 0) {
      lines.push('لا توجد دفعات صالحة للصرف حاليًا لترتيبها وفق FEFO.');
    } else {
      lines.push(`أولوية الصرف وفق FEFO (الأقرب انتهاءً أولًا عبر ${priorities.length} صنفًا):`);
      for (const item of priorities.slice(0, 12)) {
        lines.push(
          `• ${item.medicine}: اصرف أولًا من دفعة ${item.first.batchNumber ?? item.first.id} (تنتهي ${item.first.expiryDate ?? 'بلا تاريخ'} — ${item.first.quantity} وحدة، من أصل ${item.totalSellableBatches} دفعة صالحة)`,
        );
        facts.push({
          type: 'fefo_next',
          medicine: item.shortName,
          batchNumber: item.first.batchNumber ?? item.first.id,
          expiryDate: item.first.expiryDate ?? null,
          quantity: item.first.quantity,
        });
      }
    }
  }

  if (priorities.length > 0) {
    tables.push({
      id: 'fefo_queue',
      title: 'أولوية الصرف حسب FEFO',
      columns: ['الأولوية', 'الدواء', 'أول دفعة للصرف', 'تاريخ الانتهاء', 'الأيام المتبقية', 'كمية الدفعة', 'الدفعات الصالحة'],
      rows: priorities.slice(0, 15).map((item, idx) => [
        `#${idx + 1}`,
        item.medicine,
        item.first.batchNumber ?? item.first.id ?? '—',
        item.first.expiryDate ?? '—',
        item.first.daysToExpiry != null ? `${item.first.daysToExpiry} يومًا` : '—',
        item.first.quantity,
        `${item.totalSellableBatches} (${item.totalSellableUnits} وحدة)`,
      ]),
    });
  }

  return { lines, facts, tables };
}

function buildAlertDiagnosisSection({ alerts, storedAlerts = [], medicines, movements, safetyStatus }) {
  const medById = new Map(medicines.filter((m) => m?.id != null).map((m) => [String(m.id), m]));
  const counts = {
    expired_batch: { label: 'دفعات منتهية الصلاحية', items: [] },
    expiring_soon: { label: 'دفعات حرجة قريبة الانتهاء (≤ 30 يومًا)', items: [] },
    out_of_stock: { label: 'أصناف نافدة (صفر صالح)', items: [] },
    low_stock: { label: 'أصناف منخفضة عند/تحت الحد', items: [] },
  };

  for (const a of alerts) {
    if (counts[a.type]) counts[a.type].items.push(a);
  }

  const safetyCounts = safetyStatus?.pharmacy?.counts ?? {};
  const safetyDocCount = safetyCounts.documented_interaction ?? 0;
  const safetyWarnCount = (safetyCounts.documented_warning ?? 0) + (safetyCounts.source_conflict ?? 0);
  const unresolvedStored = storedAlerts.filter((a) => !a.isResolved).length;

  let dispenseQty = 0;
  let writeOffQty = 0;
  let receiveQty = 0;
  for (const mv of movements) {
    const qty = Math.abs(Number(mv.quantity) || 0);
    if (mv.type === 'dispense') dispenseQty += qty;
    else if (mv.type === 'write_off' || mv.type === 'waste') writeOffQty += qty;
    else if (mv.type === 'receive') receiveQty += qty;
  }

  const lines = [];
  const facts = [];
  const tables = [];
  const totalInvAlerts = alerts.length;

  if (totalInvAlerts === 0 && safetyDocCount === 0 && safetyWarnCount === 0 && unresolvedStored === 0) {
    lines.push('لا يوجد ارتفاع في التنبيهات حاليًا — إجمالي تنبيهات المخزون النشطة (0) ولا توجد تعارضات دوائية موثقة مرصودة.');
    return { lines, facts, tables };
  }

  // تحديد السبب الأبرز لارتفاع التنبيهات
  const sortedDrivers = Object.entries(counts)
    .map(([type, info]) => ({ type, label: info.label, count: info.items.length, items: info.items }))
    .filter((d) => d.count > 0)
    .sort((a, b) => b.count - a.count);

  const highSevCount = alerts.filter((a) => a.severity === 'high').length;
  lines.push(
    `تشخيص سبب التنبيهات: يوجد حاليًا ${totalInvAlerts} تنبيهًا محسوبًا بالمخزون (${highSevCount} بدرجة حرجة)${
      unresolvedStored > 0 ? ` و${unresolvedStored} تنبيهًا محفوظًا غير مغلق في السجل` : ''
    }${safetyDocCount + safetyWarnCount > 0 ? `، بالإضافة إلى ${safetyDocCount} تداخل دوائي موثق و${safetyWarnCount} تحذير/تعارض سلامة` : ''}.`,
  );

  if (sortedDrivers.length > 0) {
    const topDriver = sortedDrivers[0];
    const pct = Math.round((topDriver.count / Math.max(totalInvAlerts, 1)) * 100);
    lines.push(`• السبب الأول للارتفاع: «${topDriver.label}» بنسبة ${pct}% من تنبيهات المخزون (${topDriver.count} تنبيه).`);
    for (const drv of sortedDrivers) {
      const sampleNames = [...new Set(drv.items.map((i) => i.medicineName ?? medById.get(String(i.medicineId))?.name).filter(Boolean))].slice(0, 4);
      lines.push(`• ${drv.label}: ${drv.count} تنبيه${sampleNames.length ? ` (أبرزها: ${sampleNames.join('، ')})` : ''}`);
      facts.push({
        type: drv.type,
        medicine: sampleNames.join('، ') || drv.label,
        units: drv.count,
      });
    }
  }

  if (dispenseQty > receiveQty && (counts.low_stock.items.length > 0 || counts.out_of_stock.items.length > 0)) {
    lines.push(`• عامل إضافي: إجمالي الصرف (${dispenseQty} وحدة) تجاوز إجمالي الاستلام المسجّل (${receiveQty} وحدة)، ما أسهم في هبوط الأرصدة تحت حد إعادة الطلب.`);
  }
  if (writeOffQty > 0) {
    lines.push(`• لوحظ تسجيل إتلاف لكمية ${writeOffQty} وحدة ضمن حركات المخزون.`);
  }

  const tableRows = sortedDrivers.map((drv) => {
    const sampleNames = [...new Set(drv.items.map((i) => i.medicineName ?? medById.get(String(i.medicineId))?.name).filter(Boolean))].slice(0, 4);
    const pct = Math.round((drv.count / Math.max(totalInvAlerts, 1)) * 100);
    return [drv.label, drv.count, `${pct}%`, sampleNames.join('، ') || '—'];
  });

  if (safetyDocCount > 0 || safetyWarnCount > 0) {
    tableRows.push([
      'سلامة الأدوية والتداخلات',
      safetyDocCount + safetyWarnCount,
      'موازي',
      `${safetyDocCount} موثق / ${safetyWarnCount} تحذير أو تعارض`,
    ]);
  }

  if (tableRows.length > 0) {
    tables.push({
      id: 'alert_spike_breakdown',
      title: 'تفصيل أسباب التنبيهات النشطة',
      columns: ['مصدر التنبيه', 'العدد', 'النسبة', 'أبرز الأصناف المتأثرة'],
      rows: tableRows,
    });
  }

  return { lines, facts, tables };
}

function buildPerformanceSummarySection({ summary, alerts, batches, movements, safetyStatus, interactionRows = [] }) {
  const totalUnits = summary?.units?.total ?? 0;
  const sellableUnits = summary?.units?.sellable ?? 0;
  const expiredUnits = summary?.units?.expired ?? 0;
  const sellablePct = totalUnits > 0 ? Math.round((sellableUnits / totalUnits) * 1000) / 10 : 100;

  const expiredCost = round2(
    batches
      .filter((b) => b.expiryBucket === 'expired' && (Number(b.quantity) || 0) > 0)
      .reduce((s, b) => s + (Number(b.quantity) || 0) * (Number(b.costPrice) || 0), 0),
  );
  const criticalCount = batches.filter((b) => b.expiryBucket === 'critical' && b.quantity > 0).length;
  const warningCount = batches.filter((b) => b.expiryBucket === 'warning' && b.quantity > 0).length;

  let inbound = 0;
  let outbound = 0;
  for (const mv of movements) {
    const qty = Math.abs(Number(mv.quantity) || 0);
    if (INCREASING_MOVEMENTS.includes(mv.type)) inbound += qty;
    else if (DECREASING_MOVEMENTS.includes(mv.type)) outbound += qty;
  }

  const highAlerts = alerts.filter((a) => a.severity === 'high').length;
  const safetyCounts = safetyStatus?.pharmacy?.counts ?? {};
  const docInteractions = safetyCounts.documented_interaction ?? 0;
  const safetyConflicts = safetyCounts.source_conflict ?? 0;

  const lines = [
    `ملخص أداء الصيدلية (دمج الوكلاء الثلاثة):`,
    `1. كفاءة المخزون (وكيل المخزون): ${summary.counts.medicines} دواءً عبر ${summary.counts.batches} دفعة بإجمالي ${totalUnits} وحدة — نسبة المخزون الصالح للصرف ${sellablePct}% (${sellableUnits} وحدة صالحة مقابل ${expiredUnits} منتهية).`,
    `2. النواقص والصلاحية: ${summary.lowStock?.length ?? 0} صنفًا تحت حد إعادة الطلب، ${criticalCount} دفعة حرجة (≤ 30 يومًا)، و${warningCount} دفعة قريبة الانتهاء.`,
    `3. القيمة والحركات (وكيل التحليل): القيمة التقديرية بالتكلفة ${summary.value?.cost ?? 0} وبسعر البيع ${summary.value?.selling ?? 0} (خسارة منتهي الصلاحية بالتكلفة: ${expiredCost}). تم تسجيل ${movements.length} حركة (وارد ${inbound} / صادر ${outbound}).`,
    `4. التنبيهات والسلامة (وكيل السلامة): ${alerts.length} تنبيه مخزون (${highAlerts} حرج)، ${docInteractions} تداخل موثق رسميًا، ${safetyConflicts} تعارض مصدري، و${interactionRows.length} سجلًا محليًا مطابقًا.`,
  ];

  const tables = [
    {
      id: 'pharmacy_kpis',
      title: 'مؤشرات أداء الصيدلية الحالية',
      columns: ['المؤشر', 'القيمة الحالية', 'الوكيل المسؤول'],
      rows: [
        ['عدد الأدوية / الدفعات', `${summary.counts.medicines} دواء / ${summary.counts.batches} دفعة`, 'وكيل المخزون'],
        ['نسبة الجاهزية للصرف', `${sellablePct}% (${sellableUnits} من ${totalUnits})`, 'وكيل المخزون'],
        ['أصناف تحت حد إعادة الطلب', summary.lowStock?.length ?? 0, 'وكيل المخزون'],
        ['القيمة بالتكلفة / البيع', `${summary.value?.cost ?? 0} / ${summary.value?.selling ?? 0}`, 'وكيل التحليل'],
        ['خسارة منتهي الصلاحية (بالتكلفة)', expiredCost, 'وكيل التحليل'],
        ['حركات المخزون (وارد / صادر)', `${movements.length} (${inbound} / ${outbound})`, 'وكيل التحليل'],
        ['التنبيهات النشطة (حرجة)', `${alerts.length} (${highAlerts} حرج)`, 'وكيل المخزون والتحليل'],
        ['تداخلات موثقة رسميًا / تحذيرات', `${docInteractions} موثق / ${safetyConflicts} تعارض`, 'وكيل سلامة الأدوية'],
      ],
    },
  ];

  const facts = [
    {
      type: 'summary',
      medicines: summary.counts.medicines,
      batches: summary.counts.batches,
      totalUnits,
      sellableUnits,
      expiredUnits,
      inbound,
      outbound,
      alerts: alerts.length,
      highSeverityAlerts: highAlerts,
    },
  ];

  return { lines, facts, tables };
}

function buildInteractionAndExplanationSection({
  isExplanation,
  effectiveDrugs,
  resolvedFromHistory,
  interactionData,
  externalSafetyResult,
  safetyStatus,
}) {
  const lines = [];
  const facts = [];
  const tables = [];

  // البحث عن نتائج مخزّنة مسبقًا في الوكيل الحي لنفس الدواءين إن تعذر أو تأخر الاستدعاء الحي
  let matchedCachedFinding = null;
  if (effectiveDrugs.length >= 2 && Array.isArray(safetyStatus?.pharmacy?.pairFindings)) {
    const namesA = [effectiveDrugs[0]?.name, effectiveDrugs[0]?.scientificName]
      .filter(Boolean)
      .map((s) => normalizeArabicText(s));
    const namesB = [effectiveDrugs[1]?.name, effectiveDrugs[1]?.scientificName]
      .filter(Boolean)
      .map((s) => normalizeArabicText(s));

    matchedCachedFinding =
      safetyStatus.pharmacy.pairFindings.find((pf) => {
        const pfA = normalizeArabicText(`${pf.medicineA?.name ?? ''} ${pf.medicineA?.scientificName ?? ''}`);
        const pfB = normalizeArabicText(`${pf.medicineB?.name ?? ''} ${pf.medicineB?.scientificName ?? ''}`);
        const directMatch = namesA.some((a) => pfA.includes(a)) && namesB.some((b) => pfB.includes(b));
        const reverseMatch = namesA.some((a) => pfB.includes(a)) && namesB.some((b) => pfA.includes(b));
        return directMatch || reverseMatch;
      }) ?? null;
  }

  const effectiveExternal = externalSafetyResult || matchedCachedFinding;

  if (isExplanation) {
    if (effectiveDrugs.length === 0) {
      lines.push(
        'لتوضيح سبب التداخل بدقة، اذكر اسم الدواءين (مثال: «اشرح سبب تداخل وارفارين مع إيبوبروفين») أو اسأل أولًا عن تداخل محدد ثم اطلب شرحه.',
      );
      return { lines, facts, tables, clarificationNeeded: true };
    }

    const pairLabel =
      effectiveDrugs.length >= 2
        ? `${effectiveDrugs[0].name} + ${effectiveDrugs[1].name}`
        : effectiveDrugs[0].name;

    if (resolvedFromHistory) {
      lines.push(`توضيح سبب التداخل بناءً على سياق المحادثة السابقة (${pairLabel}):`);
    } else {
      lines.push(`توضيح سبب التداخل لـ (${pairLabel}):`);
    }

    const localMatches =
      interactionData.pairMatches?.length > 0 ? interactionData.pairMatches : interactionData.rows ?? [];
    const evidences = effectiveExternal?.evidences ?? [];
    const snippetTexts = [
      ...localMatches.map((r) => r.description),
      ...evidences.map((e) => e.originalText),
    ].filter(Boolean);

    const mechanisms = explainMechanismFromTexts(
      snippetTexts,
      Boolean(effectiveExternal?.sameActiveIngredient),
      effectiveExternal?.sharedIngredient ?? null,
    );

    if (mechanisms.length > 0) {
      lines.push('الآلية المفسّرة من الأدلة والنصوص المسجّلة:');
      for (const m of mechanisms) {
        lines.push(`• ${m}`);
      }
    } else if (snippetTexts.length > 0) {
      lines.push('ملخص السبب وفق النص المسجّل في المصدر (مصاغًا بالعربية دون استنتاج خارجي):');
      for (const txt of snippetTexts.slice(0, 3)) {
        lines.push(`• ${summarizeClinicalTextInArabic(txt)}`);
      }
    } else {
      lines.push(
        'لم يتوفر نص آلية مفصّل لهذا التداخل في جدول drug_interactions المحلي أو مقتطفات المصادر الرسمية المفحوصة حاليًا؛ لذلك لا أختلق تفسيرًا سريريًا غير موثق.',
      );
    }

    if (effectiveExternal?.documentedSeverity) {
      lines.push(`• الشدة الموثقة في المصدر: ${effectiveExternal.documentedSeverityLabel ?? severityArabicLabel(effectiveExternal.documentedSeverity)}`);
    } else if (localMatches[0]?.severity) {
      lines.push(`• الشدة المسجّلة محليًا: ${severityArabicLabel(localMatches[0].severity)}`);
    } else {
      lines.push('• الشدة في المصدر: غير محددة في المصدر');
    }

    if (evidences.length > 0 || localMatches.length > 0) {
      const evidenceRows = [];
      for (const row of localMatches.slice(0, 3)) {
        evidenceRows.push([
          row.source || 'drug_interactions (محلي)',
          row.severity ? severityArabicLabel(row.severity) : 'غير محددة في المصدر',
          String(row.description || `${row.drugA ?? '—'} + ${row.drugB ?? '—'}`).slice(0, 180),
        ]);
        facts.push({
          type: 'interaction',
          drugA: row.drugA,
          drugB: row.drugB,
          severity: row.severity ? severityArabicLabel(row.severity) : 'غير محددة في المصدر',
        });
      }
      for (const ev of evidences.slice(0, 4)) {
        evidenceRows.push([
          ev.sourceName ?? 'مصدر رسمي',
          effectiveExternal?.classification?.label ?? 'دليل مرجعي',
          summarizeClinicalTextInArabic(ev.originalText ?? ''),
        ]);
      }
      tables.push({
        id: 'interaction_explanation_sources',
        title: 'الأدلة والمصادر المفسّرة للتداخل',
        columns: ['المصدر', 'التصنيف / الشدة', 'الملخص المرجعي'],
        rows: evidenceRows,
      });
    }

    lines.push('ملاحظة: يُقدّم هذا الشرح للفهم العلمي ومراجعة الصيدلي فقط ولا يُعد أمرًا بتعديل أو إيقاف العلاج.');
    return { lines, facts, tables, clarificationNeeded: false };
  }

  // فحص تداخلات عادي (محلي + رسمي)
  if (!interactionData?.available && !effectiveExternal) {
    lines.push('لا يمكنني تقديم معلومات تداخلات موثوقة: ' + (interactionData?.reason ?? 'بيانات التداخلات غير متاحة.'));
    return { lines, facts, tables, clarificationNeeded: false };
  }

  const dedup = (arr = []) => {
    const seen = new Set();
    const out = [];
    for (const r of arr) {
      const k = [String(r?.drugA ?? '').trim().toLowerCase(), String(r?.drugB ?? '').trim().toLowerCase()].sort().join('::');
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  };

  if (interactionData.pairRequested) {
    const pairMatches = dedup(interactionData.pairMatches ?? []);
    const otherRows = dedup(interactionData.rows ?? []);
    if (pairMatches.length > 0) {
      lines.push(`⚠️ وُجد ${pairMatches.length} تداخل مسجّل في جدول drug_interactions بين الأدوية المحددة:`);
      for (const row of pairMatches.slice(0, 8)) {
        const sevText = row.severity ? severityArabicLabel(row.severity) : 'غير محددة في المصدر';
        lines.push(`• ${row.drugA ?? '؟'} + ${row.drugB ?? '؟'} — الشدة: ${sevText}${row.description ? ` — ${row.description}` : ''}`);
        facts.push({ type: 'interaction', drugA: row.drugA, drugB: row.drugB, severity: sevText });
      }
    } else if (!effectiveExternal || effectiveExternal.classification?.code === 'no_info_found') {
      lines.push('لم يُعثر على تداخل مسجّل يجمع مباشرة بين الأدوية المذكورة معًا في جدول drug_interactions.');
      if (otherRows.length > 0) {
        lines.push(`توجد ${otherRows.length} سجلات تداخل أخرى تخص أحد هذه الأدوية:`);
        for (const row of otherRows.slice(0, 5)) {
          const sevText = row.severity ? severityArabicLabel(row.severity) : 'غير محددة في المصدر';
          lines.push(`• ${row.drugA ?? '؟'} + ${row.drugB ?? '؟'} — الشدة: ${sevText}`);
        }
      }
    }
  } else if ((interactionData.rows?.length ?? 0) > 0) {
    const displayRows = dedup(
      interactionData.scanInventory && interactionData.pairMatches?.length > 0
        ? interactionData.pairMatches
        : interactionData.rows,
    );
    lines.push(`وُجد ${displayRows.length} تداخل مسجّل في قاعدة البيانات المحلية:`);
    for (const row of displayRows.slice(0, 8)) {
      const sevText = row.severity ? severityArabicLabel(row.severity) : 'غير محددة في المصدر';
      lines.push(`• ${row.drugA ?? '؟'} + ${row.drugB ?? '؟'} — الشدة: ${sevText}${row.description ? ` — ${row.description}` : ''}`);
      facts.push({ type: 'interaction', drugA: row.drugA, drugB: row.drugB, severity: sevText });
    }
  } else if (Array.isArray(safetyStatus?.pharmacy?.pairFindings) && safetyStatus.pharmacy.pairFindings.length > 0) {
    const activeFindings = safetyStatus.pharmacy.pairFindings.filter(
      (pf) => pf.classification?.code !== 'no_info_found',
    );
    if (activeFindings.length > 0) {
      lines.push(`تم رصد ${activeFindings.length} نتيجة فحص سلامة بين أدوية المخزون من دورية المراقبة الرسمية:`);
      tables.push({
        id: 'inventory_safety_findings',
        title: 'ملخص تداخلات وتحذيرات المخزون المرصودة',
        columns: ['الزوج الدوائي', 'التصنيف المعتمد', 'الشدة في المصدر'],
        rows: activeFindings.slice(0, 10).map((pf) => [
          `${pf.medicineA?.unifiedName || pf.medicineA?.name} + ${pf.medicineB?.unifiedName || pf.medicineB?.name}`,
          pf.classification?.label ?? '—',
          pf.documentedSeverityLabel ?? (pf.documentedSeverity ? severityArabicLabel(pf.documentedSeverity) : 'غير محددة في المصدر'),
        ]),
      });
    } else {
      lines.push('لم تُرصد تداخلات موثقة بين أزواج أدوية المخزون في دورية السلامة الأخيرة (ولا يعني ذلك تأكيد الأمان السريري).');
    }
  } else {
    lines.push('لم يُعثر على تداخلات مطابقة في السجل المحلي حاليًا؛ وعدم العثور على معلومات لا يعني أن الجمع «آمن» سريريًا.');
  }

  if (effectiveExternal) {
    lines.push('');
    lines.push(`التحقق المرجعي متعدد المصادر (${effectiveExternal.medicineA?.unifiedName ?? effectiveDrugs[0]?.name} + ${effectiveExternal.medicineB?.unifiedName ?? effectiveDrugs[1]?.name}):`);
    lines.push(`• التصنيف المعتمد: ${effectiveExternal.classification?.label ?? '—'}`);
    lines.push(`• الملخص: ${effectiveExternal.arabicSummary}`);
    lines.push(
      effectiveExternal.documentedSeverity
        ? `• الشدة الموثقة في المصدر: ${effectiveExternal.documentedSeverityLabel ?? severityArabicLabel(effectiveExternal.documentedSeverity)}`
        : '• الشدة في المصدر: غير محددة في المصدر',
    );
    if ((effectiveExternal.evidences ?? []).length > 0) {
      tables.push({
        id: 'external_interaction_evidences',
        title: 'أدلة المصادر الطبية الرسمية',
        columns: ['المصدر', 'التاريخ', 'الملخص المرجعي بالعربية'],
        rows: effectiveExternal.evidences.slice(0, 5).map((ev) => [
          ev.sourceName ?? 'مصدر رسمي',
          ev.publishedDate ?? '—',
          summarizeClinicalTextInArabic(ev.originalText ?? ''),
        ]),
      });
    }
  }

  return { lines, facts, tables, clarificationNeeded: false };
}

function buildMovementsSection({ movements, medicines }) {
  const medById = new Map(medicines.filter((m) => m?.id != null).map((m) => [String(m.id), m.name]));
  const lines = [];
  const facts = [];
  const tables = [];

  if (movements.length === 0) {
    lines.push('لا توجد حركات مخزون مسجّلة حتى الآن.');
    return { lines, facts, tables };
  }

  let inbound = 0;
  let outbound = 0;
  for (const mv of movements) {
    const qty = Math.abs(Number(mv.quantity) || 0);
    if (INCREASING_MOVEMENTS.includes(mv.type)) inbound += qty;
    else if (DECREASING_MOVEMENTS.includes(mv.type)) outbound += qty;
  }

  lines.push(`إجمالي الحركات المسجّلة: ${movements.length} حركة (الوارد: ${inbound} وحدة، الصادر: ${outbound} وحدة).`);
  const recentRows = [];
  for (const mv of movements.slice(0, 10)) {
    const medName = mv.medicineId ? medById.get(String(mv.medicineId)) ?? null : null;
    const typeLabel = MOVEMENT_TYPE_LABELS[mv.type] ?? mv.type ?? 'غير محدد';
    lines.push(
      `• ${typeLabel}${medName ? ` — ${medName}` : ''} — كمية ${mv.quantity ?? '؟'}${mv.createdAt ? ` — ${String(mv.createdAt).slice(0, 10)}` : ''}`,
    );
    facts.push({ type: 'movement', movementType: typeLabel, medicine: medName, quantity: mv.quantity });
    recentRows.push([
      typeLabel,
      medName ?? '—',
      mv.quantity ?? 0,
      mv.createdAt ? String(mv.createdAt).slice(0, 10) : '—',
      mv.note ?? '—',
    ]);
  }

  tables.push({
    id: 'recent_movements',
    title: 'أحدث حركات المخزون',
    columns: ['نوع الحركة', 'الدواء', 'الكمية', 'التاريخ', 'ملاحظة'],
    rows: recentRows,
  });

  return { lines, facts, tables };
}

function buildStockLookupSection({ medicines, batches, summary, targetMedicine, inquiredDrugs = [], now }) {
  const lines = [];
  const facts = [];
  const tables = [];

  if (targetMedicine) {
    const related = batches.filter((b) => String(b.medicineId) === String(targetMedicine.id));
    const fefoOrder = sortBatchesFefo(related, now);
    const sellable = fefoOrder.reduce((s, b) => s + (Number(b.quantity) || 0), 0);
    const total = related.reduce((s, b) => s + (Number(b.quantity) || 0), 0);

    lines.push(
      `الرصيد المسجّل لـ«${buildMedLabel(targetMedicine)}»: ${total} وحدة (الصالح للصرف: ${sellable}، المنتهي: ${total - sellable}) موزّعة على ${related.length} دفعة.`,
    );
    if (fefoOrder.length > 0) {
      lines.push(`أول دفعة واجبة الصرف حسب FEFO: ${fefoOrder[0].batchNumber ?? fefoOrder[0].id} (${fefoOrder[0].expiryDate ?? 'بلا تاريخ'}).`);
    }
    for (const b of related) {
      lines.push(
        `• دفعة ${b.batchNumber ?? 'بدون رقم'} — كمية ${b.quantity ?? 0} — صلاحية ${b.expiryDate ?? 'غير مسجّلة'}${
          b.expiryBucket === 'expired' ? ' [منتهية]' : ''
        }`,
      );
      facts.push({ type: 'batch', batchNumber: b.batchNumber, quantity: b.quantity, expiryDate: b.expiryDate });
    }
    facts.push({ type: 'medicine_total', medicine: targetMedicine.name, total, sellable });

    if (related.length > 0) {
      tables.push({
        id: 'medicine_batches',
        title: `دفعات ${targetMedicine.name}`,
        columns: ['رقم الدفعة', 'الكمية', 'تاريخ الانتهاء', 'الحالة'],
        rows: related.map((b) => [
          b.batchNumber ?? b.id ?? '—',
          b.quantity,
          b.expiryDate ?? '—',
          b.expiryBucket === 'expired'
            ? 'منتهية (يُمنع الصرف)'
            : b.expiryBucket === 'critical'
              ? `حرج (${b.daysToExpiry} ي)`
              : b.expiryBucket === 'warning'
                ? `قريب (${b.daysToExpiry} ي)`
                : 'صالح',
        ]),
      });
    }
  } else if (inquiredDrugs.length > 0) {
    const ext = inquiredDrugs[0];
    lines.push(
      `دواء «${ext.name}${ext.scientificName && ext.scientificName !== ext.name ? ` (${ext.scientificName})` : ''}» غير مسجّل حاليًا في مخزون صيدليتك (الرصيد: 0).`,
    );
  } else {
    const totalUnits = summary?.units?.total ?? 0;
    const sellableUnits = summary?.units?.sellable ?? 0;
    const expiredUnits = summary?.units?.expired ?? 0;
    lines.push(
      `إجمالي المخزون المسجّل: ${medicines.length} دواءً و${summary?.counts?.batches ?? batches.length} دفعة بإجمالي ${totalUnits} وحدة (قابل للصرف: ${sellableUnits}، منتهي: ${expiredUnits}).`,
    );
    facts.push({ type: 'inventory_total', medicines: medicines.length, totalUnits, sellableUnits, expiredUnits });
  }

  return { lines, facts, tables };
}

function buildConceptualSection(question) {
  const norm = normalizeArabicText(question);
  for (const guide of CONCEPT_GUIDES) {
    if (guide.match.test(norm) || guide.match.test(question)) {
      return {
        lines: [
          `معلومة مرجعية عامة — ${guide.title}:`,
          ...guide.body,
          'ملاحظة: هذه إجابة معرفية عامة لتوضيح المفاهيم، وليست قراءة لحالة صنف معين في المخزون.',
        ],
        facts: [],
        tables: [],
      };
    }
  }
  return {
    lines: [
      'أستطيع مساعدتك كمنسّق ذكي عبر الوكلاء الثلاثة في PharmaGuard AI:',
      '• إدارة المخزون وFEFO: معرفة النواقص، مقارنة الدفعات، ترتيب الصرف، والأدوية الأكثر عرضة للانتهاء.',
      '• سلامة الأدوية: فحص التداخلات المحلية والرسمية وشرح آلية التداخل بالمصادر.',
      '• التحليل والتقارير: أسباب ارتفاع التنبيهات، حركات المخزون، وملخص الأداء المالي والتشغيلي.',
    ],
    facts: [],
    tables: [],
  };
}

function suggestFollowUps(primaryFacet, { effectiveDrugs = [], alerts = [] } = {}) {
  switch (primaryFacet) {
    case 'purchasing_shortage':
      return ['ما أكثر الأدوية عرضة للانتهاء؟', 'قارن حالة المخزون بين الدفعات.', 'أعطني ملخصًا عن أداء الصيدلية.'];
    case 'expiry_risk':
      return ['ما الذي يحدث إذا صرفنا الدواء الأقرب انتهاءً أولًا؟', 'قارن حالة المخزون بين الدفعات.', 'لماذا ارتفعت التنبيهات؟'];
    case 'batch_comparison':
      return ['ما أكثر الأدوية عرضة للانتهاء؟', 'ما ترتيب الصرف وفق FEFO؟', 'ما الأدوية التي نحتاج إلى شرائها؟'];
    case 'fefo_guidance':
      return ['ما أكثر الأدوية عرضة للانتهاء؟', 'قارن حالة المخزون بين الدفعات.', 'ما الأدوية التي نحتاج إلى شرائها؟'];
    case 'alert_diagnosis':
      return ['ما الأدوية التي نحتاج إلى شرائها؟', 'ما أكثر الأدوية عرضة للانتهاء؟', 'أعطني ملخصًا عن أداء الصيدلية.'];
    case 'pharmacy_performance':
      return ['لماذا ارتفعت التنبيهات؟', 'ما الأدوية التي نحتاج إلى شرائها؟', 'ما أكثر الأدوية عرضة للانتهاء؟'];
    case 'interaction_check':
      if (effectiveDrugs.length >= 2) {
        return ['اشرح لي سبب هذا التداخل.', `ما رصيد ${effectiveDrugs[0].name} في المخزون؟`, 'فحص تداخلات المخزون الحالية'];
      }
      return ['هل يوجد تداخل بين Simvastatin و Clarithromycin؟', 'لماذا ارتفعت التنبيهات؟'];
    case 'interaction_explanation':
      return ['فحص تداخلات المخزون الحالية', 'أعطني ملخصًا عن أداء الصيدلية.', 'ما الفرق بين التداخل الموثق والاشتباه؟'];
    case 'medical_drug_info':
      if (effectiveDrugs.length >= 1) {
        const dName = effectiveDrugs[0].name;
        return [
          `كم رصيد ${dName} في المخزون؟`,
          `هل ${dName} عادي للحامل؟`,
          `هل يوجد تداخل بين ${dName} والوارفارين؟`,
        ];
      }
      return ['أشتي أعرف الآثار الجانبية للأموكسيسيلين', 'هل الإيبوبروفين عادي للحامل؟', 'فحص تداخلات المخزون الحالية'];
    case 'external_web_search':
      return ['ما الأدوية التي نحتاج إلى شرائها؟', 'فحص تداخلات المخزون الحالية', 'أعطني ملخصًا عن أداء الصيدلية.'];
    default:
      if (alerts.length > 0) {
        return ['لماذا ارتفعت التنبيهات؟', 'ما الأدوية التي نحتاج إلى شرائها؟', 'أعطني ملخصًا عن أداء الصيدلية.'];
      }
      return ['أعطني ملخصًا عن أداء الصيدلية.', 'قارن حالة المخزون بين الدفعات.', 'ما الذي يحدث إذا صرفنا الدواء الأقرب انتهاءً أولًا؟'];
  }
}

export function orchestrateAgentQuery({
  question,
  history = [],
  summary,
  alerts = [],
  storedAlerts = [],
  medicines = [],
  batches = [],
  movements = [],
  interactionData = { available: false, rows: [], pairMatches: [] },
  externalSafetyResult = null,
  singleMedicineResult = null,
  externalSearchResult = null,
  safetyStatus = null,
  nluAnalysis = null,
  now = new Date(),
}) {
  const analysis = nluAnalysis ?? analyzeQuestion(question, { history, medicines });
  const generatedAt = now.toISOString();

  // 1) الغموض الحقيقي: طلب توضيح لطيف مع خيارات
  if (analysis.isAmbiguous && analysis.primaryFacet === 'clarification') {
    const quickOptions = suggestFollowUps('general', { alerts });
    return {
      answer: [
        'سؤالك غير محدد بما يكفي لأعطيك إجابة دقيقة من بيانات الصيدلية أو المصادر الطبية.',
        'هل تقصد الاستفسار عن: النواقص وطلبات الشراء، صلاحية الدفعات وترتيب FEFO، سبب ارتفاع التنبيهات، معلومات أو تداخل دواء محدد، أم بحثًا طبيًا عامًا؟',
      ].join('\n'),
      intent: 'clarification',
      primaryFacet: 'clarification',
      outputLanguage: analysis.requestedOutputLanguage || 'ar',
      agent: AGENT_META_MAP.analytics_agent,
      agentsUsed: [AGENT_META_MAP.analytics_agent],
      facts: [],
      tables: [],
      sources: [{ name: 'بيانات الصيدلية الحية (Supabase)', category: 'database', updatedAt: generatedAt }],
      followUpQuestions: quickOptions,
      clarificationNeeded: true,
      resolvedContext: {
        resolvedFromHistory: false,
        drugs: [],
        facets: [],
      },
      externalSafetyResult: null,
      webSearchMeta: null,
    };
  }

  const allLines = [];
  const allFacts = [];
  const allTables = [];
  const collectedRichSources = [];
  const facetsToExecute =
    analysis.activeFacets.length > 0
      ? analysis.activeFacets.map((f) => f.id)
      : [analysis.primaryFacet];

  // تجنب تكرار أقسام متداخلة عند شمولها في pharmacy_performance أو interaction_explanation أو medical_drug_info + stock_lookup
  const dedupedFacets = [];
  for (const f of facetsToExecute) {
    if (f === 'pharmacy_performance') {
      dedupedFacets.length = 0;
      dedupedFacets.push('pharmacy_performance');
      break;
    }
    if (f === 'interaction_explanation' && dedupedFacets.includes('interaction_check')) continue;
    if (f === 'interaction_check' && facetsToExecute.includes('interaction_explanation')) continue;
    // إذا كان medical_drug_info سيعرض توفر الدواء الفردي مع النشرة، فلا نكرر stock_lookup فقط عند وجود دواء مدمج ما لم يكن stock_lookup أعلى صراحةً
    if (f === 'stock_lookup' && facetsToExecute.includes('medical_drug_info') && analysis.effectiveDrugs.length === 1 && facetsToExecute[0] === 'medical_drug_info') {
      continue;
    }
    dedupedFacets.push(f);
  }

  for (const facet of dedupedFacets.slice(0, 3)) {
    let section = null;
    if (facet === 'purchasing_shortage') {
      section = buildPurchasingSection({ medicines, batches, now });
    } else if (facet === 'expiry_risk') {
      section = buildExpiryRiskSection({ medicines, batches });
    } else if (facet === 'batch_comparison') {
      section = buildBatchComparisonSection({ medicines, batches });
    } else if (facet === 'fefo_guidance') {
      const targetMed = analysis.mentionedMedicines[0] ?? analysis.effectiveDrugs.find((d) => d.medicine)?.medicine ?? null;
      section = buildFefoImpactSection({ medicines, batches, targetMedicine: targetMed, question, now });
    } else if (facet === 'alert_diagnosis') {
      section = buildAlertDiagnosisSection({ alerts, storedAlerts, medicines, movements, safetyStatus });
    } else if (facet === 'pharmacy_performance') {
      section = buildPerformanceSummarySection({
        summary,
        alerts,
        batches,
        movements,
        safetyStatus,
        interactionRows: interactionData?.rows ?? [],
      });
    } else if (facet === 'interaction_check' || facet === 'interaction_explanation') {
      section = buildInteractionAndExplanationSection({
        isExplanation: facet === 'interaction_explanation',
        effectiveDrugs: analysis.effectiveDrugs,
        resolvedFromHistory: analysis.resolvedFromHistory,
        interactionData,
        externalSafetyResult,
        safetyStatus,
      });
    } else if (facet === 'medical_drug_info') {
      section = buildMedicalDrugInfoSection({
        question,
        effectiveDrugs: analysis.effectiveDrugs,
        medicines,
        batches,
        singleMedicineResult,
        externalSearchResult,
        now,
      });
    } else if (facet === 'external_web_search') {
      section = buildExternalSearchSection({
        question,
        externalSearchResult,
        analysis,
      });
    } else if (facet === 'movements_analytics') {
      section = buildMovementsSection({ movements, medicines });
    } else if (facet === 'stock_lookup') {
      const targetMed = analysis.mentionedMedicines[0] ?? analysis.effectiveDrugs.find((d) => d.medicine)?.medicine ?? null;
      section = buildStockLookupSection({
        medicines,
        batches,
        summary,
        targetMedicine: targetMed,
        inquiredDrugs: analysis.effectiveDrugs,
        now,
      });
    } else if (facet === 'conceptual_help') {
      section = buildConceptualSection(question);
    }

    if (section) {
      if (allLines.length > 0 && section.lines.length > 0) allLines.push('');
      allLines.push(...section.lines);
      allFacts.push(...section.facts);
      allTables.push(...section.tables);
      if (Array.isArray(section.richSources)) {
        collectedRichSources.push(...section.richSources);
      }
    }
  }

  const nonInventoryFacets = new Set([
    'conceptual_help',
    'interaction_check',
    'interaction_explanation',
    'medical_drug_info',
    'external_web_search',
  ]);
  if (medicines.length === 0 && batches.length === 0 && !dedupedFacets.every((f) => nonInventoryFacets.has(f))) {
    allLines.push('ملاحظة: قاعدة بيانات صيدليتك لا تحتوي أدوية أو دفعات بعد، لذا تعكس الأرقام الصفرية الحالة الفعلية المسجّلة.');
  }

  // ضمان التنسيق متعدد الوكلاء عندما يدمج السؤال مخزونًا مع سلامة/بحث
  const agentSet = new Set(analysis.agentsToRun);
  if (dedupedFacets.some((f) => f === 'medical_drug_info') && analysis.effectiveDrugs.some((d) => d.inInventory)) {
    agentSet.add('inventory_agent');
    agentSet.add('safety_agent');
  }
  const agentsUsed = [...agentSet].map((id) => AGENT_META_MAP[id]).filter(Boolean);
  const primaryAgent = agentsUsed[0] ?? AGENT_META_MAP.inventory_agent;

  // بناء قائمة المصادر الموحدة (قاعدة الصيدلية + المصادر الرسمية + روابط الويب والتواريخ)
  const sources = [];
  const seenSourceKeys = new Set();
  const pushSource = (src) => {
    if (!src?.name) return;
    const k = src.url || src.name;
    if (seenSourceKeys.has(k)) return;
    seenSourceKeys.add(k);
    sources.push(src);
  };

  if (!dedupedFacets.every((f) => f === 'conceptual_help' || f === 'external_web_search')) {
    pushSource({ name: 'قاعدة بيانات الصيدلية (Supabase)', category: 'database', updatedAt: generatedAt });
  }
  if (dedupedFacets.some((f) => f === 'interaction_check' || f === 'interaction_explanation')) {
    pushSource({ name: 'جدول التداخلات المحلي (drug_interactions)', category: 'database', updatedAt: generatedAt });
  }
  if (externalSafetyResult || singleMedicineResult) {
    pushSource({
      name: 'المصادر الطبية الرسمية (RxNorm / openFDA / DailyMed / PubMed)',
      category: 'official_medical',
      updatedAt: externalSafetyResult?.checkedAt || singleMedicineResult?.analyzedAt || generatedAt,
    });
    for (const ev of externalSafetyResult?.evidences ?? []) {
      if (ev.sourceUrl) {
        pushSource({
          name: `${ev.sourceName ?? 'مرجع رسمي'}${ev.publishedDate ? ` (${String(ev.publishedDate).slice(0, 10)})` : ''}`,
          title: ev.title || ev.sourceName,
          url: ev.sourceUrl,
          publishedDate: ev.publishedDate ?? null,
          category: 'official_medical',
          tierLabel: 'مرجع طبي رسمي',
        });
      }
    }
    if ((externalSafetyResult?.webSearchResults ?? []).length > 0) {
      for (const ws of buildStructuredSourcesFromWeb(externalSafetyResult.webSearchResults, 4)) {
        pushSource(ws);
      }
    }
  } else if (safetyStatus?.pharmacy?.lastCompletedAt) {
    pushSource({
      name: 'مراقب سلامة الأدوية الحي',
      category: 'safety_worker',
      updatedAt: safetyStatus.pharmacy.lastCompletedAt,
    });
  }
  for (const rs of collectedRichSources) {
    pushSource(rs);
  }

  const webMetaSource = externalSearchResult || externalSafetyResult?.webSearch || null;
  const webSearchMeta = webMetaSource
    ? {
        configured: Boolean(webMetaSource.configured),
        ok: Boolean(webMetaSource.ok),
        engineUsed: webMetaSource.engineUsed ?? null,
        enginesAttempted: webMetaSource.enginesAttempted ?? [],
        fallbackUsed: Boolean(webMetaSource.fallbackUsed),
        primaryFailed: Boolean(webMetaSource.primaryFailed),
        durationMs: webMetaSource.durationMs ?? null,
        status: webMetaSource.status ?? null,
        statusLabel: webMetaSource.statusLabel ?? null,
        unavailableReason: webMetaSource.unavailableReason ?? null,
        attempts: webMetaSource.attempts ?? [],
      }
    : null;

  return {
    answer: allLines.join('\n'),
    intent: analysis.backCompatIntent,
    primaryFacet: analysis.primaryFacet,
    outputLanguage: analysis.requestedOutputLanguage || 'ar',
    agent: primaryAgent,
    agentsUsed: agentsUsed.length > 0 ? agentsUsed : [primaryAgent],
    facts: allFacts,
    tables: allTables,
    sources,
    followUpQuestions: suggestFollowUps(analysis.primaryFacet, {
      effectiveDrugs: analysis.effectiveDrugs,
      alerts,
    }),
    clarificationNeeded: false,
    resolvedContext: {
      resolvedFromHistory: analysis.resolvedFromHistory,
      drugs: analysis.effectiveDrugs.map((d) => d.name),
      facets: dedupedFacets,
    },
    externalSafetyResult,
    singleMedicineResult,
    webSearchMeta,
  };
}

/**
 * غلاف تنفيذي غير متزامن للمنسّق المركزي يشغّل الأدوات الفعلية المطلوبة (قاعدة الصيدلية + سلامة الأدوية + البحث الخارجي OpenSERP/SearXNG)
 * ويُعيد النتيجة العربية الموحّدة.
 */
export async function orchestrateAgentQueryWithTools({
  question,
  history = [],
  summary,
  alerts = [],
  storedAlerts = [],
  medicines = [],
  batches = [],
  movements = [],
  safetyStatus = null,
  interactionsForFn = null,
  analyzeDrugPairFn = null,
  analyzeSingleMedicineFn = null,
  searchMedicalWebFn = null,
  openserpUrl = '',
  searxngUrl = '',
  now = new Date(),
}) {
  const analysis = analyzeQuestion(question, { history, medicines });

  if (analysis.isAmbiguous && analysis.primaryFacet === 'clarification') {
    return orchestrateAgentQuery({
      question,
      history,
      summary,
      alerts,
      storedAlerts,
      medicines,
      batches,
      movements,
      safetyStatus,
      nluAnalysis: analysis,
      now,
    });
  }

  const activeIds = new Set(analysis.activeFacets.map((f) => f.id));
  if (activeIds.size === 0) activeIds.add(analysis.primaryFacet);

  const needsInteractionsTable =
    activeIds.has('interaction_check') ||
    activeIds.has('interaction_explanation') ||
    activeIds.has('pharmacy_performance') ||
    activeIds.has('alert_diagnosis');
  const needsPairDetail = activeIds.has('interaction_check') || activeIds.has('interaction_explanation');
  const needsSingleDrugInfo = activeIds.has('medical_drug_info') && analysis.effectiveDrugs.length >= 1;
  const needsExternalWebSearch =
    activeIds.has('external_web_search') ||
    (activeIds.has('medical_drug_info') && Boolean(openserpUrl || searxngUrl));

  let interactionData = { available: false, rows: [], pairMatches: [], reason: 'لم يُطلب استعلام تداخلات.' };
  let externalSafetyResult = null;
  let singleMedicineResult = null;
  let externalSearchResult = null;

  if (needsInteractionsTable && typeof interactionsForFn === 'function') {
    interactionData = await interactionsForFn(analysis);
  }

  const tasks = [];

  if (needsPairDetail && analysis.effectiveDrugs.length >= 2 && typeof analyzeDrugPairFn === 'function') {
    const drugAInput = analysis.effectiveDrugs[0].medicine ?? {
      name: analysis.effectiveDrugs[0].name,
      scientificName: analysis.effectiveDrugs[0].scientificName,
    };
    const drugBInput = analysis.effectiveDrugs[1].medicine ?? {
      name: analysis.effectiveDrugs[1].name,
      scientificName: analysis.effectiveDrugs[1].scientificName,
    };
    tasks.push(
      analyzeDrugPairFn(drugAInput, drugBInput, interactionData.rows ?? [])
        .then((res) => {
          externalSafetyResult = res;
        })
        .catch(() => {
          externalSafetyResult = null;
        }),
    );
  }

  if (needsSingleDrugInfo && typeof analyzeSingleMedicineFn === 'function') {
    const first = analysis.effectiveDrugs[0];
    const medInput = first.medicine ?? {
      name: first.name,
      scientificName: first.scientificName,
    };
    tasks.push(
      analyzeSingleMedicineFn(medInput)
        .then((res) => {
          singleMedicineResult = res;
        })
        .catch(() => {
          singleMedicineResult = null;
        }),
    );
  }

  if (needsExternalWebSearch && typeof searchMedicalWebFn === 'function') {
    const queries = buildGeneralSearchQueries(question, analysis.effectiveDrugs, analysis);
    tasks.push(
      searchMedicalWebFn(queries)
        .then((res) => {
          externalSearchResult = res;
        })
        .catch((err) => {
          externalSearchResult = {
            ok: false,
            configured: Boolean(openserpUrl || searxngUrl),
            engineUsed: null,
            enginesAttempted: [],
            status: 'unreachable',
            unavailableReason: err?.message || 'تعذر الاتصال بمحرك البحث الخارجي',
            results: [],
          };
        }),
    );
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }

  return orchestrateAgentQuery({
    question,
    history,
    summary,
    alerts,
    storedAlerts,
    medicines,
    batches,
    movements,
    interactionData,
    externalSafetyResult,
    singleMedicineResult,
    externalSearchResult,
    safetyStatus,
    nluAnalysis: analysis,
    now,
  });
}
