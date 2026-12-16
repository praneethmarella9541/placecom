# Mail performance — Phase 1 baseline

Captured 2026-10-09 (IST), before any Phase 1 change. Re-run the same three
checks after Phase 1 has been live for the same length of time and compare.

## 1. Gmail quota (Cloud Monitoring, project `xlri-crm`, last 7 days)

Re-run: `python3 scripts/gmail-quota-report.py --days 7`
(needs `gcloud auth application-default login` once).

| Measure | Baseline |
|---|---|
| Total query cost, 7 days | 5,374,969 units |
| Average per day | 671,871 units |
| Per-minute cost p50 / p90 / p99 | 1,134 / 8,421 / 16,364 |
| Busiest minute | 23,999 (limit 15,000) |
| Minutes at ≥ 80% of the limit | 87 |
| **Throttled minutes** | **56** (33 of them on Oct 9) |

Requests by method, 7 days (non-200 responses in brackets):

| Method | Requests | Errors |
|---|---|---|
| GetThread | 76,693 | 400 ×760, 403 ×1,625, 404 ×157, 429 ×114 |
| GetMessage | 45,530 | 403 ×422 |
| GetLabel | 35,004 | 403 ×267, 404 ×50 |
| ListThreads | 8,260 | 403 ×276 |
| ListHistory | 4,438 | 403 ×82, 404 ×37 |
| ModifyThread | 1,690 | 403 ×28, 429 ×51 |
| SendMessage | 909 | 403 ×4 |

Throttled minutes per day: Oct 6: 7 · Oct 7: 5 · Oct 8: 11 · Oct 9: 33.
Active mailbox in the measured window: one team (admin + 5 staff); see the
mailbox query in the Phase 1 discussion.

## 2. List load speed (PostHog `mail_list_loaded`, last 7 days, real users)

| Load | Loads | Users | First rows p50 / p90 | Complete p50 / p90 |
|---|---|---|---|---|
| Primary tab, from network | 48 | 7 | 1,556 / 4,336 ms | 1,556 / 5,342 ms |
| Primary tab, from cache | 9 | 4 | 0 / 0 ms | 1,336 / 6,595 ms |
| Sent, from network | 2 | 1 | 2,292 / 2,982 ms | 3,842 / 4,392 ms |
| Sent, from cache | 7 | 2 | 0 / 0 ms | 0 / 2,582 ms |
| Search | 35 | 4 | 1,526 / 4,238 ms | 2,395 / 5,104 ms |

Small sample (~100 loads); compare medians, not single loads.

Re-run in PostHog (SQL):

```sql
SELECT properties.kind AS kind, properties.source AS source,
  if(properties.kind = 'search', 'search',
     if(properties.view LIKE '%CATEGORY_PERSONAL%', 'primary',
        if(properties.view LIKE 'sent%', 'sent', 'other'))) AS view_group,
  count() AS loads, uniq(person_id) AS users,
  round(quantile(0.5)(toFloat(properties.first_paint_ms))) AS fp_p50,
  round(quantile(0.9)(toFloat(properties.first_paint_ms))) AS fp_p90,
  round(quantile(0.5)(toFloat(properties.complete_ms))) AS done_p50,
  round(quantile(0.9)(toFloat(properties.complete_ms))) AS done_p90
FROM events
WHERE event = 'mail_list_loaded' AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY kind, source, view_group ORDER BY kind, source, loads DESC
```
