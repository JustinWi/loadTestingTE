import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend, Counter, Gauge } from "k6/metrics";

// ============================================
// CUSTOM METRICS FOR WORDPRESS DIAGNOSTICS
// ============================================

// Error tracking
const errorRate = new Rate("errors");
const serverErrors = new Counter("server_errors_5xx");
const timeoutErrors = new Counter("timeout_errors");
const connectionErrors = new Counter("connection_errors");

// Per-URL response times
const homepageDuration = new Trend("homepage_duration");
const lessonPlansDuration = new Trend("lesson_plans_duration");
const pilotPurposeDuration = new Trend("pilot_purpose_duration");
const introSyllabusDuration = new Trend("intro_syllabus_duration");

// Timing breakdown (helps identify bottlenecks)
const dnsLookupTime = new Trend("dns_lookup_time");
const tcpConnectTime = new Trend("tcp_connect_time");
const tlsHandshakeTime = new Trend("tls_handshake_time");
const ttfbTime = new Trend("time_to_first_byte");  // Critical for WordPress/PHP
const contentDownloadTime = new Trend("content_download_time");

// Response size tracking (detect if pages are being cached)
const responseSize = new Trend("response_size_bytes");
const responseSizeGzip = new Trend("response_size_gzip");

// Cache detection
const cacheHits = new Counter("cache_hits");
const cacheMisses = new Counter("cache_misses");

export const options = {
  stages: [
    { duration: "2m", target: 10 },   // Warm up
    { duration: "2m", target: 25 },   // Light load
    { duration: "2m", target: 50 },   // Moderate load
    { duration: "2m", target: 80 },   // Heavy load
    { duration: "2m", target: 120 },  // Peak load - find breaking point
    { duration: "2m", target: 0 },    // Cool down
  ],
  thresholds: {
    // Relaxed thresholds for baseline (uncached) - we'll tighten after caching
    http_req_failed: ["rate<0.10"],           // <10% errors for baseline
    http_req_duration: ["p(95)<15000"],       // p95 under 15s (baseline is slow)
    errors: ["rate<0.10"],                    // Relaxed for baseline
    time_to_first_byte: ["p(95)<12000"],      // TTFB (baseline is very slow)
    homepage_duration: ["p(95)<15000"],
    lesson_plans_duration: ["p(95)<15000"],
    pilot_purpose_duration: ["p(95)<15000"],
    intro_syllabus_duration: ["p(95)<15000"],
  },
  // Capture more detailed stats
  summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
};

const BASE_URL = "https://staging.teachingentrepreneurship.org";

const urls = [
  { path: "/", name: "homepage", metric: homepageDuration, weight: 40 },
  { path: "/lesson-plans/", name: "lesson_plans", metric: lessonPlansDuration, weight: 25 },
  { path: "/pilot-your-purpose-v2/", name: "pilot_purpose", metric: pilotPurposeDuration, weight: 20 },
  { path: "/intro-entrepreneurship-syllabus/", name: "intro_syllabus", metric: introSyllabusDuration, weight: 15 },
];

// Weighted random selection (homepage gets more traffic like real world)
function getWeightedUrl() {
  const totalWeight = urls.reduce((sum, u) => sum + u.weight, 0);
  let random = Math.random() * totalWeight;
  for (const urlConfig of urls) {
    random -= urlConfig.weight;
    if (random <= 0) return urlConfig;
  }
  return urls[0];
}

