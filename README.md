# SafePath+ — Risk-Weighted Night Navigation & Emergency Safe-Haven Engine

**Team:** Team HackieChan — Mirza Imaduddin Baig and Kashifa Hasnain  
**Location:** Kanpur  
**Track:** Open Domain  
**Theme:** “Maths in Motion”

SafePath+ is an offline-first navigation prototype that demonstrates how transparent environmental risk factors can be combined with walking time to compare routes and identify nearby safe havens. It is a demo, not an emergency dispatch service or a source of real crime or street-condition data.

## Problem and feature map

| Feature | What the prototype demonstrates |
| --- | --- |
| 01 — Environmental Safety Score | Five interpretable hazard factors—lighting deficiency, low pedestrian activity, road isolation, scarcity of nearby public places, and historical incident probability—produce a road risk score and a 0–100 safety score. |
| 04 — Time-aware Safety Assessment | Deterministic 5 PM, 10 PM, and 1 AM modifiers show how assumed lighting, activity, isolation, and nearby-place conditions change route risk. The 10 PM slot is the exact PPT Slide 4 baseline. |
| 06 — Journey Safety Companion | Local trip-summary sharing, trusted-contact placeholders, a walk simulator, perpendicular route-deviation alerts, check-ins, SOS simulation, and user-initiated helpline calls. No contact or location is transmitted. |
| Safe-Stop — Voronoi safe-haven routing | Displays pixel-level nearest-open-haven map regions and ranks reachable open havens by network walking time, openness, and confidence. Users can preview a route to a haven. |
| Model — audit and reproducibility | Keeps the equations, live parameters, 12 deterministic checks, PASS/FAIL results, and JSON report together in the technical lab, separate from the consumer tabs. |

## Mathematical model

### Environmental risk and safety score

All hazard factors are normalized to `[0, 1]`, where larger values are riskier. The five weights are non-negative and normalized to sum to 1:

```text
R(e,t) = wL·L(e,t) + wA·A(e,t) + wI·I(e,t) + wN·N(e,t) + wP·P(e,t)
SafetyScore(e,t) = 100·(1 − R(e,t))
```

`L` is lighting deficiency, `A` is low pedestrian activity, `I` is road isolation, `N` is scarcity of nearby public places, and `P` is historical incident probability. Default weights are `wL=0.40`, `wA=0.15`, `wI=0.10`, `wN=0.10`, and `wP=0.25`.

### Time-of-day factors

`P` remains unchanged across time slots. The other four factors are clamped to `[0, 1]` after applying the following illustrative multipliers:

| Slot | `L` | `A` | `I` | `N` | Interpretation |
| --- | --- | --- | --- | --- | --- |
| 5 PM | `0.15·L` | `0.25·A` | `0.30·I` | `0.25·N` | Busy, well-lit market |
| 10 PM | `1.00·L` | `1.00·A` | `1.00·I` | `1.00·N` | Shops closed; exact PPT baseline |
| 1 AM | `min(1, 1.15·L+0.08)` | `min(1, 1.45·A+0.22)` | `min(1, 1.45·I+0.20)` | `min(1, 1.50·N+0.25)` | Isolated-road scenario |

These are deterministic scenario inputs, not measured or predictive safety changes.

### Multi-criteria route selection

For an edge with walking time `t(e)`, the graph's additive Dijkstra edge weight is:

```text
cα(e,t) = α·(t(e)/11) + (1−α)·(t(e)/11)·R(e,t)
```

The route planner minimizes the sum of these non-negative edge costs over the graph. The denominator `11` normalizes segment time using the illustrative 11-minute Main Road.

The PPT comparison table uses a distinct route-level expression:

```text
W(path) = α·(T(path)/11) + (1−α)·Rpath
Rpath   = Σ[t(e)·R(e)] / Σ[t(e)]
```

It is not the sum of segment costs used by multi-edge Dijkstra. This distinction is intentional and is shown in the Model tab.

### Incident update

For a reported incident, the prototype applies Bayes' rule with fixed illustrative likelihoods:

```text
Pnew = (0.85·P) / (0.85·P + 0.15·(1−P))
```

An edge without reliable incident data uses the neutral illustrative prior `P0=0.25`. A report marks that edge as updated. This is a demonstration of an update rule, not an inference from actual local incident reports.

### Safe havens and map regions

Reachable haven walking time `T_walk(u,h)` is found with risk-weighted Dijkstra at `α=0.25`. The rank score is:

```text
SafeScore(h) = O(h)·C(h) / max(T_walk(u,h), 0.5)
```

Closed havens receive a score of zero. The displayed Voronoi map is a separate, pixel-level Euclidean nearest-open-haven partition; it is not a street-network travel-time partition. Haven openness and confidence values are illustrative.

### Route-deviation distance

The companion finds the closest point on every active route segment and uses the minimum perpendicular Euclidean distance:

