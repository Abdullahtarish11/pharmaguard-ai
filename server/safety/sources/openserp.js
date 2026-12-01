/**
 * موصل محرك البحث المفتوح المصدر: OpenSERP (أساسي) مع SearXNG (بديل).
 *
 * الضوابط الصارمة:
 * 1) لا يفترض تشغيل OpenSERP أو SearXNG دون ضبط OPENSERP_URL أو SEARXNG_URL.
 * 2) يدعم البحث المتعدد بالعربية والإنجليزية.
 * 3) يجلب صفحات المصادر الأصلية (HTML -> Text) بدل الاكتفاء بالمقتطفات، مع حماية SSRF كاملة.
 * 4) يرتّب النتائج حسب درجة الموثوقية (هيئات صحية رسمية > مجلات محكّمة > ويب عام).
 * 5) لا تُعتبر نتائج الويب العام أدلة طبية معتمدة تلقائيًا (clinicallyCertified = false).
 * 6) يعيد المحاولة مع تراجع أسي عند التأخر أو الأعطال المؤقتة.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { env } from '../../env.js';
import { OPENSERP_HOSTING_REQUIREMENTS } from '../constants.js';

const DEFAULT_TIMEOUT_MS = env.searchEngineTimeoutMs || 8_000;
const MAX_HTML_BYTES = 512 * 1024;
const WEB_SEARCH_CACHE_TTL_MS = 120_000;

const webSearchCache = new Map();
const inFlightWebSearches = new Map();
const liveEngineTelemetry = {
  openserp: {
    tested: false,
    reachable: null,
    lastCheckedAt: null,
    lastLatencyMs: null,
    lastError: null,
    requests: 0,
    successes: 0,
    failures: 0,
  },
  searxng: {
    tested: false,
    reachable: null,
    lastCheckedAt: null,
    lastLatencyMs: null,
    lastError: null,
    requests: 0,
    successes: 0,
    failures: 0,
  },
};

export function clearWebSearchCache() {
  webSearchCache.clear();
  inFlightWebSearches.clear();
}

export function resetSearchEngineTelemetryForTests() {
  for (const key of ['openserp', 'searxng']) {
    liveEngineTelemetry[key] = {
      tested: false,
      reachable: null,
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: null,
      requests: 0,
      successes: 0,
      failures: 0,
    };
  }
}

function recordEngineOutcome(engineKey, { ok, latencyMs = null, error = null }, { isLive = false } = {}) {
  if (!isLive) return;
  const entry = liveEngineTelemetry[engineKey];
  if (!entry) return;
  entry.tested = true;
  entry.requests += 1;
  entry.lastCheckedAt = new Date().toISOString();
  entry.lastLatencyMs = latencyMs;
  if (ok) {
    entry.successes += 1;
    entry.reachable = true;
    entry.lastError = null;
  } else {
    entry.failures += 1;
    entry.reachable = false;
    entry.lastError = error || 'تعذر الاتصال بالمحرك';
  }
}

const OFFICIAL_DOMAIN_PATTERNS = [
  /(?:^|\.)fda\.gov$/i,
  /(?:^|\.)nlm\.nih\.gov$/i,
  /(?:^|\.)nih\.gov$/i,
  /(?:^|\.)who\.int$/i,
  /(?:^|\.)ema\.europa\.eu$/i,
  /(?:^|\.)sfda\.gov\.sa$/i,
  /(?:^|\.)moh\.gov\.sa$/i,
  /(?:^|\.)jfda\.jo$/i,
  /(?:^|\.)edaegypt\.gov\.eg$/i,
  /(?:^|\.)sbdma\.gov\.ye$/i,
  /(?:^|\.)gov\.uk$/i,
  /(?:^|\.)nhs\.uk$/i,
  /\.gov$/i,
];

const PEER_REVIEWED_PATTERNS = [
  /(?:^|\.)pubmed\.ncbi\.nlm\.nih\.gov$/i,
  /(?:^|\.)pmc\.ncbi\.nlm\.nih\.gov$/i,
  /(?:^|\.)cochranelibrary\.com$/i,
  /(?:^|\.)nejm\.org$/i,
  /(?:^|\.)thelancet\.com$/i,
  /(?:^|\.)bmj\.com$/i,
  /(?:^|\.)jamanetwork\.com$/i,
  /(?:^|\.)nature\.com$/i,
  /(?:^|\.)sciencedirect\.com$/i,
  /(?:^|\.)springer\.com$/i,
  /(?:^|\.)wiley\.com$/i,
  /(?:^|\.)doi\.org$/i,
];

function isPrivateIpAddress(ip) {
  if (!ip) return true;
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
    return false;
  }
  return true;
}

/**
 * يتحقق من أن الرابط http/https عام ولا يشير إلى شبكة محلية أو ميتاداتا سحابية (حماية SSRF).
 */