export default function () {
  const urlConfig = getWeightedUrl();
  const fullUrl = `${BASE_URL}${urlConfig.path}`;

  const res = http.get(fullUrl, {
    redirects: 4,
    tags: { name: urlConfig.name },
    timeout: "30s",
  });

  // ============================================
  // TIMING BREAKDOWN (identifies bottlenecks)
  // ============================================
  if (res.timings) {
    dnsLookupTime.add(res.timings.dns || 0);
    tcpConnectTime.add(res.timings.connecting || 0);
    tlsHandshakeTime.add(res.timings.tls_handshaking || 0);
    ttfbTime.add(res.timings.waiting || 0);  // Time to First Byte = PHP processing time
    contentDownloadTime.add(res.timings.receiving || 0);
  }

  // Track per-URL duration
  urlConfig.metric.add(res.timings.duration);

  // ============================================
  // RESPONSE SIZE (detect compression/caching)
  // ============================================
  if (res.body) {
    responseSize.add(res.body.length);
  }

  // ============================================
  // CACHE DETECTION (check response headers)
  // ============================================
  const cacheControl = res.headers["Cache-Control"] || "";
  const xCache = res.headers["X-Cache"] || res.headers["x-cache"] || "";
  const cfCacheStatus = res.headers["Cf-Cache-Status"] || res.headers["cf-cache-status"] || "";
  const varnishCache = res.headers["X-Varnish"] || "";
  const breezeCacheHit = res.headers["X-Starter-Cache"] || res.headers["X-Starter-Cache-Status"] || "";
  
  const isCacheHit = 
    xCache.toLowerCase().includes("hit") ||
    cfCacheStatus.toLowerCase() === "hit" ||
    breezeCacheHit.toLowerCase().includes("hit");
  
  if (isCacheHit) {
    cacheHits.add(1);
  } else {
    cacheMisses.add(1);
  }

  // ============================================
  // ERROR CLASSIFICATION
  // ============================================
  if (res.status >= 500) {
    serverErrors.add(1);
  }
  if (res.error && res.error.includes("timeout")) {
    timeoutErrors.add(1);
  }
  if (res.error && (res.error.includes("connection") || res.error.includes("dial"))) {
    connectionErrors.add(1);
  }

  // ============================================
  // RESPONSE CHECKS
  // ============================================
  const success = check(res, {
    "status is 200": (r) => r.status === 200,
    "status is redirect": (r) => [301, 302].includes(r.status),
    "response body not empty": (r) => r.body && r.body.length > 0,
    "no server error (5xx)": (r) => r.status < 500,
    "no client error (4xx)": (r) => r.status < 400 || r.status >= 500,
    "response under 2s": (r) => r.timings.duration < 2000,
    "TTFB under 1s": (r) => r.timings.waiting < 1000,
  });

  errorRate.add(!success);

  // Simulate realistic user think time (1-3 seconds)
  sleep(Math.random() * 2 + 1);
}

// ============================================
// CUSTOM SUMMARY REPORT
// ============================================
export function handleSummary(data) {
  // Console output
  const summary = {
    timestamp: new Date().toISOString(),
    test_duration: data.state.testRunDurationMs,
    total_requests: data.metrics.http_reqs ? data.metrics.http_reqs.values.count : 0,
    
    // Error summary
    error_rate: data.metrics.errors ? data.metrics.errors.values.rate : 0,
    server_errors: data.metrics.server_errors_5xx ? data.metrics.server_errors_5xx.values.count : 0,
    timeout_errors: data.metrics.timeout_errors ? data.metrics.timeout_errors.values.count : 0,
    
    // Performance summary
    response_time_avg: data.metrics.http_req_duration ? data.metrics.http_req_duration.values.avg : 0,
    response_time_p95: data.metrics.http_req_duration ? data.metrics.http_req_duration.values["p(95)"] : 0,
    ttfb_avg: data.metrics.time_to_first_byte ? data.metrics.time_to_first_byte.values.avg : 0,
    ttfb_p95: data.metrics.time_to_first_byte ? data.metrics.time_to_first_byte.values["p(95)"] : 0,
    
    // Cache analysis
    cache_hits: data.metrics.cache_hits ? data.metrics.cache_hits.values.count : 0,
    cache_misses: data.metrics.cache_misses ? data.metrics.cache_misses.values.count : 0,
    
    // Per-page performance
    homepage_p95: data.metrics.homepage_duration ? data.metrics.homepage_duration.values["p(95)"] : 0,
    lesson_plans_p95: data.metrics.lesson_plans_duration ? data.metrics.lesson_plans_duration.values["p(95)"] : 0,
    pilot_purpose_p95: data.metrics.pilot_purpose_duration ? data.metrics.pilot_purpose_duration.values["p(95)"] : 0,
    intro_syllabus_p95: data.metrics.intro_syllabus_duration ? data.metrics.intro_syllabus_duration.values["p(95)"] : 0,
  };

  return {
    "baseline-results.json": JSON.stringify(data, null, 2),
    "baseline-summary.json": JSON.stringify(summary, null, 2),
    stdout: textSummary(data, { indent: " ", enableColors: true }),
  };
}

function textSummary(data, opts) {
  // Just return a basic indicator - k6 will produce its own detailed output
  return "\n✓ Custom summary exported to baseline-results.json and baseline-summary.json\n";
}
