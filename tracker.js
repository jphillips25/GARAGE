/* Garage trip tracking engine: distance, driving detection, business/personal guess.
   Pure logic, no browser or phone APIs, so the same code runs in the web app and the Android app.
   A "fix" is one GPS reading: { t: ms since 1970, lat, lon, acc: metres or null, speed: m/s or null } */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Tracker = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var R = 6371008.8, M_PER_MI = 1609.344;
  function rad(d) { return d * Math.PI / 180; }
  function distance(a, b) {
    var dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function good(n) { return typeof n === 'number' && isFinite(n); }

  /* Adds up distance between readings, ignoring poor readings, GPS jumps and standing-still jitter. */
  function createAccumulator(o) {
    o = o || {};
    var maxAcc = o.maxAccuracy || 50, maxSpeed = o.maxSpeed || 70, moveSpeed = o.moveSpeed || 1.0;
    var last = null, meters = 0;
    return {
      add: function (fix) {
        if (!fix || !good(fix.lat) || !good(fix.lon) || !good(fix.t)) return { used: false };
        if (good(fix.acc) && fix.acc > maxAcc) return { used: false };
        if (!last) { last = fix; return { used: true, add: 0, speed: good(fix.speed) && fix.speed >= 0 ? fix.speed : null }; }
        var dt = (fix.t - last.t) / 1000;
        if (dt <= 0) return { used: false };
        var d = distance(last, fix), calc = d / dt;
        if (calc > maxSpeed) return { used: false, jump: true };
        // With no device speed, small shifts are GPS wobble, not movement.
        var wobble = Math.max(3, 0.5 * (good(fix.acc) ? fix.acc : 10));
        var speed = good(fix.speed) && fix.speed >= 0 ? fix.speed : (d < wobble ? 0 : calc);
        var add = speed >= moveSpeed ? d : 0;
        meters += add; last = fix;
        return { used: true, add: add, speed: speed };
      },
      get meters() { return meters; },
      get last() { return last; }
    };
  }

  /* Watches a stream of readings and reports when a drive starts and ends. */
  function createDetector(o, on) {
    o = o || {}; on = on || {};
    var startSpeed = o.startSpeed || 4.5, startFixes = o.startFixes || 3, startMs = (o.startSeconds || 10) * 1000;
    var stopSpeed = o.stopSpeed || 1.0, stopMs = (o.stopSeconds || 300) * 1000;
    var acc = createAccumulator(o), driving = false, cand = null, trip = null, still = null, lastFix = null;
    function emit(ev) { if (on[ev.type]) on[ev.type](ev); return ev; }
    function finish(endT) {
      var ev = { type: 'end', startT: trip.startT, endT: endT, durationMs: endT - trip.startT, meters: trip.meters, miles: trip.meters / M_PER_MI,
                 startLat: trip.startLat, startLon: trip.startLon, endLat: lastFix.lat, endLon: lastFix.lon };
      driving = false; trip = null; still = null; cand = null; acc = createAccumulator(o);
      return emit(ev);
    }
    return {
      get driving() { return driving; },
      get meters() { return trip ? trip.meters : 0; },
      get startT() { return trip ? trip.startT : null; },
      feed: function (fix) {
        var r = acc.add(fix), out = [];
        if (!r.used) return out;
        lastFix = fix;
        if (!driving) {
          if (r.speed !== null && r.speed >= startSpeed) {
            if (!cand) cand = { first: fix, count: 0, meters: 0 };
            cand.count++; cand.meters += r.add;
            if (cand.count >= startFixes && fix.t - cand.first.t >= startMs) {
              driving = true; still = null;
              trip = { startT: cand.first.t, startLat: cand.first.lat, startLon: cand.first.lon, meters: cand.meters };
              out.push(emit({ type: 'start', t: trip.startT, lat: trip.startLat, lon: trip.startLon }));
            }
          } else cand = null;
        } else {
          trip.meters += r.add;
          if (r.speed !== null && r.speed < stopSpeed) {
            if (still === null) still = fix.t;
            if (fix.t - still >= stopMs) out.push(finish(still));
          } else still = null;
        }
        return out;
      },
      /* Call now and then with the current time: ends a drive if readings stopped arriving. */
      check: function (nowMs) {
        if (!driving || !lastFix) return [];
        var from = still !== null ? still : lastFix.t;
        return nowMs - from >= stopMs ? [finish(from)] : [];
      },
      /* End the drive now (for a Stop button). */
      stop: function () { return driving && lastFix ? [finish(lastFix.t)] : []; },
      reset: function () { driving = false; cand = null; trip = null; still = null; acc = createAccumulator(o); }
    };
  }

  /* Guess business or personal. Uses your past choices for this vehicle at similar times, else weekday working hours. */
  function suggestCategory(trips, vehicleId, startedAt) {
    var d = new Date(startedAt), wk = d.getDay() >= 1 && d.getDay() <= 5, hr = d.getHours() + d.getMinutes() / 60;
    var sorted = (trips || []).filter(function (t) { return t.category === 'business' || t.category === 'personal'; });
    function similar(list) {
      return list.filter(function (t) {
        var x = new Date(t.started_at), xw = x.getDay() >= 1 && x.getDay() <= 5, xh = x.getHours() + x.getMinutes() / 60;
        return xw === wk && Math.abs(xh - hr) <= 2;
      });
    }
    var m = similar(sorted.filter(function (t) { return t.vehicle_id === vehicleId; }));
    if (m.length < 3) m = similar(sorted);
    if (m.length >= 3) {
      var b = m.filter(function (t) { return t.category === 'business'; }).length, p = m.length - b;
      if (b / m.length >= 0.6) return { category: 'business', reason: 'Most of your similar trips were business.' };
      if (p / m.length >= 0.6) return { category: 'personal', reason: 'Most of your similar trips were personal.' };
    }
    if (wk && hr >= 7 && hr < 18) return { category: 'business', reason: 'Weekday working hours.' };
    return { category: 'personal', reason: wk ? 'Outside working hours.' : 'Weekend.' };
  }

  return { distance: distance, createAccumulator: createAccumulator, createDetector: createDetector, suggestCategory: suggestCategory, M_PER_MI: M_PER_MI };
});
