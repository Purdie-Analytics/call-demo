"""Flatten the dashboard data (public/data) into two CSVs for Sigma Computing.

  sigma/calls.csv  one row per call (summary metrics, labels, flags as TRUE/FALSE columns)
  sigma/turns.csv  one row per transcript turn, joined to calls on "Call ID"

Usage:
  python3 scripts/export_sigma.py public/data sigma
"""

import csv
import json
import sys
from pathlib import Path

FLAGS = ["Repeat contact", "Asked for a human", "Sentiment dropped", "Needs review"]
CONTAINED = {"Resolved", "Retained"}


def band(v: float) -> str:
    # Same thresholds as the web dashboard (src/lib/metrics.ts)
    if v >= 0.3:
        return "Positive"
    if v <= -0.05:
        return "Negative"
    return "Neutral"


def clock(sec: float) -> str:
    s = int(sec)
    return f"{s // 60}:{s % 60:02d}"


def main(src: str, out: str):
    data = json.loads((Path(src) / "calls.json").read_text())
    calls = data["calls"]
    out_dir = Path(out)
    out_dir.mkdir(parents=True, exist_ok=True)

    tf = lambda b: "TRUE" if b else "FALSE"  # noqa: E731

    with open(out_dir / "calls.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow([
            "Call ID", "Start Time UTC", "Duration Sec", "Turns", "Topic", "Outcome",
            "Contained", "Escalated", "Caller Sentiment", "Sentiment Score",
            "Sentiment Start", "Sentiment End", "Mood At Start", "Mood At End",
            "AI Talk Share", "AI Agent", "Caller", "Reason For Call", "Flag Count", "Flags",
            *FLAGS,
        ])
        for c in calls:
            w.writerow([
                c["id"], c["start"].replace("T", " ").rstrip("Z"), c["dur"], c["turns"], c["topic"], c["outcome"],
                tf(c["outcome"] in CONTAINED), tf(c["outcome"] == "Escalated"), c["sent"].capitalize(), c["sAvg"],
                c["sStart"], c["sEnd"], band(c["sStart"]), band(c["sEnd"]),
                c["agentShare"], c["agent"] or "", c["customer"] or "", c["reason"], len(c["flags"]), "; ".join(c["flags"]),
                *[tf(fl in c["flags"]) for fl in FLAGS],
            ])

    shards = {}
    for p in (Path(src) / "transcripts").glob("*.json"):
        shards.update(json.loads(p.read_text()))

    rows = 0
    with open(out_dir / "turns.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Call ID", "Turn", "Speaker", "Offset Sec", "Offset", "Text", "Sentiment Score", "Mood"])
        for c in calls:
            for i, t in enumerate(shards.get(c["id"], []), start=1):
                caller = t["s"] == "c"
                w.writerow([
                    c["id"], i, "Caller" if caller else "AI agent", t["t"], clock(t["t"]), t["x"],
                    t["v"] if caller else "", band(t["v"]) if caller else "",
                ])
                rows += 1

    print(f"calls.csv: {len(calls)} rows, turns.csv: {rows} rows -> {out_dir}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