```text
q = clamp(((p−a)·(b−a)) / ||b−a||², 0, 1)
d = ||p − (a + q·(b−a))|| · 1.6 metres per graph unit
```

The `1.6 metres per graph unit` scale and 60 m default alert threshold are demo settings, not a geographic calibration.

## Run offline

1. Open the project folder.
2. Double-click `index.html` (or open it directly in a modern browser).
3. Use **Model** and select **Re-run all checks** to repeat the checks. The default 10 PM baseline is expected to show **12/12 PASS**.
4. Select **Export Audit JSON** to download `safepath-audit-report.json` locally.

The app uses local HTML, CSS, JavaScript, canvas, and browser storage only. It needs no build step, local server, API key, CDN, hosted font, or runtime network request. `tel:` links open a phone dialer only after a person chooses a helpline.

## Verification table

| Check | Assertion |
| --- | --- |
| T1 | Five risk weights normalize to `1.000`. |
| T2 | 10 PM Shortcut: `R=0.765`, SafetyScore `23.5`. |
| T3 | 10 PM Balanced: `R=0.340`, SafetyScore `66.0`. |
| T4 | 10 PM Main Road: `R=0.135`, SafetyScore `86.5`. |
| T5 | PPT route-level W values: Shortcut `0.727` / `0.7537`, Main Road `1.000` / `0.3945` at α `1.0` / `0.3`. |
| T6 | Main Road has `82.4%` lower risk than Shortcut (±0.2 percentage points). |
| T7 | Dijkstra selects `S-A-D`, `S-B-D`, `S-C-E-D` at α `1.0`, `0.5`, and `0.3`. |
| T8 | Every core road's risk increases monotonically from 5 PM to 10 PM to 1 AM. |
| T9 | Metro is closed at 1 AM and the top-ranked open haven is available. |
| T10 | A sample report updates `P=0.23` to about `0.629`, risk to about `0.440`, and reroutes α `0.5` to Main Road. |
| T11 | Perpendicular-distance math returns `0 m` on a segment and detects an approximately `95 m` offset above the 60 m threshold. |
| T12 | An 11-minute route triggers the default 9-minute check-in threshold; an 8-minute route does not. |

Every check runs against a temporary engine-state snapshot. The user's active settings and demo data are restored after the run.

All equations, 12/12 verification checks, and JSON export live inside the dedicated **Model** tab (`?tab=model` or `?audit=1`).

## Data provenance and known limitations

- **Synthetic illustrative graph:** Kanpur-like node names, street geometry, segment times, lighting/activity/isolation/place factors, incident probabilities, and time modifiers are hardcoded sample values. They are not sourced from police records, surveys, sensors, official maps, or real-time observations. They must not be interpreted as crime statistics or claims about a named street.
- **Haven information:** Opening-state scenarios, availability/confidence scores, and the sample route-to-haven graph are illustrative. Verify hours, accessibility, and suitability with each real facility before production use.
- **Verified helplines:** The displayed numbers were checked against the [Government of Uttar Pradesh emergency services directory](https://up.gov.in/en/page/emergency-services) and the [Ministry of Women and Child Development Women Helpline page](https://wcd.gov.in/public/women/help) on 22 December 2026. Directories and service availability can change; confirm current official guidance before relying on them.
- **No dispatch or live sharing:** SOS is a local simulation. Trusted contacts are stored only in this browser; no message, call, or location is sent. The trip hash is simulated and does not provide live tracking.
- **No geographic calibration:** Canvas coordinates, graph-unit conversion, route times, Euclidean Voronoi cells, and the deviation threshold are not tied to GPS coordinates or measured walking conditions.
- **No safety guarantee:** A high score is not a guarantee of safety, and a low score is not a prediction that an incident will occur.

### Production roadmap

Replace the sample JSON adapter with validated OpenStreetMap street topology, PostgreSQL/PostGIS geometry and routing data, and governed municipal street-light telemetry. Add provenance, freshness, coverage, confidence intervals, accessibility constraints, privacy review, and community validation before exposing city-wide scores. Do not populate incident probabilities without lawful, representative, independently reviewed data.

## Tech stack and scalability path

- **Prototype:** Static HTML/CSS/JavaScript, a local synthetic graph, Canvas 2D/SVG, deterministic math, and `localStorage`.
- **Campuses:** Replace sample routes with audited campus paths and facility hours; keep the same explicit model and local demo mode.
- **City-wide:** Add OSM/PostGIS-backed routing and vetted municipal infrastructure feeds behind a documented API boundary.
- **Pan-India:** Use interoperable regional data providers, multilingual and accessible interfaces, consistent source/freshness metadata, privacy controls, and independent safety evaluation.

The current build is intentionally dependency-free. The scalability path describes future work, not services already integrated.
Its just a prototype.
THANKS!