export async function validateSafePublicUrl(rawUrl, { resolveDns = true } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    return { safe: false, reason: 'invalid_url' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { safe: false, reason: 'unsupported_protocol' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return { safe: false, reason: 'local_host_blocked' };
  }

  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) return { safe: false, reason: 'private_ip_blocked' };
    return { safe: true, url: parsed.toString(), host };
  }

  if (resolveDns) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length || records.some((r) => isPrivateIpAddress(r.address))) {
        return { safe: false, reason: 'private_dns_blocked' };
      }
    } catch {
      return { safe: false, reason: 'dns_lookup_failed' };
    }
  }

  return { safe: true, url: parsed.toString(), host };
}

export function classifySourceReliability(rawUrl) {
  let host = '';
  try {
    host = new URL(String(rawUrl)).hostname.toLowerCase();
  } catch {
    return {
      tier: 'general_web',
      tierLabel: 'ويب عام (غير معتمد سريريًا)',
      score: 10,
      clinicallyCertified: false,
    };
  }

  if (OFFICIAL_DOMAIN_PATTERNS.some((p) => p.test(host))) {
    return {
      tier: 'official_authority',
      tierLabel: 'جهة صحية/تنظيمية رسمية',
      score: 100,
      clinicallyCertified: true,
    };
  }
  if (PEER_REVIEWED_PATTERNS.some((p) => p.test(host))) {
    return {
      tier: 'peer_reviewed',
      tierLabel: 'بحث علمي / مجلة طبية محكّمة',
      score: 85,
      clinicallyCertified: true,
    };
  }

  return {
    tier: 'general_web',
    tierLabel: 'نتيجة ويب عامة — غير معتمدة تلقائيًا',
    score: 20,
    clinicallyCertified: false,
  };
}

