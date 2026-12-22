/* SafePath+ Part 1: local graph data and pure route-scoring engine.
 * This file intentionally has no DOM, canvas, network, or rendering code.
 */
(function (root, factory) {
  const engine = factory();

  if (typeof module !== "undefined" && module.exports) {
    module.exports = engine;
  } else {
    root.SafePathEngine = engine;
  }

})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Legacy three-weight defaults remain available to the existing UI bindings.
  const DEFAULT_WEIGHTS = Object.freeze({ w1: 0.40, w2: 0.35, w3: 0.25 });
  const DEFAULT_WEIGHTS5 = Object.freeze({ wL: 0.40, wA: 0.15, wI: 0.10, wN: 0.10, wP: 0.25 });
  const DEFAULT_ACTIVE_TIME = "10pm";
  const TIME_SLOTS = Object.freeze({
    "5pm": Object.freeze({ label: "Busy, well-lit market" }),
    "10pm": Object.freeze({ label: "Shops closed, fewer pedestrians — PPT Baseline" }),
    "1am": Object.freeze({ label: "Isolated road" })
  });
  const DEFAULT_ALPHA = 0.3;

  // ILLUSTRATIVE_SAMPLE_DATA: graph coordinates and all hazard values are
  // synthetic demo inputs, not measured locations or real-world crime statistics.
  // Coordinates use a 0..1000 square; travel generally runs from the lower
  // portion of the phone map (Rawatpur) toward the upper portion (Kakadeo).
  const NODES = Object.freeze({
    S: Object.freeze({ id: "S", name: "Rawatpur Crossing", kind: "start", x: 210, y: 875 }),
    A: Object.freeze({ id: "A", name: "Unlit Canal Ln", kind: "intersection", x: 190, y: 325 }),
    B: Object.freeze({ id: "B", name: "Coaching Rd West", kind: "intersection", x: 475, y: 535 }),
    C: Object.freeze({ id: "C", name: "Swaroop Nagar Main", kind: "intersection", x: 795, y: 690 }),
    E: Object.freeze({ id: "E", name: "GT Road Junction", kind: "intersection", x: 810, y: 310 }),
    D: Object.freeze({ id: "D", name: "Kakadeo Gate", kind: "destination", x: 565, y: 95 }),
    H1: Object.freeze({
      id: "H1", name: "Motijheel Metro Gate", kind: "haven", type: "Metro",
      open: true, O: 0.98, C: 0.92, code: "M", x: 105, y: 790
    }),
    H2: Object.freeze({
      id: "H2", name: "24x7 Care Pharmacy", kind: "haven", type: "Pharmacy",
      open: true, O: 0.90, C: 0.78, code: "Rx", x: 570, y: 465
    }),
    H3: Object.freeze({
      id: "H3", name: "LLRM Hospital Lobby", kind: "haven", type: "Hospital",
      open: true, O: 1.00, C: 0.95, code: "H", x: 930, y: 255
    }),
    H4: Object.freeze({
      id: "H4", name: "IndianOil Fuel Pump", kind: "haven", type: "Fuel Pump",
      open: true, O: 0.94, C: 0.85, code: "F", x: 900, y: 760
    })
  });

  function getEdgePolyline(edge) {
    if (!edge || !NODES[edge.from] || !NODES[edge.to]) {
      throw new RangeError("An edge must reference two known graph nodes.");
    }
    return [NODES[edge.from], ...(edge.waypoints || []), NODES[edge.to]];
  }

  function getPathPolyline(pathEdges, pathNodes) {
    if (!Array.isArray(pathEdges) || !Array.isArray(pathNodes)) {
      throw new TypeError("Path edges and nodes must be arrays.");
    }
    if (pathEdges.length === 0) {
      return pathNodes.length === 1 && NODES[pathNodes[0]] ? [NODES[pathNodes[0]]] : [];
    }
    if (pathNodes.length !== pathEdges.length + 1) {
      throw new RangeError("A path must contain one more node than edge.");
    }

    return pathEdges.reduce((path, edge, index) => {
      const startId = pathNodes[index];
      const endId = pathNodes[index + 1];
      let points = getEdgePolyline(edge);
      if (edge.from === endId && edge.to === startId) points = points.slice().reverse();
      else if (edge.from !== startId || edge.to !== endId) {
        throw new RangeError("Path edge endpoints do not match the path nodes.");
      }
      return path.concat(index === 0 ? points : points.slice(1));
    }, []);
  }

  // ILLUSTRATIVE_SAMPLE_DATA: edge times, lighting, activity, isolation, nearby
  // places, and incident probabilities are illustrative only, not crime statistics.
  // The legacy F field is retained for existing inspector/UI bindings; A, I, and N
  // default to its former composite value unless explicitly set below.
  // These seed edges are immutable and are the source for every graph reset.
  // Haven walkways are leaf links, so they cannot create a faster S-to-D route.
  const ORIGINAL_EDGES = Object.freeze([
    { id: "S-A", from: "S", to: "A", time: 4, L: 0.90, F: 0.80, P: 0.50, name: "Canal Shortcut W", roadType: "lane",
      waypoints: [{ x: 195, y: 820 }, { x: 150, y: 770 }, { x: 135, y: 700 }, { x: 145, y: 600 }, { x: 165, y: 500 }, { x: 177, y: 410 }] },
    { id: "A-D", from: "A", to: "D", time: 4, L: 0.90, F: 0.80, P: 0.50, name: "Canal Shortcut E", roadType: "lane",
      waypoints: [{ x: 190, y: 275 }, { x: 205, y: 205 }, { x: 245, y: 170 }, { x: 335, y: 170 }, { x: 375, y: 130 }, { x: 470, y: 130 }] },
    { id: "S-B", from: "S", to: "B", time: 5, L: 0.40, F: 0.35, P: 0.23, name: "Coaching Rd West", roadType: "street",
      waypoints: [{ x: 210, y: 820 }, { x: 290, y: 820 }, { x: 310, y: 790 }, { x: 310, y: 670 }, { x: 390, y: 670 }, { x: 390, y: 570 }] },
    { id: "B-D", from: "B", to: "D", time: 4, L: 0.40, F: 0.35, P: 0.23, name: "Coaching Rd East", roadType: "street",
      waypoints: [{ x: 495, y: 515 }, { x: 520, y: 485 }, { x: 520, y: 405 }, { x: 610, y: 405 }, { x: 610, y: 230 }, { x: 585, y: 205 }] },
    { id: "S-C", from: "S", to: "C", time: 4, L: 0.10, F: 0.20, P: 0.10, name: "Swaroop Nagar Rd", roadType: "arterial",
      waypoints: [{ x: 320, y: 875 }, { x: 440, y: 875 }, { x: 440, y: 790 }, { x: 645, y: 790 }, { x: 690, y: 750 }, { x: 750, y: 750 }] },
    { id: "C-E", from: "C", to: "E", time: 3, L: 0.10, F: 0.20, P: 0.10, name: "GT Road Arterial", roadType: "arterial",
      waypoints: [{ x: 825, y: 650 }, { x: 825, y: 560 }, { x: 825, y: 475 }, { x: 810, y: 445 }, { x: 810, y: 350 }] },
    { id: "E-D", from: "E", to: "D", time: 4, L: 0.10, F: 0.20, P: 0.10, name: "Kakadeo Main Rd", roadType: "arterial",
      waypoints: [{ x: 810, y: 265 }, { x: 785, y: 235 }, { x: 735, y: 235 }, { x: 700, y: 195 }, { x: 645, y: 195 }, { x: 605, y: 150 }] },

    // Connectors are deliberately slower and/or riskier than the three primary routes.
    { id: "A-B", from: "A", to: "B", time: 4, L: 0.65, F: 0.65, P: 0.40, name: "Canal Connector", roadType: "street",
      waypoints: [{ x: 230, y: 325 }, { x: 245, y: 355 }, { x: 300, y: 385 }, { x: 300, y: 465 }, { x: 390, y: 465 }, { x: 410, y: 500 }] },
    { id: "B-C", from: "B", to: "C", time: 4, L: 0.25, F: 0.35, P: 0.20, name: "Swaroop Connector", roadType: "street",
      waypoints: [{ x: 520, y: 545 }, { x: 540, y: 595 }, { x: 645, y: 595 }, { x: 660, y: 640 }, { x: 745, y: 640 }] },
    { id: "B-E", from: "B", to: "E", time: 4, L: 0.35, F: 0.30, P: 0.20, name: "GT Road Link", roadType: "street",
      waypoints: [{ x: 505, y: 515 }, { x: 560, y: 480 }, { x: 575, y: 420 }, { x: 710, y: 420 }, { x: 730, y: 365 }, { x: 810, y: 350 }] },

    // Short, walkable haven spurs; each haven is attached to its nearest junction.
    { id: "S-H1", from: "S", to: "H1", time: 2, L: 0.20, F: 0.15, P: 0.08, name: "Metro Gate Walkway", roadType: "walkway",
      waypoints: [{ x: 170, y: 850 }, { x: 145, y: 825 }] },
    { id: "B-H2", from: "B", to: "H2", time: 1, L: 0.15, F: 0.20, P: 0.10, name: "Pharmacy Walkway", roadType: "walkway",
      waypoints: [{ x: 520, y: 535 }, { x: 545, y: 500 }] },
    { id: "E-H3", from: "E", to: "H3", time: 2, L: 0.10, F: 0.15, P: 0.05, name: "Hospital Walkway", roadType: "walkway",
      waypoints: [{ x: 850, y: 310 }, { x: 875, y: 280 }] },
    { id: "C-H4", from: "C", to: "H4", time: 2, L: 0.15, F: 0.20, P: 0.08, name: "Fuel Pump Walkway", roadType: "walkway",
      waypoints: [{ x: 830, y: 710 }, { x: 860, y: 735 }] }
  ].map((edge) => {
    const reliableData = ["S-A", "A-D", "S-B", "B-D", "S-C", "C-E", "E-D"].includes(edge.id);
    return Object.freeze({
      ...edge,
      waypoints: Object.freeze(edge.waypoints.map((point) =>
        Object.freeze({ x: point.x, y: point.y }))),
      A: edge.A === undefined ? edge.F : edge.A,
      I: edge.I === undefined ? edge.F : edge.I,
      N: edge.N === undefined ? edge.F : edge.N,
      P: reliableData ? edge.P : 0.25,
      P0: 0.25,
      reliableData,
      incidentDataNote: reliableData ? "Reliable incident data" : "Estimated prior — limited incident data",
      blocked: false
    });
  }));

  const cloneEdges = () => ORIGINAL_EDGES.map((edge) => ({ ...edge }));
  const cloneDefault5Weights = () => ({ ...DEFAULT_WEIGHTS5 });
  const state = {
    nodes: NODES,
    edges: cloneEdges(),
    weights: { ...DEFAULT_WEIGHTS },
    weights5: cloneDefault5Weights(),
    alpha: DEFAULT_ALPHA,
    activeTime: DEFAULT_ACTIVE_TIME,
    safeStopUserNodeId: "A",
    havenOverrides: Object.create(null),
    incidentHistory: Object.create(null)
  };

  // Normalize non-negative weights; reject invalid or all-zero inputs explicitly.
  function normalizeWeights(w1, w2, w3) {
    const values = [w1, w2, w3];
    if (values.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new RangeError("Risk weights must be finite, non-negative numbers.");
    }

    const sum = w1 + w2 + w3;
    if (sum === 0) {
      throw new RangeError("At least one risk weight must be greater than zero.");
    }

    return { w1: w1 / sum, w2: w2 / sum, w3: w3 / sum };
  }

  function normalizeWeights5(wL, wA, wI, wN, wP) {
    const values = [wL, wA, wI, wN, wP];
    if (values.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new RangeError("Five-factor risk weights must be finite, non-negative numbers.");
    }

    const sum = values.reduce((total, value) => total + value, 0);
    if (sum === 0) {
      throw new RangeError("At least one five-factor risk weight must be greater than zero.");
    }

    return {
      wL: wL / sum,
      wA: wA / sum,
      wI: wI / sum,
      wN: wN / sum,
      wP: wP / sum
    };
  }

  function validateAlpha(alpha) {
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      throw new RangeError("Alpha must be a finite number between 0 and 1.");
    }
  }

  function validateTimeSlot(timeSlot) {
    if (!Object.prototype.hasOwnProperty.call(TIME_SLOTS, timeSlot)) {
      throw new RangeError(`Unknown time slot: ${timeSlot}`);
    }
  }

  function clamp01(value) {
    return Math.max(0, Math.min(1, value));
  }

  // Apply deterministic time-of-day modifiers to ILLUSTRATIVE_SAMPLE_DATA.
  // The 10 PM slot is the exact PPT baseline; modifiers are not crime forecasts.
  function getEffectiveFactors(edge, timeSlot) {
    const slot = timeSlot === undefined ? state.activeTime : timeSlot;
    validateTimeSlot(slot);
    if (!edge || !["L", "A", "I", "N", "P"].every((key) => Number.isFinite(edge[key]))) {
      throw new TypeError("A valid edge with L, A, I, N, and P values is required.");
    }

    const factors = { L: edge.L, A: edge.A, I: edge.I, N: edge.N };
    if (slot === "5pm") {
      factors.L *= 0.15;
      factors.A *= 0.25;
      factors.I *= 0.30;
      factors.N *= 0.25;
    } else if (slot === "1am") {
      factors.L = Math.min(1, factors.L * 1.15 + 0.08);
      factors.A = Math.min(1, factors.A * 1.45 + 0.22);
      factors.I = Math.min(1, factors.I * 1.45 + 0.20);
      factors.N = Math.min(1, factors.N * 1.50 + 0.25);
    }
    Object.keys(factors).forEach((key) => { factors[key] = clamp01(factors[key]); });

    const reliableData = edge.reliableData !== false;
    return {
      ...factors,
      P: reliableData ? clamp01(edge.P) : clamp01(edge.P0 === undefined ? 0.25 : edge.P0),
      reliableData,
      incidentDataNote: reliableData
        ? edge.incidentDataNote || "Updated via Bayes report"
        : "Estimated prior — limited incident data"
    };
  }

  // R(e,t) uses the five independently weighted environmental factors.
  function computeRisk(edge, timeSlot) {
    const factors = getEffectiveFactors(edge, timeSlot);
    const { wL, wA, wI, wN, wP } = state.weights5;
    return wL * factors.L + wA * factors.A + wI * factors.I +
      wN * factors.N + wP * factors.P;
  }

  function SafetyScore(edge, timeSlot) {
    return 100 * (1 - computeRisk(edge, timeSlot));
  }

  // Additive Dijkstra cost; blocked edges are excluded from route search.
  function edgeCost(edge, alpha, timeSlot) {
    validateAlpha(alpha);
    if (!edge || edge.blocked) return Infinity;
    return alpha * (edge.time / 11) +
      (1 - alpha) * (edge.time / 11) * computeRisk(edge, timeSlot);
  }

  function validateNodeId(nodeId) {
    if (!Object.prototype.hasOwnProperty.call(NODES, nodeId)) {
      throw new RangeError(`Unknown graph node: ${nodeId}`);
    }
  }

  // Dijkstra runs over an undirected adjacency view of the local street graph.
  function runDijkstra(startId, endId, alpha, timeSlot) {
    validateNodeId(startId);
    validateNodeId(endId);
    validateAlpha(alpha);
    const slot = timeSlot === undefined ? state.activeTime : timeSlot;
    validateTimeSlot(slot);

    const distances = new Map([[startId, 0]]);
    const previous = new Map();
    const unvisited = new Set(Object.keys(NODES));

    while (unvisited.size > 0) {
      let currentId = null;
      let currentDistance = Infinity;
      for (const nodeId of unvisited) {
        const distance = distances.has(nodeId) ? distances.get(nodeId) : Infinity;
        if (distance < currentDistance) {
          currentDistance = distance;
          currentId = nodeId;
        }
      }

      if (currentId === null || currentId === endId) break;
      unvisited.delete(currentId);

      for (const edge of state.edges) {
        if (edge.blocked) continue;

        let neighborId;
        if (edge.from === currentId) neighborId = edge.to;
        else if (edge.to === currentId) neighborId = edge.from;
        else continue;

        if (!unvisited.has(neighborId)) continue;
        const candidate = currentDistance + edgeCost(edge, alpha, slot);
        const knownDistance = distances.has(neighborId) ? distances.get(neighborId) : Infinity;
        if (candidate < knownDistance) {
          distances.set(neighborId, candidate);
          previous.set(neighborId, { nodeId: currentId, edge });
        }
      }
    }

    if (startId !== endId && !previous.has(endId)) {
      return { pathNodes: [], pathEdges: [], totalTime: 0, avgRisk: 0, totalCost: Infinity };
    }

    const pathNodes = [endId];
    const pathEdges = [];
    let cursor = endId;
    while (cursor !== startId) {
      const step = previous.get(cursor);
      if (!step) {
        return { pathNodes: [], pathEdges: [], totalTime: 0, avgRisk: 0, totalCost: Infinity };
      }
      pathEdges.unshift(step.edge);
      pathNodes.unshift(step.nodeId);
      cursor = step.nodeId;
    }

    const totalTime = pathEdges.reduce((total, edge) => total + edge.time, 0);
    const weightedRiskTotal = pathEdges.reduce((total, edge) => total + edge.time * computeRisk(edge, slot), 0);
    const avgRisk = totalTime > 0 ? weightedRiskTotal / totalTime : 0;
    const totalCost = pathEdges.reduce((total, edge) => total + edgeCost(edge, alpha, slot), 0);

    return { pathNodes, pathEdges, totalTime, avgRisk, totalCost };
  }

  // Compare the active route to the fastest feasible route and report its risk
  // reduction as a percentage of the fastest route's time-weighted average risk.
  function computeRouteMetrics(startId, endId, alpha, timeSlot) {
    validateAlpha(alpha);
    const activeRoute = runDijkstra(startId, endId, alpha, timeSlot);
    const fastestRoute = runDijkstra(startId, endId, 1, timeSlot);
    const bothReachable = activeRoute.pathNodes.length > 0 && fastestRoute.pathNodes.length > 0;
    const riskReductionPct = bothReachable && fastestRoute.avgRisk > 0
      ? ((fastestRoute.avgRisk - activeRoute.avgRisk) / fastestRoute.avgRisk) * 100
      : 0;

    return {
      activeRoute,
      fastestRoute,
      extraMin: bothReachable ? activeRoute.totalTime - fastestRoute.totalTime : Infinity,
      riskReductionPct
    };
  }

  // Update an edge's incident probability using Bayes' rule, retaining each
  // report so a selected-road inspector can show the road's update history.
  function reportIncidentOnEdge(edgeId) {
    const edge = state.edges.find((candidate) => candidate.id === edgeId);
    if (!edge) throw new RangeError(`Unknown graph edge: ${edgeId}`);

    const prior = getEffectiveFactors(edge).P;
    const oldR = computeRisk(edge);
    const numerator = 0.85 * prior;
    const posterior = numerator / (numerator + 0.15 * (1 - prior));
    edge.P = posterior;
    edge.reliableData = true;
    edge.incidentDataNote = "Updated via Bayes report";
    const newR = computeRisk(edge);
    const report = { prior, posterior, oldR, newR };

    if (!state.incidentHistory[edgeId]) state.incidentHistory[edgeId] = [];
    state.incidentHistory[edgeId].push({ ...report });
    return report;
  }

  // Find open havens from a user node using risk-aware walking paths. T_walk
  // records real graph minutes along the chosen path; the score rewards nearby,
  // open, highly available and trusted places.
  function getEffectiveHaven(haven, timeSlot) {
    const slot = timeSlot === undefined ? state.activeTime : timeSlot;
    validateTimeSlot(slot);
    if (!haven || haven.kind !== "haven") {
      throw new TypeError("A safe haven node is required.");
    }

    // ILLUSTRATIVE_SAMPLE_DATA: openness/availability adjustments model the demo,
    // not verified operating hours for real Kanpur businesses or facilities.
    const values = {
      "5pm": {
        H1: { open: true, O: 0.99 },
        H2: { open: true, O: 0.98 },
        H3: { open: true, O: 1.00 },
        H4: { open: true, O: 0.96 }
      },
      "10pm": {
        H1: { open: true, O: 0.98 },
        H2: { open: true, O: 0.90 },
        H3: { open: true, O: 1.00 },
        H4: { open: true, O: 0.94 }
      },
      "1am": {
        H1: { open: false, O: haven.O },
        H2: { open: true, O: 0.72 },
        H3: { open: true, O: 1.00 },
        H4: { open: true, O: 0.80 }
      }
    };
    const timeValues = values[slot][haven.id];
    const manuallyOverridden = Object.prototype.hasOwnProperty.call(state.havenOverrides, haven.id);
    const open = manuallyOverridden ? state.havenOverrides[haven.id] : timeValues.open;
    return {
      ...haven,
      ...timeValues,
      open,
      note: slot === "1am" && haven.id === "H1" && !manuallyOverridden
        ? "Closed after midnight"
        : slot === "1am" && haven.id === "H2" ? "Limited counter" : ""
    };
  }

  function computeSafeScore(haven, T_walk, timeSlot) {
    const effectiveHaven = getEffectiveHaven(haven, timeSlot);
    return effectiveHaven.open
      ? (effectiveHaven.O * effectiveHaven.C) / Math.max(T_walk, 0.5)
      : 0;
  }

  function SafeScore(haven, timeSlot, userNodeId) {
    const userId = userNodeId === undefined ? state.safeStopUserNodeId : userNodeId;
    validateNodeId(userId);
    const slot = timeSlot === undefined ? state.activeTime : timeSlot;
    const effectiveHaven = getEffectiveHaven(haven, slot);
    const walkRoute = runDijkstra(userId, haven.id, 0.25, slot);
    const T_walk = walkRoute.pathNodes.length > 0 ? walkRoute.totalTime : Infinity;
    return computeSafeScore(effectiveHaven, T_walk, slot);
  }

  function rankSafeHavens(userNodeId, timeSlot) {
    validateNodeId(userNodeId);
    const slot = timeSlot === undefined ? state.activeTime : timeSlot;
    validateTimeSlot(slot);
    return Object.values(NODES)
      .filter((node) => node.kind === "haven")
      .map((haven) => {
        const effectiveHaven = getEffectiveHaven(haven, slot);
        const walkRoute = runDijkstra(userNodeId, haven.id, 0.25, slot);
        const T_walk = walkRoute.pathNodes.length > 0 ? walkRoute.totalTime : Infinity;
        const score = computeSafeScore(effectiveHaven, T_walk, slot);
        return {
          ...effectiveHaven,
          T_walk,
          SafeScore: score,
          pathNodes: walkRoute.pathNodes
        };
      })
      .sort((left, right) => right.SafeScore - left.SafeScore);
  }

  function pointToSegmentDistMeters(px, py, x1, y1, x2, y2, metersPerUnit) {
    const scale = metersPerUnit === undefined ? 1.6 : metersPerUnit;
    const values = [px, py, x1, y1, x2, y2, scale];
    if (values.some((value) => !Number.isFinite(value)) || scale < 0) {
      throw new RangeError("Point, segment, and non-negative metersPerUnit values must be finite.");
    }
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    const projection = lengthSquared === 0
      ? 0
      : clamp01(((px - x1) * dx + (py - y1) * dy) / lengthSquared);
    const nearestX = x1 + projection * dx;
    const nearestY = y1 + projection * dy;
    return Math.hypot(px - nearestX, py - nearestY) * scale;
  }

  function pointToPolylineDistMeters(px, py, points, metersPerUnit) {
    if (!Array.isArray(points)) throw new TypeError("Polyline points must be an array.");
    if (points.length < 2) return Infinity;
    let minimum = Infinity;
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      minimum = Math.min(minimum, pointToSegmentDistMeters(
        px, py, start.x, start.y, end.x, end.y, metersPerUnit
      ));
    }
    return minimum;
  }

  function isDeviationBeyondThreshold(distanceMeters, thresholdMeters) {
    if (!Number.isFinite(distanceMeters) || distanceMeters < 0 ||
        !Number.isFinite(thresholdMeters) || thresholdMeters < 0) {
      throw new RangeError("Deviation distance and threshold must be finite and non-negative.");
    }
    return distanceMeters > thresholdMeters;
  }

  function shouldTriggerCheckIn(routeMinutes, thresholdMinutes) {
    if (!Number.isFinite(routeMinutes) || routeMinutes < 0 ||
        !Number.isFinite(thresholdMinutes) || thresholdMinutes < 0) {
      throw new RangeError("Route duration and check-in threshold must be finite and non-negative.");
    }
    return routeMinutes >= thresholdMinutes;
  }

  // Restore a fresh mutable copy of the immutable seed graph and default settings.
  function reset() {
    state.edges = cloneEdges();
    state.weights = { ...DEFAULT_WEIGHTS };
    state.weights5 = cloneDefault5Weights();
    state.alpha = DEFAULT_ALPHA;
    state.activeTime = DEFAULT_ACTIVE_TIME;
    state.safeStopUserNodeId = "A";
    state.havenOverrides = Object.create(null);
    state.incidentHistory = Object.create(null);
    return state;
  }

  // Adapt the old Lighting / composite-F / Incidents controls to five factors.
  function setWeights(w1, w2, w3) {
    state.weights = normalizeWeights(w1, w2, w3);
    state.weights5 = normalizeWeights5(
      state.weights.w1,
      state.weights.w2 / 3,
      state.weights.w2 / 3,
      state.weights.w2 / 3,
      state.weights.w3
    );
    return { ...state.weights };
  }

  function setWeights5(wL, wA, wI, wN, wP) {
    state.weights5 = normalizeWeights5(wL, wA, wI, wN, wP);
    state.weights = {
      w1: state.weights5.wL,
      w2: state.weights5.wA + state.weights5.wI + state.weights5.wN,
      w3: state.weights5.wP
    };
    return { ...state.weights5 };
  }

  function setAlpha(alpha) {
    validateAlpha(alpha);
    state.alpha = alpha;
    return state.alpha;
  }

  function setActiveTime(timeSlot) {
    validateTimeSlot(timeSlot);
    state.activeTime = timeSlot;
    return state.activeTime;
  }

  function setHavenOpen(havenId, isOpen) {
    const haven = NODES[havenId];
    if (!haven || haven.kind !== "haven") throw new RangeError(`Unknown haven: ${havenId}`);
    state.havenOverrides[havenId] = Boolean(isOpen);
    return getEffectiveHaven(haven, state.activeTime);
  }

  function clearHavenOverride(havenId) {
    const haven = NODES[havenId];
    if (!haven || haven.kind !== "haven") throw new RangeError(`Unknown haven: ${havenId}`);
    delete state.havenOverrides[havenId];
    return getEffectiveHaven(haven, state.activeTime);
  }

  const api = {
    DEFAULT_ALPHA,
    DEFAULT_WEIGHTS,
    DEFAULT_WEIGHTS5,
    DEFAULT_ACTIVE_TIME,
    TIME_SLOTS,
    ORIGINAL_EDGES,
    NODES,
    getEdgePolyline,
    getPathPolyline,
    state,
    normalizeWeights,
    normalizeWeights5,
    getEffectiveFactors,
    computeRisk,
    SafetyScore,
    edgeCost,
    runDijkstra,
    computeRouteMetrics,
    reportIncidentOnEdge,
    getEffectiveHaven,
    computeSafeScore,
    SafeScore,
    rankSafeHavens,
    pointToSegmentDistMeters,
    pointToPolylineDistMeters,
    isDeviationBeyondThreshold,
    shouldTriggerCheckIn,
    setWeights,
    setWeights5,
    setAlpha,
    setActiveTime,
    setHavenOpen,
    clearHavenOverride,
    reset
  };

  // Keep the requested sample calculations executable as a quick regression check.
  function nearlyEqual(actual, expected, tolerance) {
    return Math.abs(actual - expected) <= tolerance;
  }

  function runSelfCheck() {
    const shortcutRisk = computeRisk(state.edges.find((edge) => edge.id === "S-A"));
    const balancedRisk = computeRisk(state.edges.find((edge) => edge.id === "S-B"));
    const mainRisk = computeRisk(state.edges.find((edge) => edge.id === "S-C"));
    const fastest = runDijkstra("S", "D", 1);
    const balanced = runDijkstra("S", "D", 0.5);
    const safest = runDijkstra("S", "D", 0.3);
    const riskReductionPct = ((shortcutRisk - mainRisk) / shortcutRisk) * 100;
    const incident = reportIncidentOnEdge("S-B");
    const afterIncident = runDijkstra("S", "D", 0.5);

    const checks = {
      routeRisks: nearlyEqual(shortcutRisk, 0.765, 1e-12) &&
        nearlyEqual(balancedRisk, 0.340, 1e-12) &&
        nearlyEqual(mainRisk, 0.135, 1e-12),
      fastestIsShortcut: fastest.pathNodes.join("-") === "S-A-D" &&
        nearlyEqual(fastest.totalCost, 8 / 11, 1e-12),
      alphaHalfIsBalanced: balanced.pathNodes.join("-") === "S-B-D" &&
        nearlyEqual(balanced.totalCost, 0.5481818181818182, 1e-12),
      alphaPointThreeIsMainRoad: safest.pathNodes.join("-") === "S-C-E-D" &&
        nearlyEqual(safest.totalCost, 0.3945, 1e-12) &&
        nearlyEqual(riskReductionPct, 82.35294117647058, 1e-10),
      incidentChangesRoute: nearlyEqual(incident.prior, 0.23, 1e-12) &&
        nearlyEqual(incident.posterior, 0.6286173633440515, 1e-12) &&
        nearlyEqual(incident.newR, 0.4396543408360129, 1e-12) &&
        afterIncident.pathNodes.join("-") === "S-C-E-D"
    };

    reset();
    console.log("[SafePath+ math self-check]", {
      checks,
      shortcutRisk,
      balancedRisk,
      mainRisk,
      alpha1: { path: fastest.pathNodes, cost: fastest.totalCost },
      alpha0_5: { path: balanced.pathNodes, cost: balanced.totalCost },
      alpha0_3: { path: safest.pathNodes, cost: safest.totalCost, riskReductionPct },
      incident: {
        prior: incident.prior,
        posterior: incident.posterior,
        newRisk: incident.newR,
        alpha0_5PathAfterIncident: afterIncident.pathNodes
      }
    });
  }

  runSelfCheck();
  return api;
});

