import argparse
import datetime
from pathlib import Path

from .build import build
from .config import load_config


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m pipeline", description="citytwin open-data pipeline")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="fetch (cached) + build tiles for one city config")
    b.add_argument("--config", required=True)
    b.add_argument("--out", default="out")
    b.add_argument("--cache", default="cache")
    b.add_argument("--results", default=None,
                   help="results directory; default results/runs/<timestamp> so a rebuild never overwrites the cited JSON "
                        "(pass --results results to update it deliberately)")
    b.add_argument("--offline", action="store_true", help="use cached downloads only, never touch the network")
    a = ap.parse_args(argv)
    cfg = load_config(a.config)
    results = a.results or str(Path("results") / "runs" / datetime.datetime.now().strftime("%Y%m%dT%H%M%S"))
    build(cfg, a.out, a.cache, results, a.offline)
    return 0
