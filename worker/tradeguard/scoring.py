"""The shape both scores share."""
from dataclasses import dataclass, field


@dataclass
class Score:
    score: int | None = None
    status: str = 'not_enough_data'
    regime: str | None = None
    valuation_label: str | None = None
    parts: list = field(default_factory=list)
    missing: list = field(default_factory=list)


def line(label, value, points, most): return {'label': label, 'value': value, 'points': round(points, 1), 'max': round(most, 1)}


def part(name, most, rows):
    """`rows` are (label, value, share of the part's points, how much of that was earned 0-1). Shares are scaled to fill the part."""
    k = most / (sum(r[2] for r in rows) or 1)
    lines = [(label, value, share * k * earned, share * k) for label, value, share, earned in rows]
    return {'part': name, 'points': round(sum(l[2] for l in lines), 1), 'max': most, 'lines': [line(*l) for l in lines]}


def total(parts): return round(sum(p['points'] for p in parts))