/* SafePath+ Part 2: crisp canvas cartography and pointer interactions. */
(function (root) {
  const engine = root.SafePathEngine ||
    (typeof module !== "undefined" && module.exports ? module.exports : null);
  if (!engine || !root.document) return;

  const document = root.document;
  const shell = document.getElementById("app-shell");
  const mapWrap = document.getElementById("map-wrap");
  const canvas = document.getElementById("map-canvas");
  const sheet = document.getElementById("bottom-sheet");
  const handle = sheet && sheet.querySelector(".sheet-handle");
  const toast = document.getElementById("toast");
  const controls = Array.from(document.querySelectorAll(".map-control"));
  const navTabs = Array.from(document.querySelectorAll(".nav-tab"));
  const panels = Array.from(sheet.querySelectorAll(":scope > .tab-panels > .tab-panel"));
  const havenList = document.querySelector("#panel-safestop .haven-list");
  const routePanel = document.getElementById("panel-routes");
  const underlay = document.querySelector(".map-underlay");

  if (!shell || !mapWrap || !canvas || !sheet || !handle || !routePanel) {
    throw new Error("SafePath+ map renderer requires the existing map and sheet elements.");
  }

  const context = canvas.getContext("2d");
  if (!context) throw new Error("SafePath+ could not create a 2D canvas context.");

  const COLORS = {
    parchment: "#F3F2EC",
    block: "#E8E6DF",
    park: "#DDE7D5",
    canal: "#CFE0EC",
    blue: "#2563EB",
    green: "#059669",
    amber: "#D97706",
    red: "#E11D48",
    mutedRoad: "#8A9094",
    ink: "#313941",
    muted: "#65717A",
    white: "#FFFFFF"
  };
  const HAVEN_COLORS = ["#0EA5E9", "#10B981", "#F59E0B", "#FB923C"];
  const ROAD_WIDTHS = { arterial: 4.2, street: 3.1, lane: 2.2, walkway: 1.7 };
  const GRAPH_NODES = Object.values(engine.NODES);
  const HAVENS = GRAPH_NODES.filter((node) => node.kind === "haven");
  const OPEN_HAVENS = new Map(HAVENS.map((haven) =>
    [haven.id, engine.getEffectiveHaven(haven, engine.state.activeTime).open]));
  const HAVEN_OVERRIDES = new Map();
  const MAP_PALETTES = {
    "5pm": { parchment: "#F7F5EC", block: "#EDEADF", blockEdge: "#DDD9CC", park: "#CFE7CE", parkEdge: "#B9D9BA", canal: "#77C7E8", roadCasing: "#FFFDF7", lamp: "#F59E0B" },
    "10pm": { parchment: "#DCE5ED", block: "#C9D5E0", blockEdge: "#B7C5D2", park: "#AFC9B5", parkEdge: "#92B59F", canal: "#72B4D4", roadCasing: "#F7FAFC", lamp: "#FBBF24" },
    "1am": { parchment: "#17283D", block: "#21344B", blockEdge: "#31475F", park: "#244A45", parkEdge: "#32615A", canal: "#245A78", roadCasing: "#344962", lamp: "#A7F3D0" }
  };
  const MAP_BLOCKS = [
    [[55, 200], [115, 190], [125, 250], [65, 265]],
    [[260, 280], [335, 275], [345, 325], [270, 340]],
    [[390, 280], [475, 295], [465, 350], [385, 340]],
    [[650, 280], [730, 275], [735, 330], [655, 340]],
    [[865, 365], [935, 380], [915, 445], [850, 430]],
    [[200, 430], [270, 440], [265, 500], [190, 490]],
    [[330, 405], [430, 415], [425, 450], [325, 445]],
    [[430, 460], [495, 455], [495, 500], [430, 510]],
    [[625, 470], [700, 465], [710, 520], [630, 530]],
    [[720, 550], [790, 555], [785, 610], [715, 605]],
    [[260, 560], [330, 560], [335, 625], [260, 630]],
    [[470, 660], [550, 665], [555, 735], [475, 735]],
    [[570, 825], [635, 820], [640, 870], [575, 875]],
    [[715, 835], [780, 825], [790, 880], [720, 890]],
    [[860, 605], [925, 600], [920, 660], [860, 670]],
    [[70, 650], [120, 655], [120, 720], [65, 715]]
  ];
  const PARKS = [
    [[65, 320], [115, 315], [125, 385], [70, 390]],
    [[250, 570], [300, 575], [300, 635], [250, 625]]
  ];

  const mapState = {
    mode: "routes",
    showVoronoi: false,
    startNodeId: "S",
    destinationId: "D",
    selectedEdgeId: null,
    hoveredEdgeId: null,
    userNodeId: engine.state.safeStopUserNodeId || "A",
    zoom: 1,
    panX: 0,
    panY: 0,
    width: 0,
    height: 0,
    dpr: 1,
    viewRect: { x: 0, y: 0, width: 0, height: 0 },
    baseScale: 1,
    baseX: 0,
    baseY: 0,
    activeRoute: null,
    activeTargetId: null,
    walkerPoint: null,
    walking: false,
    animationFrame: 0,
    resizeObserver: null,
    zoneCanvas: null,
    zoneKey: "",
    labelLayout: null,
    labelLayoutKey: "",
    toastTimer: 0,
    pointer: null,
    reducedMotion: root.matchMedia("(prefers-reduced-motion: reduce)").matches
  };

  function pointFor(node) {
    return {
      x: mapState.baseX + node.x * mapState.baseScale * mapState.zoom + mapState.panX,
      y: mapState.baseY + node.y * mapState.baseScale * mapState.zoom + mapState.panY
    };
  }

  function computeView() {
    const canvasRect = canvas.getBoundingClientRect();
    const timeStrip = document.getElementById("time-strip");
    const topBar = document.querySelector(".top-bar");
    const topRect = (timeStrip || topBar).getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    const legend = document.querySelector(".map-legend");
    const legendRect = legend.getBoundingClientRect();
    const top = Math.max(12, topRect.bottom - canvasRect.top + 9);
    const bottom = Math.max(top + 72, Math.min(
      sheetRect.top - canvasRect.top - 12,
      legendRect.top - canvasRect.top - 10
    ));
    const left = 18;
    const right = Math.max(left + 40, canvasRect.width - 18);
    const minX = Math.min(...GRAPH_NODES.map((node) => node.x));
    const maxX = Math.max(...GRAPH_NODES.map((node) => node.x));
    const minY = Math.min(...GRAPH_NODES.map((node) => node.y));
    const maxY = Math.max(...GRAPH_NODES.map((node) => node.y));
    const worldWidth = maxX - minX + 90;
    const worldHeight = maxY - minY + 90;
    const width = right - left;
    const height = bottom - top;

    mapState.viewRect = { x: left, y: top, width, height };
    mapState.baseScale = Math.max(0.08, Math.min((width - 10) / worldWidth, (height - 10) / worldHeight));
    mapState.baseX = left + (width - worldWidth * mapState.baseScale) / 2 -
      (minX - 45) * mapState.baseScale;
    mapState.baseY = top + (height - worldHeight * mapState.baseScale) / 2 -
      (minY - 45) * mapState.baseScale;
  }

  function applyCanvasSize() {
    const rect = mapWrap.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const dpr = Math.max(1, root.devicePixelRatio || 1);
    const changed = width !== mapState.width || height !== mapState.height || dpr !== mapState.dpr;
    if (!changed) {
      computeView();
      return;
    }

    mapState.width = width;
    mapState.height = height;
    mapState.dpr = dpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    mapState.zoneKey = "";
    computeView();
  }

  function traceWorldPolygon(points) {
    context.beginPath();
    points.forEach((point, index) => {
      const screen = pointFor({ x: point[0], y: point[1] });
      if (index === 0) context.moveTo(screen.x, screen.y);
      else context.lineTo(screen.x, screen.y);
    });
    context.closePath();
  }

  function fillWorldPolygon(points, fill, stroke) {
    traceWorldPolygon(points);
    context.fillStyle = fill;
    context.shadowColor = "rgba(17, 34, 48, 0.10)";
    context.shadowBlur = engine.state.activeTime === "5pm" ? 2.5 : 1.2;
    context.shadowOffsetY = 1;
    context.fill();
    context.shadowColor = "transparent";
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;
    if (stroke) {
      context.strokeStyle = stroke;
      context.lineWidth = 0.7;
      context.stroke();
    }
  }

  function drawBackground() {
    const palette = MAP_PALETTES[engine.state.activeTime] || MAP_PALETTES["10pm"];
    context.fillStyle = palette.parchment;
    context.fillRect(0, 0, mapState.width, mapState.height);

    MAP_BLOCKS.forEach((block) => fillWorldPolygon(block, palette.block, palette.blockEdge));
    PARKS.forEach((park) => fillWorldPolygon(park, palette.park, palette.parkEdge));

    const canalPoints = [[105, 690], [145, 545], [170, 435], [185, 325], [215, 205]];
    context.beginPath();
    canalPoints.forEach((point, index) => {
      const screen = pointFor({ x: point[0], y: point[1] });
      if (index === 0) context.moveTo(screen.x, screen.y);
      else context.lineTo(screen.x, screen.y);
    });
    context.strokeStyle = engine.state.activeTime === "1am" ? "#37556B" : "#F5FBFF";
    context.lineWidth = 11;
    context.lineJoin = "round";
    context.lineCap = "round";
    context.stroke();
    context.strokeStyle = palette.canal;
    context.lineWidth = 7;
    context.stroke();
  }

  function activeHavens() {
    return HAVENS.filter((haven) => OPEN_HAVENS.get(haven.id));
  }

  function drawStreetLampDots() {
    if (engine.state.activeTime === "5pm") return;
    engine.state.edges
      .filter((edge) => edge.roadType === "arterial" && edge.L <= 0.25 && !edge.blocked)
      .forEach((edge) => {
        const points = getScreenEdgePolyline(edge);
        const length = polylineLength(points);
        [0.2, 0.5, 0.8].forEach((ratio) => {
          const point = pointAtPolylineDistance(points, length * ratio);
          context.beginPath();
          context.shadowColor = MAP_PALETTES[engine.state.activeTime].lamp;
          context.shadowBlur = engine.state.activeTime === "1am" ? 11 : 8;
          context.arc(point.x, point.y, engine.state.activeTime === "1am" ? 2.6 : 2.2, 0, Math.PI * 2);
          context.fillStyle = MAP_PALETTES[engine.state.activeTime].lamp;
          context.fill();
          context.shadowBlur = 0;
          context.strokeStyle = engine.state.activeTime === "1am" ? "#D1FAE5" : "#C79339";
          context.lineWidth = 0.8;
          context.stroke();
        });
      });
  }

  function clipVoronoiCell(polygon, a, b, c) {
    const clipped = [];
    for (let index = 0; index < polygon.length; index += 1) {
      const current = polygon[index];
      const next = polygon[(index + 1) % polygon.length];
      const currentValue = a * current.x + b * current.y - c;
      const nextValue = a * next.x + b * next.y - c;
      const currentInside = currentValue <= 0.000001;
      const nextInside = nextValue <= 0.000001;

      if (currentInside) clipped.push(current);
      if (currentInside !== nextInside) {
        const ratio = currentValue / (currentValue - nextValue);
        clipped.push({
          x: current.x + ratio * (next.x - current.x),
          y: current.y + ratio * (next.y - current.y)
        });
      }
    }
    return clipped;
  }

  function buildVoronoiCells(sites) {
    const bounds = [
      { x: 0, y: 0 },
      { x: mapState.width, y: 0 },
      { x: mapState.width, y: mapState.height },
      { x: 0, y: mapState.height }
    ];
    return sites.map((site, siteIndex) => {
      let polygon = bounds;
      sites.forEach((other, otherIndex) => {
        if (siteIndex === otherIndex || polygon.length === 0) return;
        const a = 2 * (other.point.x - site.point.x);
        const b = 2 * (other.point.y - site.point.y);
        const c = other.point.x ** 2 + other.point.y ** 2 -
          site.point.x ** 2 - site.point.y ** 2;
        polygon = clipVoronoiCell(polygon, a, b, c);
      });
      return { siteIndex, polygon };
    });
  }

  function ensureVoronoi() {
    const open = activeHavens();
    if (open.length === 0) {
      mapState.zoneCanvas = null;
      mapState.zoneKey = "";
      return null;
    }

    const cellSize = 3;
    const columns = Math.max(1, Math.ceil(mapState.width / cellSize));
    const rows = Math.max(1, Math.ceil(mapState.height / cellSize));
    const key = [
      columns, rows, mapState.zoom, mapState.panX, mapState.panY,
      mapState.baseScale, mapState.baseX, mapState.baseY,
      open.map((haven) => haven.id).join(",")
    ].join("|");
    if (key === mapState.zoneKey && mapState.zoneCanvas) return mapState.zoneCanvas;

    const zoneCanvas = document.createElement("canvas");
    zoneCanvas.width = columns;
    zoneCanvas.height = rows;
    const zoneContext = zoneCanvas.getContext("2d");
    const image = zoneContext.createImageData(columns, rows);
    const sites = open.map((haven, index) => ({
      id: haven.id,
      color: HAVEN_COLORS[HAVENS.indexOf(haven) % HAVEN_COLORS.length],
      point: pointFor(haven),
      index
    }));
    const rgba = sites.map((site) => {
      const color = site.color.slice(1);
      return [
        parseInt(color.slice(0, 2), 16),
        parseInt(color.slice(2, 4), 16),
        parseInt(color.slice(4, 6), 16),
        36
      ];
    });

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const x = (column + 0.5) * cellSize;
        const y = (row + 0.5) * cellSize;
        let closest = 0;
        let closestDistance = Infinity;
        sites.forEach((site, index) => {
          const dx = x - site.point.x;
          const dy = y - site.point.y;
          const distance = dx * dx + dy * dy;
          if (distance < closestDistance) {
            closest = index;
            closestDistance = distance;
          }
        });
        const pixelIndex = row * columns + column;
        const offset = pixelIndex * 4;
        image.data[offset] = rgba[closest][0];
        image.data[offset + 1] = rgba[closest][1];
        image.data[offset + 2] = rgba[closest][2];
        image.data[offset + 3] = rgba[closest][3];
      }
    }

    zoneContext.putImageData(image, 0, 0);
    mapState.zoneCanvas = {
      canvas: zoneCanvas,
      columns,
      rows,
      cellSize,
      cells: buildVoronoiCells(sites)
    };
    mapState.zoneKey = key;
    return mapState.zoneCanvas;
  }

  function drawVoronoi() {
    const zones = ensureVoronoi();
    if (!zones) return;

    context.save();
    context.imageSmoothingEnabled = true;
    context.drawImage(zones.canvas, 0, 0, mapState.width, mapState.height);
    context.beginPath();
    zones.cells.forEach((cell) => {
      const points = cell.polygon;
      for (let index = 0; index < points.length; index += 1) {
        const start = points[index];
        const end = points[(index + 1) % points.length];
        const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
        const ownPoint = activeHavens()[cell.siteIndex];
        const ownDistance = (midpoint.x - pointFor(ownPoint).x) ** 2 +
          (midpoint.y - pointFor(ownPoint).y) ** 2;
        const neighborIndex = zones.cells.findIndex((other) =>
          other.siteIndex > cell.siteIndex &&
          Math.abs(
            ownDistance -
            ((midpoint.x - pointFor(activeHavens()[other.siteIndex]).x) ** 2 +
              (midpoint.y - pointFor(activeHavens()[other.siteIndex]).y) ** 2)
          ) < 0.02);
        if (neighborIndex < 0) continue;
        context.moveTo(start.x, start.y);
        context.lineTo(end.x, end.y);
      }
    });
    context.strokeStyle = "rgba(98, 111, 117, 0.48)";
    context.lineWidth = 1;
    context.setLineDash([3, 3]);
    context.stroke();
    context.restore();
  }

  function edgeRiskColor(edge) {
    const risk = engine.computeRisk(edge);
    if (risk <= 0.25) return engine.state.activeTime === "1am" ? "#34D399" : "#059669";
    if (risk <= 0.50) return engine.state.activeTime === "1am" ? "#FBBF24" : "#D97706";
    return engine.state.activeTime === "1am" ? "#FB7185" : "#E11D48";
  }

  function getScreenEdgePolyline(edge) {
    return engine.getEdgePolyline(edge).map(pointFor);
  }

  function getScreenRoutePolyline(route) {
    return engine.getPathPolyline(route.pathEdges, route.pathNodes).map(pointFor);
  }

  function polylineLength(points) {
    let length = 0;
    for (let index = 1; index < points.length; index += 1) {
      length += Math.hypot(
        points[index].x - points[index - 1].x,
        points[index].y - points[index - 1].y
      );
    }
    return length;
  }

  function pointAtPolylineDistance(points, distance) {
    if (!points.length) return { x: 0, y: 0, angle: 0 };
    if (points.length === 1) return { ...points[0], angle: 0 };
    let remaining = Math.max(0, Math.min(distance, polylineLength(points)));
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      if (length === 0) continue;
      if (remaining <= length) {
        const ratio = remaining / length;
        return {
          x: start.x + dx * ratio,
          y: start.y + dy * ratio,
          angle: Math.atan2(dy, dx)
        };
      }
      remaining -= length;
    }
    const end = points[points.length - 1];
    const start = points[points.length - 2];
    return {
      ...end,
      angle: Math.atan2(end.y - start.y, end.x - start.x)
    };
  }

  function traceRoundedPolyline(points, requestedRadius) {
    if (!points.length) return;
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length - 1; index += 1) {
      const previous = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const incomingX = corner.x - previous.x;
      const incomingY = corner.y - previous.y;
      const outgoingX = next.x - corner.x;
      const outgoingY = next.y - corner.y;
      const incomingLength = Math.hypot(incomingX, incomingY);
      const outgoingLength = Math.hypot(outgoingX, outgoingY);
      if (incomingLength === 0 || outgoingLength === 0) continue;
      const radius = Math.min(requestedRadius, incomingLength * 0.45, outgoingLength * 0.45);
      const entry = {
        x: corner.x - incomingX / incomingLength * radius,
        y: corner.y - incomingY / incomingLength * radius
      };
      const exit = {
        x: corner.x + outgoingX / outgoingLength * radius,
        y: corner.y + outgoingY / outgoingLength * radius
      };
      context.lineTo(entry.x, entry.y);
      context.quadraticCurveTo(corner.x, corner.y, exit.x, exit.y);
    }
    context.lineTo(points[points.length - 1].x, points[points.length - 1].y);
  }

  function longestStraightSegment(points) {
    let longest = null;
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      if (!longest || length > longest.length) {
        longest = {
          start,
          end,
          length,
          x: (start.x + end.x) / 2,
          y: (start.y + end.y) / 2,
          angle: Math.atan2(dy, dx)
        };
      }
    }
    return longest;
  }

  function drawBlockedMark(point) {
    context.save();
    context.strokeStyle = COLORS.mutedRoad;
    context.lineWidth = 1.6;
    context.setLineDash([]);
    context.beginPath();
    context.moveTo(point.x - 4, point.y - 4);
    context.lineTo(point.x + 4, point.y + 4);
    context.moveTo(point.x + 4, point.y - 4);
    context.lineTo(point.x - 4, point.y + 4);
    context.stroke();
    context.restore();
  }

  function drawRoad(edge) {
    const points = getScreenEdgePolyline(edge);
    const width = ROAD_WIDTHS[edge.roadType] || ROAD_WIDTHS.street;
    context.save();
    if (engine.state.activeTime === "1am" && !edge.blocked && edge.L >= 0.6) {
      context.globalAlpha = 0.48;
    }
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = MAP_PALETTES[engine.state.activeTime].roadCasing;
    context.lineWidth = width + 3;
    context.setLineDash([]);
    traceRoundedPolyline(points, Math.min(7, width * 1.5));
    context.stroke();
    context.strokeStyle = edge.blocked ? COLORS.mutedRoad : edgeRiskColor(edge);
    context.lineWidth = edge.blocked ? Math.max(2.2, width) : width;
    context.setLineDash(edge.blocked ? [7, 5] : []);
    traceRoundedPolyline(points, Math.min(7, width * 1.5));
    context.stroke();
    context.restore();
    if (edge.blocked) {
      drawBlockedMark(pointAtPolylineDistance(points, polylineLength(points) / 2));
    }
  }

  function drawSelectedEdge() {
    const edgeId = mapState.selectedEdgeId || mapState.hoveredEdgeId;
    const edge = engine.state.edges.find((item) => item.id === edgeId);
    if (!edge || edge.blocked) return;
    const points = getScreenEdgePolyline(edge);
    context.save();
    context.strokeStyle = mapState.selectedEdgeId
      ? "rgba(26, 95, 158, 0.18)" : "rgba(26, 95, 158, 0.12)";
    context.lineWidth = (ROAD_WIDTHS[edge.roadType] || 3) + 10;
    context.lineCap = "round";
    context.lineJoin = "round";
    traceRoundedPolyline(points, 7);
    context.stroke();
    context.restore();
  }

  function routeForCurrentMode() {
    if (mapState.mode === "safeStop") {
      const ranked = rankOpenSafeHavens(mapState.userNodeId)
        .filter((haven) => haven.open && Number.isFinite(haven.T_walk));
      if (ranked.length === 0) return { route: null, targetId: null };
      const preview = ranked.find((haven) => haven.id === mapState.previewHavenId);
      const targetId = preview ? preview.id : ranked[0].id;
      return {
        route: engine.runDijkstra(mapState.userNodeId, targetId, 0.25),
        targetId
      };
    }
    return {
      route: engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha),
      targetId: mapState.destinationId
    };
  }

  function rankOpenSafeHavens(userNodeId) {
    return engine.rankSafeHavens(userNodeId, engine.state.activeTime)
      .map((haven) => {
        const open = OPEN_HAVENS.get(haven.id) === true;
        return {
          ...haven,
          open,
          SafeScore: open && Number.isFinite(haven.T_walk)
            ? (haven.O * haven.C) / Math.max(haven.T_walk, 0.5)
            : 0
        };
      })
      .sort((left, right) => right.SafeScore - left.SafeScore);
  }

  function routeColor(route) {
    const safeRouteThreshold = engine.state.activeTime === "1am" ? 0.30 : 0.25;
    if (route.avgRisk <= safeRouteThreshold) return engine.state.activeTime === "1am" ? "#34D399" : "#059669";
    if (route.avgRisk <= 0.50) return engine.state.activeTime === "1am" ? "#FBBF24" : "#D97706";
    return engine.state.activeTime === "1am" ? "#FB7185" : "#E11D48";
  }

  function drawChevron(x, y, angle, color) {
    const size = 4;
    context.beginPath();
    context.moveTo(x - Math.cos(angle) * size - Math.sin(angle) * size * 0.65,
      y - Math.sin(angle) * size + Math.cos(angle) * size * 0.65);
    context.lineTo(x, y);
    context.lineTo(x - Math.cos(angle) * size + Math.sin(angle) * size * 0.65,
      y - Math.sin(angle) * size - Math.cos(angle) * size * 0.65);
    context.strokeStyle = color;
    context.lineWidth = 1.5;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.stroke();
  }

  function drawActiveRoute(route, time) {
    if (!route || route.pathEdges.length === 0) return;
    const color = routeColor(route);
    const phase = (time * 0.022) % 28;
    const points = getScreenRoutePolyline(route);
    const length = polylineLength(points);
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    context.setLineDash([]);
    context.strokeStyle = engine.state.activeTime === "1am" ? "rgba(191,219,254,0.35)" : "rgba(255,255,255,0.97)";
    context.lineWidth = 11;
    context.shadowColor = color;
    context.shadowBlur = 12;
    traceRoundedPolyline(points, 7);
    context.stroke();
    context.shadowBlur = 0;
    context.strokeStyle = color;
    context.lineWidth = 5.2;
    traceRoundedPolyline(points, 7);
    context.stroke();
    for (let distance = phase + 12; distance < length - 10; distance += 28) {
      const point = pointAtPolylineDistance(points, distance);
      drawChevron(point.x, point.y, point.angle, COLORS.white);
    }
    context.restore();
  }

  function drawLabel(text, x, y, angle) {
    context.save();
    if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;
    angle = Math.max(-0.45, Math.min(0.45, angle));
    context.translate(x, y);
    context.rotate(angle);
    context.font = "500 9px Segoe UI, system-ui, sans-serif";
    const width = context.measureText(text).width + 12;
    context.fillStyle = "rgba(255,255,255,0.94)";
    context.strokeStyle = "rgba(222,225,222,0.9)";
    context.lineWidth = 0.75;
    context.beginPath();
    context.roundRect(-width / 2, -7, width, 14, 6);
    context.fill();
    context.stroke();
    context.fillStyle = COLORS.ink;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, 0, 0, width - 8);
    context.restore();
  }

  function labelCorners(label, padding) {
    const halfWidth = label.width / 2 + padding;
    const halfHeight = label.height / 2 + padding;
    const cosine = Math.cos(label.angle);
    const sine = Math.sin(label.angle);
    return [
      [-halfWidth, -halfHeight],
      [halfWidth, -halfHeight],
      [halfWidth, halfHeight],
      [-halfWidth, halfHeight]
    ].map(([x, y]) => ({
      x: label.x + x * cosine - y * sine,
      y: label.y + x * sine + y * cosine
    }));
  }

  function labelsOverlap(first, second) {
    const firstCorners = labelCorners(first, 2);
    const secondCorners = labelCorners(second, 2);
    for (const polygon of [firstCorners, secondCorners]) {
      for (let index = 0; index < polygon.length; index += 1) {
        const start = polygon[index];
        const end = polygon[(index + 1) % polygon.length];
        const axis = { x: -(end.y - start.y), y: end.x - start.x };
        const project = (points) => points.map((point) => point.x * axis.x + point.y * axis.y);
        const firstProjection = project(firstCorners);
        const secondProjection = project(secondCorners);
        if (Math.max(...firstProjection) <= Math.min(...secondProjection) ||
            Math.max(...secondProjection) <= Math.min(...firstProjection)) return false;
      }
    }
    return true;
  }

  function mapLabelLayout() {
    const key = [
      mapState.width, mapState.height, mapState.baseScale, mapState.baseX, mapState.baseY,
      mapState.zoom, mapState.panX, mapState.panY, mapState.mode, mapState.userNodeId
    ].join("|");
    if (key === mapState.labelLayoutKey && mapState.labelLayout) return mapState.labelLayout;

    context.font = "500 9px Segoe UI, system-ui, sans-serif";
    const placed = [];
    const bounds = mapState.viewRect;
    const nodeObstacles = GRAPH_NODES.map((node) => ({
      point: pointFor(node),
      radius: node.id === mapState.userNodeId && mapState.mode === "safeStop"
        ? 18
        : node.kind === "haven" ? 14 : node.kind === "intersection" ? 9 : 13
    }));
    const controlObstacles = Array.from(document.querySelectorAll(".map-control")).map((control) => {
      const rect = control.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();
      return {
        x: rect.left - canvasRect.left + rect.width / 2,
        y: rect.top - canvasRect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        angle: 0
      };
    });

    function isClear(label) {
      const corners = labelCorners(label, 2);
      if (corners.some((point) =>
        point.x < bounds.x + 2 || point.x > bounds.x + bounds.width - 2 ||
        point.y < bounds.y + 2 || point.y > bounds.y + bounds.height - 2)) return false;

      const cosine = Math.cos(label.angle);
      const sine = Math.sin(label.angle);
      const hitsNode = nodeObstacles.some((node) => {
        const dx = node.point.x - label.x;
        const dy = node.point.y - label.y;
        const localX = dx * cosine + dy * sine;
        const localY = -dx * sine + dy * cosine;
        return Math.abs(localX) < label.width / 2 + node.radius + 2 &&
          Math.abs(localY) < label.height / 2 + node.radius + 2;
      });
      if (hitsNode) return false;

      if (controlObstacles.some((control) => labelsOverlap(label, control))) return false;
      return placed.every((other) => !labelsOverlap(label, other));
    }

    function addNodeLabel(node, text) {
      const point = pointFor(node);
      const label = {
        text,
        x: point.x,
        y: point.y,
        width: context.measureText(text).width + 12,
        height: 14,
        angle: 0
      };
      const candidates = [];
      for (const degrees of [0, 45, 90, 135, 180, 225, 270, 315]) {
        const angle = degrees * Math.PI / 180;
        const radius = node.kind === "intersection" ? 9 : 13;
        for (const extra of [0, 7, 14, 21]) {
          const distance = radius +
            Math.abs(Math.cos(angle)) * label.width / 2 +
            Math.abs(Math.sin(angle)) * label.height / 2 + 5 + extra;
          candidates.push({
            ...label,
            x: point.x + Math.cos(angle) * distance,
            y: point.y + Math.sin(angle) * distance,
            cost: extra
          });
        }
      }
      candidates.sort((left, right) => left.cost - right.cost);
      const candidate = candidates.find(isClear);
      if (candidate) placed.push(candidate);
    }

    const edges = engine.state.edges
      .filter((edge) => edge.roadType !== "walkway")
      .map((edge) => {
        const segment = longestStraightSegment(getScreenEdgePolyline(edge));
        return { edge, segment, length: segment ? segment.length : 0 };
      })
      .filter((item) => item.length >= 24)
      .sort((left, right) => right.length - left.length);

    edges.forEach(({ edge, segment, length }) => {
      let angle = segment.angle;
      if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;
      angle = Math.max(-0.45, Math.min(0.45, angle));
      const baseOffset = Math.min(12, Math.max(7, length * 0.06));
      const label = {
        text: edge.name,
        width: context.measureText(edge.name).width + 12,
        height: 14,
        angle
      };
      const candidates = [];
      for (const ratio of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]) {
        for (const offset of [8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60]) {
          for (const side of [-1, 1]) {
            candidates.push({
              ...label,
              x: segment.start.x + (segment.end.x - segment.start.x) * ratio -
                Math.sin(angle) * offset * side,
              y: segment.start.y + (segment.end.y - segment.start.y) * ratio +
                Math.cos(angle) * offset * side,
              cost: Math.abs(ratio - 0.5) * 120 + Math.abs(offset - baseOffset) * 0.4
            });
          }
        }
      }
      candidates.sort((left, right) => left.cost - right.cost);
      const candidate = candidates.find(isClear);
      if (candidate) placed.push(candidate);
    });

    mapState.labelLayoutKey = key;
    mapState.labelLayout = placed;
    return placed;
  }

  function drawRoadLabels() {
    mapLabelLayout().forEach((label) => {
      drawLabel(label.text, label.x, label.y, label.angle);
    });
  }

  function drawModelTag(text, x, y) {
    context.save();
    context.font = "700 8px ui-monospace, Cascadia Code, Consolas, monospace";
    const width = context.measureText(text).width + 10;
    context.fillStyle = "rgba(255,255,255,0.96)";
    context.strokeStyle = "#C7D0D6";
    context.lineWidth = 0.8;
    context.beginPath();
    context.roundRect(x - width / 2, y - 8, width, 16, 5);
    context.fill();
    context.stroke();
    context.fillStyle = COLORS.ink;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, x, y);
    context.restore();
  }

  function drawModelOverlays() {
    if (mapState.mode !== "model") return;
    engine.state.edges.forEach((edge) => {
      if (edge.roadType === "walkway") return;
      const segment = longestStraightSegment(getScreenEdgePolyline(edge));
      if (!segment) return;
      drawModelTag(`R ${engine.computeRisk(edge).toFixed(3)}`,
        segment.x, segment.y - 12);
    });
    GRAPH_NODES.filter((node) => node.kind !== "haven").forEach((node) => {
      const point = pointFor(node);
      drawModelTag(node.id, point.x, point.y - 20);
    });
    if (mapState.showVoronoi) {
      HAVENS.filter((haven) => OPEN_HAVENS.get(haven.id)).forEach((haven) => {
        const point = pointFor(haven);
        drawModelTag(`Voronoi ${haven.code}`, point.x, point.y + 21);
      });
    }
  }

  function drawPin(point, color, label) {
    context.save();
    context.shadowColor = "rgba(15, 23, 42, 0.28)";
    context.shadowBlur = 8;
    context.shadowOffsetY = 3;
    context.fillStyle = COLORS.white;
    context.beginPath();
    context.arc(point.x, point.y, 13, 0, Math.PI * 2);
    context.fill();
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;
    context.fillStyle = color;
    context.beginPath();
    context.arc(point.x, point.y, 9.5, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = COLORS.white;
    context.beginPath();
    context.moveTo(point.x - 3, point.y - 4);
    context.lineTo(point.x + 5, point.y);
    context.lineTo(point.x - 3, point.y + 4);
    context.closePath();
    context.fill();
    context.fillStyle = COLORS.white;
    context.font = "700 8px Segoe UI, system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    if (label) context.fillText(label, point.x, point.y + 0.3);
    context.restore();
  }

  function drawDestination(point) {
    context.save();
    context.shadowColor = "rgba(15, 23, 42, 0.28)";
    context.shadowBlur = 8;
    context.shadowOffsetY = 3;
    context.fillStyle = COLORS.white;
    context.beginPath();
    context.arc(point.x, point.y, 13, 0, Math.PI * 2);
    context.fill();
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;
    context.strokeStyle = COLORS.blue;
    context.lineWidth = 1.8;
    context.beginPath();
    context.arc(point.x, point.y, 9, 0, Math.PI * 2);
    context.stroke();
    context.strokeStyle = COLORS.blue;
    context.lineWidth = 1.8;
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(point.x - 3.2, point.y + 4);
    context.lineTo(point.x - 3.2, point.y - 5);
    context.stroke();
    context.fillStyle = COLORS.blue;
    context.beginPath();
    context.moveTo(point.x - 2, point.y - 5);
    context.lineTo(point.x + 5, point.y - 3);
    context.lineTo(point.x - 2, point.y - 1);
    context.closePath();
    context.fill();
    context.restore();
  }

  function drawIntersection(node) {
    const point = pointFor(node);
    context.fillStyle = COLORS.white;
    context.beginPath();
    context.arc(point.x, point.y, 5.6, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "#67737A";
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(point.x, point.y, 3.7, 0, Math.PI * 2);
    context.stroke();
  }

  function drawHaven(node) {
    const point = pointFor(node);
    const open = OPEN_HAVENS.get(node.id);
    const color = HAVEN_COLORS[HAVENS.indexOf(node) % HAVEN_COLORS.length];
    context.save();
    context.shadowColor = "rgba(15, 23, 42, 0.18)";
    context.shadowBlur = 6;
    context.shadowOffsetY = 2;
    context.fillStyle = open ? COLORS.white : "#E8E9E8";
    context.strokeStyle = open ? color : "#9AA0A3";
    context.lineWidth = 1.5;
    context.beginPath();
    context.roundRect(point.x - 13, point.y - 12, 26, 24, 8);
    context.fill();
    context.stroke();
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;
    context.strokeStyle = open ? color : "#858B8E";
    context.fillStyle = open ? color : "#858B8E";
    context.lineWidth = 1.8;
    context.lineCap = "round";
    context.lineJoin = "round";
    if (node.type === "Hospital") {
      context.beginPath();
      context.roundRect(point.x - 7, point.y - 7, 14, 14, 3);
      context.stroke();
      context.beginPath();
      context.moveTo(point.x, point.y - 4);
      context.lineTo(point.x, point.y + 4);
      context.moveTo(point.x - 4, point.y);
      context.lineTo(point.x + 4, point.y);
      context.stroke();
    } else if (node.type === "Pharmacy") {
      context.beginPath();
      context.moveTo(point.x - 5, point.y);
      context.lineTo(point.x + 5, point.y);
      context.moveTo(point.x, point.y - 5);
      context.lineTo(point.x, point.y + 5);
      context.stroke();
    } else if (node.type === "Metro") {
      context.beginPath();
      context.roundRect(point.x - 6, point.y - 7, 12, 12, 3);
      context.stroke();
      context.beginPath();
      context.moveTo(point.x - 3, point.y - 3);
      context.lineTo(point.x + 3, point.y - 3);
      context.moveTo(point.x - 3, point.y + 1);
      context.lineTo(point.x + 3, point.y + 1);
      context.moveTo(point.x - 4, point.y + 7);
      context.lineTo(point.x - 2, point.y + 5);
      context.moveTo(point.x + 4, point.y + 7);
      context.lineTo(point.x + 2, point.y + 5);
      context.stroke();
    } else {
      context.beginPath();
      context.roundRect(point.x - 6, point.y - 7, 9, 14, 2);
      context.stroke();
      context.beginPath();
      context.moveTo(point.x + 3, point.y - 4);
      context.lineTo(point.x + 6, point.y - 1);
      context.lineTo(point.x + 6, point.y + 4);
      context.moveTo(point.x - 3, point.y - 3);
      context.lineTo(point.x, point.y - 3);
      context.stroke();
    }
    if (!open) {
      context.globalAlpha = 0.55;
      context.beginPath();
      context.moveTo(point.x - 6, point.y - 7);
      context.lineTo(point.x + 6, point.y + 7);
      context.stroke();
    }
    context.restore();
  }

  function drawUserLocation(time) {
    if (mapState.mode !== "safeStop") return;
    const node = engine.NODES[mapState.userNodeId];
    if (!node) return;
    const point = pointFor(node);
    const pulse = mapState.reducedMotion ? 0 : (Math.sin(time / 330) + 1) / 2;
    context.save();
    context.strokeStyle = `rgba(26, 95, 158, ${0.22 + pulse * 0.22})`;
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(point.x, point.y, 12 + pulse * 5, 0, Math.PI * 2);
    context.stroke();
    context.fillStyle = COLORS.blue;
    context.beginPath();
    context.arc(point.x, point.y, 4.3, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  function drawNodes(time) {
    GRAPH_NODES.filter((node) => node.kind === "intersection").forEach(drawIntersection);
    const start = engine.NODES[mapState.mode === "safeStop" ? "S" : mapState.startNodeId];
    const destination = engine.NODES[mapState.mode === "safeStop" ? "D" : mapState.destinationId];
    drawPin(pointFor(start), COLORS.blue, "");
    if (destination && destination.id !== start.id) drawDestination(pointFor(destination));
    HAVENS.forEach(drawHaven);
    drawUserLocation(time);
  }

  function drawWalker() {
    if (!mapState.walkerPoint) return;
    const point = pointFor(mapState.walkerPoint);
    context.save();
    const directionX = mapState.walkerPoint.dx || 1;
    const directionY = mapState.walkerPoint.dy || 0;
    const angle = Math.atan2(directionY, directionX);
    if (mapState.walking) {
      context.save();
      context.translate(point.x, point.y);
      context.rotate(angle);
      context.fillStyle = "rgba(37, 99, 235, 0.13)";
      context.beginPath();
      context.moveTo(4, 0);
      context.lineTo(31, -13);
      context.arc(0, 0, 34, -0.42, 0.42);
      context.closePath();
      context.fill();
      context.restore();
    }
    context.shadowColor = "rgba(37, 99, 235, 0.55)";
    context.shadowBlur = 12;
    context.fillStyle = COLORS.white;
    context.strokeStyle = COLORS.blue;
    context.lineWidth = 2.5;
    context.beginPath();
    context.arc(point.x, point.y, mapState.walking ? 9 : 8, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.shadowBlur = 0;
    context.fillStyle = COLORS.blue;
    context.beginPath();
    context.arc(point.x, point.y, 4, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  function render(time) {
    if (!mapState.width || !mapState.height) return;
    computeView();
    context.setTransform(mapState.dpr, 0, 0, mapState.dpr, 0, 0);
    context.clearRect(0, 0, mapState.width, mapState.height);
    drawBackground();
    if (mapState.showVoronoi) drawVoronoi();
    engine.state.edges.forEach(drawRoad);
    drawStreetLampDots();
    drawSelectedEdge();
    const active = routeForCurrentMode();
    mapState.activeRoute = active.route;
    mapState.activeTargetId = active.targetId;
    drawActiveRoute(active.route, time || 0);
    drawRoadLabels();
    drawNodes(time || 0);
    drawModelOverlays();
    drawWalker();
    canvas.setAttribute("aria-label", mapState.mode === "safeStop"
      ? "Map showing nearby safe places and the route"
      : mapState.mode === "model"
        ? "Technical model map showing graph nodes, risk scores, and coverage zones"
        : "Kanpur street map showing the selected route from Rawatpur Crossing");
  }

  function startAnimation() {
    if (mapState.animationFrame || mapState.reducedMotion) return;
    const animate = (time) => {
      render(time);
      mapState.animationFrame = root.requestAnimationFrame(animate);
    };
    mapState.animationFrame = root.requestAnimationFrame(animate);
  }

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    root.clearTimeout(mapState.toastTimer);
    mapState.toastTimer = root.setTimeout(() => {
      toast.hidden = true;
    }, 2300);
  }

  function setSheetExpanded(expanded) {
    sheet.classList.toggle("is-expanded", expanded);
    handle.setAttribute("aria-expanded", String(expanded));
    handle.setAttribute("aria-label", expanded ? "Collapse route details" : "Expand route details");
    root.requestAnimationFrame(render);
  }

  function activateTab(tabId) {
    const tab = document.getElementById(`tab-${tabId}`);
    const panelIds = {
      routes: "panel-routes",
      safestop: "panel-safestop",
      companion: "panel-companion",
      model: "panel-model"
    };
    const activePanelId = panelIds[tabId];
    if (!activePanelId) return;
    navTabs.forEach((item) => {
      const active = item.id === `tab-${tabId}`;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-selected", String(active));
    });
    panels.forEach((panel) => {
      panel.hidden = panel.id !== activePanelId;
      panel.classList.toggle("is-active", panel.id === activePanelId);
    });
    mapState.mode = tabId === "safestop"
      ? "safeStop" : tabId === "model" ? "model" : "routes";
    mapState.showVoronoi = mapState.mode === "safeStop" || mapState.mode === "model";
    sheet.classList.toggle("is-safe-stop", mapState.mode === "safeStop");
    shell.classList.toggle("safe-stop-mode", mapState.mode === "safeStop");
    shell.classList.toggle("model-mode", mapState.mode === "model");
    setSheetExpanded(tabId !== "routes");
    controls[3].setAttribute("aria-label",
      tabId === "model" ? "Toggle Voronoi risk zones" : "Show coverage areas");
    controls[3].setAttribute("aria-pressed", String(mapState.showVoronoi));
    if (tab) tab.focus({ preventScroll: true });
    render();
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function renderHavenList() {
    if (!havenList) return;
    havenList.replaceChildren();
    HAVENS.forEach((haven) => {
      const open = OPEN_HAVENS.get(haven.id);
      const row = createElement("article", "haven-row");
      const badge = createElement("span", "haven-icon", haven.code);
      const details = createElement("span", "haven-details");
      const name = createElement("strong", "", haven.name);
      const status = createElement("small", "", `${open ? "Open" : "Closed"} · ${haven.type}`);
      const toggle = createElement("button", `toggle-switch${open ? " is-on" : ""}`);
      details.append(name, status);
      toggle.type = "button";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", String(open));
      toggle.setAttribute("aria-label", `${open ? "Close" : "Open"} ${haven.name}`);
      toggle.addEventListener("click", () => {
        OPEN_HAVENS.set(haven.id, !OPEN_HAVENS.get(haven.id));
        mapState.zoneKey = "";
        renderHavenList();
        render();
        showToast(`${haven.name} marked ${OPEN_HAVENS.get(haven.id) ? "open" : "closed"}`);
      });
      row.append(badge, details, toggle);
      havenList.appendChild(row);
    });
  }

  function nearestPointOnSegment(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    const ratio = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
    return {
      x: start.x + ratio * dx,
      y: start.y + ratio * dy
    };
  }

  function hitTest(point) {
    for (const node of GRAPH_NODES) {
      const screen = pointFor(node);
      if (Math.hypot(point.x - screen.x, point.y - screen.y) <= 26) return { node };
    }
    let nearest = null;
    let nearestDistance = Infinity;
    engine.state.edges.forEach((edge) => {
      const points = getScreenEdgePolyline(edge);
      let distance = Infinity;
      for (let index = 1; index < points.length; index += 1) {
        const closest = nearestPointOnSegment(point, points[index - 1], points[index]);
        distance = Math.min(distance, Math.hypot(point.x - closest.x, point.y - closest.y));
      }
      if (distance <= 24 && distance < nearestDistance) {
        nearest = edge;
        nearestDistance = distance;
      }
    });
    return nearest ? { edge: nearest } : null;
  }

  function selectRoad(edge) {
    mapState.selectedEdgeId = edge.id;
    root.dispatchEvent(new root.CustomEvent("safepath:road-selected", {
      detail: { edge, edgeId: edge.id }
    }));
    render();
  }

  function openRoadInspector(event) {
    if (!event.detail || !event.detail.edge || mapState.mode === "model") return;
    activateTab("routes");
    setSheetExpanded(true);
  }

  function selectNode(node) {
    if (mapState.mode === "safeStop") {
      mapState.userNodeId = node.id;
      engine.state.safeStopUserNodeId = node.id;
      const openHavens = rankOpenSafeHavens(node.id)
        .filter((haven) => haven.open && Number.isFinite(haven.T_walk));
      if (openHavens.length === 0) showToast("No open safe havens are available on this map");
      render();
      return;
    }

    if (node.id === mapState.startNodeId) return;
    mapState.destinationId = node.id;
    render();
    showToast(`Destination set to ${node.name}`);
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    mapState.pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false
    };
    canvas.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event) {
    const pointer = mapState.pointer;
    if (!pointer || pointer.id !== event.pointerId) {
      if (event.pointerType !== "mouse" || event.buttons !== 0) return;
      const rect = canvas.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const hit = hitTest(point);
      const hoveredId = hit && hit.edge ? hit.edge.id : null;
      if (hoveredId !== mapState.hoveredEdgeId) {
        mapState.hoveredEdgeId = hoveredId;
        render();
      }
      return;
    }
    const dx = event.clientX - pointer.lastX;
    const dy = event.clientY - pointer.lastY;
    if (!pointer.moved && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 5) {
      pointer.moved = true;
    }
    if (pointer.moved) {
      mapState.panX += dx;
      mapState.panY += dy;
      mapState.zoneKey = "";
      render();
    }
    pointer.lastX = event.clientX;
    pointer.lastY = event.clientY;
  }

  function onPointerUp(event) {
    const pointer = mapState.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    if (!pointer.moved) {
      const rect = canvas.getBoundingClientRect();
      const screenPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const hit = hitTest(screenPoint);
      if (mapState.walking) {
        const scale = mapState.baseScale * mapState.zoom;
        const worldPoint = {
          x: (screenPoint.x - mapState.baseX - mapState.panX) / scale,
          y: (screenPoint.y - mapState.baseY - mapState.panY) / scale
        };
        root.dispatchEvent(new root.CustomEvent("safepath:off-route-tap", {
          detail: worldPoint
        }));
      }
      if (hit && hit.node) selectNode(hit.node);
      else if (hit && hit.edge) selectRoad(hit.edge);
    }
    mapState.pointer = null;
  }

  function zoomBy(factor) {
    const rect = mapState.viewRect;
    const centerX = rect.x + rect.width / 2;
    const centerY = rect.y + rect.height / 2;
    const nextZoom = Math.max(0.72, Math.min(2.7, mapState.zoom * factor));
    const ratio = nextZoom / mapState.zoom;
    mapState.panX = centerX - (centerX - mapState.panX) * ratio;
    mapState.panY = centerY - (centerY - mapState.panY) * ratio;
    mapState.zoom = nextZoom;
    mapState.zoneKey = "";
    render();
  }

  function resetView() {
    mapState.zoom = 1;
    mapState.panX = 0;
    mapState.panY = 0;
    computeView();
    render();
  }

  function setVoronoi(enabled) {
    mapState.showVoronoi = Boolean(enabled);
    controls[3].setAttribute("aria-pressed", String(mapState.showVoronoi));
    mapState.zoneKey = "";
    render();
  }

  controls[0].addEventListener("click", () => zoomBy(1.2));
  controls[1].addEventListener("click", () => zoomBy(1 / 1.2));
  controls[2].addEventListener("click", resetView);
  controls[3].addEventListener("click", () => setVoronoi(!mapState.showVoronoi));
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerleave", () => {
    if (!mapState.hoveredEdgeId) return;
    mapState.hoveredEdgeId = null;
    render();
  });
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", () => {
    mapState.pointer = null;
  });
  canvas.addEventListener("lostpointercapture", () => {
    mapState.pointer = null;
  });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  navTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const tabId = tab.id.replace("tab-", "");
      activateTab(tabId);
      if (tabId === "safestop") renderHavenList();
    });
  });

  let handlePointerStart = null;
  handle.addEventListener("click", () => {
    setSheetExpanded(!sheet.classList.contains("is-expanded"));
  });
  handle.addEventListener("pointerdown", (event) => {
    handlePointerStart = event.clientY;
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointerup", (event) => {
    if (handlePointerStart === null) return;
    const distance = event.clientY - handlePointerStart;
    handlePointerStart = null;
    if (Math.abs(distance) > 28) setSheetExpanded(distance < 0);
  });

  root.addEventListener("safepath:road-selected", openRoadInspector);
  if (underlay) underlay.hidden = true;
  engine.mapRenderer = {
    state: mapState,
    render,
    resetView,
    setVoronoi,
    setActiveTime(timeSlot) {
      engine.setActiveTime(timeSlot);
      HAVENS.forEach((haven) => {
        const open = HAVEN_OVERRIDES.has(haven.id)
          ? HAVEN_OVERRIDES.get(haven.id)
          : engine.getEffectiveHaven(haven, timeSlot).open;
        OPEN_HAVENS.set(haven.id, open);
      });
      mapState.zoneKey = "";
      renderHavenList();
      render();
    },
    isHavenOpen(havenId) {
      if (!OPEN_HAVENS.has(havenId)) throw new RangeError(`Unknown haven: ${havenId}`);
      return OPEN_HAVENS.get(havenId);
    },
    rankSafeHavens: rankOpenSafeHavens,
    setHavenOpen(havenId, isOpen) {
      if (!OPEN_HAVENS.has(havenId)) throw new RangeError(`Unknown haven: ${havenId}`);
      const open = Boolean(isOpen);
      HAVEN_OVERRIDES.set(havenId, open);
      engine.setHavenOpen(havenId, open);
      OPEN_HAVENS.set(havenId, open);
      mapState.zoneKey = "";
      renderHavenList();
      render();
    },
    setWalkerPoint(point) {
      if (point === null) {
        mapState.walkerPoint = null;
      } else {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          throw new TypeError("Walker position must contain finite x and y coordinates.");
        }
        mapState.walkerPoint = {
          x: point.x,
          y: point.y,
          dx: Number.isFinite(point.dx) ? point.dx : 1,
          dy: Number.isFinite(point.dy) ? point.dy : 0
        };
      }
      render();
    },
    setWalking(isWalking) {
      mapState.walking = Boolean(isWalking);
    },
    resetHavenStatus() {
      HAVEN_OVERRIDES.clear();
      HAVENS.forEach((haven) => {
        engine.clearHavenOverride(haven.id);
        OPEN_HAVENS.set(haven.id, engine.getEffectiveHaven(haven, engine.state.activeTime).open);
      });
      mapState.zoneKey = "";
      renderHavenList();
      render();
    },
    selectRoad(edgeId) {
      const edge = engine.state.edges.find((item) => item.id === edgeId);
      if (!edge) throw new RangeError(`Unknown graph edge: ${edgeId}`);
      selectRoad(edge);
    }
  };

  renderHavenList();
  applyCanvasSize();
  render();
  startAnimation();

  if (typeof root.ResizeObserver === "function") {
    mapState.resizeObserver = new root.ResizeObserver(() => {
      applyCanvasSize();
      mapState.zoneKey = "";
      render();
    });
    mapState.resizeObserver.observe(mapWrap);
    mapState.resizeObserver.observe(sheet);
    mapState.resizeObserver.observe(shell);
  } else {
    root.addEventListener("resize", () => {
      applyCanvasSize();
      render();
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : this);



/* SafePath+ Part 3: route planner, sheet snapping, tab navigation, and toasts. */
(function (root) {
  const engine = root.SafePathEngine;
  if (!engine || !root.document || !engine.mapRenderer) return;

  const document = root.document;
  const renderer = engine.mapRenderer;
  const mapState = renderer.state;
  const shell = document.getElementById("app-shell");
  const sheet = document.getElementById("bottom-sheet");
  const handle = sheet.querySelector(".sheet-handle");
  const heading = sheet.querySelector(".sheet-heading");
  const routePanel = document.getElementById("panel-routes");
  const canvas = document.getElementById("map-canvas");
  const toast = document.getElementById("toast");
  const timeContext = document.getElementById("time-context");
  const safeStopButton = document.querySelector(".sos-button");
  const routeTab = document.getElementById("tab-routes");
  const safeStopTab = document.getElementById("tab-safestop");
  const modelTab = document.getElementById("tab-model");
  const navigationBannerElement = document.getElementById("navigation-banner");
  const issueModalElement = document.getElementById("issue-modal");
  const navigationStatusElement = document.getElementById("navigation-status");
  const navigationEtaElement = document.getElementById("navigation-eta");
  const navigationSafetyElement = document.getElementById("navigation-safety");
  const navigationProgressElement = document.getElementById("navigation-progress");
  const navigationProgressTrackElement = navigationBannerElement.querySelector('[role="progressbar"]');
  const navigationProgressLabelElement = document.getElementById("navigation-progress-label");
  const nodesForSelect = Object.values(engine.NODES).filter((node) => node.kind !== "haven");
  let startSelect;
  let destinationSelect;
  let alphaSlider;
  let explanation;
  let inspector;
  let routeSummaryTitle;
  let routeSummaryTime;
  let routeSummarySafety;
  let routeSummaryScoreTrack;
  let routeSummaryScoreFill;
  let routeSummaryPill;
  let routeChoiceList;
  let routeChoiceFlow;
  let startRouteButton;
  let navigationActions;
  let navigationPauseButton;
  let navigationBanner;
  let navigationStatus;
  let navigationEta;
  let navigationSafety;
  let navigationProgress;
  let navigationProgressTrack;
  let navigationProgressLabel;
  let navigationActive = false;
  let navigationPaused = false;
  let navigationRoute = null;
  let issueModal;
  let toastTimer = 0;
  let handlePointer = null;
  let ignoreNextHandleClick = false;

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatRisk(value, digits) {
    const precision = digits === undefined ? 3 : digits;
    const scale = 10 ** precision;
    return (Math.round((value + Number.EPSILON) * scale) / scale).toFixed(precision);
  }

  function displaySafetyScore(avgRisk) {
    return Math.max(0, Math.min(100, Math.floor((1 - avgRisk) * 100 + 1e-9)));
  }

  function makeButton(text, className) {
    const button = makeElement("button", className || "button button-outline", text);
    button.type = "button";
    return button;
  }

  function factorIcon(label) {
    const icons = {
      Lighting: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 18h6m-5 3h4m-2-19a7 7 0 0 0-4 12.75c.5.35 1 1.25 1 2.25h6c0-1 .5-1.9 1-2.25A7 7 0 0 0 12 2Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      "Crowd activity": '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="9" cy="8" r="3" stroke="currentColor" stroke-width="1.75"/><path d="M3.5 20v-1.5a5.5 5.5 0 0 1 11 0V20m2-9a2.5 2.5 0 1 0 0-5m1 8a4 4 0 0 1 3 3.9V20" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>',
      "Open visibility": '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12s3.3-6 9.5-6 9.5 6 9.5 6-3.3 6-9.5 6-9.5-6-9.5-6Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.5" stroke="currentColor" stroke-width="1.75"/></svg>',
      "Nearby open places": '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 10 12 3l9 7v10H3V10Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><path d="M8 20v-6h8v6m-8-9h.01M12 11h.01M16 11h.01" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>',
      "Recent safety reports": '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 8v4m0 4h.01M10.3 3.8 2.9 17a2 2 0 0 0 1.75 3h14.7a2 2 0 0 0 1.75-3l-7.4-13.2a2 2 0 0 0-3.4 0Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    };
    return icons[label] || "";
  }

  function persistLocalState() {
    if (root.SafePathApi) root.SafePathApi.persistLocal();
  }

  function addSelectOptions(select) {
    nodesForSelect.forEach((node) => {
      const option = makeElement("option", "", node.name);
      option.value = node.id;
      select.appendChild(option);
    });
  }

  function createField(labelText, id) {
    const label = makeElement("label", "planner-field");
    const caption = makeElement("span", "", labelText);
    const select = makeElement("select");
    select.id = id;
    select.setAttribute("aria-label", labelText);
    addSelectOptions(select);
    label.append(caption, select);
    return { label, select };
  }

  function buildPlannerPanel() {
    routePanel.replaceChildren();
    navigationBanner = navigationBannerElement;
    issueModal = issueModalElement;
    navigationStatus = navigationStatusElement;
    navigationEta = navigationEtaElement;
    navigationSafety = navigationSafetyElement;
    navigationProgress = navigationProgressElement;
    navigationProgressTrack = navigationProgressTrackElement;
    navigationProgressLabel = navigationProgressLabelElement;

    const body = makeElement("div", "planner-body");
    routeChoiceFlow = makeElement("section", "route-choice-flow");
    routeChoiceList = makeElement("div", "route-choice-list");
    routeChoiceList.setAttribute("role", "radiogroup");
    routeChoiceList.setAttribute("aria-label", "Choose a walking route");
    startRouteButton = makeButton("", "button button-primary start-route-button full-width");
    startRouteButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4.5 19.5 20 12 4.5 4.5l2.4 7.5-2.4 7.5Z" fill="currentColor" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><path d="M6.9 12H20" stroke="#fff" stroke-width="1.75" stroke-linecap="round"/></svg><span>Start Route</span>';
    startRouteButton.addEventListener("click", startRouteNavigation);
    const routeContext = makeElement("div", "route-choice-footer");
    routeContext.append(startRouteButton);
    if (timeContext) {
      timeContext.hidden = false;
      timeContext.classList.add("route-context-line");
      routeChoiceFlow.appendChild(timeContext);
    }
    routeChoiceFlow.append(routeChoiceList, routeContext);

    navigationActions = makeElement("section", "navigation-actions");
    navigationPauseButton = makeButton("Pause", "button button-nav-action");
    navigationPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg><span>Pause</span>';
    navigationPauseButton.addEventListener("click", () => {
      dispatchNavigationEvent(navigationPaused ? "safepath:navigation-resume" : "safepath:navigation-pause");
    });
    navigationActions.hidden = true;
    const drift = makeButton("Test Drift", "button button-nav-action");
    drift.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 18 10 6l4 11 5-11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="5" cy="18" r="2" fill="currentColor"/><circle cx="19" cy="6" r="2" fill="currentColor"/></svg><span>Test Drift</span>';
    drift.addEventListener("click", () => dispatchNavigationEvent("safepath:navigation-drift"));
    const reportIssue = makeButton("Report Issue", "button button-nav-action");
    reportIssue.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 8v4m0 4h.01M10.3 3.8 2.9 17a2 2 0 0 0 1.75 3h14.7a2 2 0 0 0 1.75-3l-7.4-13.2a2 2 0 0 0-3.4 0Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Report Issue</span>';
    reportIssue.addEventListener("click", openIssueSheet);
    const safeStop = makeButton("Safe Stop", "button button-nav-action");
    safeStop.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 21s7-6.1 7-12a7 7 0 1 0-14 0c0 5.9 7 12 7 12Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><path d="M9 9h6m-3-3v6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg><span>Safe Stop</span>';
    safeStop.addEventListener("click", () => dispatchNavigationEvent("safepath:navigation-safe-stop"));
    const endRoute = makeButton("End Route", "button button-end-route");
    endRoute.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" stroke="currentColor" stroke-width="1.75"/></svg><span>End Route</span>';
    endRoute.addEventListener("click", endRouteNavigation);
    navigationActions.append(navigationPauseButton, drift, reportIssue, safeStop, endRoute);

    const endpoints = makeElement("div", "planner-endpoints");
    const start = createField("From", "planner-start");
    const swap = makeButton("", "planner-swap");
    swap.setAttribute("aria-label", "Swap start and destination");
    swap.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 7h12l-3-3M17 17H5l3 3" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/><path d="m16 4 3 3-3 3M8 14l-3 3 3 3" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const destination = createField("To", "planner-destination");
    endpoints.append(start.label, swap, destination.label);

    const preference = makeElement("section", "planner-preference");
    const preferenceHead = makeElement("div", "planner-section-head");
    preferenceHead.appendChild(makeElement("span", "", "Route preference"));
    alphaSlider = makeElement("input", "range-input planner-alpha");
    alphaSlider.id = "planner-alpha";
    alphaSlider.type = "range";
    alphaSlider.min = "0";
    alphaSlider.max = "1";
    alphaSlider.step = "0.05";
    alphaSlider.value = String(1 - engine.state.alpha);
    alphaSlider.setAttribute("aria-label", "Route preference from faster to safer");
    const alphaLabel = makeElement("label", "planner-alpha-label", "Faster  ←——→  Safer");
    alphaLabel.htmlFor = alphaSlider.id;

    const presets = makeElement("div", "preset-control planner-presets");
    presets.setAttribute("role", "group");
    presets.setAttribute("aria-label", "Route preference presets");
    [
      { label: "Fastest", value: 1 },
      { label: "Balanced", value: 0.5 },
      { label: "Safest", value: 0.3 }
    ].forEach((preset) => {
      const button = makeButton(preset.label, "");
      button.dataset.alpha = String(preset.value);
      presets.appendChild(button);
    });
    preference.append(preferenceHead, alphaLabel, alphaSlider, presets);
    preference.classList.add("sheet-extra");
    endpoints.classList.add("sheet-extra");

    explanation = makeElement("p", "planner-explanation");
    explanation.classList.add("sheet-extra");
    inspector = makeElement("section", "road-inspector-card");
    inspector.id = "road-inspector";
    inspector.setAttribute("aria-label", "Selected road inspector");
    inspector.classList.add("sheet-extra");

    body.append(routeChoiceFlow, navigationActions, endpoints, preference, explanation, inspector);
    routePanel.appendChild(body);

    startSelect = start.select;
    destinationSelect = destination.select;
    swap.addEventListener("click", swapEndpoints);
    startSelect.addEventListener("change", changeStart);
    destinationSelect.addEventListener("change", changeDestination);
    alphaSlider.addEventListener("input", () => {
      engine.setAlpha(1 - Number(alphaSlider.value));
      updatePlanner();
      renderer.render();
      persistLocalState();
    });
    presets.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-alpha]");
      if (!button) return;
      engine.setAlpha(Number(button.dataset.alpha));
      updatePlanner();
      renderer.render();
      persistLocalState();
    });
    updateRouteChoices();
  }

  function routeChoiceIcon(preset) {
    const icons = {
      safest: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3 19 6v5c0 4.7-3 7.8-7 10-4-2.2-7-5.3-7-10V6l7-3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m8.5 12 2.2 2.2 4.8-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      balanced: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.8"/><path d="m14.8 9.2-2.1 4.1-4.1 2.1 2.1-4.1 4.1-2.1Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
      fastest: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m13.5 2.8-9 11h6l-.5 7.4 9.5-12h-6.2l.2-6.4Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>'
    };
    return icons[preset];
  }

  function updateRouteChoices() {
    if (!routeChoiceList || !startSelect || !destinationSelect) return;
    const startId = startSelect.value || mapState.startNodeId || "S";
    const destinationId = destinationSelect.value || mapState.destinationId || "D";
    const presets = [
      { label: "Safest", key: "safest", alpha: 0.3 },
      { label: "Balanced", key: "balanced", alpha: 0.5 },
      { label: "Fastest", key: "fastest", alpha: 1 }
    ];
    const fastest = engine.runDijkstra(startId, destinationId, 1);
    routeChoiceList.replaceChildren();
    presets.forEach((preset) => {
      const route = engine.runDijkstra(startId, destinationId, preset.alpha);
      const score = route.pathNodes.length ? displaySafetyScore(route.avgRisk) : 0;
      const button = makeButton("", `route-choice-card route-choice-${preset.key}`);
      button.dataset.alpha = String(preset.alpha);
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(engine.state.alpha === preset.alpha));
      button.classList.toggle("is-selected", engine.state.alpha === preset.alpha);
      const top = makeElement("span", "route-choice-top");
      const icon = makeElement("span", "route-choice-icon");
      icon.innerHTML = routeChoiceIcon(preset.key);
      top.append(icon, makeElement("strong", "", preset.label));
      const ring = makeElement("span", "route-score-ring", String(score));
      ring.style.setProperty("--route-score", `${score}%`);
      ring.setAttribute("aria-label", `${score} out of 100 safety rating`);
      const detail = makeElement("span", "route-choice-detail",
        route.pathNodes.length ? describeRoute(route.pathNodes) : "Unavailable");
      const meta = makeElement("span", "route-choice-meta",
        route.pathNodes.length ? `${route.totalTime} min` : "Road closed");
      const delta = route.pathNodes.length && fastest.pathNodes.length
        ? preset.key === "fastest" ? "Quickest" : `${Math.max(0, route.totalTime - fastest.totalTime)} min · ${
          Math.round(Math.max(0, Math.min(100,
            fastest.avgRisk > 0 ? (fastest.avgRisk - route.avgRisk) / fastest.avgRisk * 100 : 0
          )))}% safer`
        : "No route";
      const chip = makeElement("span", "route-choice-delta", delta);
      button.append(top, ring, detail, meta, chip);
      button.disabled = !route.pathNodes.length;
      button.addEventListener("click", () => {
        engine.setAlpha(preset.alpha);
        updatePlanner();
        renderer.render();
        persistLocalState();
      });
      routeChoiceList.appendChild(button);
    });
  }

  function dispatchNavigationEvent(name, detail) {
    root.dispatchEvent(new root.CustomEvent(name, { detail: detail || {} }));
  }

  function startRouteNavigation() {
    const route = engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha);
    if (route.pathNodes.length < 2) {
      showToast("No open walking route is available.");
      return;
    }
    navigationActive = true;
    navigationPaused = false;
    navigationRoute = route;
    shell.classList.add("navigation-active");
    routeChoiceFlow.hidden = true;
    navigationActions.hidden = false;
    navigationBanner.hidden = false;
    setSheetExpanded(false);
    updateNavigationBanner({ walking: true, paused: false, progress: 0 });
    dispatchNavigationEvent("safepath:navigation-start", { pathNodes: route.pathNodes });
  }

  function endRouteNavigation() {
    navigationActive = false;
    navigationPaused = false;
    navigationRoute = null;
    shell.classList.remove("navigation-active");
    navigationBanner.hidden = true;
    routeChoiceFlow.hidden = false;
    navigationActions.hidden = true;
    dispatchNavigationEvent("safepath:navigation-end");
    showToast("Route ended.");
    root.requestAnimationFrame(() => renderer.render());
  }

  function updateNavigationBanner(detail) {
    if (!navigationBanner || !navigationActive) return;
    if (detail && typeof detail.paused === "boolean") navigationPaused = detail.paused;
    if (detail && detail.pathNodes) {
      navigationRoute = engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha);
    }
    const route = navigationRoute || engine.runDijkstra(
      mapState.startNodeId, mapState.destinationId, engine.state.alpha
    );
    if (!route.pathNodes.length) {
      navigationStatus.textContent = "Route unavailable";
      navigationEta.textContent = "Choose another route";
      return;
    }
    const progress = Math.max(0, Math.min(1, Number(detail && detail.progress) || 0));
    const remaining = Math.max(0, Math.ceil(route.totalTime * (1 - progress)));
    const score = displaySafetyScore(route.avgRisk);
    navigationStatus.textContent = `${navigationPaused ? "Paused" : "Walking"} via ${
      describeRoute(route.pathNodes).replace(/^Main Road via /, "")
    }`;
    navigationEta.textContent = `${remaining} min left`;
    navigationSafety.textContent = `${score} / 100 Safe`;
    navigationProgress.style.width = `${progress * 100}%`;
    navigationProgressTrack.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
    navigationProgressLabel.textContent = `${Math.round(progress * 100)}%`;
    navigationPauseButton.innerHTML = navigationPaused
      ? '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m8 5 11 7-11 7V5Z" fill="currentColor"/></svg><span>Resume</span>'
      : '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg><span>Pause</span>';
  }

  function nearestNavigationEdge() {
    const route = engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha);
    const point = renderer.state.walkerPoint;
    if (!route.pathEdges.length) return null;
    if (!point) return route.pathEdges[0];
    return route.pathEdges.reduce((nearest, edge) => {
      const distance = engine.pointToPolylineDistMeters(point.x, point.y, engine.getEdgePolyline(edge), 1);
      return !nearest || distance < nearest.distance ? { edge, distance } : nearest;
    }, null).edge;
  }

  function openIssueSheet() {
    const edge = nearestNavigationEdge();
    if (!edge) {
      showToast("No current road is available to report.");
      return;
    }
    const card = issueModal.querySelector(".modal-card");
    card.replaceChildren();
    const title = makeElement("h2", "", "Report a road issue");
    title.id = "issue-title";
    card.setAttribute("aria-labelledby", "issue-title");
    card.append(title, makeElement("p", "issue-street-name", edge.name));
    const report = makeButton("Report a safety concern", "button button-outline full-width");
    report.addEventListener("click", () => {
      const result = engine.reportIncidentOnEdge(edge.id);
      root.dispatchEvent(new root.CustomEvent("safepath:incident-reported", {
        detail: { edgeName: edge.name, report: result }
      }));
      if (root.SafePathApi) root.SafePathApi.recordIncident(edge.id);
      finishIssueReport("Report saved — route updated for your safety.");
    });
    const lighting = makeButton("Street feels dark", "button button-outline full-width");
    lighting.addEventListener("click", () => {
      edge.L = 0.9;
      afterRoadChange();
      if (root.SafePathApi) root.SafePathApi.syncEdge(edge);
      finishIssueReport("Lighting concern saved — route updated.");
    });
    const closure = makeButton("Road is closed", "button button-outline full-width");
    closure.addEventListener("click", () => {
      edge.blocked = true;
      afterRoadChange();
      if (root.SafePathApi) root.SafePathApi.syncEdge(edge);
      finishIssueReport("Road closure saved — route updated.");
    });
    const cancel = makeButton("Cancel", "button button-quiet full-width");
    cancel.addEventListener("click", closeIssueSheet);
    card.append(report, lighting, closure, cancel);
    issueModal.hidden = false;
    report.focus();
  }

  function finishIssueReport(message) {
    closeIssueSheet();
    updateRouteChoices();
    renderer.render();
    showToast(message);
  }

  function closeIssueSheet() {
    issueModal.hidden = true;
    if (navigationActive) navigationPauseButton.focus({ preventScroll: true });
  }

  function createPeekHeader() {
    heading.classList.add("route-peek");
    heading.replaceChildren();

    const top = makeElement("div", "route-peek-top");
    const title = makeElement("h1", "route-peek-title");
    const pill = makeElement("span", "route-peek-pill");
    const details = makeElement("div", "route-peek-details");
    const time = makeElement("span", "route-peek-time");
    const safety = makeElement("span", "route-peek-safety");
    const scoreTrack = makeElement("div", "route-peek-score-track");
    const scoreFill = makeElement("i");
    scoreTrack.setAttribute("role", "meter");
    scoreTrack.setAttribute("aria-label", "Environmental safety score");
    scoreTrack.setAttribute("aria-valuemin", "0");
    scoreTrack.setAttribute("aria-valuemax", "100");
    scoreTrack.appendChild(scoreFill);
    top.append(title, pill);
    details.append(time, safety);
    heading.append(top, details, scoreTrack);

    routeSummaryTitle = title;
    routeSummaryTime = time;
    routeSummarySafety = safety;
    routeSummaryScoreTrack = scoreTrack;
    routeSummaryScoreFill = scoreFill;
    routeSummaryPill = pill;
    updatePeekHeader();
  }

  function describeRoute(pathNodes) {
    const key = pathNodes.join("-");
    const known = {
      "S-A-D": "Canal shortcut",
      "S-B-D": "Coaching Road",
      "S-C-E-D": "Main Road via GT Road"
    };
    if (known[key]) return known[key];
    if (pathNodes.length < 2) return "No route";
    const firstEdge = engine.state.edges.find((edge) =>
      (edge.from === pathNodes[0] && edge.to === pathNodes[1]) ||
      (edge.to === pathNodes[0] && edge.from === pathNodes[1]));
    return firstEdge ? `Via ${firstEdge.name}` : "Selected route";
  }

  function getCurrentRoute() {
    if (mapState.mode === "safeStop" && mapState.activeRoute) {
      return {
        route: mapState.activeRoute,
        startId: mapState.userNodeId,
        destinationId: mapState.activeTargetId
      };
    }
    return {
      route: engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha),
      startId: mapState.startNodeId,
      destinationId: mapState.destinationId
    };
  }

  function updatePeekHeader() {
    const current = getCurrentRoute();
    const route = current.route;
    const path = route ? route.pathNodes : [];
    if (!route || path.length === 0) {
      routeSummaryTitle.textContent = mapState.mode === "safeStop"
        ? "No open safe place nearby"
        : "No available route";
      routeSummaryTime.textContent = "Unavailable";
      routeSummarySafety.textContent = "Check access";
      routeSummarySafety.className = "route-peek-safety";
      routeSummaryScoreTrack.hidden = mapState.mode === "safeStop";
      routeSummaryScoreTrack.setAttribute("aria-valuenow", "0");
      routeSummaryScoreFill.style.width = "0%";
      routeSummaryPill.textContent = "Choose another destination";
      return;
    }

    if (mapState.mode === "safeStop") {
      const haven = engine.NODES[current.destinationId];
      routeSummaryTitle.textContent = haven ? `Nearest open place · ${haven.name}` : "Nearest open safe place";
      routeSummaryTime.textContent = `Walking ${route.totalTime} min`;
      routeSummaryTime.setAttribute("aria-label", `Walking time ${route.totalTime} minutes`);
      routeSummarySafety.textContent = "Open now";
      routeSummarySafety.className = "route-peek-safety";
      routeSummaryScoreTrack.hidden = true;
      routeSummaryPill.textContent = haven ? haven.type : "Safe place";
      return;
    }

    routeSummaryTitle.textContent = describeRoute(path);
    routeSummaryTime.textContent = `Walking ${route.totalTime} min`;
    routeSummaryTime.setAttribute("aria-label", `Walking time ${route.totalTime} minutes`);
    const safetyScore = displaySafetyScore(route.avgRisk);
    const safetyLabel = route.avgRisk > 0.5 ? "Higher risk" : route.avgRisk > 0.25 ? "Moderate" : "Safe";
    routeSummarySafety.textContent = `${safetyScore} / 100 · ${safetyLabel}`;
    routeSummarySafety.className = "route-peek-safety";
    routeSummaryScoreTrack.hidden = false;
    routeSummaryScoreTrack.setAttribute("aria-valuenow", String(safetyScore));
    routeSummaryScoreFill.style.width = `${safetyScore}%`;
    const safetyTone = route.avgRisk > 0.5 ? "is-high" : route.avgRisk > 0.25 ? "is-moderate" : "";
    if (safetyTone) {
      routeSummarySafety.classList.add(safetyTone);
      routeSummaryScoreFill.style.backgroundColor = route.avgRisk > 0.5 ? "#B42318" : "#B76E00";
    } else {
      routeSummaryScoreFill.style.backgroundColor = "";
    }
    const fastest = engine.runDijkstra(current.startId, current.destinationId, 1);
    const shortcutEdges = ["S-A", "A-D"].map((id) =>
      engine.state.edges.find((edge) => edge.id === id));
    const shortcutTime = shortcutEdges.reduce((total, edge) => total + edge.time, 0);
    const shortcutRisk = shortcutEdges.reduce((total, edge) =>
      total + edge.time * engine.computeRisk(edge), 0) / shortcutTime;
    const reduction = shortcutRisk > 0
      ? ((shortcutRisk - route.avgRisk) / shortcutRisk) * 100
      : 0;
    const extraMinutes = route.totalTime - fastest.totalTime;
    routeSummaryPill.textContent = reduction >= 1 && extraMinutes > 0
      ? `+${extraMinutes} min · ${Math.round(reduction)}% safer`
      : extraMinutes > 0
        ? `+${extraMinutes} min`
        : "Fastest available route";
  }

  function updateExplanation() {
    const route = engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha);
    if (!route.pathNodes.length) {
      explanation.textContent = "No open path connects these points; review road closures or choose another destination.";
      return;
    }
    const routeName = describeRoute(route.pathNodes);
    explanation.textContent = engine.state.alpha >= 0.8
      ? `${routeName} is selected for a shorter walk.`
      : engine.state.alpha <= 0.35
        ? `${routeName} is selected for a safer walk with more visible, active streets.`
        : `${routeName} balances walking time with street conditions.`;
  }

  function meterRow(label, value, readoutText) {
    const row = makeElement("div", "road-meter");
    const name = makeElement("span", "road-meter-label");
    const icon = makeElement("span", "risk-factor-icon");
    icon.innerHTML = factorIcon(label);
    name.append(icon, makeElement("span", "", label));
    const track = makeElement("span", "road-meter-track");
    const fill = makeElement("i");
    fill.style.width = `${Math.max(0, Math.min(1, value)) * 100}%`;
    track.appendChild(fill);
    const readout = makeElement("span", "road-meter-value", readoutText);
    row.append(name, track, readout);
    return row;
  }

  function selectedEdge() {
    return engine.state.edges.find((edge) => edge.id === mapState.selectedEdgeId) || null;
  }

  function renderInspector() {
    if (!inspector) return;
    inspector.replaceChildren();
    inspector.className = "road-inspector-card";
    const edge = selectedEdge();

    if (!edge) {
      inspector.append(
        makeElement("h2", "road-inspector-heading", "Road inspector"),
        makeElement("p", "road-inspector-prompt", "Tap any road on the map to inspect or report an incident.")
      );
      return;
    }

    const header = makeElement("div", "road-inspector-heading");
    const titleGroup = makeElement("div");
    titleGroup.append(
      makeElement("h2", "", edge.name),
      makeElement("small", "", `${edge.roadType} · ${edge.time} min${edge.blocked ? " · blocked" : ""}`)
    );
    const factors = engine.getEffectiveFactors(edge);
    const risk = engine.computeRisk(edge);
    const safety = Math.max(0, Math.min(100, Math.floor((1 - risk) * 100)));
    const safetyLabel = risk > 0.5 ? "Higher risk" : risk > 0.25 ? "Moderate" : "Safe";
    const score = makeElement("span", "road-inspector-score", `${safety} / 100 · ${safetyLabel}`);
    header.append(titleGroup, score);
    inspector.append(
      header,
      meterRow("Lighting", factors.L, factors.L < 0.25 ? "Bright" : factors.L < 0.55 ? "Mixed" : "Dim"),
      meterRow("Crowd activity", factors.A, factors.A < 0.25 ? "Busy" : factors.A < 0.55 ? "Steady" : "Quiet"),
      meterRow("Open visibility", factors.I, factors.I < 0.25 ? "Open" : factors.I < 0.55 ? "Some cover" : "Enclosed"),
      meterRow("Nearby open places", factors.N, factors.N < 0.25 ? "Many" : factors.N < 0.55 ? "Some" : "Few"),
      meterRow("Recent safety reports", factors.P, factors.P < 0.25 ? "Low" : factors.P < 0.55 ? "Moderate" : "Elevated")
    );

    const history = engine.state.incidentHistory[edge.id] || [];
    const dataLabel = !factors.reliableData
      ? "Limited data"
      : history.length ? "Recent reports saved" : "No recent reports";
    inspector.appendChild(makeElement("span", "road-data-tag", dataLabel));

    const actions = makeElement("div", "road-action-grid");
    const report = makeButton("Report incident", "button button-outline");
    const lighted = edge.L <= 0.25;
    const lighting = makeButton(lighted ? "Dark street" : "Brighten street", "button button-outline");
    const blocked = makeButton(edge.blocked ? "Reopen road" : "Road closed", "button button-outline");
    const reset = makeButton("Undo", "button button-outline");

    report.addEventListener("click", () => {
      const reportUpdate = engine.reportIncidentOnEdge(edge.id);
      root.dispatchEvent(new root.CustomEvent("safepath:incident-reported", {
        detail: { edgeName: edge.name, report: reportUpdate }
      }));
      afterRoadChange();
      if (root.SafePathApi) root.SafePathApi.recordIncident(edge.id);
      showToast("Report saved — route updated for your safety.");
    });
    lighting.addEventListener("click", () => {
      const original = engine.ORIGINAL_EDGES.find((item) => item.id === edge.id);
      edge.L = lighted
        ? (original.L <= 0.25 ? 0.90 : original.L)
        : 0.10;
      afterRoadChange();
      if (root.SafePathApi) root.SafePathApi.syncEdge(edge);
      showToast("Street lighting updated.");
    });
    blocked.addEventListener("click", () => {
      edge.blocked = !edge.blocked;
      afterRoadChange();
      if (root.SafePathApi) root.SafePathApi.syncEdge(edge);
      showToast(edge.blocked ? "Road marked closed." : "Road reopened.");
    });
    reset.addEventListener("click", () => resetRoad(edge));
    actions.append(report, lighting, blocked, reset);
    inspector.appendChild(actions);
  }

  function refreshViews() {
    updatePeekHeader();
    updateExplanation();
    updateAlphaControls();
    updateRouteChoices();
    renderInspector();
    renderer.render();
  }

  function afterRoadChange() {
    refreshViews();
  }

  function updateAlphaControls() {
    if (!alphaSlider) return;
    alphaSlider.value = String(1 - engine.state.alpha);
    alphaSlider.style.setProperty("--range-value", `${(1 - engine.state.alpha) * 100}%`);
    const presets = routePanel.querySelectorAll(".planner-presets button[data-alpha]");
    presets.forEach((button) => {
      const active = Number(button.dataset.alpha) === engine.state.alpha;
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function updatePlanner() {
    if (!startSelect) return;
    const startId = mapState.startNodeId || "S";
    const destinationId = mapState.destinationId || "D";
    if (Array.from(startSelect.options).some((option) => option.value === startId)) {
      startSelect.value = startId;
    }
    if (Array.from(destinationSelect.options).some((option) => option.value === destinationId)) {
      destinationSelect.value = destinationId;
    }
    updatePeekHeader();
    updateExplanation();
    updateAlphaControls();
    updateRouteChoices();
    renderInspector();
  }

  function changeStart() {
    const previousStart = mapState.startNodeId;
    mapState.startNodeId = startSelect.value;
    if (mapState.startNodeId === mapState.destinationId) {
      mapState.destinationId = previousStart;
    }
    updatePlanner();
    renderer.render();
    persistLocalState();
  }

  function changeDestination() {
    const previousDestination = mapState.destinationId;
    mapState.destinationId = destinationSelect.value;
    if (mapState.destinationId === mapState.startNodeId) {
      mapState.startNodeId = previousDestination;
    }
    updatePlanner();
    renderer.render();
    persistLocalState();
  }

  function swapEndpoints() {
    const previousStart = mapState.startNodeId;
    mapState.startNodeId = mapState.destinationId;
    mapState.destinationId = previousStart;
    updatePlanner();
    renderer.render();
    persistLocalState();
  }

  function showToast(message) {
    toast.textContent = message;
    toast.hidden = false;
    root.clearTimeout(toastTimer);
    toastTimer = root.setTimeout(() => {
      toast.hidden = true;
    }, 2400);
  }

  function setSheetExpanded(expanded) {
    sheet.classList.remove("is-dragging");
    sheet.style.removeProperty("height");
    sheet.classList.toggle("is-expanded", expanded);
    handle.setAttribute("aria-expanded", String(expanded));
    handle.setAttribute("aria-label", expanded ? "Collapse route details" : "Expand route details");
    root.requestAnimationFrame(() => renderer.render());
  }

  function focusUserPin() {
    const userId = engine.NODES[mapState.userNodeId] ? mapState.userNodeId : "A";
    mapState.userNodeId = userId;
    engine.state.safeStopUserNodeId = userId;
    const node = engine.NODES[userId];
    const point = {
      x: mapState.baseX + node.x * mapState.baseScale * mapState.zoom + mapState.panX,
      y: mapState.baseY + node.y * mapState.baseScale * mapState.zoom + mapState.panY
    };
    const targetX = mapState.viewRect.x + mapState.viewRect.width / 2;
    const targetY = mapState.viewRect.y + mapState.viewRect.height * 0.55;
    mapState.panX += targetX - point.x;
    mapState.panY += targetY - point.y;
    renderer.setVoronoi(true);
    updatePeekHeader();
    renderer.render();
  }

  function enterSafeStop() {
    root.dispatchEvent(new root.CustomEvent("safepath:trigger-sos"));
  }

  function resetRoad(edge) {
    const original = engine.ORIGINAL_EDGES.find((item) => item.id === edge.id);
    if (!original) return;
    Object.assign(edge, original, { blocked: false });
    delete engine.state.incidentHistory[edge.id];
    refreshViews();
    if (root.SafePathApi) root.SafePathApi.syncEdge(edge, { reset_incidents: true });
    persistLocalState();
  }

  function resetAllState() {
    navigationActive = false;
    navigationPaused = false;
    navigationRoute = null;
    if (navigationBanner) navigationBanner.hidden = true;
    if (routeChoiceFlow) routeChoiceFlow.hidden = false;
    if (navigationActions) navigationActions.hidden = true;
    shell.classList.remove("navigation-active");
    dispatchNavigationEvent("safepath:navigation-end");
    engine.reset();
    engine.setAlpha(0.3);
    mapState.startNodeId = "S";
    mapState.destinationId = "D";
    mapState.userNodeId = "A";
    mapState.selectedEdgeId = null;
    mapState.mode = "routes";
    mapState.showVoronoi = false;
    HAVEN_RESET();
    routeTab.click();
    setSheetExpanded(false);
    renderer.resetView();
    updatePlanner();
    if (root.SafePathApi) root.SafePathApi.resetDemo();
  }

  function HAVEN_RESET() {
    renderer.resetHavenStatus();
  }

  function handleHandleClick(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (ignoreNextHandleClick) {
      ignoreNextHandleClick = false;
      return;
    }
    setSheetExpanded(!sheet.classList.contains("is-expanded"));
  }

  function handlePointerDown(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.button !== undefined && event.button !== 0) return;
    handlePointer = {
      id: event.pointerId,
      startY: event.clientY,
      currentY: event.clientY,
      startHeight: sheet.getBoundingClientRect().height,
      moved: false
    };
    handle.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event) {
    event.stopImmediatePropagation();
    if (!handlePointer || handlePointer.id !== event.pointerId) return;
    handlePointer.currentY = event.clientY;
    const delta = event.clientY - handlePointer.startY;
    if (!handlePointer.moved && Math.abs(delta) > 5) handlePointer.moved = true;
    if (!handlePointer.moved) return;
    const peekHeight = 175;
    const expandedHeight = Math.round(shell.clientHeight * 0.62);
    const nextHeight = Math.max(peekHeight, Math.min(expandedHeight, handlePointer.startHeight - delta));
    sheet.classList.add("is-dragging");
    sheet.style.height = `${nextHeight}px`;
  }

  function handlePointerUp(event) {
    event.stopImmediatePropagation();
    if (!handlePointer || handlePointer.id !== event.pointerId) return;
    const drag = handlePointer;
    handlePointer = null;
    if (!drag.moved) return;

    const delta = drag.currentY - drag.startY;
    const currentHeight = sheet.getBoundingClientRect().height;
    const midpoint = (175 + Math.round(shell.clientHeight * 0.62)) / 2;
    const expanded = Math.abs(delta) > 24 ? delta < 0 : currentHeight > midpoint;
    ignoreNextHandleClick = true;
    root.setTimeout(() => {
      ignoreNextHandleClick = false;
    }, 0);
    setSheetExpanded(expanded);
  }

  function updateAfterTabChange(event) {
    updatePlanner();
    if (event.currentTarget === safeStopTab) root.setTimeout(focusUserPin, 250);
  }

  function syncAfterMapTap() {
    if (mapState.mode === "routes") updatePlanner();
    persistLocalState();
  }

  buildPlannerPanel();
  createPeekHeader();
  updatePlanner();
  renderInspector();
  setSheetExpanded(false);

  // Part 2 already registered bubble-phase handlers; capture this handle first
  // so one gesture is handled only once by the snapping controller.
  handle.addEventListener("click", handleHandleClick, true);
  handle.addEventListener("pointerdown", handlePointerDown, true);
  handle.addEventListener("pointermove", handlePointerMove, true);
  handle.addEventListener("pointerup", handlePointerUp, true);
  handle.addEventListener("pointercancel", () => {
    handlePointer = null;
    sheet.classList.remove("is-dragging");
    sheet.style.removeProperty("height");
  }, true);

  safeStopButton.removeAttribute("aria-haspopup");
  safeStopButton.removeAttribute("aria-controls");
  safeStopButton.addEventListener("click", enterSafeStop);
  issueModalElement.addEventListener("click", (event) => {
    if (event.target === issueModalElement) closeIssueSheet();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && issueModalElement && !issueModalElement.hidden) closeIssueSheet();
  });
  root.addEventListener("safepath:walk-state", (event) => {
    if (navigationActive) updateNavigationBanner(event.detail || {});
  });
  [routeTab, safeStopTab, document.getElementById("tab-companion"), modelTab].forEach((tab) => {
    tab.addEventListener("click", updateAfterTabChange);
  });
  canvas.addEventListener("pointerup", syncAfterMapTap);
  root.addEventListener("safepath:road-selected", (event) => {
    mapState.selectedEdgeId = event.detail.edgeId;
    setSheetExpanded(true);
    updatePlanner();
    updatePeekHeader();
  });
  root.addEventListener("safepath:time-change", () => {
    updatePlanner();
    renderer.render();
  });
  root.addEventListener("safepath:remote-state", () => {
    updatePlanner();
    renderInspector();
  });
  root.addEventListener("safepath:reset-all", resetAllState);

  const initialRender = renderer.render.bind(renderer);
  renderer.render = function () {
    initialRender();
    updatePeekHeader();
    if (navigationActive) updateNavigationBanner();
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

/* SafePath+ Part 4: Safe-Stop, route math, demo controls, and initialization. */
(function (root) {
  const engine = root.SafePathEngine;
  if (!engine || !root.document || !engine.mapRenderer) return;

  function displayStoredRouteName(value) {
    const stored = typeof value === "string" ? value : "";
    const codes = stored.replace(/→/g, "-");
    const labels = {
      "S-A-D": "Canal shortcut",
      "S-B-D": "Coaching Road",
      "S-C-E-D": "Main Road via GT Road"
    };
    if (labels[codes]) return labels[codes];
    return /^[A-Z](?:-[A-Z])+$/.test(codes) ? "Saved journey" : stored || "journey";
  }

  const document = root.document;
  const renderer = engine.mapRenderer;
  const mapState = renderer.state;
  const safePanel = document.getElementById("panel-safestop");
  const mathPanel = document.getElementById("panel-math");
  const companionPanel = document.getElementById("panel-companion");
  const shell = document.getElementById("app-shell");
  const sheet = document.getElementById("bottom-sheet");
  const canvas = document.getElementById("map-canvas");
  const modal = document.getElementById("sos-modal");
  const checkinModal = document.getElementById("checkin-modal");
  const mapDeviationAlert = document.getElementById("map-deviation-alert");
  const stage = document.querySelector(".preview-stage");
  const previewToggle = document.getElementById("preview-toggle");
  const timeButtons = Array.from(document.querySelectorAll(".time-slot-button"));
  const timeContext = document.getElementById("time-context");
  const SVG_NAMESPACE = document.querySelector(".brand-mark").namespaceURI;
  const weightKeys = ["wL", "wA", "wI", "wN", "wP"];
  const weightLabels = [
    { key: "wL", label: "Lighting deficiency (wL)" },
    { key: "wA", label: "Low pedestrian activity (wA)" },
    { key: "wI", label: "Road isolation (wI)" },
    { key: "wN", label: "Nearby public places (wN)" },
    { key: "wP", label: "Historical incidents (wP)" }
  ];
  const routeDefinitions = [
    { name: "Shortcut", nodes: ["S", "A", "D"], edgeIds: ["S-A", "A-D"] },
    { name: "Balanced", nodes: ["S", "B", "D"], edgeIds: ["S-B", "B-D"] },
    { name: "Main Road", nodes: ["S", "C", "E", "D"], edgeIds: ["S-C", "C-E", "E-D"] }
  ];
  const HELPLINES = [
    { label: "All-in-One Emergency · 24×7", number: "112", numbers: ["112"] },
    { label: "UP Women Power Line", number: "1090", numbers: ["1090"] },
    { label: "Women Helpline India · 24×7", number: "181", numbers: ["181"] },
    { label: "Ambulance", number: "108 / 102", numbers: ["108", "102"] },
    { label: "Fire Brigade", number: "101", numbers: ["101"] },
    { label: "Child Helpline", number: "1098", numbers: ["1098"] }
  ];
  const havenNodes = Object.values(engine.NODES).filter((node) => node.kind === "haven");
  const graphNodes = Object.values(engine.NODES).filter((node) => node.kind !== "haven");
  let safeLocationSelect;
  let havenList;
  let zoneSwitch;
  let comparisonList;
  let sensitivityChart;
  let modelAlphaSlider;
  let modelAlphaReadout;
  let modelTimeReadout;
  let modelIncidentReadout;
  let latestIncidentLog = "";
  let havenMathTable;
  let weightSliders = Object.create(null);
  let weightOutputs = Object.create(null);
  let weightTotalOutput;
  let lastRenderSignature = "";
  let restoreFocusTarget = null;
  let initialized = false;
  let trustedContacts = [];
  let companionRefs = {};
  const companionState = {
    sharing: false,
    tripSummary: "",
    walkActive: false,
    walkPaused: false,
    walkProgress: 0,
    walkPoint: null,
    walkFrame: 0,
    walkLastFrame: 0,
    routeKey: "",
    deviationThreshold: 60,
    deviationMeters: 0,
    deviationVisible: false,
    deviationAcknowledged: false,
    longJourneyThreshold: 9,
    checkinCountdown: 20,
    checkinInterval: 0
  };

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatRisk(value, digits) {
    const precision = digits === undefined ? 3 : digits;
    const scale = 10 ** precision;
    return (Math.round((value + Number.EPSILON) * scale) / scale).toFixed(precision);
  }

  function makeButton(text, className) {
    const button = makeElement("button", className, text);
    button.type = "button";
    return button;
  }

  function makeSwitch(checked, label, onChange, className) {
    const button = makeButton("", `toggle-switch${checked ? " is-on" : ""}${className ? ` ${className}` : ""}`);
    button.appendChild(document.createElement("span"));
    button.setAttribute("role", "switch");
    button.setAttribute("aria-checked", String(checked));
    button.setAttribute("aria-label", label);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onChange(!button.classList.contains("is-on"));
    });
    return button;
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    root.clearTimeout(showToast.timer);
    showToast.timer = root.setTimeout(() => {
      toast.hidden = true;
    }, 2300);
  }

  function getRankedHavens(userNodeId) {
    return renderer.rankSafeHavens(userNodeId);
  }

  function getTopOpenHaven(userNodeId) {
    return getRankedHavens(userNodeId).find((haven) =>
      haven.open && Number.isFinite(haven.T_walk) && haven.SafeScore > 0) || null;
  }

  function buildSafeStopPanel() {
    safePanel.replaceChildren();
    const body = makeElement("div", "safe-stop-body");
    body.appendChild(makeElement("h2", "safe-stop-heading", "Nearest open safe places"));

    const locationField = makeElement("label", "safe-location-field");
    locationField.appendChild(makeElement("span", "", "Your current location"));
    safeLocationSelect = makeElement("select");
    safeLocationSelect.id = "safe-current-location";
    safeLocationSelect.setAttribute("aria-label", "Your current location");
    graphNodes.forEach((node) => {
      const option = makeElement("option", "", node.name);
      option.value = node.id;
      safeLocationSelect.appendChild(option);
    });
    safeLocationSelect.value = mapState.userNodeId;
    safeLocationSelect.addEventListener("change", () => {
      mapState.userNodeId = safeLocationSelect.value;
      mapState.previewHavenId = null;
      engine.state.safeStopUserNodeId = mapState.userNodeId;
      renderer.render();
      refreshDynamicViews(true);
      if (root.SafePathApi) root.SafePathApi.persistLocal();
    });
    locationField.appendChild(safeLocationSelect);

    const zonesRow = makeElement("div", "safe-zones-toggle");
    const zonesLabel = makeElement("strong", "", "Show coverage areas");
    zoneSwitch = makeSwitch(mapState.showVoronoi, "Show coverage areas", (enabled) => {
      renderer.setVoronoi(enabled);
      updateSwitch(zoneSwitch, enabled, "Show coverage areas");
      refreshDynamicViews(true);
    });
    zonesRow.append(zonesLabel, zoneSwitch);

    havenList = makeElement("div", "haven-ranking-list");
    havenList.setAttribute("aria-label", "Nearby safe places ranked by walking time");
    const trigger = makeButton("Emergency SOS", "button full-width sos-trigger");
    trigger.addEventListener("click", openSosModal);
    const disclaimer = makeElement("p", "safe-stop-disclaimer",
      "Opening hours can change. Call 112 directly in an emergency.");
    body.append(locationField, zonesRow, havenList, trigger, disclaimer);
    safePanel.replaceChildren(body);
    renderSafeHavenRows();
  }

  function updateSwitch(button, checked, label) {
    button.classList.toggle("is-on", checked);
    button.setAttribute("aria-checked", String(checked));
    button.setAttribute("aria-label", label);
  }

  function havenGlyphSvg(type) {
    const glyphs = {
      Metro: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 17V7a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v10H6Zm0 0-2 3m14-3 2 3M9 8h6m-6 4h6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      Pharmacy: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 4v16M4 12h16" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
      Hospital: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 20V5h14v15M9 20v-5h6v5M12 8v5m-2.5-2.5h5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      "Fuel Pump": '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 20V5h9v15M4 20h12m-9-12h5m4-1 3 2v6a2 2 0 0 0 4 0v-6l-2-2m-1 7h1" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    };
    return glyphs[type] || "";
  }

  function renderSafeHavenRows() {
    if (!havenList) return;
    const ranked = getRankedHavens(mapState.userNodeId);
    const topOpenHaven = getTopOpenHaven(mapState.userNodeId);
    havenList.replaceChildren();
    ranked.forEach((haven) => {
      const isTop = haven.open && Number.isFinite(haven.T_walk) && haven.SafeScore > 0 &&
        topOpenHaven && topOpenHaven.id === haven.id;
      const row = makeElement("article", "haven-ranking-row");
      row.tabIndex = 0;
      row.setAttribute("aria-label", `Preview route to ${haven.name}`);
      row.classList.toggle("is-top-haven", isTop);
      row.classList.toggle("is-previewing", mapState.previewHavenId === haven.id);

      const badge = makeElement("span", `haven-icon${haven.open ? "" : " is-closed"}`);
      badge.innerHTML = havenGlyphSvg(haven.type);
      const copy = makeElement("span", "haven-ranking-copy");
      copy.appendChild(makeElement("strong", "", haven.name));
      copy.appendChild(makeElement("small", "",
        `${haven.type} · ${haven.open ? "Open now" : "Closed"} · ${haven.T_walk} min walk`));
      const metadata = makeElement("span", "haven-ranking-meta");
      metadata.appendChild(makeElement("span", "",
        haven.type === "Hospital" || haven.type === "Metro"
          ? "Staffed & lit" : haven.C >= 0.8 ? "High confidence" : "Nearby support"));
      copy.appendChild(metadata);
      const openSwitch = makeSwitch(haven.open, `${haven.open ? "Close" : "Open"} ${haven.name}`, (open) => {
        renderer.setHavenOpen(haven.id, open);
        if (!open && mapState.previewHavenId === haven.id) mapState.previewHavenId = null;
        refreshDynamicViews(true);
        if (root.SafePathApi) root.SafePathApi.syncHaven(haven.id, open);
        showToast(`${haven.name} marked ${open ? "open" : "closed"}`);
      }, "haven-ranking-toggle");
      row.append(badge, copy, openSwitch);
      row.addEventListener("click", () => previewHaven(haven));
      row.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        previewHaven(haven);
      });
      havenList.appendChild(row);
    });
  }

  function previewHaven(haven) {
    if (!haven.open || !Number.isFinite(haven.T_walk)) {
      showToast(`${haven.name} is not available for routing`);
      return;
    }
    mapState.previewHavenId = haven.id;
    renderer.render();
    refreshDynamicViews(true);
  }

  function updateSafePeek() {
    if (mapState.mode !== "safeStop") return;
    const heading = sheet.querySelector(".route-peek-title");
    const time = sheet.querySelector(".route-peek-time");
    const safety = sheet.querySelector(".route-peek-safety");
    const scoreTrack = sheet.querySelector(".route-peek-score-track");
    const pill = sheet.querySelector(".route-peek-pill");
    if (!heading || !time || !safety || !scoreTrack || !pill) return;

    const haven = getTopOpenHaven(mapState.userNodeId);
    if (!haven) {
      heading.textContent = "No open safe place nearby";
      time.textContent = "No walking route available";
      safety.textContent = "Review access";
      scoreTrack.hidden = true;
      pill.textContent = "Review haven access";
      return;
    }
    heading.textContent = `Nearest open place · ${haven.name}`;
    time.textContent = `Walking ${haven.T_walk} min`;
    safety.textContent = "Open now";
    scoreTrack.hidden = true;
    pill.textContent = haven.type === "Hospital" || haven.type === "Metro"
      ? "Staffed & lit" : "Nearby support";
  }

  function currentLocationNode() {
    if (mapState.mode === "safeStop") {
      return engine.NODES[mapState.userNodeId] || engine.NODES.A;
    }
    if (!companionState.walkPoint) return engine.NODES[mapState.startNodeId] || engine.NODES.S;
    return graphNodes.reduce((nearest, node) => {
      if (!nearest) return node;
      const currentDistance = Math.hypot(
        companionState.walkPoint.x - nearest.x,
        companionState.walkPoint.y - nearest.y
      );
      const nextDistance = Math.hypot(
        companionState.walkPoint.x - node.x,
        companionState.walkPoint.y - node.y
      );
      return nextDistance < currentDistance ? node : nearest;
    }, null);
  }

  function timeSlotLabel(timeSlot) {
    return ({ "5pm": "5 PM · Market", "10pm": "10 PM · Closing", "1am": "1 AM · Isolated" })[timeSlot];
  }

  function openSosModal() {
    if (companionState.walkActive && !companionState.walkPaused) pauseWalk();
    const currentNode = currentLocationNode();
    const haven = getTopOpenHaven(mapState.mode === "safeStop" ? mapState.userNodeId : currentNode.id);
    const card = modal.querySelector(".modal-card");
    restoreFocusTarget = document.activeElement;
    card.replaceChildren();
    const icon = makeElement("span", "modal-icon");
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 7v5M12 16h.01M10.2 3.8 2.9 17a2 2 0 0 0 1.75 3h14.7a2 2 0 0 0 1.75-3l-7.3-13.2a2 2 0 0 0-3.6 0Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    card.appendChild(icon);
    card.appendChild(makeElement("h2", "", "Emergency SOS"));
    card.querySelector("h2").id = "sos-title";
    card.setAttribute("aria-labelledby", "sos-title");

    const details = makeElement("div", "sos-sim-details");
    const current = makeElement("p");
    current.append(makeElement("strong", "", "Current location"),
      makeElement("span", "", currentNode ? currentNode.name : "Unavailable"));
    const destination = makeElement("p");
    destination.append(makeElement("strong", "", "Recommended haven"),
      makeElement("span", "", haven ? `${haven.name} · ${haven.type}` : "No open haven available"));
    const eta = makeElement("p");
    eta.append(makeElement("strong", "", "Walking ETA"),
      makeElement("span", "", haven ? `${haven.T_walk} min` : "Unavailable"));
    const activeTime = makeElement("p");
    activeTime.append(makeElement("strong", "", "Active time"),
      makeElement("span", "", timeSlotLabel(engine.state.activeTime)));
    const contact = makeElement("p");
    contact.append(makeElement("strong", "", "Notification status"),
      makeElement("span", "", "Not sent"));
    details.append(current, activeTime, destination, eta, contact);
    card.appendChild(details);
    card.appendChild(makeElement("p", "sos-sim-note",
      "Simulated dispatch — tap 112 to call emergency services directly."));

    const quickDial = makeElement("div", "sos-quick-dial");
    HELPLINES.forEach((line) => {
      line.numbers.forEach((number) => {
        const dial = makeElement("a", "button button-outline sos-dial-link", `Call ${number}`);
        dial.href = `tel:${number}`;
        dial.setAttribute("aria-label", `Call ${line.label}: ${number}`);
        quickDial.appendChild(dial);
      });
    });
    card.appendChild(quickDial);

    const contactList = makeElement("ul", "sos-contact-list");
    trustedContacts.forEach((trustedContact) => {
      const item = makeElement("li", "", `${trustedContact.name || "Trusted contact"} · ${
        trustedContact.phone ? "notification not sent" : "no phone number saved"
      }`);
      contactList.appendChild(item);
    });
    if (!trustedContacts.length) {
      contactList.appendChild(makeElement("li", "", "No trusted contacts are configured."));
    }
    card.appendChild(contactList);

    const close = makeButton("Close", "button button-quiet full-width");
    close.addEventListener("click", closeSosModal);
    card.appendChild(close);
    modal.hidden = false;
    close.focus();
    renderer.render();
  }

  function closeSosModal() {
    modal.hidden = true;
    renderer.render();
    if (restoreFocusTarget && typeof restoreFocusTarget.focus === "function") {
      restoreFocusTarget.focus({ preventScroll: true });
    }
  }

  function getCompanionRoute() {
    return engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha);
  }

  function routeSegments(route) {
    if (!route || route.pathNodes.length < 2) return [];
    const points = engine.getPathPolyline(route.pathEdges, route.pathNodes);
    return points.slice(1).map((end, index) => {
      const start = points[index];
      return {
        start,
        end,
        dx: end.x - start.x,
        dy: end.y - start.y,
        length: Math.hypot(end.x - start.x, end.y - start.y)
      };
    }).filter((segment) => segment.length > 0);
  }

  function routePointAt(route, progress) {
    const segments = routeSegments(route);
    if (!segments.length) {
      const node = route && route.pathNodes.length ? engine.NODES[route.pathNodes[0]] : engine.NODES.S;
      return { x: node.x, y: node.y, dx: 0, dy: 0 };
    }
    const totalLength = segments.reduce((sum, segment) => sum + segment.length, 0);
    let remaining = Math.max(0, Math.min(1, progress)) * totalLength;
    for (const segment of segments) {
      if (remaining <= segment.length) {
        const ratio = remaining / segment.length;
        return {
          x: segment.start.x + segment.dx * ratio,
          y: segment.start.y + segment.dy * ratio,
          dx: segment.dx,
          dy: segment.dy
        };
      }
      remaining -= segment.length;
    }
    const last = segments[segments.length - 1];
    return { x: last.end.x, y: last.end.y, dx: last.dx, dy: last.dy };
  }

  function distanceFromRoute(point, route) {
    if (!route || route.pathNodes.length < 2) return Infinity;
    return engine.pointToPolylineDistMeters(
      point.x, point.y,
      engine.getPathPolyline(route.pathEdges, route.pathNodes),
      1.6
    );
  }

  function updateDeviation(point, route) {
    companionState.walkPoint = { x: point.x, y: point.y };
    companionState.deviationMeters = distanceFromRoute(point, route);
    if (!engine.isDeviationBeyondThreshold(
      companionState.deviationMeters, companionState.deviationThreshold
    )) {
      companionState.deviationVisible = false;
      companionState.deviationAcknowledged = false;
    } else if (!companionState.deviationAcknowledged) {
      companionState.deviationVisible = true;
    }
    renderer.setWalkerPoint(point);
    renderDeviationAlert();
    updateCompanionReadouts(route);
    announceWalkState();
  }

  function announceWalkState() {
    root.dispatchEvent(new root.CustomEvent("safepath:walk-state", {
      detail: {
        walking: companionState.walkActive,
        paused: companionState.walkPaused,
        progress: companionState.walkProgress,
        pathNodes: getCompanionRoute().pathNodes
      }
    }));
  }

  function renderDeviationAlert() {
    const visible = companionState.deviationVisible && !companionState.deviationAcknowledged;
    const rounded = Math.round(companionState.deviationMeters);
    const message = `Deviation Alert · ${rounded} m off-route (threshold ${companionState.deviationThreshold} m)`;
    if (companionRefs.alertMessage) companionRefs.alertMessage.textContent = message;
    if (companionRefs.mapAlertMessage) companionRefs.mapAlertMessage.textContent = message;
    if (companionRefs.companionAlert) companionRefs.companionAlert.hidden = !visible;
    if (mapDeviationAlert) mapDeviationAlert.hidden = !visible;
    shell.classList.toggle("is-deviating", visible);
  }

  function addDeviationActions(container) {
    const actions = makeElement("div", "deviation-actions");
    const okay = makeButton("I'm okay", "button button-outline");
    const reroute = makeButton("Reroute from nearest node", "button button-outline");
    const safeStop = makeButton("Open Safe-Stop SOS", "button button-outline");
    okay.addEventListener("click", acknowledgeDeviation);
    reroute.addEventListener("click", rerouteFromNearestNode);
    safeStop.addEventListener("click", openSafeStopSos);
    actions.append(okay, reroute, safeStop);
    container.appendChild(actions);
  }

  function acknowledgeDeviation() {
    companionState.deviationAcknowledged = true;
    companionState.deviationVisible = false;
    renderDeviationAlert();
    showToast("Acknowledged. Your route offset is still being monitored.");
  }

  function nearestGraphNode(point) {
    return graphNodes.reduce((nearest, node) => {
      if (!nearest) return node;
      const nearestDistance = Math.hypot(point.x - nearest.x, point.y - nearest.y);
      const candidateDistance = Math.hypot(point.x - node.x, point.y - node.y);
      return candidateDistance < nearestDistance ? node : nearest;
    }, null);
  }

  function rerouteFromNearestNode() {
    const nearest = nearestGraphNode(companionState.walkPoint || engine.NODES[mapState.startNodeId]);
    if (!nearest) {
      showToast("No nearby graph node is available for rerouting.");
      return;
    }
    const startSelect = document.getElementById("planner-start");
    if (startSelect) {
      startSelect.value = nearest.id;
      startSelect.dispatchEvent(new root.Event("change", { bubbles: true }));
    } else {
      mapState.startNodeId = nearest.id;
      renderer.render();
    }
    companionState.walkProgress = 0;
    companionState.routeKey = "";
    companionState.deviationAcknowledged = true;
    companionState.deviationVisible = false;
    updateDeviation({ x: nearest.x, y: nearest.y }, getCompanionRoute());
    showToast(`Route recalculated from ${nearest.name}.`);
  }

  function openSafeStopSos() {
    if (companionState.walkActive && !companionState.walkPaused) pauseWalk();
    const nearest = nearestGraphNode(companionState.walkPoint || engine.NODES[mapState.startNodeId]);
    if (nearest) {
      mapState.userNodeId = nearest.id;
      engine.state.safeStopUserNodeId = nearest.id;
    }
    document.getElementById("tab-safestop").click();
    openSosModal();
  }

  function startWalk() {
    const route = getCompanionRoute();
    if (!route.pathNodes.length || route.pathNodes.length < 2) {
      showToast("Choose a reachable route before starting the walk.");
      return;
    }
    const resuming = companionState.walkActive && companionState.walkPaused;
    if (!resuming) {
      companionState.walkProgress = 0;
      companionState.walkPoint = routePointAt(route, 0);
      companionState.checkinCountdown = 20;
    }
    companionState.routeKey = route.pathNodes.join("-");
    companionState.walkActive = true;
    companionState.walkPaused = false;
    companionState.walkLastFrame = 0;
    renderer.setWalking(true);
    if (companionState.walkPoint) updateDeviation(companionState.walkPoint, route);
    scheduleWalkFrame();
    startCheckinCountdown();
    updateWalkControls();
    announceWalkState();
  }

  function pauseWalk() {
    if (!companionState.walkActive) return;
    companionState.walkPaused = true;
    if (companionState.walkFrame) root.cancelAnimationFrame(companionState.walkFrame);
    companionState.walkFrame = 0;
    stopCheckinCountdown();
    updateWalkControls();
    updateCompanionReadouts(getCompanionRoute());
    announceWalkState();
  }

  function scheduleWalkFrame() {
    if (!companionState.walkActive || companionState.walkPaused || companionState.walkFrame) return;
    const tick = (time) => {
      companionState.walkFrame = 0;
      if (!companionState.walkActive || companionState.walkPaused) return;
      if (!companionState.walkLastFrame) companionState.walkLastFrame = time;
      const elapsed = Math.max(0, time - companionState.walkLastFrame);
      companionState.walkLastFrame = time;
      companionState.walkProgress = Math.min(1, companionState.walkProgress + elapsed / 45000);
      const route = getCompanionRoute();
      updateDeviation(routePointAt(route, companionState.walkProgress), route);
      if (companionState.walkProgress >= 1) {
        companionState.walkActive = false;
        companionState.walkPaused = false;
        renderer.setWalking(false);
        stopCheckinCountdown();
        updateWalkControls();
        announceWalkState();
        return;
      }
      companionState.walkFrame = root.requestAnimationFrame(tick);
    };
    companionState.walkFrame = root.requestAnimationFrame(tick);
  }

  function stopCheckinCountdown() {
    if (companionState.checkinInterval) root.clearInterval(companionState.checkinInterval);
    companionState.checkinInterval = 0;
  }

  function startCheckinCountdown() {
    stopCheckinCountdown();
    const route = getCompanionRoute();
    if (!route.pathNodes.length ||
        !engine.shouldTriggerCheckIn(route.totalTime, companionState.longJourneyThreshold)) {
      updateCompanionReadouts(route);
      return;
    }
    companionState.checkinInterval = root.setInterval(() => {
      companionState.checkinCountdown = Math.max(0, companionState.checkinCountdown - 1);
      updateCompanionReadouts(getCompanionRoute());
      if (companionState.checkinCountdown === 0) {
        stopCheckinCountdown();
        companionState.checkinCountdown = 20;
        openCheckinModal();
      }
    }, 1000);
  }

  function resetWalk() {
    companionState.walkActive = false;
    companionState.walkPaused = false;
    companionState.walkProgress = 0;
    companionState.walkPoint = null;
    companionState.deviationVisible = false;
    companionState.deviationAcknowledged = false;
    companionState.deviationMeters = 0;
    companionState.walkLastFrame = 0;
    companionState.routeKey = "";
    if (companionState.walkFrame) root.cancelAnimationFrame(companionState.walkFrame);
    companionState.walkFrame = 0;
    stopCheckinCountdown();
    renderer.setWalking(false);
    renderer.setWalkerPoint(null);
    renderDeviationAlert();
    updateWalkControls();
    updateCompanionReadouts(getCompanionRoute());
    announceWalkState();
  }

  function simulateDrift() {
    const route = getCompanionRoute();
    if (!route.pathNodes.length || route.pathNodes.length < 2) {
      showToast("Choose a reachable route before simulating a walk.");
      return;
    }
    if (!companionState.walkActive) {
      companionState.walkActive = true;
      companionState.walkProgress = 0.5;
    }
    companionState.walkPaused = true;
    if (companionState.walkFrame) root.cancelAnimationFrame(companionState.walkFrame);
    companionState.walkFrame = 0;
    stopCheckinCountdown();
    renderer.setWalking(true);
    const point = routePointAt(route, companionState.walkProgress);
    const length = Math.hypot(point.dx, point.dy);
    if (!length) {
      showToast("This route has no road segment to offset from.");
      return;
    }
    const offset = 95 / 1.6;
    const perpendicular = { x: -point.dy / length, y: point.dx / length };
    const candidates = [
      { x: point.x + perpendicular.x * offset, y: point.y + perpendicular.y * offset },
      { x: point.x - perpendicular.x * offset, y: point.y - perpendicular.y * offset }
    ];
    const drift = candidates.sort((left, right) =>
      distanceFromRoute(right, route) - distanceFromRoute(left, route))[0];
    updateDeviation(drift, route);
    updateWalkControls();
    announceWalkState();
  }

  function updateWalkControls() {
    if (!companionRefs.startWalk) return;
    companionRefs.startWalk.textContent = companionState.walkActive && companionState.walkPaused
      ? "Resume Walk" : companionState.walkActive ? "Walk in progress" : "Start Walk";
    companionRefs.startWalk.disabled = companionState.walkActive && !companionState.walkPaused;
    companionRefs.pauseWalk.disabled = !companionState.walkActive || companionState.walkPaused;
    companionRefs.simulateDrift.disabled = companionState.walkActive && !companionState.walkPaused;
  }

  function formatTripSummary(route) {
    const path = route.pathNodes;
    if (!path.length) return "No reachable route is available.";
    const start = engine.NODES[mapState.startNodeId];
    const destination = engine.NODES[mapState.destinationId];
    const safety = Math.max(0, Math.min(100, Math.round((1 - route.avgRisk) * 100)));
    const routeLabel = consumerRouteName(path);
    const hash = `#trip=${slugify(start.name)}-${slugify(destination.name)}&t=${engine.state.activeTime}`;
    return [
      `Origin: ${start.name}`,
      `Destination: ${destination.name}`,
      `Route: ${routeLabel}`,
      `ETA: ${route.totalTime} min`,
      `Safety rating: ${safety} / 100`,
      `Departure: ${timeSlotLabel(engine.state.activeTime)}`,
      `Journey reference: ${hash}`,
      "This summary stays on this device; no live location or message is sent."
    ].join("\n");
  }

  function consumerRouteName(path) {
    const key = path.join("-");
    const known = {
      "S-A-D": "Canal shortcut",
      "S-B-D": "Coaching Road",
      "S-C-E-D": "Main Road via GT Road"
    };
    if (known[key]) return known[key];
    if (path.length < 2) return "No route";
    const edge = engine.state.edges.find((candidate) =>
      (candidate.from === path[0] && candidate.to === path[1]) ||
      (candidate.to === path[0] && candidate.from === path[1]));
    return edge ? `Via ${edge.name}` : "Selected route";
  }

  function slugify(value) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function toggleLiveShare() {
    companionState.sharing = !companionState.sharing;
    companionState.tripSummary = formatTripSummary(getCompanionRoute());
    companionRefs.shareTrip.textContent = companionState.sharing
      ? "Stop Live Trip Share" : "Start Live Trip Share";
    companionRefs.shareTrip.setAttribute("aria-pressed", String(companionState.sharing));
    companionRefs.tripSummary.textContent = companionState.tripSummary;
    companionRefs.copySummary.disabled = !companionState.tripSummary;
    if (companionState.sharing) {
      if (root.SafePathApi) root.SafePathApi.recordTrip(companionState.tripSummary);
      showToast("Trip summary ready to copy.");
    } else {
      showToast("Live journey share stopped.");
    }
  }

  async function copyText(text, successMessage) {
    try {
      if (root.navigator.clipboard && typeof root.navigator.clipboard.writeText === "function") {
        await root.navigator.clipboard.writeText(text);
        showToast(successMessage);
        return true;
      }
    } catch (error) {
      console.info("Clipboard access unavailable; trying the local copy fallback.", error);
    }
    const fallback = makeElement("textarea", "clipboard-fallback");
    fallback.value = text;
    fallback.setAttribute("aria-hidden", "true");
    document.body.appendChild(fallback);
    fallback.focus();
    fallback.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch (error) {
      console.info("The local copy fallback was unavailable.", error);
    }
    fallback.remove();
    showToast(copied ? successMessage : "Copy unavailable — select the displayed text to copy.");
    return copied;
  }

  function saveTrustedContacts() {
    if (!root.SafePathApi) return;
    root.SafePathApi.setTrustedContacts(trustedContacts);
    trustedContacts = root.SafePathApi.getTrustedContacts();
  }

  function renderTrustedContacts() {
    const list = companionRefs.contactList;
    if (!list) return;
    list.replaceChildren();
    trustedContacts.forEach((trustedContact, index) => {
      const row = makeElement("div", "trusted-contact-row");
      const nameLabel = makeElement("label", "contact-field");
      nameLabel.appendChild(makeElement("span", "", "NAME"));
      const name = makeElement("input", "contact-input");
      name.type = "text";
      name.maxLength = 48;
      name.value = trustedContact.name;
      name.setAttribute("aria-label", `Trusted contact ${index + 1} name`);
      name.addEventListener("change", () => {
        trustedContacts[index].name = name.value.trim();
        saveTrustedContacts();
      });
      nameLabel.appendChild(name);

      const phoneLabel = makeElement("label", "contact-field");
      phoneLabel.appendChild(makeElement("span", "", "PHONE"));
      const phone = makeElement("input", "contact-input");
      phone.type = "tel";
      phone.maxLength = 40;
      phone.placeholder = "+91 XXXXX XXXXX";
      phone.value = trustedContact.phone;
      phone.setAttribute("aria-label", `Trusted contact ${index + 1} phone number`);
      phone.addEventListener("change", () => {
        trustedContacts[index].phone = phone.value.trim();
        saveTrustedContacts();
      });
      phoneLabel.appendChild(phone);

      const remove = makeButton("Remove", "button button-quiet contact-remove");
      remove.setAttribute("aria-label", `Remove ${trustedContact.name || "trusted contact"}`);
      remove.addEventListener("click", () => {
        trustedContacts.splice(index, 1);
        saveTrustedContacts();
        renderTrustedContacts();
      });
      row.append(nameLabel, phoneLabel, remove);
      list.appendChild(row);
    });
    companionRefs.addContact.disabled = trustedContacts.length >= 3;
    companionRefs.contactCount.textContent = `${trustedContacts.length}/3 contacts · saved on this device only`;
  }

  function renderCompanionHavens() {
    if (!companionRefs.havenStatusList) return;
    companionRefs.havenStatusList.replaceChildren();
    ["H3", "H1", "H2", "H4"].forEach((havenId) => {
      const haven = engine.NODES[havenId];
      const row = makeElement("div", "companion-haven-row");
      const open = renderer.isHavenOpen(havenId);
      row.append(
        makeElement("strong", "", haven.name),
        makeElement("span", open ? "haven-status-open" : "haven-status-closed", open ? "Open" : "Closed")
      );
      companionRefs.havenStatusList.appendChild(row);
    });
  }

  function renderCheckinHistory() {
    if (!companionRefs.checkinHistory) return;
    const history = root.SafePathApi ? root.SafePathApi.getCheckins() : [];
    companionRefs.checkinHistory.replaceChildren();
    history.slice(-3).reverse().forEach((entry) => {
      const status = entry.status === "safe_mid_journey" ? "Checked in safe"
        : entry.status === "arrived" ? "Arrived"
          : entry.status === "in_progress" ? "Journey in progress" : entry.status;
      const item = makeElement("li", "", `${status} · ${displayStoredRouteName(entry.route_name)} · ${
        new Date(entry.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      }`);
      companionRefs.checkinHistory.appendChild(item);
    });
    if (!history.length) {
      companionRefs.checkinHistory.appendChild(makeElement("li", "", "No check-ins logged yet."));
    }
  }

  function updateCompanionReadouts(route) {
    if (!companionRefs.offsetReadout) return;
    const distance = Number.isFinite(companionState.deviationMeters)
      ? Math.round(companionState.deviationMeters) : 0;
    companionRefs.offsetReadout.textContent =
      `Route offset: ${distance} m (threshold: ${companionState.deviationThreshold} m)`;
    const threshold = companionState.longJourneyThreshold;
    const required = route.pathNodes.length > 0 &&
      engine.shouldTriggerCheckIn(route.totalTime, threshold);
    companionRefs.checkinBadge.textContent = required
      ? "Check-in reminder active"
      : "Not needed for this route";
    companionRefs.countdown.textContent = required
      ? companionState.checkinInterval
        ? `Next check-in prompt in ${companionState.checkinCountdown}s`
        : companionState.walkPaused
          ? `Paused · ${companionState.checkinCountdown}s remaining`
          : companionState.walkActive
            ? `Next check-in prompt in ${companionState.checkinCountdown}s`
            : "Start a walk to begin check-in reminders."
      : "No check-in reminder needed for this route.";
    renderDeviationAlert();
  }

  function updateCompanion() {
    if (!companionRefs.offsetReadout) return;
    const route = getCompanionRoute();
    const routeKey = route.pathNodes.join("-");
    if (routeKey !== companionState.routeKey) {
      companionState.routeKey = routeKey;
      companionState.walkProgress = 0;
      if (companionState.walkActive) {
        companionState.walkPaused = true;
        if (companionState.walkFrame) root.cancelAnimationFrame(companionState.walkFrame);
        companionState.walkFrame = 0;
        stopCheckinCountdown();
      }
      companionState.walkPoint = companionState.walkPoint && route.pathNodes.length > 1
        ? routePointAt(route, 0) : null;
      if (companionState.walkPoint) renderer.setWalkerPoint(companionState.walkPoint);
    }
    if (companionState.sharing) {
      companionState.tripSummary = formatTripSummary(route);
      companionRefs.tripSummary.textContent = companionState.tripSummary;
    }
    renderCompanionHavens();
    updateCompanionReadouts(route);
    updateWalkControls();
  }

  function openCheckinModal() {
    const card = checkinModal.querySelector(".modal-card");
    restoreFocusTarget = document.activeElement;
    stopCheckinCountdown();
    card.replaceChildren();
    const title = makeElement("h2", "", "Mid-journey check-in — Are you safe?");
    title.id = "checkin-title";
    card.setAttribute("aria-labelledby", "checkin-title");
    card.appendChild(title);
    card.appendChild(makeElement("p", "checkin-modal-copy",
      "A gentle reminder to check that you are safe. No one is contacted."));
    const safe = makeButton("I'm safe (log check-in)", "button button-primary full-width");
    safe.addEventListener("click", () => {
      const route = getCompanionRoute();
      if (root.SafePathApi) {
        root.SafePathApi.recordCheckin({
          route_name: consumerRouteName(route.pathNodes),
          time_slot: engine.state.activeTime,
          status: "safe_mid_journey",
          note: ""
        });
      }
      renderCheckinHistory();
      companionState.checkinCountdown = 20;
      closeCheckinModal();
      updateCompanionReadouts(route);
      if (companionState.walkActive && !companionState.walkPaused) startCheckinCountdown();
      showToast("Check-in saved on this device.");
    });
    const help = makeButton("Need help → SOS", "button button-outline full-width");
    help.addEventListener("click", () => {
      closeCheckinModal();
      openSafeStopSos();
    });
    card.append(safe, help);
    checkinModal.hidden = false;
    safe.focus();
  }

  function closeCheckinModal() {
    checkinModal.hidden = true;
    if (restoreFocusTarget && typeof restoreFocusTarget.focus === "function") {
      restoreFocusTarget.focus({ preventScroll: true });
    }
    if (companionState.walkActive && !companionState.walkPaused) startCheckinCountdown();
  }

  function buildCompanionPanel() {
    companionPanel.replaceChildren();
    const body = makeElement("div", "companion-body");
    const sosCard = makeElement("section", "companion-card companion-sos-card");
    sosCard.append(
      makeElement("div", "companion-sos-copy", "For an immediate emergency, call 112 directly."),
    );
    const safetySos = makeButton("Emergency SOS", "button button-sos-primary full-width");
    safetySos.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 8v4m0 4h.01M10.3 3.8 2.9 17a2 2 0 0 0 1.75 3h14.7a2 2 0 0 0 1.75-3l-7.4-13.2a2 2 0 0 0-3.4 0Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Emergency SOS</span>';
    safetySos.addEventListener("click", openSosModal);
    sosCard.appendChild(safetySos);

    const contactsCard = makeElement("section", "companion-card");
    contactsCard.append(
      makeElement("h2", "companion-section-title", "Trusted contacts"),
      makeElement("p", "companion-copy", "Contact details stay on this device. No messages are sent.")
    );
    const contactCount = makeElement("small", "contact-count");
    const contactList = makeElement("div", "trusted-contact-list");
    const addContact = makeButton("Add trusted contact", "button button-outline full-width");
    addContact.id = "add-trusted-contact";
    addContact.addEventListener("click", () => {
      if (trustedContacts.length >= 3) return;
      trustedContacts.push({ name: "New contact", phone: "" });
      saveTrustedContacts();
      renderTrustedContacts();
    });
    contactsCard.append(contactCount, contactList, addContact);

    const shareCard = makeElement("section", "companion-card");
    shareCard.appendChild(makeElement("h2", "companion-section-title", "Live trip sharing"));
    const shareTrip = makeButton("Start Live Trip Share", "button button-outline full-width");
    shareTrip.id = "live-trip-share-toggle";
    shareTrip.setAttribute("aria-pressed", "false");
    shareTrip.addEventListener("click", toggleLiveShare);
    const tripSummary = makeElement("pre", "trip-summary", "Start sharing to generate a trip summary.");
    const copySummary = makeButton("Copy trip summary", "button button-outline full-width");
    copySummary.id = "copy-trip-summary";
    copySummary.disabled = true;
    copySummary.addEventListener("click", () => {
      if (companionState.tripSummary) copyText(companionState.tripSummary, "Trip summary copied.");
    });
    shareCard.append(shareTrip, tripSummary, copySummary,
      makeElement("small", "companion-footnote", "Copyable trip summary only; no live location is shared."));

    const walkCard = makeElement("section", "companion-card");
    walkCard.append(
      makeElement("h2", "companion-section-title", "Route deviation alerts"),
      makeElement("h3", "companion-subtitle", "Live walk simulation")
    );
    const offsetReadout = makeElement("output", "route-offset-readout", "Route offset: 0 m (threshold: 60 m)");
    const deviationSliderLabel = makeElement("label", "companion-slider-label");
    deviationSliderLabel.append(makeElement("span", "", "Deviation alert threshold"),
      makeElement("output", "deviation-threshold-value", "60 m"));
    const deviationSlider = makeElement("input", "range-input companion-range");
    deviationSlider.type = "range";
    deviationSlider.min = "30";
    deviationSlider.max = "120";
    deviationSlider.step = "5";
    deviationSlider.value = "60";
    deviationSlider.id = "deviation-threshold";
    deviationSlider.setAttribute("aria-label", "Route deviation alert threshold in meters");
    deviationSlider.addEventListener("input", () => {
      companionState.deviationThreshold = Number(deviationSlider.value);
      deviationSliderLabel.querySelector("output").textContent = `${deviationSlider.value} m`;
      const route = getCompanionRoute();
      if (companionState.walkPoint) updateDeviation(companionState.walkPoint, route);
      else updateCompanionReadouts(route);
    });
    deviationSliderLabel.appendChild(deviationSlider);
    const walkActions = makeElement("div", "companion-action-grid");
    const startWalkButton = makeButton("Start Walk", "button button-outline");
    startWalkButton.id = "walk-start";
    const pauseWalkButton = makeButton("Pause", "button button-outline");
    pauseWalkButton.id = "walk-pause";
    const driftButton = makeButton("Simulate Drift Off-Route", "button button-outline");
    driftButton.id = "walk-simulate-drift";
    const resetWalkButton = makeButton("Reset Walk", "button button-quiet");
    resetWalkButton.id = "walk-reset";
    startWalkButton.addEventListener("click", startWalk);
    pauseWalkButton.addEventListener("click", pauseWalk);
    driftButton.addEventListener("click", simulateDrift);
    resetWalkButton.addEventListener("click", resetWalk);
    walkActions.append(startWalkButton, pauseWalkButton, driftButton, resetWalkButton);
    const companionAlert = makeElement("section", "companion-deviation-alert");
    companionAlert.hidden = true;
    const alertMessage = makeElement("strong", "deviation-alert-message");
    companionAlert.appendChild(alertMessage);
    addDeviationActions(companionAlert);
    walkCard.append(offsetReadout, deviationSliderLabel, walkActions, companionAlert);

    const checkinCard = makeElement("section", "companion-card");
    checkinCard.appendChild(makeElement("h2", "companion-section-title", "Check-in reminders"));
    const checkinLabel = makeElement("label", "companion-slider-label");
    checkinLabel.append(makeElement("span", "", "Long-journey threshold"),
      makeElement("output", "checkin-threshold-value", "9 min"));
    const checkinSlider = makeElement("input", "range-input companion-range");
    checkinSlider.type = "range";
    checkinSlider.min = "5";
    checkinSlider.max = "20";
    checkinSlider.step = "1";
    checkinSlider.value = "9";
    checkinSlider.id = "long-journey-threshold";
    checkinSlider.setAttribute("aria-label", "Long-journey check-in threshold in minutes");
    checkinSlider.addEventListener("input", () => {
      companionState.longJourneyThreshold = Number(checkinSlider.value);
      checkinLabel.querySelector("output").textContent = `${checkinSlider.value} min`;
      stopCheckinCountdown();
      companionState.checkinCountdown = 20;
      if (companionState.walkActive && !companionState.walkPaused) startCheckinCountdown();
      updateCompanionReadouts(getCompanionRoute());
    });
    checkinLabel.appendChild(checkinSlider);
    const checkinBadge = makeElement("output", "checkin-status-badge", "Check-in active (11 min >= 9 min)");
    const countdown = makeElement("p", "checkin-countdown");
    const triggerCheckin = makeButton("Trigger check-in now", "button button-outline full-width");
    triggerCheckin.id = "trigger-checkin-now";
    triggerCheckin.addEventListener("click", openCheckinModal);
    const checkinHistory = makeElement("ul", "checkin-history");
    checkinCard.append(checkinLabel, checkinBadge, countdown, triggerCheckin,
      makeElement("h3", "companion-subtitle", "Recent check-ins"), checkinHistory);

    const helplineCard = makeElement("section", "companion-card");
    helplineCard.append(
      makeElement("h2", "companion-section-title", "Emergency services"),
      makeElement("p", "companion-copy", "Official India and Uttar Pradesh helpline numbers. Call links open your phone dialer.")
    );
    const helplineList = makeElement("div", "companion-helpline-list");
    HELPLINES.forEach((line) => {
      const row = makeElement("div", "companion-helpline-row");
      row.append(
        makeElement("span", "companion-helpline-name", line.label),
        makeElement("strong", "companion-helpline-number", line.number)
      );
      const actions = makeElement("span", "companion-helpline-actions");
      line.numbers.forEach((number) => {
        const dial = makeElement("a", "button button-outline helpline-action");
        dial.href = `tel:${number}`;
        dial.setAttribute("aria-label", `Call ${line.label}: ${number}`);
        dial.innerHTML = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7.2 3.5h2.9l1.4 4.1-2 1.5a14.8 14.8 0 0 0 5.4 5.4l1.5-2 4.1 1.4v2.9a2 2 0 0 1-2.2 2C10.7 18 6 13.3 5.2 5.7a2 2 0 0 1 2-2.2Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Call ${number}</span>`;
        const copy = makeButton(`Copy ${number}`, "button button-quiet helpline-action");
        copy.addEventListener("click", () => copyText(number, `${number} copied.`));
        actions.append(dial, copy);
      });
      row.appendChild(actions);
      helplineList.appendChild(row);
    });
    helplineCard.appendChild(helplineList);

    const havenCard = makeElement("section", "companion-card");
    havenCard.append(
      makeElement("h2", "companion-section-title", "Nearby safe havens"),
      makeElement("p", "companion-copy", "Open places nearby for the selected departure time.")
    );
    const havenStatusList = makeElement("div", "companion-haven-list");
    havenCard.appendChild(havenStatusList);

    body.append(sosCard, contactsCard, shareCard, walkCard, checkinCard, helplineCard, havenCard);
    companionPanel.replaceChildren(body);
    mapDeviationAlert.replaceChildren();
    const mapAlertMessage = makeElement("strong", "deviation-alert-message");
    mapDeviationAlert.appendChild(mapAlertMessage);
    addDeviationActions(mapDeviationAlert);

    companionRefs = {
      contactCount,
      contactList,
      addContact,
      shareTrip,
      tripSummary,
      copySummary,
      offsetReadout,
      deviationSlider,
      companionAlert,
      alertMessage,
      mapAlertMessage,
      startWalk: startWalkButton,
      pauseWalk: pauseWalkButton,
      simulateDrift: driftButton,
      checkinSlider,
      checkinBadge,
      countdown,
      checkinHistory,
      havenStatusList
    };
    trustedContacts = root.SafePathApi ? root.SafePathApi.getTrustedContacts() : [];
    renderTrustedContacts();
    updateCompanion();
    renderCheckinHistory();
  }

  function buildMathPanel() {
    mathPanel.replaceChildren();
    const body = makeElement("div", "math-body");
    const liveParameters = makeElement("section", "model-card model-parameters");
    liveParameters.appendChild(makeElement("h2", "model-section-title", "Section A · Live Parameters"));
    const timeRow = makeElement("div", "model-live-row");
    timeRow.append(
      makeElement("span", "", "Time profile"),
      modelTimeReadout = makeElement("strong", "model-time-profile")
    );
    const alphaHeader = makeElement("div", "model-live-row");
    alphaHeader.append(
      makeElement("label", "", "Route preference α"),
      modelAlphaReadout = makeElement("output", "model-alpha-readout")
    );
    modelAlphaSlider = makeElement("input", "range-input model-alpha");
    modelAlphaSlider.id = "model-alpha";
    modelAlphaSlider.type = "range";
    modelAlphaSlider.min = "0";
    modelAlphaSlider.max = "1";
    modelAlphaSlider.step = "0.05";
    modelAlphaSlider.setAttribute("aria-label", "Model route preference alpha");
    modelAlphaSlider.addEventListener("input", () => {
      engine.setAlpha(Number(modelAlphaSlider.value));
      renderer.render();
      refreshDynamicViews(true);
      if (root.SafePathApi) root.SafePathApi.persistLocal();
    });
    const resetData = makeButton("Reset all data", "button button-outline");
    resetData.id = "reset-all";
    resetData.addEventListener("click", () => {
      root.dispatchEvent(new root.CustomEvent("safepath:reset-all"));
    });
    liveParameters.append(timeRow, alphaHeader, modelAlphaSlider, resetData);
    body.appendChild(liveParameters);

    body.appendChild(makeElement("h2", "model-section-title", "Section B · Core Formulas"));
    const formulas = [
      ["ENVIRONMENTAL RISK", "R(e,t) = wL·L(e,t) + wA·A(e,t) + wI·I(e,t) + wN·N(e,t) + wP·P(e)", "Each normalized factor is a hazard score; larger values increase environmental risk."],
      ["TIME-OF-DAY MODIFIERS", "5 PM: L×0.15, A×0.25, I×0.30, N×0.25 · 10 PM: all ×1.00", "1 AM: L=min(1,1.15L+0.08), A=min(1,1.45A+0.22), I=min(1,1.45I+0.20), N=min(1,1.50N+0.25); P unchanged."],
      ["DIJKSTRA EDGE COST", "cα(e,t) = α·(t/11) + (1−α)·(t/11)·R(e,t)", "Additive edge cost minimized by Dijkstra across the street graph."],
      ["ROUTE-LEVEL REFERENCE", "W(path) = α·(T(path)/11) + (1−α)·Rpath; Rpath=Σ(t·R)/Σt", "The baseline table uses this route-level comparison; it is not the sum of Dijkstra edge costs."],
      ["BAYES' RULE", "Pnew = (0.85·P) / (0.85·P + 0.15·(1−P))", "Reported incidents update the selected street's incident probability."],
      ["SAFE-HAVEN RANKING", "SafeScore(h) = O(h)·C(h) / max(T_walk(u,h), 0.5)", "Voronoi regions assign map pixels to the nearest open haven; ranking uses network walking time."],
      ["ROUTE DEVIATION", "q=clamp(((p−a)·(b−a))/||b−a||²,0,1); d_perp=||p−(a+q(b−a))||·1.6 m/unit", "The closest-point projection is clamped to each segment's endpoints."]
    ];
    formulas.forEach(([label, formula, note]) => {
      const card = makeElement("section", "formula-compact");
      card.append(makeElement("span", "formula-label", label),
        makeElement("code", "", formula),
        makeElement("small", "", note));
      body.appendChild(card);
    });
    modelIncidentReadout = makeElement("p", "model-incident-log");
    modelIncidentReadout.id = "model-incident-log";
    body.appendChild(modelIncidentReadout);

    const weights = makeElement("section", "weight-controls");
    const header = makeElement("div", "weight-controls-head");
    header.appendChild(makeElement("strong", "", "Live normalized weights"));
    weightTotalOutput = makeElement("output", "weight-total");
    const resetWeights = makeButton("Reset weights", "reset-weights");
    resetWeights.id = "reset-weights";
    resetWeights.addEventListener("click", () => {
      engine.setWeights5(
        engine.DEFAULT_WEIGHTS5.wL,
        engine.DEFAULT_WEIGHTS5.wA,
        engine.DEFAULT_WEIGHTS5.wI,
        engine.DEFAULT_WEIGHTS5.wN,
        engine.DEFAULT_WEIGHTS5.wP
      );
      syncWeightControls();
      renderer.render();
      refreshDynamicViews(true);
      if (root.SafePathApi) root.SafePathApi.persistLocal();
    });
    header.append(weightTotalOutput, resetWeights);
    weights.appendChild(header);
    weightSliders = Object.create(null);
    weightOutputs = Object.create(null);
    weightLabels.forEach(({ key, label }) => {
      const wrapper = makeElement("label", "weight-slider");
      wrapper.htmlFor = `risk-${key}`;
      const title = makeElement("span", "weight-slider-label");
      title.appendChild(makeElement("span", "", label));
      const output = makeElement("output");
      title.appendChild(output);
      const slider = makeElement("input", "range-input");
      slider.id = `risk-${key.toLowerCase()}`;
      slider.type = "range";
      slider.min = "0";
      slider.max = "1";
      slider.step = "0.01";
      slider.setAttribute("aria-label", `${label} risk weight`);
      slider.addEventListener("input", () => changeWeight(key, Number(slider.value)));
      wrapper.append(title, slider);
      weights.appendChild(wrapper);
      weightSliders[key] = slider;
      weightOutputs[key] = output;
    });
    liveParameters.appendChild(weights);

    const sensitivity = makeElement("section", "sensitivity-card");
    const sensitivityHead = makeElement("div", "sensitivity-head");
    sensitivityHead.append(
      makeElement("strong", "", "Section C · Live SVG Sensitivity Chart"),
      makeElement("small", "", "Additive Dijkstra cost")
    );
    sensitivityChart = makeElement("div", "sensitivity-chart");
    sensitivity.append(sensitivityHead, sensitivityChart);
    body.appendChild(sensitivity);

    const comparison = makeElement("section", "slide-four-section");
    comparison.appendChild(makeElement("h2", "model-section-title", "Section D · Baseline Reference"));
    comparison.appendChild(buildSlideFourTable());
    comparisonList = makeElement("div", "route-comparison-list");
    comparisonList.setAttribute("aria-label", "Live route comparison");
    comparison.appendChild(makeElement("h3", "section-label", "Live route comparison"));
    comparison.appendChild(comparisonList);
    const havenMathCard = makeElement("section", "haven-math-card");
    havenMathCard.appendChild(makeElement("h3", "section-label", "Voronoi Haven Math Table"));
    havenMathTable = makeElement("div", "haven-math-table");
    havenMathCard.appendChild(havenMathTable);
    comparison.appendChild(havenMathCard);
    body.appendChild(comparison);
    mathPanel.appendChild(body);
    syncWeightControls();
    updateModelParameters();
    renderRouteComparisons();
    renderSensitivityChart();
    renderHavenMathTable();
  }

  function buildSlideFourTable() {
    const wrapper = makeElement("div", "slide-four-table-wrap");
    const table = makeElement("table", "slide-four-table");
    table.innerHTML =
      '<caption>10 PM Baseline — Exact PPT Slide 4 Values</caption>' +
      '<thead><tr><th scope="col">Metric</th><th scope="col">Shortcut</th><th scope="col">Main Road</th></tr></thead>' +
      '<tbody>' +
      '<tr><th scope="row">Time</th><td>8 min</td><td>11 min</td></tr>' +
      '<tr><th scope="row">Risk R</th><td>0.765</td><td>0.135</td></tr>' +
      '<tr><th scope="row">W at α = 1.0</th><td>0.727</td><td>1.000</td></tr>' +
      '<tr><th scope="row">W at α = 0.3</th><td>0.7537</td><td>0.3945</td></tr>' +
      '</tbody>';
    wrapper.appendChild(table);
    wrapper.appendChild(makeElement("p", "slide-four-note",
      "At α = 0.3 the main road wins: 3 minutes longer, 82.4% lower risk."));
    wrapper.appendChild(makeElement("p", "slide-four-footnote",
      "Route table shows exact route-level W = α·T̂ + (1−α)·R; map routing uses additive segment cost α·(t/11) + (1−α)·(t/11)·R(e) for optimal multi-edge Dijkstra."));
    return wrapper;
  }

  function changeWeight(key, value) {
    const current = engine.state.weights5;
    const others = weightKeys.filter((weightKey) => weightKey !== key);
    const otherTotal = others.reduce((sum, weightKey) => sum + current[weightKey], 0);
    const remainder = 1 - value;
    const next = { ...current, [key]: value };
    others.forEach((weightKey) => {
      next[weightKey] = otherTotal > 0
        ? remainder * current[weightKey] / otherTotal
        : remainder / others.length;
    });
    engine.setWeights5(next.wL, next.wA, next.wI, next.wN, next.wP);
    syncWeightControls();
    renderer.render();
    refreshDynamicViews(true);
    if (root.SafePathApi) root.SafePathApi.persistLocal();
  }

  function syncWeightControls() {
    if (!weightSliders.wL) return;
    weightKeys.forEach((key) => {
      const value = engine.state.weights5[key];
      weightSliders[key].value = String(value);
      weightSliders[key].style.setProperty("--range-value", `${value * 100}%`);
      weightOutputs[key].value = value.toFixed(2);
      weightOutputs[key].textContent = value.toFixed(2);
    });
    const total = weightKeys.reduce((sum, key) => sum + engine.state.weights5[key], 0);
    weightTotalOutput.value = `Σ ${total.toFixed(2)}`;
    weightTotalOutput.textContent = `Σ ${total.toFixed(2)}`;
  }

  function updateModelParameters() {
    if (!modelAlphaSlider) return;
    const slot = engine.state.activeTime;
    modelAlphaSlider.value = String(engine.state.alpha);
    modelAlphaSlider.style.setProperty("--range-value", `${engine.state.alpha * 100}%`);
    modelAlphaReadout.value = `α ${engine.state.alpha.toFixed(2)}`;
    modelAlphaReadout.textContent = `α ${engine.state.alpha.toFixed(2)}`;
    modelTimeReadout.textContent = `${slot.toUpperCase()} · ${engine.TIME_SLOTS[slot].label}`;

    const latest = [...engine.state.edges].reverse().map((edge) => {
      const reports = engine.state.incidentHistory[edge.id] || [];
      return reports.length ? { edge, report: reports[reports.length - 1] } : null;
    }).find(Boolean);
    modelIncidentReadout.textContent = latestIncidentLog || (latest
      ? `Latest report · ${latest.edge.name}: ${latest.report.prior.toFixed(3)} → ${latest.report.posterior.toFixed(3)}`
      : "Latest incident update: no streets have been reported yet.");
  }

  function renderHavenMathTable() {
    if (!havenMathTable) return;
    const table = makeElement("table", "model-data-table");
    const head = makeElement("thead");
    const header = makeElement("tr");
    ["Safe place", "O(h)", "C(h)", "T_walk", "SafeScore"].forEach((label) => {
      const cell = makeElement("th", "", label);
      cell.scope = "col";
      header.appendChild(cell);
    });
    head.appendChild(header);
    const body = makeElement("tbody");
    renderer.rankSafeHavens(mapState.userNodeId).forEach((haven) => {
      const row = makeElement("tr");
      [
        haven.name,
        haven.O.toFixed(2),
        haven.C.toFixed(2),
        Number.isFinite(haven.T_walk) ? `${haven.T_walk} min` : "Unavailable",
        haven.open ? haven.SafeScore.toFixed(3) : "Closed"
      ].forEach((value, index) => {
        row.appendChild(makeElement(index === 0 ? "th" : "td", "", value));
      });
      body.appendChild(row);
    });
    table.append(head, body);
    havenMathTable.replaceChildren(table);
  }

  function createSvgElement(tagName, attributes, text) {
    const element = document.createElementNS(SVG_NAMESPACE, tagName);
    Object.keys(attributes || {}).forEach((key) => element.setAttribute(key, attributes[key]));
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function renderSensitivityChart() {
    if (!sensitivityChart) return;
    const width = 320;
    const height = 184;
    const left = 36;
    const right = 10;
    const top = 13;
    const bottom = 27;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const svg = createSvgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `Additive route cost by alpha at ${engine.state.activeTime}`
    });
    svg.appendChild(createSvgElement("title", {}, `Route cost sensitivity at ${engine.state.activeTime}`));

    [0, 0.25, 0.5, 0.75, 1].forEach((value) => {
      const y = top + (1 - value) * plotHeight;
      svg.appendChild(createSvgElement("line", {
        x1: left, y1: y, x2: width - right, y2: y,
        stroke: "#E6EAED", "stroke-width": 1
      }));
      svg.appendChild(createSvgElement("text", {
        x: left - 6, y: y + 3, "text-anchor": "end",
        fill: "#64717B", "font-size": 9
      }, value.toFixed(value === 0 || value === 1 ? 0 : 2)));
    });

    [0, 0.25, 0.5, 0.75, 1].forEach((alpha) => {
      const x = left + alpha * plotWidth;
      svg.appendChild(createSvgElement("line", {
        x1: x, y1: top, x2: x, y2: top + plotHeight,
        stroke: "#F0F2F4", "stroke-width": 1
      }));
      svg.appendChild(createSvgElement("text", {
        x, y: height - 7, "text-anchor": "middle",
        fill: "#64717B", "font-size": 9
      }, alpha.toFixed(alpha === 0 || alpha === 1 ? 0 : 2)));
    });

    const colors = ["#B76E00", "#1A5F9E", "#18794E"];
    routeDefinitions.forEach((definition, index) => {
      const points = [];
      for (let step = 0; step <= 40; step += 1) {
        const alpha = step / 40;
        const metrics = routeMetrics(definition, alpha);
        if (!metrics) continue;
        const cost = Math.max(0, Math.min(1, metrics.cost));
        points.push(`${left + alpha * plotWidth},${top + (1 - cost) * plotHeight}`);
      }
      if (points.length > 1) {
        svg.appendChild(createSvgElement("polyline", {
          points: points.join(" "),
          fill: "none",
          stroke: colors[index],
          "stroke-width": 2.2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round"
        }));
      }
    });

    const markerX = left + engine.state.alpha * plotWidth;
    svg.appendChild(createSvgElement("line", {
      x1: markerX, y1: top - 2, x2: markerX, y2: top + plotHeight,
      stroke: "#46515C", "stroke-width": 1.2, "stroke-dasharray": "3 3"
    }));
    svg.appendChild(createSvgElement("text", {
      x: Math.max(left + 18, Math.min(width - right - 18, markerX)),
      y: top + 10,
      "text-anchor": "middle",
      fill: "#313941",
      "font-size": 9,
      "font-weight": 700
    }, `α ${engine.state.alpha.toFixed(2)}`));

    const legend = makeElement("div", "sensitivity-legend");
    ["Shortcut", "Balanced", "Main Road"].forEach((name, index) => {
      const item = makeElement("span");
      const line = makeElement("i");
      line.style.setProperty("--legend-color", colors[index]);
      item.append(line, document.createTextNode(name));
      legend.appendChild(item);
    });
    sensitivityChart.replaceChildren(svg, legend);
  }

  function routeMetrics(definition, alpha) {
    const edges = definition.edgeIds.map((id) => engine.state.edges.find((edge) => edge.id === id));
    if (edges.some((edge) => !edge || edge.blocked)) return null;
    const totalTime = edges.reduce((total, edge) => total + edge.time, 0);
    const avgRisk = totalTime > 0
      ? edges.reduce((total, edge) => total + edge.time * engine.computeRisk(edge), 0) / totalTime
      : 0;
    const selectedAlpha = alpha === undefined ? engine.state.alpha : alpha;
    const riskCost = edges.reduce((total, edge) =>
      total + edge.time / 11 * engine.computeRisk(edge), 0);
    return {
      totalTime,
      avgRisk,
      cost: selectedAlpha * (totalTime / 11) + (1 - selectedAlpha) * riskCost
    };
  }

  function renderRouteComparisons() {
    if (!comparisonList) return;
    const optimal = engine.runDijkstra("S", "D", engine.state.alpha);
    const optimalKey = optimal.pathNodes.join("-");
    comparisonList.replaceChildren();
    routeDefinitions.forEach((definition) => {
      const metrics = routeMetrics(definition);
      const card = makeElement("article", "route-comparison-card");
      if (metrics && optimalKey === definition.nodes.join("-")) card.classList.add("is-optimal");
      if (!metrics) card.classList.add("is-blocked");
      card.appendChild(makeElement("strong", "route-comparison-title", definition.name));
      card.appendChild(makeElement("span", "route-comparison-path", definition.nodes.join(" → ")));
      if (metrics) {
        const values = makeElement("span", "route-comparison-metrics");
        values.append(
          makeElement("span", "", `T ${metrics.totalTime} min`),
          makeElement("span", "", `R ${formatRisk(metrics.avgRisk)}`),
          makeElement("span", "", `W ${metrics.cost.toFixed(4)}`)
        );
        card.appendChild(values);
        if (optimalKey === definition.nodes.join("-")) {
          card.appendChild(makeElement("span", "route-comparison-badge", "Optimal"));
        }
      } else {
        card.appendChild(makeElement("span", "route-comparison-metrics", "Unavailable · road blocked"));
      }
      comparisonList.appendChild(card);
    });
  }

  function updateTimeControls() {
    const slot = engine.state.activeTime;
    const descriptions = {
      "5pm": "Busy, well-lit streets",
      "10pm": "Shops closing · fewer pedestrians",
      "1am": "Late night · isolated lanes"
    };
    timeButtons.forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.time === slot));
    });
    if (timeContext) {
      const metroClosed = slot === "1am" && !renderer.isHavenOpen("H1");
      timeContext.textContent = `${descriptions[slot]}${metroClosed ? " · Metro closed" : ""}`;
      timeContext.hidden = false;
    }
  }

  function renderSignature() {
    const open = havenNodes.map((haven) => [haven.id, renderer.isHavenOpen(haven.id)]);
    const edges = engine.state.edges.map((edge) =>
      [edge.id, edge.time, edge.L, edge.A, edge.I, edge.N, edge.F, edge.P, edge.reliableData, edge.blocked]);
    return JSON.stringify({
      mode: mapState.mode,
      user: mapState.userNodeId,
      preview: mapState.previewHavenId,
      alpha: engine.state.alpha,
      activeTime: engine.state.activeTime,
      weights: engine.state.weights5,
      open,
      edges
    });
  }

  function refreshDynamicViews(force) {
    updateTimeControls();
    const signature = renderSignature();
    if (!force && signature === lastRenderSignature) return;
    lastRenderSignature = signature;
    if (safeLocationSelect && safeLocationSelect.value !== mapState.userNodeId) {
      safeLocationSelect.value = mapState.userNodeId;
    }
    if (zoneSwitch) updateSwitch(zoneSwitch, mapState.showVoronoi, "Show coverage areas");
    renderSafeHavenRows();
    renderRouteComparisons();
    renderSensitivityChart();
    renderHavenMathTable();
    updateModelParameters();
    syncWeightControls();
    updateSafePeek();
    updateCompanion();
  }

  function togglePreviewMode() {
    const expanded = !stage.classList.contains("is-full-width");
    stage.classList.toggle("is-full-width", expanded);
    previewToggle.setAttribute("aria-pressed", String(expanded));
    previewToggle.textContent = expanded ? "Phone view" : "Full-width preview";
    root.requestAnimationFrame(() => renderer.render());
  }

  function handleModalKeydown(event) {
    if (event.key !== "Escape") return;
    if (!modal.hidden) closeSosModal();
    else if (!checkinModal.hidden) closeCheckinModal();
  }

  function init() {
    if (initialized) return;
    initialized = true;
    if (root.SafePathApi) root.SafePathApi.restoreLocal();
    buildSafeStopPanel();
    buildMathPanel();
    buildCompanionPanel();

    const baseRender = renderer.render.bind(renderer);
    renderer.render = function () {
      const result = baseRender();
      refreshDynamicViews(false);
      return result;
    };

    document.querySelector(".brand-lockup").addEventListener("click", (event) => {
      event.preventDefault();
      document.getElementById("tab-routes").click();
      renderer.resetView();
    });
    previewToggle.addEventListener("click", togglePreviewMode);
    timeButtons.forEach((button) => {
      button.addEventListener("click", () => {
        renderer.setActiveTime(button.dataset.time);
        root.dispatchEvent(new root.CustomEvent("safepath:time-change"));
        refreshDynamicViews(true);
        if (root.SafePathApi) root.SafePathApi.persistLocal();
      });
    });
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeSosModal();
    });
    checkinModal.addEventListener("click", (event) => {
      if (event.target === checkinModal) closeCheckinModal();
    });
    root.addEventListener("keydown", handleModalKeydown);
    root.addEventListener("safepath:incident-reported", (event) => {
      const { edgeName, report } = event.detail || {};
      if (!edgeName || !report) return;
      latestIncidentLog = `Latest report · ${edgeName}: ${report.prior.toFixed(3)} → ${report.posterior.toFixed(3)}`;
      if (modelIncidentReadout) modelIncidentReadout.textContent = latestIncidentLog;
    });
    root.addEventListener("safepath:trigger-sos", () => {
      document.getElementById("tab-safestop").click();
      openSosModal();
    });
    root.addEventListener("safepath:off-route-tap", (event) => {
      if (!companionState.walkActive || !event.detail) return;
      if (!companionState.walkPaused) pauseWalk();
      updateDeviation(event.detail, getCompanionRoute());
    });
    root.addEventListener("safepath:navigation-start", () => startWalk());
    root.addEventListener("safepath:navigation-pause", () => pauseWalk());
    root.addEventListener("safepath:navigation-resume", () => startWalk());
    root.addEventListener("safepath:navigation-drift", () => {
      if (!companionState.walkActive) startWalk();
      simulateDrift();
    });
    root.addEventListener("safepath:navigation-end", () => resetWalk());
    root.addEventListener("safepath:navigation-safe-stop", () => {
      if (companionState.walkActive && !companionState.walkPaused) pauseWalk();
      const nearest = nearestGraphNode(companionState.walkPoint || engine.NODES[mapState.startNodeId]);
      if (nearest) {
        mapState.userNodeId = nearest.id;
        engine.state.safeStopUserNodeId = nearest.id;
      }
      document.getElementById("tab-safestop").click();
    });
    ["tab-routes", "tab-safestop", "tab-companion", "tab-model"].forEach((id) => {
      document.getElementById(id).addEventListener("click", () => {
        root.requestAnimationFrame(() => refreshDynamicViews(true));
      });
    });
    canvas.addEventListener("pointerup", () => refreshDynamicViews(true));
    document.getElementById("reset-all").addEventListener("click", () => {
      latestIncidentLog = "";
      companionState.sharing = false;
      companionState.tripSummary = "";
      companionState.deviationThreshold = 60;
      companionState.longJourneyThreshold = 9;
      companionState.checkinCountdown = 20;
      companionRefs.deviationSlider.value = "60";
      companionRefs.checkinSlider.value = "9";
      companionRefs.shareTrip.textContent = "Start Live Trip Share";
      companionRefs.shareTrip.setAttribute("aria-pressed", "false");
      companionRefs.tripSummary.textContent = "Start sharing to generate a trip summary.";
      companionRefs.copySummary.disabled = true;
      companionRefs.deviationSlider.parentElement.querySelector("output").textContent = "60 m";
      companionRefs.checkinSlider.parentElement.querySelector("output").textContent = "9 min";
      if (root.SafePathApi) trustedContacts = root.SafePathApi.getTrustedContacts();
      resetWalk();
      renderTrustedContacts();
      updateCompanion();
      renderCheckinHistory();
    });
    refreshDynamicViews(true);
    updateTimeControls();
    renderer.render();
    const query = new root.URLSearchParams(root.location.search);
    if (query.get("tab") === "model" || query.get("audit") === "1") {
      document.getElementById("tab-model").click();
    }
  }

  root.SafePathCompanion = {
    getAuditState() {
      return {
        walking: companionState.walkActive,
        paused: companionState.walkPaused,
        deviationThresholdMeters: companionState.deviationThreshold,
        deviationMeters: companionState.deviationMeters,
        alertVisible: companionState.deviationVisible && !companionState.deviationAcknowledged,
        walkerPoint: companionState.walkPoint ? { ...companionState.walkPoint } : null
      };
    }
  };

  root.requestAnimationFrame(init);
})(typeof globalThis !== "undefined" ? globalThis : this);

/*
 * DATA_LAYER
 * This versioned local JSON + localStorage adapter is the app's data boundary.
 * Its state and operation methods match the contract a future REST adapter can
 * implement over OpenStreetMap data and PostgreSQL/PostGIS without changing UI code.
 * Storage access is best-effort so private/restricted browser modes remain usable.
 */
(function (root) {
  const engine = root.SafePathEngine;
  if (!engine || !root.document || !engine.mapRenderer) return;

  const renderer = engine.mapRenderer;
  const mapState = renderer.state;
  const document = root.document;
  const STORAGE_KEY = "safepath_plus_state_v1";
  const DEFAULT_TRUSTED_CONTACTS = [
    { name: "Family Contact", phone: "" },
    { name: "Trusted Contact", phone: "" }
  ];
  let localCheckins = [];
  let localTrips = [];
  let localTrustedContacts = DEFAULT_TRUSTED_CONTACTS.map((contact) => ({ ...contact }));
  let storageWarningShown = false;
  function tellViewsToRefresh() {
    root.dispatchEvent(new root.CustomEvent("safepath:remote-state"));
    renderer.render();
  }

  function localSnapshot() {
    return {
      version: 1,
      alpha: engine.state.alpha,
      activeTime: engine.state.activeTime,
      weights5: { ...engine.state.weights5 },
      startNodeId: mapState.startNodeId,
      destinationId: mapState.destinationId,
      userNodeId: mapState.userNodeId,
      edges: engine.state.edges.map((edge) => ({
        id: edge.id,
        L: edge.L,
        P: edge.P,
        reliableData: edge.reliableData,
        incidentDataNote: edge.incidentDataNote,
        blocked: edge.blocked
      })),
      havenOverrides: { ...engine.state.havenOverrides },
      incidentHistory: engine.state.incidentHistory,
      trustedContacts: localTrustedContacts.map((contact) => ({ ...contact })),
      checkins: localCheckins.slice(-50),
      trips: localTrips.slice(-50)
    };
  }

  function reportStorageError(action, error) {
    if (storageWarningShown) return;
    storageWarningShown = true;
    console.warn(`SafePath local state could not be ${action}; the app will continue without persistence.`, error);
  }

  function persistLocal() {
    try {
      root.localStorage.setItem(STORAGE_KEY, JSON.stringify(localSnapshot()));
    } catch (error) {
      reportStorageError("saved", error);
    }
  }

  function clearLocal() {
    try {
      root.localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      reportStorageError("cleared", error);
    }
  }

  function validTimeSlot(value) {
    return value === "5pm" || value === "10pm" || value === "1am";
  }

  function sanitizeIncidentHistory(history) {
    const result = Object.create(null);
    if (!history || typeof history !== "object" || Array.isArray(history)) return result;
    const knownEdgeIds = new Set(engine.state.edges.map((edge) => edge.id));
    Object.entries(history).forEach(([edgeId, reports]) => {
      if (!knownEdgeIds.has(edgeId) || !Array.isArray(reports)) return;
      const validReports = reports.filter((report) =>
        report && Number.isFinite(report.prior) && report.prior >= 0 && report.prior <= 1 &&
        Number.isFinite(report.posterior) && report.posterior >= 0 && report.posterior <= 1
      ).slice(-50).map((report) => ({
        prior: report.prior,
        posterior: report.posterior,
        ...(Number.isFinite(report.oldR) ? { oldR: report.oldR } : {}),
        ...(Number.isFinite(report.newR) ? { newR: report.newR } : {})
      }));
      if (validReports.length) result[edgeId] = validReports;
    });
    return result;
  }

  function sanitizeTrustedContacts(contacts) {
    if (!Array.isArray(contacts)) {
      return DEFAULT_TRUSTED_CONTACTS.map((contact) => ({ ...contact }));
    }
    return contacts.slice(0, 3)
      .filter((contact) => contact && typeof contact === "object" && !Array.isArray(contact))
      .map((contact, index) => ({
        name: typeof contact.name === "string" && contact.name.trim()
          ? contact.name.trim().slice(0, 48) : `Trusted Contact ${index + 1}`,
        phone: typeof contact.phone === "string" ? contact.phone.trim().slice(0, 40) : ""
      }));
  }

  function applyLocalSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || snapshot.version !== 1) {
      return false;
    }
    if (snapshot.weights5 && ["wL", "wA", "wI", "wN", "wP"].every((key) =>
      Number.isFinite(snapshot.weights5[key]) && snapshot.weights5[key] >= 0)) {
      const weights = snapshot.weights5;
      const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
      if (Number.isFinite(total) && total > 0) {
        engine.setWeights5(weights.wL, weights.wA, weights.wI, weights.wN, weights.wP);
      }
    }
    if (Number.isFinite(snapshot.alpha) && snapshot.alpha >= 0 && snapshot.alpha <= 1) {
      engine.setAlpha(snapshot.alpha);
    }
    if (validTimeSlot(snapshot.activeTime)) engine.setActiveTime(snapshot.activeTime);
    if (Array.isArray(snapshot.edges)) {
      snapshot.edges.forEach((saved) => {
        if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
        const edge = engine.state.edges.find((candidate) => candidate.id === saved.id);
        if (!edge) return;
        if (Number.isFinite(saved.L) && saved.L >= 0 && saved.L <= 1) edge.L = saved.L;
        if (Number.isFinite(saved.P) && saved.P >= 0 && saved.P <= 1) edge.P = saved.P;
        if (typeof saved.reliableData === "boolean") edge.reliableData = saved.reliableData;
        if (typeof saved.incidentDataNote === "string") edge.incidentDataNote = saved.incidentDataNote;
        if (typeof saved.blocked === "boolean") edge.blocked = saved.blocked;
      });
    }

    const graphNodeIds = Object.keys(engine.NODES).filter((id) => engine.NODES[id].kind !== "haven");
    if (graphNodeIds.includes(snapshot.startNodeId)) mapState.startNodeId = snapshot.startNodeId;
    if (graphNodeIds.includes(snapshot.destinationId)) mapState.destinationId = snapshot.destinationId;
    if (graphNodeIds.includes(snapshot.userNodeId)) mapState.userNodeId = snapshot.userNodeId;
    engine.state.safeStopUserNodeId = mapState.userNodeId;
    engine.state.incidentHistory = sanitizeIncidentHistory(snapshot.incidentHistory);
    localTrustedContacts = sanitizeTrustedContacts(snapshot.trustedContacts);
    if (Array.isArray(snapshot.checkins)) {
      localCheckins = snapshot.checkins.filter((entry) =>
        entry && typeof entry === "object" && !Array.isArray(entry) &&
        typeof entry.created_at === "string" && typeof entry.status === "string"
      ).slice(-50);
    }
    if (Array.isArray(snapshot.trips)) {
      localTrips = snapshot.trips.filter((entry) =>
        entry && typeof entry === "object" && !Array.isArray(entry) &&
        typeof entry.trip_id === "string"
      ).slice(-50);
    }

    renderer.resetHavenStatus();
    renderer.setActiveTime(engine.state.activeTime);
    if (snapshot.havenOverrides && typeof snapshot.havenOverrides === "object") {
      Object.entries(snapshot.havenOverrides).forEach(([havenId, open]) => {
        if (engine.NODES[havenId] && engine.NODES[havenId].kind === "haven" &&
            typeof open === "boolean") {
          renderer.setHavenOpen(havenId, open);
        }
      });
    }
    tellViewsToRefresh();
    return true;
  }

  function restoreLocal() {
    try {
      const cached = root.localStorage.getItem(STORAGE_KEY);
      return cached ? applyLocalSnapshot(JSON.parse(cached)) : false;
    } catch (error) {
      reportStorageError("restored", error);
      return false;
    }
  }

  function recordIncident(edgeId) {
    if (!engine.state.edges.some((edge) => edge.id === edgeId)) {
      throw new RangeError(`Unknown edge: ${edgeId}`);
    }
    persistLocal();
  }

  function syncEdge(edge, options) {
    if (!engine.state.edges.some((candidate) => candidate.id === edge.id)) {
      throw new RangeError(`Unknown edge: ${edge.id}`);
    }
    if (options && options.reset_incidents) delete engine.state.incidentHistory[edge.id];
    persistLocal();
  }

  function syncHaven(havenId, isOpen) {
    if (!engine.NODES[havenId] || engine.NODES[havenId].kind !== "haven") {
      throw new RangeError(`Unknown haven: ${havenId}`);
    }
    engine.setHavenOpen(havenId, isOpen);
    persistLocal();
  }

  function recordCheckin(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Check-in data must be an object.");
    }
    localCheckins.push({ ...payload, created_at: new Date().toISOString() });
    localCheckins = localCheckins.slice(-50);
    persistLocal();
  }

  function getCheckins() {
    return localCheckins.map((entry) => ({ ...entry }));
  }

  function getTrustedContacts() {
    return localTrustedContacts.map((contact) => ({ ...contact }));
  }

  function setTrustedContacts(contacts) {
    if (!Array.isArray(contacts) || contacts.length > 3) {
      throw new RangeError("A maximum of three trusted contacts can be saved.");
    }
    localTrustedContacts = sanitizeTrustedContacts(contacts);
    persistLocal();
    return getTrustedContacts();
  }

  function recordTrip(summary) {
    if (typeof summary !== "string" || !summary.trim()) {
      throw new TypeError("A non-empty trip summary is required.");
    }
    localTrips.push({
      trip_id: `local-${Date.now().toString(36)}`,
      route_name: summary,
      time_slot: engine.state.activeTime,
      alpha: engine.state.alpha,
      created_at: new Date().toISOString()
    });
    localTrips = localTrips.slice(-50);
    persistLocal();
  }

  function shareCurrentTrip(showToast) {
    const route = mapState.mode === "safeStop" && mapState.activeRoute
      ? mapState.activeRoute
      : engine.runDijkstra(mapState.startNodeId, mapState.destinationId, engine.state.alpha);
    localTrips.push({
      trip_id: `local-${Date.now().toString(36)}`,
      route_name: route && route.pathNodes ? route.pathNodes.join("→") : "Unavailable",
      time_slot: engine.state.activeTime,
      alpha: engine.state.alpha,
      created_at: new Date().toISOString()
    });
    localTrips = localTrips.slice(-50);
    persistLocal();
    if (showToast) showToast("Trip summary copied.");
  }

  function resetDemo() {
    localCheckins = [];
    localTrips = [];
    localTrustedContacts = DEFAULT_TRUSTED_CONTACTS.map((contact) => ({ ...contact }));
    clearLocal();
  }

  root.SafePathApi = {
    persistLocal,
    restoreLocal,
    recordIncident,
    syncEdge,
    syncHaven,
    recordCheckin,
    getCheckins,
    getTrustedContacts,
    setTrustedContacts,
    recordTrip,
    shareCurrentTrip,
    resetDemo
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

/* SafePath+ Verify: deterministic, non-destructive model checks and local audit export. */
(function (root) {
  const engine = root.SafePathEngine;
  const document = root.document;
  if (!engine || !document || !engine.mapRenderer) return;

  const panel = document.getElementById("panel-verify");
  const summary = document.getElementById("verify-summary");
  const runTime = document.getElementById("verify-run-time");
  const resultsList = document.getElementById("verify-results");
  const runButton = document.getElementById("verify-rerun");
  const exportButton = document.getElementById("verify-export");
  const mapState = engine.mapRenderer.state;
  let latestResults = [];

  function closeTo(actual, expected, tolerance) {
    return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
  }

  function routeRisk(edgeIds, timeSlot) {
    const edges = edgeIds.map((id) => engine.state.edges.find((edge) => edge.id === id));
    if (edges.some((edge) => !edge)) throw new Error("A required sample edge is missing.");
    const totalTime = edges.reduce((total, edge) => total + edge.time, 0);
    return edges.reduce((total, edge) => total + edge.time * engine.computeRisk(edge, timeSlot), 0) / totalTime;
  }

  function routeLevelWeight(edgeIds, alpha) {
    const edges = edgeIds.map((id) => engine.state.edges.find((edge) => edge.id === id));
    if (edges.some((edge) => !edge || edge.blocked)) return Infinity;
    const totalTime = edges.reduce((total, edge) => total + edge.time, 0);
    const risk = routeRisk(edgeIds, "10pm");
    return alpha * (totalTime / 11) + (1 - alpha) * risk;
  }

  function captureState() {
    const state = engine.state;
    return {
      edges: state.edges.map((edge) => ({ ...edge })),
      weights: { ...state.weights },
      weights5: { ...state.weights5 },
      alpha: state.alpha,
      activeTime: state.activeTime,
      safeStopUserNodeId: state.safeStopUserNodeId,
      havenOverrides: { ...state.havenOverrides },
      incidentHistory: Object.fromEntries(Object.entries(state.incidentHistory).map(
        ([edgeId, reports]) => [edgeId, reports.map((report) => ({ ...report }))]
      ))
    };
  }

  function restoreState(snapshot) {
    Object.assign(engine.state, {
      edges: snapshot.edges.map((edge) => ({ ...edge })),
      weights: { ...snapshot.weights },
      weights5: { ...snapshot.weights5 },
      alpha: snapshot.alpha,
      activeTime: snapshot.activeTime,
      safeStopUserNodeId: snapshot.safeStopUserNodeId,
      havenOverrides: Object.assign(Object.create(null), snapshot.havenOverrides),
      incidentHistory: Object.assign(Object.create(null), snapshot.incidentHistory)
    });
  }

  function runAllChecks() {
    const snapshot = captureState();
    const outcomes = [];
    function check(id, label, action, resetBefore) {
      try {
        if (resetBefore) engine.reset();
        const result = action();
        outcomes.push({
          id,
          label,
          passed: Boolean(result.passed),
          detail: result.detail || ""
        });
      } catch (error) {
        outcomes.push({
          id,
          label,
          passed: false,
          detail: error instanceof Error ? error.message : String(error)
        });
      }
    }

    try {
      check("T1", "Five-factor weights sum to 1.000", () => {
        const values = engine.state.weights5;
        const sum = values.wL + values.wA + values.wI + values.wN + values.wP;
        return {
          passed: closeTo(sum, 1, 1e-12) && sum.toFixed(3) === "1.000",
          detail: `Σw = ${sum.toFixed(12)}`
        };
      }, false);

      check("T2", "10 PM Shortcut risk and safety score", () => {
        const risk = routeRisk(["S-A", "A-D"], "10pm");
        const score = 100 * (1 - risk);
        return {
          passed: closeTo(risk, 0.765, 0.001) && closeTo(score, 23.5, 0.001),
          detail: `R ${risk.toFixed(3)} · SafetyScore ${score.toFixed(1)}`
        };
      }, true);

      check("T3", "10 PM Balanced risk and safety score", () => {
        const risk = routeRisk(["S-B", "B-D"], "10pm");
        const score = 100 * (1 - risk);
        return {
          passed: closeTo(risk, 0.340, 0.001) && closeTo(score, 66.0, 0.001),
          detail: `R ${risk.toFixed(3)} · SafetyScore ${score.toFixed(1)}`
        };
      }, true);

      check("T4", "10 PM Main Road risk and safety score", () => {
        const risk = routeRisk(["S-C", "C-E", "E-D"], "10pm");
        const score = 100 * (1 - risk);
        return {
          passed: closeTo(risk, 0.135, 0.001) && closeTo(score, 86.5, 0.001),
          detail: `R ${risk.toFixed(3)} · SafetyScore ${score.toFixed(1)}`
        };
      }, true);

      check("T5", "PPT Slide 4 route-level W values", () => {
        const shortcut = ["S-A", "A-D"];
        const main = ["S-C", "C-E", "E-D"];
        const actual = [
          routeLevelWeight(shortcut, 1),
          routeLevelWeight(shortcut, 0.3),
          routeLevelWeight(main, 1),
          routeLevelWeight(main, 0.3)
        ];
        const passed = closeTo(actual[0], 0.727, 0.0005) &&
          closeTo(actual[1], 0.7537, 0.00005) &&
          closeTo(actual[2], 1, 1e-12) &&
          closeTo(actual[3], 0.3945, 1e-12);
        return {
          passed,
          detail: `Shortcut ${actual[0].toFixed(3)} / ${actual[1].toFixed(4)} · Main ${actual[2].toFixed(3)} / ${actual[3].toFixed(4)}`
        };
      }, true);

      check("T6", "Main Road risk reduction vs Shortcut", () => {
        const shortcutRisk = routeRisk(["S-A", "A-D"], "10pm");
        const mainRisk = routeRisk(["S-C", "C-E", "E-D"], "10pm");
        const reduction = (shortcutRisk - mainRisk) / shortcutRisk * 100;
        return {
          passed: closeTo(reduction, 82.4, 0.2),
          detail: `${reduction.toFixed(1)}% lower risk`
        };
      }, true);

      check("T7", "Dijkstra path changes with alpha", () => {
        const paths = [1, 0.5, 0.3].map((alpha) =>
          engine.runDijkstra("S", "D", alpha, "10pm").pathNodes.join("-"));
        return {
          passed: paths[0] === "S-A-D" && paths[1] === "S-B-D" && paths[2] === "S-C-E-D",
          detail: `α 1.0 ${paths[0]} · 0.5 ${paths[1]} · 0.3 ${paths[2]}`
        };
      }, true);

      check("T8", "Core-road risk rises from 5 PM to 1 AM", () => {
        const coreIds = ["S-A", "A-D", "S-B", "B-D", "S-C", "C-E", "E-D"];
        const monotonic = coreIds.every((id) => {
          const edge = engine.state.edges.find((item) => item.id === id);
          return engine.computeRisk(edge, "5pm") < engine.computeRisk(edge, "10pm") &&
            engine.computeRisk(edge, "10pm") < engine.computeRisk(edge, "1am");
        });
        return { passed: monotonic, detail: monotonic ? "All seven core edges are monotonic." : "A core edge violated the time ordering." };
      }, true);

      check("T9", "1 AM closes Metro and ranks an open haven", () => {
        const metro = engine.getEffectiveHaven(engine.NODES.H1, "1am");
        const ranking = engine.rankSafeHavens("A", "1am");
        const passed = metro.open === false && ranking.length === 4 &&
          ranking[0] && ranking[0].open && ranking[0].id === "H2" &&
          ranking.every((haven) => Number.isFinite(haven.SafeScore));
        return {
          passed,
          detail: `Metro ${metro.open ? "open" : "closed"} · top ${ranking[0] ? ranking[0].name : "none"}`
        };
      }, true);

      check("T10", "Bayes update and alpha 0.5 reroute", () => {
        const update = engine.reportIncidentOnEdge("S-B");
        const route = engine.runDijkstra("S", "D", 0.5, "10pm");
        const passed = closeTo(update.prior, 0.23, 1e-12) &&
          closeTo(update.posterior, 0.629, 0.002) &&
          closeTo(update.newR, 0.440, 0.002) &&
          route.pathNodes.join("-") === "S-C-E-D";
        return {
          passed,
          detail: `P ${update.prior.toFixed(3)} → ${update.posterior.toFixed(3)} · R ${update.newR.toFixed(3)} · ${route.pathNodes.join("-")}`
        };
      }, true);

      check("T11", "Perpendicular route-deviation distance", () => {
        const route = engine.runDijkstra("S", "D", 1, "10pm");
        const points = engine.getPathPolyline(route.pathEdges, route.pathNodes);
        let longestSegment = 0;
        let start = points[0];
        let end = points[1];
        for (let index = 1; index < points.length; index += 1) {
          const length = Math.hypot(
            points[index].x - points[index - 1].x,
            points[index].y - points[index - 1].y
          );
          if (length > longestSegment) {
            longestSegment = length;
            start = points[index - 1];
            end = points[index];
          }
        }
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const length = Math.hypot(dx, dy);
        const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
        const offsetUnits = 95 / 1.6;
        const drift = {
          x: midpoint.x - dy / length * offsetUnits,
          y: midpoint.y + dx / length * offsetUnits
        };
        const onRoute = engine.pointToPolylineDistMeters(midpoint.x, midpoint.y, points, 1.6);
        const offRoute = engine.pointToPolylineDistMeters(drift.x, drift.y, points, 1.6);
        return {
          passed: Array.isArray(engine.state.edges[0].waypoints) &&
            points.length > route.pathNodes.length &&
            closeTo(onRoute, 0, 1e-9) &&
            !engine.isDeviationBeyondThreshold(onRoute, 60) &&
            engine.isDeviationBeyondThreshold(offRoute, 60) && closeTo(offRoute, 95, 0.01),
          detail: `On-route ${onRoute.toFixed(1)} m · drift ${offRoute.toFixed(1)} m`
        };
      }, true);

      check("T12", "Long-journey check-in threshold", () => {
        const longRoute = engine.runDijkstra("S", "D", 0.3, "10pm");
        const shortRoute = engine.runDijkstra("S", "D", 1, "10pm");
        const threshold = 9;
        return {
          passed: longRoute.pathNodes.length > 0 && longRoute.totalTime === 11 &&
            engine.shouldTriggerCheckIn(longRoute.totalTime, threshold) &&
            shortRoute.pathNodes.length > 0 && shortRoute.totalTime === 8 &&
            !engine.shouldTriggerCheckIn(shortRoute.totalTime, threshold),
          detail: `11 min triggers at ${threshold} min · 8 min does not`
        };
      }, true);
    } finally {
      restoreState(snapshot);
    }

    latestResults = outcomes;
    return outcomes;
  }

  function renderResults() {
    if (!panel) return;
    const passed = latestResults.filter((result) => result.passed).length;
    summary.textContent = `${passed}/${latestResults.length} PASS`;
    summary.classList.toggle("is-fail", passed !== latestResults.length);
    resultsList.replaceChildren();
    latestResults.forEach((result) => {
      const item = document.createElement("li");
      item.className = `verify-result${result.passed ? "" : " is-fail"}`;
      const id = document.createElement("span");
      id.className = "verify-result-id";
      id.textContent = result.id;
      const label = document.createElement("span");
      label.className = "verify-result-name";
      label.textContent = result.detail ? `${result.label} — ${result.detail}` : result.label;
      const state = document.createElement("span");
      state.className = "verify-result-state";
      state.textContent = result.passed ? "PASS" : "FAIL";
      item.append(id, label, state);
      resultsList.appendChild(item);
    });
    runTime.textContent = `Last run: ${new Date().toLocaleTimeString()} · Checks run locally in this browser.`;
  }

  function createAuditReport() {
    const activeTime = engine.state.activeTime;
    const activeStart = mapState.startNodeId || "S";
    const activeDestination = mapState.destinationId || "D";
    const alphaValues = [...new Set([1, 0.5, 0.3, engine.state.alpha])];
    const companion = root.SafePathCompanion
      ? root.SafePathCompanion.getAuditState()
      : null;
    const ranking = engine.mapRenderer.rankSafeHavens(mapState.userNodeId || "A")
      .map((haven, index) => ({
        rank: index + 1,
        id: haven.id,
        name: haven.name,
        open: haven.open,
        T_walk: haven.T_walk,
        SafeScore: haven.SafeScore,
        pathNodes: haven.pathNodes
      }));

    return {
      team: {
        name: "Team HackieChan",
        members: ["Mirza Imaduddin Baig", "Kashifa Hasnain"],
        location: "Kanpur",
        track: "Open Domain",
        theme: "Maths in Motion"
      },
      timestamp: new Date().toISOString(),
      data_provenance: {
        street_graph: "synthetic_illustrative_graph",
        emergency_helplines: "verified_up_helplines"
      },
      active_state: {
        activeTime,
        alpha: engine.state.alpha,
        weights: { ...engine.state.weights5 },
        startNodeId: activeStart,
        destinationId: activeDestination,
        userNodeId: mapState.userNodeId || "A"
      },
      edge_scores: engine.state.edges.map((edge) => {
        const factors = engine.getEffectiveFactors(edge, activeTime);
        return {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          time_minutes: edge.time,
          blocked: edge.blocked,
          reliableData: edge.reliableData,
          incidentDataNote: factors.incidentDataNote,
          factors,
          risk: engine.computeRisk(edge, activeTime),
          safetyScore: engine.SafetyScore(edge, activeTime),
          data_provenance: "synthetic_illustrative_graph"
        };
      }),
      dijkstra_results: {
        active_route: engine.runDijkstra(activeStart, activeDestination, engine.state.alpha, activeTime),
        baseline_alpha_paths: alphaValues.map((alpha) => ({
          alpha,
          ...engine.runDijkstra("S", "D", alpha, "10pm")
        }))
      },
      safe_stop_voronoi: {
        partition: "Pixel-level Euclidean nearest-open-haven zones; this is separate from network walking-time ranking.",
        ranking
      },
      deviation_state: companion,
      test_summary: {
        passed: latestResults.filter((result) => result.passed).length,
        total: latestResults.length,
        outcomes: latestResults.map((result) => ({ ...result }))
      }
    };
  }

  function downloadAuditReport() {
    try {
      if (!latestResults.length) {
        latestResults = runAllChecks();
        renderResults();
      }
      const report = createAuditReport();
      const blob = new root.Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      const url = root.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "safepath-audit-report.json";
      link.hidden = true;
      document.body.appendChild(link);
      link.click();
      link.remove();
      root.setTimeout(() => root.URL.revokeObjectURL(url), 1000);
      runTime.textContent = "Audit JSON prepared for local download; no data was uploaded.";
    } catch (error) {
      runTime.textContent = `Audit export failed: ${error instanceof Error ? error.message : String(error)}`;
      console.error("SafePath+ audit export failed.", error);
    }
  }

  function init() {
    if (!panel || !summary || !runTime || !resultsList || !runButton || !exportButton) return;
    runButton.addEventListener("click", () => {
      latestResults = runAllChecks();
      renderResults();
    });
    exportButton.addEventListener("click", downloadAuditReport);
    latestResults = runAllChecks();
    renderResults();
  }

  root.SafePathAudit = {
    run: runAllChecks,
    buildReport: createAuditReport,
    getResults() {
      return latestResults.map((result) => ({ ...result }));
    }
  };
  root.requestAnimationFrame(init);
})(typeof globalThis !== "undefined" ? globalThis : this);
