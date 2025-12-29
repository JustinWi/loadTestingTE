import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend, Counter } from "k6/metrics";

// ============================================
// POST-CACHING TEST - Compare with baseline
// ============================================

const errorRate = new Rate("errors");
const serverErrors = new Counter("server_errors_5xx");
const timeoutErrors = new Counter("timeout_errors");

const homepageDuration = new Trend("homepage_duration");
const lessonPlansDuration = new Trend("lesson_plans_duration");
const pilotPurposeDuration = new Trend("pilot_purpose_duration");
const introSyllabusDuration = new Trend("intro_syllabus_duration");
const introGuideDuration = new Trend("intro_guide_duration");

const ttfbTime = new Trend("time_to_first_byte");
const cacheHits = new Counter("cache_hits");
const cacheMisses = new Counter("cache_misses");

export const options = {
  stages: [
    { duration: "2m", target: 10 },
    { duration: "2m", target: 25 },
    { duration: "2m", target: 50 },
    { duration: "2m", target: 80 },
    { duration: "2m", target: 120 },
    { duration: "2m", target: 0 },
  ],
  thresholds: {
    // ABORT conditions - stop test immediately if these are crossed
    http_req_failed: [{ threshold: "rate<0.05", abortOnFail: true, delayAbortEval: "10s" }],  // >5% errors = abort
    http_req_duration: [{ threshold: "p(95)<10000", abortOnFail: true, delayAbortEval: "30s" }],  // p95 > 10s = abort
    
    // Target thresholds (won't abort, just report)
    errors: ["rate<0.01"],
    time_to_first_byte: ["p(95)<500"],
    homepage_duration: ["p(95)<1000"],
    lesson_plans_duration: ["p(95)<1000"],
    pilot_purpose_duration: ["p(95)<1000"],
    intro_syllabus_duration: ["p(95)<1000"],
  },
  summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
};

const BASE_URL = "https://teachingentrepreneurship.org";

const urls = [
  { path: "/", name: "homepage", metric: homepageDuration, weight: 40 },
  { path: "/lesson-plans/", name: "lesson_plans", metric: lessonPlansDuration, weight: 25 },
  { path: "/pilot-your-purpose-v2/", name: "pilot_purpose", metric: pilotPurposeDuration, weight: 20 },
  { path: "/intro-entrepreneurship-syllabus/", name: "intro_syllabus", metric: introSyllabusDuration, weight: 15 },
  // Use the actual URL, not the redirect source:
  { path: "/intro-to-entrepreneurship-syllabus-and-instructor-guide/", name: "intro_guide", metric: introGuideDuration, weight: 15 },
];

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

  // Track TTFB (should be dramatically lower now)
  if (res.timings) {
    ttfbTime.add(res.timings.waiting || 0);
  }

  urlConfig.metric.add(res.timings.duration);

  // Cache detection - check multiple headers
  const xCache = res.headers["X-Cache"] || res.headers["x-cache"] || "";
  const cfCacheStatus = res.headers["Cf-Cache-Status"] || res.headers["cf-cache-status"] || "";
  const breezeCacheHit = res.headers["X-Starter-Cache"] || res.headers["X-Starter-Cache-Status"] || "";
  const varnishHit = res.headers["X-Varnish-Cache"] || "";
  const cacheControl = res.headers["Cache-Control"] || "";
  
  const isCacheHit = 
    xCache.toLowerCase().includes("hit") ||
    cfCacheStatus.toLowerCase() === "hit" ||
    breezeCacheHit.toLowerCase().includes("hit") ||
    varnishHit.toLowerCase().includes("hit");
  
  if (isCacheHit) {
    cacheHits.add(1);
  } else {
    cacheMisses.add(1);
  }

  // Error tracking
  if (res.status >= 500) {
    serverErrors.add(1);
  }
  if (res.error && res.error.includes("timeout")) {
    timeoutErrors.add(1);
  }

  const success = check(res, {
    "status is 200": (r) => r.status === 200,
    "no server error (5xx)": (r) => r.status < 500,
    "response under 1s": (r) => r.timings.duration < 1000,
    "TTFB under 500ms": (r) => r.timings.waiting < 500,
  });

  errorRate.add(!success);
  sleep(Math.random() * 2 + 1);
}

export function handleSummary(data) {
  const summary = {
    timestamp: new Date().toISOString(),
    test_type: "POST-CACHING",
    test_duration: data.state.testRunDurationMs,
    total_requests: data.metrics.http_reqs ? data.metrics.http_reqs.values.count : 0,
    
    error_rate: data.metrics.errors ? data.metrics.errors.values.rate : 0,
    server_errors: data.metrics.server_errors_5xx ? data.metrics.server_errors_5xx.values.count : 0,
    timeout_errors: data.metrics.timeout_errors ? data.metrics.timeout_errors.values.count : 0,
    
    response_time_avg: data.metrics.http_req_duration ? data.metrics.http_req_duration.values.avg : 0,
    response_time_p95: data.metrics.http_req_duration ? data.metrics.http_req_duration.values["p(95)"] : 0,
    ttfb_avg: data.metrics.time_to_first_byte ? data.metrics.time_to_first_byte.values.avg : 0,
    ttfb_p95: data.metrics.time_to_first_byte ? data.metrics.time_to_first_byte.values["p(95)"] : 0,
    
    cache_hits: data.metrics.cache_hits ? data.metrics.cache_hits.values.count : 0,
    cache_misses: data.metrics.cache_misses ? data.metrics.cache_misses.values.count : 0,
    cache_hit_rate: data.metrics.cache_hits && data.metrics.cache_misses 
      ? (data.metrics.cache_hits.values.count / (data.metrics.cache_hits.values.count + data.metrics.cache_misses.values.count) * 100).toFixed(2) + "%"
      : "0%",
    
    homepage_p95: data.metrics.homepage_duration ? data.metrics.homepage_duration.values["p(95)"] : 0,
    lesson_plans_p95: data.metrics.lesson_plans_duration ? data.metrics.lesson_plans_duration.values["p(95)"] : 0,
    pilot_purpose_p95: data.metrics.pilot_purpose_duration ? data.metrics.pilot_purpose_duration.values["p(95)"] : 0,
    intro_syllabus_p95: data.metrics.intro_syllabus_duration ? data.metrics.intro_syllabus_duration.values["p(95)"] : 0,
  };

  // Calculate improvement vs baseline
  const baselineTTFB = 6377; // From our baseline test
  const baselineP95 = 9236;
  
  if (summary.ttfb_avg > 0) {
    summary.ttfb_improvement = ((baselineTTFB - summary.ttfb_avg) / baselineTTFB * 100).toFixed(1) + "% faster";
  }
  if (summary.response_time_p95 > 0) {
    summary.response_improvement = ((baselineP95 - summary.response_time_p95) / baselineP95 * 100).toFixed(1) + "% faster";
  }

  return {
    "cached-results.json": JSON.stringify(data, null, 2),
    "cached-summary.json": JSON.stringify(summary, null, 2),
    stdout: textSummary(data, summary),
  };
}

function textSummary(data, summary) {
  return `
✓ POST-CACHING TEST COMPLETE
================================
Cache Hit Rate: ${summary.cache_hit_rate}
TTFB Improvement: ${summary.ttfb_improvement || "N/A"}
Response Time Improvement: ${summary.response_improvement || "N/A"}

Results exported to cached-results.json and cached-summary.json
`;
}
