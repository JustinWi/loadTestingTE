# Load Testing for Teaching Entrepreneurship

## Prerequisites

Install k6:
```powershell
# Windows (using Chocolatey)
choco install k6

# Or using winget
winget install k6
```

## Running the Tests

### Baseline Test (before caching)
```powershell
k6 run load-test.js --out json=baseline-results.json 2>&1 | Tee-Object -FilePath baseline-output.txt
```

### After Caching Changes
```powershell
k6 run load-test.js --out json=cached-results.json 2>&1 | Tee-Object -FilePath cached-output.txt
```

## Understanding Results

### Key Metrics to Watch
- **http_req_duration (p95)**: 95th percentile response time - should be under 1.5s
- **http_req_failed**: Error rate - should be under 1%
- **vus**: Virtual users at that moment
- **iterations**: Total completed requests

### Per-URL Metrics
The script tracks response times for each page:
- `homepage_duration`
- `lesson_plans_duration`
- `pilot_purpose_duration`
- `intro_syllabus_duration`

### Signs Your Server is Struggling
1. **Response times spike** - p95 goes from hundreds of ms to seconds
2. **Error rate increases** - 5xx errors start appearing
3. **Timeouts** - requests start failing completely
4. **Throughput plateaus** - iterations/sec stops increasing with more VUs

## Load Stages Explained

| Stage | Duration | Target VUs | Purpose |
|-------|----------|------------|---------|
| 1 | 2 min | 10 | Warm up |
| 2 | 2 min | 25 | Light load |
| 3 | 2 min | 50 | Moderate load |
| 4 | 2 min | 80 | Heavy load |
| 5 | 2 min | 120 | Peak - find breaking point |
| 6 | 2 min | 0 | Cool down |

## Quick Smoke Test

Run a shorter test first to verify everything works:
```powershell
k6 run --duration 30s --vus 5 load-test.js
```

## Comparing Results

After running both baseline and cached tests, compare:
1. At what VU count did errors start?
2. What was p95 response time at 50, 80, and 120 VUs?
3. Did throughput (req/s) improve with caching?