function htmlToReadableText(html) {
  const titleMatch = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;

  const dateMatch =
    String(html).match(/<meta[^>]+(?:name|property)=["'](?:article:published_time|date|DC\.Date|dcterms\.modified)["'][^>]+content=["']([^"']+)["']/i) ||
    String(html).match(/<time[^>]+datetime=["']([^"']+)["']/i);
  const publishedDate = dateMatch ? dateMatch[1].trim() : null;

  const body = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title,
    publishedDate,
    excerpt: body.length > 2200 ? `${body.slice(0, 2200)}…` : body,
  };
}

async function withRetries(fn, { retries = 1, baseDelayMs = 300 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

/**
 * يجلب صفحة المصدر الأصلية ويستخرج نصها وتاريخ نشرها (بدل الاكتفاء بمقتطف محرك البحث).
 */
export async function fetchOriginalSourcePage(
  url,
  { fetchImpl = fetch, resolveDns = true, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const check = await validateSafePublicUrl(url, { resolveDns });
  if (!check.safe) {
    return { ok: false, url, error: `رابط محجوب أمنيًا (${check.reason})` };
  }

  try {
    return await withRetries(
      async () => {
        const res = await fetchImpl(check.url, {
          headers: {
            Accept: 'text/html, application/xhtml+xml, text/plain',
            'User-Agent': 'PharmaGuardAI-SafetyResearcher/1.0',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const raw = await res.text();
        const capped = raw.length > MAX_HTML_BYTES ? raw.slice(0, MAX_HTML_BYTES) : raw;
        const extracted = htmlToReadableText(capped);
        return {
          ok: true,
          url: check.url,
          title: extracted.title,
          publishedDate: extracted.publishedDate,
          excerpt: extracted.excerpt,
          fetchedAt: new Date().toISOString(),
        };
      },
      { retries: 1, baseDelayMs: 250 },
    );
  } catch (error) {
    return {
      ok: false,
      url: check.url,
      error: error?.name === 'TimeoutError' ? 'انتهت مهلة جلب صفحة المصدر' : String(error?.message ?? error),
    };
  }
}

async function queryOpenSerp(
  baseUrl,
  query,
  { fetchImpl = fetch, engines = 'google,duckduckgo,bing', limit = 6, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const params = `text=${encodeURIComponent(query)}&engines=${encodeURIComponent(engines)}&limit=${limit}`;
  const candidateEndpoints = [`${baseUrl}/mega/search?${params}`, `${baseUrl}/v1/mega/search?${params}`];
  let lastRes = null;

  for (const endpoint of candidateEndpoints) {
    const res = await fetchImpl(endpoint, {
      headers: { Accept: 'application/json', 'User-Agent': 'PharmaGuardAI/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const data = await res.json();
      const list = Array.isArray(data)
        ? data
        : Array.isArray(data?.results)
          ? data.results
          : Array.isArray(data?.data)
            ? data.data
            : null;
      if (!Array.isArray(list)) {
        throw new Error('OpenSERP returned invalid payload');
      }
      return list
        .filter((item) => item?.url)
        .map((item) => ({
          title: String(item.title ?? '').trim(),
          url: String(item.url).trim(),
          snippet: String(item.description ?? item.snippet ?? '').trim(),
          publishedDate: item.date || item.publishedDate || null,
          engine: item.engine ?? 'openserp',
        }));
    }
    lastRes = res;
    if (res.status !== 404 && res.status !== 405) {
      throw new Error(`OpenSERP HTTP ${res.status}`);
    }
  }

  throw new Error(`OpenSERP HTTP ${lastRes?.status ?? 404}`);
}

async function querySearXNG(
  baseUrl,
  query,
  { fetchImpl = fetch, language = 'all', limit = 6, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const endpoint = `${baseUrl}/search?q=${encodeURIComponent(query)}&format=json&language=${encodeURIComponent(language)}`;
  const res = await fetchImpl(endpoint, {
    headers: { Accept: 'application/json', 'User-Agent': 'PharmaGuardAI/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data?.results)) {
    throw new Error('SearXNG returned invalid payload');
  }
  return data.results
    .slice(0, limit)
    .filter((item) => item?.url)
    .map((item) => ({
      title: String(item.title ?? '').trim(),
      url: String(item.url).trim(),
      snippet: String(item.content ?? item.snippet ?? '').trim(),
      publishedDate: item.publishedDate || item.pubdate || null,
      engine: item.engine ?? 'searxng',
    }));
}

function normalizeEngineUrl(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return trimmed;
  } catch {
    // رابط غير مكتمل/غير صالح يُعامل كغير مُعد دون افتراض رابط بديل
  }
  return '';
}

/**
 * ينقّي رسائل أخطاء الاتصال بالمحرك لمنع تسرب عناوين الخوادم الداخلية أو المنافذ أو بيانات الاعتماد.
 */
export function sanitizeEngineError(err, urlsToRedact = []) {
  const rawMsg = String(err?.message ?? err ?? '').trim();
  if (!rawMsg) return 'تعذر الاتصال بمحرك البحث';
  if (err?.name === 'TimeoutError' || /timeout|aborted/i.test(rawMsg)) {
    return 'انتهت مهلة الاتصال بمحرك البحث';
  }

  let cleaned = rawMsg;
  for (const rawUrl of urlsToRedact) {
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      const variants = [
        rawUrl,
        parsed.origin,
        parsed.host,
        parsed.hostname,
      ].filter(Boolean);
      for (const v of variants) {
        cleaned = cleaned.split(v).join('[محرك-داخلي]');
      }
    } catch {
      cleaned = cleaned.split(String(rawUrl)).join('[محرك-داخلي]');
    }
  }

  cleaned = cleaned
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[رابط-محجوب]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[عنوان-محجوب]');

  if (/ECONNREFUSED/i.test(cleaned)) return 'تعذر الاتصال بمحرك البحث (رفض الاتصال)';
  if (/ENOTFOUND|EAI_AGAIN/i.test(cleaned)) return 'تعذر الوصول إلى مضيف محرك البحث';
  if (/ECONNRESET|EPIPE/i.test(cleaned)) return 'انقطع الاتصال بمحرك البحث أثناء الاستعلام';
  if (/fetch failed/i.test(cleaned)) return 'تعذر إنشاء اتصال شبكي بمحرك البحث';

  return cleaned.length > 180 ? `${cleaned.slice(0, 180)}…` : cleaned;
}

function buildEngineDescriptor(name, configured, runtimeEntry = null) {
  if (!configured) {
    return {
      name,
      configured: false,
      tested: false,
      reachable: false,
      status: 'not_configured',
      statusLabel: 'غير مُعد',
      latencyMs: null,
      lastCheckedAt: null,
      error: null,
    };
  }
  if (!runtimeEntry?.tested) {
    return {
      name,
      configured: true,
      tested: false,
      reachable: null,
      status: 'configured_untested',
      statusLabel: 'مُعد (غير مختبر حيًا بعد)',
      latencyMs: null,
      lastCheckedAt: null,
      error: null,
    };
  }
  return {
    name,
    configured: true,
    tested: true,
    reachable: runtimeEntry.reachable,
    status: runtimeEntry.reachable ? 'connected' : 'unreachable',
    statusLabel: runtimeEntry.reachable ? 'متصل ومختبر حيًا' : 'مُعد لكنه غير قابل للوصول',
    latencyMs: runtimeEntry.lastLatencyMs,
    lastCheckedAt: runtimeEntry.lastCheckedAt,
    error: runtimeEntry.lastError,
  };
}

export function getSearchEngineConfigStatus({
  openserpUrl = env.openserpUrl,
  searxngUrl = env.searxngUrl,
  includeLiveTelemetry = true,
} = {}) {
  const cleanPrimary = normalizeEngineUrl(openserpUrl);
  const cleanFallback = normalizeEngineUrl(searxngUrl);
  const configuredPrimary = Boolean(cleanPrimary);
  const configuredFallback = Boolean(cleanFallback);
  const configured = configuredPrimary || configuredFallback;

  const usingDefaultEnv =
    normalizeEngineUrl(env.openserpUrl) === cleanPrimary &&
    normalizeEngineUrl(env.searxngUrl) === cleanFallback;
  const runtimeP = includeLiveTelemetry && usingDefaultEnv ? liveEngineTelemetry.openserp : null;
  const runtimeF = includeLiveTelemetry && usingDefaultEnv ? liveEngineTelemetry.searxng : null;

  const primary = buildEngineDescriptor('OpenSERP', configuredPrimary, runtimeP);
  const fallback = buildEngineDescriptor('SearXNG', configuredFallback, runtimeF);

  let status = 'not_configured';
  let statusLabel = 'غير مُعد';
  let tested = false;

  if (configured) {
    const anyConnected = Boolean(primary.reachable || fallback.reachable);
    const anyTested = Boolean(primary.tested || fallback.tested);
    tested = anyTested;
    if (anyConnected) {
      status = 'connected';
      statusLabel = primary.reachable ? 'متصل ومختبر حيًا (OpenSERP)' : 'متصل عبر الاحتياطي (SearXNG)';
    } else if (anyTested) {
      status = 'unreachable';
      statusLabel = 'مُعد لكنه غير قابل للوصول';
    } else {
      status = 'configured_untested';
      statusLabel = 'مُعد (غير مختبر حيًا بعد)';
    }
  }

  return {
    configured,
    tested,
    mode: configured ? 'official_plus_web_search' : 'official_sources_only',
    primary,
    fallback,
    status,
    statusLabel,
    note: !configured
      ? 'غير مُعد — يعتمد الوكيل على المصادر الطبية الرسمية المدمجة فقط (RxNorm وopenFDA وDailyMed وPubMed).'
      : status === 'connected'
        ? 'محرك البحث الخارجي متاح ومختبر حيًا إلى جانب المصادر الطبية الرسمية.'
        : status === 'unreachable'
          ? 'عنوان محرك البحث مضبوط لكنه غير قابل للوصول حاليًا؛ يُعتمد مؤقتًا على المصادر الطبية الرسمية.'
          : 'عنوان محرك البحث مضبوط في البيئة ولم يُختبر حيًا بعد (لا يُعد متصلًا حتى نجاح الفحص الفعلي).',
    hostingRequirements: OPENSERP_HOSTING_REQUIREMENTS,
  };
}

/**
 * يختبر الاتصال الفعلي بمحركي OpenSERP وSearXNG فقط عند ضبط عنوانيهما.
 * إذا لم يُضبط أي متغير، يعيد فورًا not_configured دون أي اتصال شبكي ودون افتراض عملهما.
 */
export async function probeSearchEngines({
  openserpUrl = env.openserpUrl,
  searxngUrl = env.searxngUrl,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const baseStatus = getSearchEngineConfigStatus({ openserpUrl, searxngUrl, includeLiveTelemetry: false });
  const cleanPrimary = normalizeEngineUrl(openserpUrl);
  const cleanFallback = normalizeEngineUrl(searxngUrl);
  const checkedAt = new Date().toISOString();
  const isLive = fetchImpl === fetch;

  if (!baseStatus.configured) {
    return {
      ...baseStatus,
      tested: false,
      checkedAt,
    };
  }

  const probeOne = async (engineKey, name, fn) => {
    const start = Date.now();
    try {
      const results = await fn();
      const latencyMs = Date.now() - start;
      recordEngineOutcome(engineKey, { ok: true, latencyMs }, { isLive });
      return {
        name,
        configured: true,
        tested: true,
        reachable: true,
        status: 'connected',
        statusLabel: 'متصل ومختبر حيًا',
        latencyMs,
        lastCheckedAt: checkedAt,
        sampleCount: Array.isArray(results) ? results.length : 0,
        error: null,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const sanitized = sanitizeEngineError(err, [cleanPrimary, cleanFallback]);
      recordEngineOutcome(engineKey, { ok: false, latencyMs, error: sanitized }, { isLive });
      return {
        name,
        configured: true,
        tested: true,
        reachable: false,
        status: 'unreachable',
        statusLabel: 'مُعد لكنه غير قابل للوصول',
        latencyMs,
        lastCheckedAt: checkedAt,
        sampleCount: 0,
        error: sanitized,
      };
    }
  };

  const primary = cleanPrimary
    ? await probeOne('openserp', 'OpenSERP', () =>
        queryOpenSerp(cleanPrimary, 'aspirin drug label', { fetchImpl, limit: 2, timeoutMs }),
      )
    : { ...baseStatus.primary, tested: false, reachable: false };

  const fallback = cleanFallback
    ? await probeOne('searxng', 'SearXNG', () =>
        querySearXNG(cleanFallback, 'aspirin drug label', { fetchImpl, limit: 2, timeoutMs }),
      )
    : { ...baseStatus.fallback, tested: false, reachable: false };

  const anyReachable = Boolean(primary.reachable || fallback.reachable);
  return {
    ...baseStatus,
    tested: true,
    checkedAt,
    primary,
    fallback,
    status: anyReachable ? 'connected' : 'unreachable',
    statusLabel: anyReachable ? 'متصل ومختبر حيًا' : 'متعثر (تعذر الاتصال بالمحرك)',
  };
}

/**
 * بحث ويب طبي/عام متعدد اللغات (العربية + الإنجليزية) عبر OpenSERP (أساسي) ثم SearXNG (احتياطي تلقائي)،
 * مع قياس زمن الاستجابة، ومنع التكرار، واستخراج صفحات المصادر الأصلية وحجب الروابط الداخلية.
 */
export async function searchMedicalWeb(
  { queries = [], fetchOriginalPages = true, maxPagesToFetch = 3, language = 'all' } = {},
  {
    openserpUrl = env.openserpUrl,
    searxngUrl = env.searxngUrl,
    fetchImpl = fetch,
    resolveDns = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {},
) {
  const startedAt = Date.now();
  const cleanOpenSerp = normalizeEngineUrl(openserpUrl);
  const cleanSearXNG = normalizeEngineUrl(searxngUrl);

  // إزالة التكرار بين العبارات داخل نفس الاستعلام
  const dedupedQueries = [];
  const seenQueryKeys = new Set();
  for (const rawQ of queries) {
    const q = String(rawQ ?? '').trim();
    const key = q.toLowerCase();
    if (!q || seenQueryKeys.has(key)) continue;
    seenQueryKeys.add(key);
    dedupedQueries.push(q);
    if (dedupedQueries.length >= 4) break;
  }

  if (!cleanOpenSerp && !cleanSearXNG) {
    return {
      ok: true,
      skipped: true,
      configured: false,
      engineUsed: null,
      enginesAttempted: [],
      attempts: [],
      fallbackUsed: false,
      primaryFailed: false,
      status: 'not_configured',
      statusLabel: 'غير مُعد',
      unavailableReason: 'محركا البحث الخارجي (OpenSERP وSearXNG) غير مُعدّين حاليًا في بيئة الخادم.',
      durationMs: Date.now() - startedAt,
      results: [],
      error: null,
      note: 'محرك البحث الشامل غير مُعد (OPENSERP_URL / SEARXNG_URL غير محددين)؛ يتم الاعتماد على المصادر الطبية الرسمية المدمجة فقط.',
      hostingRequirements: OPENSERP_HOSTING_REQUIREMENTS,
      retrievedAt: new Date().toISOString(),
    };
  }

  if (dedupedQueries.length === 0) {
    return {
      ok: false,
      skipped: false,
      configured: true,
      engineUsed: null,
      enginesAttempted: [],
      attempts: [],
      fallbackUsed: false,
      primaryFailed: false,
      status: 'empty_query',
      statusLabel: 'استعلام فارغ',
      durationMs: Date.now() - startedAt,
      results: [],
      error: 'لا توجد عبارات بحث صالحة.',
      retrievedAt: new Date().toISOString(),
    };
  }

  const isLive = fetchImpl === fetch;
  const cacheKey = `${cleanOpenSerp}|${cleanSearXNG}|${fetchOriginalPages}|${maxPagesToFetch}|${dedupedQueries.join('||').toLowerCase()}`;
  if (isLive) {
    const cached = webSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < WEB_SEARCH_CACHE_TTL_MS) {
      return { ...cached.value, cacheHit: true };
    }
    const inflight = inFlightWebSearches.get(cacheKey);
    if (inflight) {
      return inflight;
    }
  }

  const executePromise = (async () => {
    const collected = [];
    const seenUrls = new Set();
    const engineErrors = [];
    const attempts = [];
    const enginesAttempted = [];
    let engineUsed = null;
    let primaryFailed = false;
    let fallbackUsed = false;

    for (const query of dedupedQueries) {
      let rawResults = null;

      if (cleanOpenSerp) {
        if (!enginesAttempted.includes('OpenSERP')) enginesAttempted.push('OpenSERP');
        const t0 = Date.now();
        try {
          const resList = await withRetries(
            () => queryOpenSerp(cleanOpenSerp, query, { fetchImpl, timeoutMs }),
            { retries: 1, baseDelayMs: 300 },
          );
          const latencyMs = Date.now() - t0;
          recordEngineOutcome('openserp', { ok: true, latencyMs }, { isLive });
          attempts.push({
            query,
            engine: 'OpenSERP',
            ok: true,
            status: resList.length > 0 ? 'success' : 'empty',
            resultCount: resList.length,
            latencyMs,
            error: null,
          });
          if (resList.length > 0 || !cleanSearXNG) {
            rawResults = resList;
            engineUsed = engineUsed || 'OpenSERP';
          }
        } catch (err) {
          const latencyMs = Date.now() - t0;
          const sanitized = sanitizeEngineError(err, [cleanOpenSerp, cleanSearXNG]);
          primaryFailed = true;
          recordEngineOutcome('openserp', { ok: false, latencyMs, error: sanitized }, { isLive });
          engineErrors.push(`OpenSERP: ${sanitized}`);
          attempts.push({
            query,
            engine: 'OpenSERP',
            ok: false,
            status: /مهلة|timeout/i.test(sanitized) ? 'timeout' : 'error',
            resultCount: 0,
            latencyMs,
            error: sanitized,
          });
        }
      }

      if ((!rawResults || rawResults.length === 0) && cleanSearXNG) {
        if (!enginesAttempted.includes('SearXNG')) enginesAttempted.push('SearXNG');
        const t1 = Date.now();
        try {
          const resList = await withRetries(
            () => querySearXNG(cleanSearXNG, query, { fetchImpl, language, timeoutMs }),
            { retries: 1, baseDelayMs: 300 },
          );
          const latencyMs = Date.now() - t1;
          recordEngineOutcome('searxng', { ok: true, latencyMs }, { isLive });
          attempts.push({
            query,
            engine: 'SearXNG',
            ok: true,
            status: resList.length > 0 ? 'success' : 'empty',
            resultCount: resList.length,
            latencyMs,
            error: null,
          });
          rawResults = resList;
          engineUsed = 'SearXNG';
          if (cleanOpenSerp) fallbackUsed = true;
        } catch (err) {
          const latencyMs = Date.now() - t1;
          const sanitized = sanitizeEngineError(err, [cleanOpenSerp, cleanSearXNG]);
          recordEngineOutcome('searxng', { ok: false, latencyMs, error: sanitized }, { isLive });
          engineErrors.push(`SearXNG: ${sanitized}`);
          attempts.push({
            query,
            engine: 'SearXNG',
            ok: false,
            status: /مهلة|timeout/i.test(sanitized) ? 'timeout' : 'error',
            resultCount: 0,
            latencyMs,
            error: sanitized,
          });
        }
      }

      const candidates = (rawResults ?? []).filter((item) => {
        const normalizedUrl = String(item?.url ?? '').split('#')[0];
        if (!normalizedUrl || seenUrls.has(normalizedUrl)) return false;
        seenUrls.add(normalizedUrl);
        return true;
      });

      const safetyChecks = await Promise.all(
        candidates.map(async (item) => {
          const normalizedUrl = String(item.url).split('#')[0];
          const check = await validateSafePublicUrl(normalizedUrl, { resolveDns });
          return { item, normalizedUrl, check };
        }),
      );

      for (const { item, normalizedUrl, check } of safetyChecks) {
        if (!check.safe) continue;
        const safeUrl = check.url || normalizedUrl;
        const reliability = classifySourceReliability(safeUrl);
        collected.push({
          ...item,
          url: safeUrl,
          query,
          searchEngine: engineUsed,
          ...reliability,
          pageExtracted: false,
          pageText: null,
          pageTitle: null,
          publishedDate: item.publishedDate ?? null,
          nonAuthoritativeNotice: reliability.clinicallyCertified
            ? null
            : 'نتيجة بحث ويب عام — لا تُعتمد تلقائيًا كدليل طبي موثق دون مراجعة مصدر رسمي.',
        });
      }
    }

    if (!engineUsed && engineErrors.length > 0) {
      return {
        ok: false,
        configured: true,
        engineUsed: null,
        enginesAttempted,
        attempts,
        fallbackUsed: false,
        primaryFailed: Boolean(cleanOpenSerp),
        status: 'unreachable',
        statusLabel: 'تعذر الوصول لمحركات البحث الخارجية',
        unavailableReason: `تعذر الوصول إلى ${enginesAttempted.join(' و')}: ${[...new Set(engineErrors)].join(' | ')}`,
        durationMs: Date.now() - startedAt,
        results: [],
        error: [...new Set(engineErrors)].join(' | '),
        errors: [...new Set(engineErrors)],
        retrievedAt: new Date().toISOString(),
      };
    }

    // ترتيب حسب درجة الموثوقية ثم طول المقتطف
    collected.sort((a, b) => b.score - a.score || b.snippet.length - a.snippet.length);

    if (fetchOriginalPages && collected.length > 0) {
      const topItems = collected.slice(0, maxPagesToFetch);
      await Promise.allSettled(
        topItems.map(async (item) => {
          const page = await fetchOriginalSourcePage(item.url, { fetchImpl, resolveDns, timeoutMs });
          if (page.ok) {
            item.pageExtracted = true;
            item.pageText = page.excerpt;
            item.pageTitle = page.title || item.title;
            item.publishedDate = page.publishedDate || item.publishedDate || null;
            item.fetchedAt = page.fetchedAt;
          } else {
            item.pageFetchError = page.error;
          }
        }),
      );
    }

    const output = {
      ok: true,
      configured: true,
      engineUsed,
      enginesAttempted,
      attempts,
      fallbackUsed,
      primaryFailed,
      status: engineErrors.length > 0 ? 'degraded' : 'connected',
      statusLabel:
        fallbackUsed && primaryFailed
          ? `متصل عبر المحرك الاحتياطي (${engineUsed})`
          : engineUsed
            ? `متصل (${engineUsed})`
            : 'مكتمل',
      durationMs: Date.now() - startedAt,
      results: collected,
      errors: [...new Set(engineErrors)],
      retrievedAt: new Date().toISOString(),
    };

    if (isLive) {
      webSearchCache.set(cacheKey, { at: Date.now(), value: output });
    }
    return output;
  })();

  if (isLive) {
    inFlightWebSearches.set(cacheKey, executePromise);
  }
  try {
    return await executePromise;
  } finally {
    if (isLive) {
      inFlightWebSearches.delete(cacheKey);
    }
  }
}
