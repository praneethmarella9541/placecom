#!/usr/bin/env python3
"""
Gmail API quota report from Cloud Monitoring — used to compare mail performance
work before and after a change.

Prereq (once, in a terminal):  gcloud auth application-default login
Usage:  python3 scripts/gmail-quota-report.py [--project xlri-crm] [--days 7]

Read-only. Reports Google's own "Total Query Cost" (what the per-user limit
counts), throttled minutes, and requests/errors per Gmail method. Times in IST.
"""

import argparse
import collections
import datetime as dt
import json
import subprocess
import urllib.error
import urllib.parse
import urllib.request

IST = dt.timedelta(hours=5, minutes=30)
LIMIT_PER_MIN = 15000


def token() -> str:
    return subprocess.check_output(
        ["gcloud", "auth", "application-default", "print-access-token"]
    ).decode().strip()


def series(project, tok, metric_filter, days, group_by, aligner="ALIGN_DELTA"):
    end = dt.datetime.now(dt.timezone.utc)
    start = end - dt.timedelta(days=days)
    base = [
        ("filter", metric_filter),
        ("interval.startTime", start.isoformat().replace("+00:00", "Z")),
        ("interval.endTime", end.isoformat().replace("+00:00", "Z")),
        ("aggregation.alignmentPeriod", "60s"),
        ("aggregation.perSeriesAligner", aligner),
        ("aggregation.crossSeriesReducer", "REDUCE_SUM"),
    ] + [("aggregation.groupByFields", g) for g in group_by]
    out, page = [], None
    while True:
        q = base + ([("pageToken", page)] if page else [])
        req = urllib.request.Request(
            f"https://monitoring.googleapis.com/v3/projects/{project}/timeSeries?"
            + urllib.parse.urlencode(q),
            headers={"Authorization": f"Bearer {tok}"},
        )
        try:
            body = json.load(urllib.request.urlopen(req))
        except urllib.error.HTTPError as e:
            raise SystemExit(f"Monitoring API error: {e.read().decode()[:300]}")
        out += body.get("timeSeries", [])
        page = body.get("nextPageToken")
        if not page:
            return out


def minute(ts: str) -> str:
    return (dt.datetime.fromisoformat(ts.replace("Z", "+00:00")) + IST).strftime("%Y-%m-%d %H:%M")


def value(p) -> float:
    v = p["value"]
    return float(v.get("int64Value", v.get("doubleValue", 0)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default="xlri-crm")
    ap.add_argument("--days", type=int, default=7)
    a = ap.parse_args()
    tok = token()
    svc = 'resource.labels.service="gmail.googleapis.com"'

    cost = collections.Counter()
    for s in series(a.project, tok,
                    f'metric.type="serviceruntime.googleapis.com/quota/rate/net_usage" AND resource.type="consumer_quota" AND {svc}',
                    a.days, ["metric.labels.quota_metric"]):
        if s["metric"]["labels"].get("quota_metric", "").endswith("total_query_cost"):
            for p in s["points"]:
                cost[minute(p["interval"]["endTime"])] += value(p)

    throttled = set()
    for s in series(a.project, tok,
                    f'metric.type="serviceruntime.googleapis.com/quota/exceeded" AND resource.type="consumer_quota" AND {svc}',
                    a.days, ["metric.labels.limit_name"], aligner="ALIGN_COUNT_TRUE"):
        for p in s["points"]:
            if value(p) > 0:
                throttled.add(minute(p["interval"]["endTime"]))

    by_method = collections.defaultdict(collections.Counter)
    for s in series(a.project, tok,
                    f'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.type="consumed_api" AND {svc}',
                    a.days, ["resource.labels.method", "metric.labels.response_code"]):
        m = s["resource"]["labels"].get("method", "").split(".")[-1]
        code = s["metric"]["labels"].get("response_code", "?")
        for p in s["points"]:
            by_method[m][code] += value(p)

    active = sorted(v for v in cost.values() if v > 0)
    pct = lambda q: int(active[min(len(active) - 1, int(q * len(active)))]) if active else 0
    days_seen = sorted({k[:10] for k in cost})

    print(f"Gmail quota report — project {a.project}, last {a.days} day(s), times IST")
    print(f"  total query cost:        {int(sum(cost.values())):,} units")
    print(f"  avg per day:             {int(sum(cost.values()) / max(1, len(days_seen))):,} units")
    print(f"  active minutes:          {len(active)}")
    print(f"  per-minute p50/p90/p99:  {pct(.5):,} / {pct(.9):,} / {pct(.99):,}   max {int(max(active, default=0)):,}   (limit {LIMIT_PER_MIN:,})")
    print(f"  minutes >= 80% of limit: {sum(1 for v in active if v >= 0.8 * LIMIT_PER_MIN)}")
    print(f"  throttled minutes:       {len(throttled)}")
    print("\n  requests by method (non-200 codes):")
    for m, codes in sorted(by_method.items(), key=lambda kv: -sum(kv[1].values())):
        errs = {c: int(n) for c, n in codes.items() if c != "200"}
        print(f"    {m:22s} {int(sum(codes.values())):8,}   {errs}")
    print("\n  throttled minutes per day:")
    for d in days_seen:
        print(f"    {d}  {sum(1 for t in throttled if t.startswith(d)):3d}   cost {int(sum(v for k, v in cost.items() if k.startswith(d))):,}")


if __name__ == "__main__":
    main()
