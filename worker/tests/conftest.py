import os, subprocess
from datetime import date, timedelta
from pathlib import Path
import numpy as np, pandas as pd, psycopg, pytest
from tradeguard import db

URL = os.environ.get('TEST_DATABASE_URL', 'postgres://fwc:fwc@localhost:5432/fwc_worker_test')
ROOT = Path(__file__).resolve().parents[2]


def bars(n=300, end=date(2026, 12, 31), closes=None, volume=1_000_000, seed=7, spread=1.5):
    """Weekday bars ending on `end`. Random but always the same for a seed."""
    days, d = [], end
    while len(days) < n:
        if d.weekday() < 5: days.append(d)
        d -= timedelta(days=1)
    r = np.random.default_rng(seed)
    c = np.array(closes, float) if closes is not None else 100 * np.exp(np.cumsum(r.normal(0.0005, 0.015, n)))
    o = c + r.normal(0, spread / 3, n) if spread else c.copy()
    up, dn = (r.uniform(0, spread, n), r.uniform(0, spread, n)) if spread else (0, 0)
    v = np.full(n, volume) if np.isscalar(volume) else np.array(volume)
    return pd.DataFrame({'open': o, 'high': np.maximum(o, c) + up, 'low': np.minimum(o, c) - dn, 'close': c, 'adj_close': c, 'volume': v}, index=pd.Index(days[::-1], name='date'))


@pytest.fixture(scope='session')
def _migrated():
    if not URL.endswith('_test'): raise RuntimeError('Tests wipe the database, so its name must end in _test')
    subprocess.run([str(ROOT / 'node_modules/.bin/tsx'), 'server/src/migrate.ts'], cwd=ROOT, env={**os.environ, 'DATABASE_URL': URL}, check=True, capture_output=True)


@pytest.fixture
def conn(_migrated):
    with psycopg.connect(URL, autocommit=True) as c: c.execute('truncate tg_instruments, tg_benchmarks, tg_fx, tg_runs cascade')
    with db.connect(URL) as c: yield c
