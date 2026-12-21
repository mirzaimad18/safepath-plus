# SafePath+ Model Card

## Model objective

SafePath+ is a transparent, deterministic prototype for comparing walking routes using travel time and five user-visible environmental hazard factors, and for ranking reachable safe havens. It is intended for demonstrations, model inspection, and offline testing. It is not a crime-risk prediction model, emergency dispatch system, or safety guarantee.

## Inputs and parameters

### Road-edge inputs

Each illustrative graph edge has endpoints, an estimated demo walking time `t`, five hazard factors in `[0, 1]`, a `reliableData` flag, and a `blocked` flag:

| Symbol | Meaning | Higher value means |
| --- | --- | --- |
| `L` | Lighting deficiency | Less lighting |
| `A` | Low pedestrian activity | Fewer pedestrians |
| `I` | Road isolation | More enclosed or isolated |
| `N` | Scarcity of nearby public places | Fewer nearby public places |
| `P` | Historical incident probability | Larger illustrative prior/posterior |

Initial weights are `wL=0.40`, `wA=0.15`, `wI=0.10`, `wN=0.10`, `wP=0.25`. The interface normalizes non-negative weights to sum to 1. Every graph value is synthetic sample data; `reliableData` distinguishes which sample edges start with a supplied value from which use a prior fallback. It does not certify external data quality.

### Time and route parameters

- Time slots: `5pm`, `10pm`, `1am`; default `10pm`.
- Route preference: `α ∈ [0,1]`; lower α gives more influence to risk, higher α gives more influence to time.
- Additive edge cost: `α·(t/11) + (1−α)·(t/11)·R(e,t)`.
- Risk-aware safe-haven walking paths use Dijkstra at `α=0.25`.
- Deviation display converts graph units using an illustrative scale of `1.6 m/unit`; the initial alert threshold is `60 m`.
- A check-in is suggested when active route minutes meet the configurable threshold; the default is 9 minutes.

### Haven parameters

`O(h)` denotes illustrative openness/availability and `C(h)` denotes an illustrative confidence value. The score for an open, reachable haven is:

```text
SafeScore(h) = O(h)·C(h) / max(T_walk(u,h), 0.5)
```

The map's Voronoi polygons are pixel-level Euclidean nearest-open-haven regions. This geometric partition is not the same as the network walking-time ranking.

## Assumptions

1. Segment times and all factor values are valid, non-negative sample inputs; factor values are clamped to `[0,1]`.
2. The five weights are finite, non-negative, and normalized before scoring.
3. Route edges are treated as undirected in the sample graph. Direction restrictions, turns, gradients, sidewalks, crossings, weather, mobility needs, and transit schedules are not modeled.
4. Time modifiers are deterministic scenarios. They do not forecast actual lighting, pedestrian activity, business hours, or incident likelihood.
5. The incident update treats a report as evidence with fixed illustrative likelihoods `P(E|H)=0.85` and `P(E|¬H)=0.15`. It does not estimate those likelihoods from a validated dataset.
6. SafeScore is a relative ranking aid, not a probability that a haven will be open, reachable, or safe.
7. Local persistence is browser-local and best-effort. It does not synchronize devices or contact emergency services.

## Mathematical guarantees

### Weight normalization

For finite, non-negative inputs with positive total `s`, each weight is divided by `s`, so the normalized weights sum to 1 subject to floating-point rounding. Invalid, negative, non-finite, or all-zero inputs are rejected.

### Dijkstra optimality

With `α ∈ [0,1]`, `t(e) ≥ 0`, and `R(e,t) ∈ [0,1]`, every additive edge cost is non-negative. The implementation therefore satisfies Dijkstra's non-negative-weight precondition and returns a minimum-cost path over the represented graph, excluding blocked edges. This guarantees optimality only for the supplied graph and cost function—not for real streets or real-world safety.

### Bayes update behavior

The posterior is computed as:

```text
Pnew = (0.85·P) / (0.85·P + 0.15·(1−P))
```

For repeated positive reports under the assumed fixed likelihood ratio, posterior odds are multiplied by `0.85/0.15` per report and approach 1 when the starting probability is between 0 and 1. This convergence follows from the assumed repeated-evidence model; it is not evidence that a street's actual incident probability is increasing. The prototype does not implement a validated negative-report process or estimate report reliability from data.

### Safe-haven ranking

Only open havens receive positive score. Closed or unreachable havens score zero in the ranking. The `max(T_walk, 0.5)` denominator prevents division by zero for a zero-length route.

## Edge cases handled

- Blocked roads are omitted from Dijkstra relaxations and unavailable routes are returned with an empty path and infinite cost.
- Closed havens remain in the ranked list with zero score; the Safe-Stop renderer selects only open, reachable havens.
- Edges without reliable incident data use neutral prior `P0=0.25` and are labeled as estimated. A report marks the edge as updated.
- Time-modified factors are clamped to `[0,1]`; invalid time slots and invalid weights are rejected.
- A zero-length road segment is handled by the perpendicular-distance helper without division by zero.
- Browser storage failures are caught and reported; app behavior continues without persistence.
- The Verify suite saves and restores engine state so its baseline checks do not overwrite active route settings, havens, incidents, or weights.

## Ethical safeguards

- The scoring factors, weights, formulas, trade-offs, and route results are inspectable in the app and audit JSON.
- Street graph values, incident priors, modifiers, haven operating assumptions, and geometry are explicitly marked synthetic and illustrative.
- The app does not label sample values as real crime data, does not identify a real person as risky, and does not claim that a route is guaranteed safe.
- SOS and trusted-contact sharing are simulations only; no alert or trip location is sent. Calls are initiated only if a user taps a `tel:` link.
- The interface preserves user choice and displays time/risk trade-offs rather than silently presenting a score as an objective safety judgment.
- A production deployment should undergo privacy, accessibility, bias, community, and independent safety review before use.

## Real-world data sources needed for production

The prototype currently uses none of the following. A production system would need carefully governed and validated sources, such as:

- OpenStreetMap or another licensed, maintained road and pedestrian-path network, with attribution and update tracking.
- Municipal street-light inventories and operational telemetry, with coverage and freshness metadata.
- Verified facility locations, accessibility details, operating hours, and direct facility confirmation.
- Lawfully obtained, representative, privacy-preserving incident data with documented definitions, reporting bias analysis, and independent review.
- Ground-truthed walking times and route constraints, including sidewalks, crossings, construction, accessibility, and local consultation.
- Current official emergency-service directories and procedures, reviewed periodically by the responsible jurisdiction.

For this project, the displayed emergency numbers were checked against the [Government of Uttar Pradesh emergency services directory](https://up.gov.in/en/page/emergency-services) and the [Ministry of Women and Child Development Women Helpline page](https://wcd.gov.in/public/women/help) on 22 December 2026. The street graph and all modeled scores remain synthetic.
