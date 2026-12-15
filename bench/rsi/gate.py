"""Shared paired gate. Repetitions reduce noise but never increase task count."""
from math import comb
from components import LAYERS, require


def check_diagnostic(command, layer, events):
    if command == 'aa':
        require(not events, 'A/A budget already used')
        return
    require(command == 'ablate', 'dev-only experiment: no search or held-out report')
    require(events and events[0]['kind'] == 'aa' and events[0]['decision'] == 'calibrated',
            'need A/A within 40–85%; use a new panel after HOLD')
    require(layer in LAYERS and not any(e.get('layer') == layer for e in events),
            'specify an unused --layer')


def baseline_rate(summary):
    flips = summary['flips']
    return (2 * flips['both_pass'] + flips['0->1'] + flips['1->0']) / (2 * summary['pairs'])


def compare(attempts, expected, repeats):
    require(len(attempts) == repeats > 0 and expected, "missing attempts")
    flips = {"0->1": 0, "1->0": 0, "both_pass": 0, "both_fail": 0}
    gains = dict.fromkeys(expected, 0)
    reached = reached_wins = 0
    for pair in attempts:
        left, right = pair["parent"], pair["candidate"]
        require(set(left) == set(right) == set(expected), "incomplete task manifest")
        for key in expected:
            a, b = left[key], right[key]
            for row in (a, b):
                require(type(row["reward"]) is int and row["reward"] in (0, 1)
                        and type(row["reached"]) is bool, "invalid observation")
            old, new = a["reward"], b["reward"]
            outcome = f"{old}->{new}" if old != new else ("both_pass" if new else "both_fail")
            flips[outcome] += 1
            gains[key] += new - old
            reached += int(b["reached"])
            reached_wins += int(b["reached"] and new > old)
    wins = sum(n > 0 for n in gains.values())
    losses = sum(n < 0 for n in gains.values())
    count = wins + losses
    result = {
        "flips": flips, "tasks": len(gains), "pairs": len(gains) * repeats,
        "delta": sum(gains.values()) / (len(gains) * repeats),
        "reached": reached, "reachedWins": reached_wins, "wins": wins, "losses": losses,
        # One-sided paired sign test on per-task differences, excluding ties.
        "sign_p": sum(comb(count, n) for n in range(wins, count + 1)) / (2 ** count),
    }
    if "usage" in next(iter(attempts[0]["parent"].values())):
        for side in ("parent", "candidate"):
            rows = [row for pair in attempts for row in pair[side].values()]
            totals = {k: sum(row[k] for row in rows) for k in ("calls", "editorCalls", "editorFailures")}
            for k in ("input", "output", "cacheRead", "cacheWrite"):
                totals[k] = (sum(row["usage"][k] for row in rows)
                             if all(k in row["usage"] for row in rows) else None)
            totals['passed'] = sum(row['reward'] for row in rows)
            result[side] = totals
        # Descriptive only: call count is itself affected by the treatment.
        buckets = {key: dict(pairs=0, calls=0, input=0, output=0) for key in ('equal', 'different')}
        for pair in attempts:
            for task, a in pair['parent'].items():
                b = pair['candidate'][task]
                group = buckets['equal' if a['calls'] == b['calls'] else 'different']
                group['pairs'] += 1
                group['calls'] += b['calls'] - a['calls']
                for key in ('input', 'output'):
                    group[key] += b['usage'][key] - a['usage'][key]
        result['deltaByCallCount'] = buckets
    return result


def decide(same, validation, guard, noise, max_rounds, live):
    if same:
        return "hold", "same artifact"
    if guard["flips"]["1->0"] or guard["flips"]["both_fail"]:
        return "reject", "protected task failed"
    if validation["losses"]:
        return "reject", "task regression"
    if not validation["reached"]:
        return "hold", "no observed component use"
    if validation["delta"] <= abs(noise["delta"]):
        return "hold", "gain does not exceed A/A drift"
    if not validation["reachedWins"]:
        return "hold", "no observed component use on a winning pair"
    if live and validation["sign_p"] > 0.05 / max_rounds:
        return "hold", "insufficient independent task wins"
    return "promote", "paired gain and protected tasks passed"
