import argparse
import os
import sys
from . import db, fetch, sync

p = argparse.ArgumentParser(prog='tradeguard'); p.add_argument('--kind', choices=('asia', 'us', 'figures', 'share'), required=True); p.add_argument('--symbol'); a = p.parse_args()
if (a.kind == 'share') != bool(a.symbol): p.error('--symbol goes with --kind share')
try:
    with db.connect(os.environ['DATABASE_URL']) as conn: r = sync.run(conn, a.kind, fetch, a.symbol)
except sync.Busy: sys.exit(3)
except LookupError as e: print(e, file=sys.stderr); sys.exit(4)
print(f'{a.kind}: {r.ok} ok, {len(r.failed)} failed')
for s, why in list(r.failed.items())[:20]: print(f'  {s}: {why}')
sys.exit(1 if r.failed and not r.ok else 0)
