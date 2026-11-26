/* Receipt text parser.
 * Takes the raw text read from a receipt photo and returns best guesses for the fields the app needs.
 * Works in the browser (window.ReceiptParser) and in Node (module.exports) so it can be tested.
 */
(function (root) {
  'use strict';

  var MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, sept:9, oct:10, nov:11, dec:12 };
  var MON_RE = 'jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec';

  function pad(n){ return String(n).padStart(2, '0'); }

  function validDate(y, m, d){
    if (y < 100) y += 2000;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null;
    return y + '-' + pad(m) + '-' + pad(d);
  }

  /* All dates in a line: [{iso, index, end}] */
  function findDates(line){
    var out = [], m, a, b;
    var re1 = /(?:^|[^\d])(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})(?!\d)/g;
    while ((m = re1.exec(line))) {
      a = +m[1]; b = +m[2];
      if (a > 12 && b <= 12) { var t = a; a = b; b = t; }       // 25/03/2026 -> day first
      var iso = validDate(+m[3], a, b);
      if (iso) out.push({ iso: iso, index: m.index, end: m.index + m[0].length });
    }
    var re2 = /(?:^|[^\d])(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?!\d)/g;
    while ((m = re2.exec(line))) {
      var iso2 = validDate(+m[1], +m[2], +m[3]);
      if (iso2) out.push({ iso: iso2, index: m.index, end: m.index + m[0].length });
    }
    var re3 = new RegExp('(?:^|[^a-z])(' + MON_RE + ')[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4}|\\d{2})(?!\\d)', 'gi');
    while ((m = re3.exec(line))) {
      var iso3 = validDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
      if (iso3) out.push({ iso: iso3, index: m.index, end: m.index + m[0].length });
    }
    var re4 = new RegExp('(?:^|[^\\d])(\\d{1,2})\\s+(' + MON_RE + ')[a-z]*\\.?,?\\s+(\\d{4})(?!\\d)', 'gi');
    while ((m = re4.exec(line))) {
      var iso4 = validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
      if (iso4) out.push({ iso: iso4, index: m.index, end: m.index + m[0].length });
    }
    out.sort(function (x, y) { return x.index - y.index; });
    return out;
  }

  function stripDates(line){
    var ds = findDates(line), s = line;
    for (var i = ds.length - 1; i >= 0; i--) s = s.slice(0, ds[i].index) + ' ' + s.slice(ds[i].end);
    return s;
  }

  /* Money amounts in a line: [{value, index, end}] */
  function findMoney(line){
    var out = [], m, re = /(?:\$\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s?\.\s?(\d{2})(?!\d)/g;
    while ((m = re.exec(line))) {
      out.push({ value: parseFloat(m[1].replace(/,/g, '') + '.' + m[2]), index: m.index, end: m.index + m[0].length });
    }
    return out;
  }

  function stripMoney(line){
    var ms = findMoney(line), s = line;
    for (var i = ms.length - 1; i >= 0; i--) s = s.slice(0, ms[i].index) + ' ' + s.slice(ms[i].end);
    return s;
  }

  /* Fix common OCR slips (O for 0, l/I for 1) inside tokens that are mostly digits. */
  function fixDigits(text){
    return text.split('\n').map(function (line) {
      return line.replace(/[^\s]+/g, function (tok) {
        if (/^\$?\d{1,3}(,[\dOoIl]{3})+$/.test(tok) || /^\$?\d+[.,][\dOoIl]{2}$/.test(tok)) return tok.replace(/[Oo]/g, '0').replace(/[Il]/g, '1');
        if (!/^[$\d OoIl,.\-\/:]+$/.test(tok) && !/^\$?[\dOoIl,.\-\/]+[A-Za-z]?$/.test(tok)) return tok;
        var digits = (tok.match(/\d/g) || []).length;
        if (digits >= 2 && digits >= Math.ceil(tok.length / 2)) return tok.replace(/[Oo]/g, '0').replace(/[Il]/g, '1');
        return tok;
      });
    }).join('\n');
  }

  function titleCase(s){
    return s.toLowerCase().replace(/(^|[\s\-\/&(])([a-z])/g, function (_, p, c) { return p + c.toUpperCase(); });
  }
  function clean(s){ return s.replace(/[|_~=]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function letters(s){ return (s.match(/[A-Za-z]/g) || []).length; }

  /* Numbers that could be an odometer reading, in order of appearance. */
  function findMiles(line){
    var out = [], m, re = /(?:^|[^\d.,])(\d{1,3}(?:,\d{3})+|\d{3,7})(?![\d]|\.\d)/g;
    while ((m = re.exec(line))) {
      var v = parseInt(m[1].replace(/,/g, ''), 10);
      if (v >= 100 && v <= 2000000) out.push({ value: v, index: m.index + m[0].indexOf(m[1]) });
    }
    return out;
  }

  var CUR_MILES = /(mileage|milage|mileaqe|odometer|odom\b|odo\b|miles?\s*(?:in|out|at)|mi\.?\s*(?:in|out)\b|vehicle\s*miles|current\s*miles|\bmiles\b|\bmi\b)/i;
  var NEXT_KEY  = /(next\s*(?:service|oil|change|due|visit|maint)|service\s*due|due\s*(?:date|at|by|on|in)\b|change\s*(?:oil\s*)?(?:at|by|on|in)\b|re-?check|return\s*(?:for|by|on|at)|replace\s*(?:at|by|on)\b|\bnext\b)/i;
  var NOT_NEXT  = /(balance|amount\s*due|total|payment|pay\s*this|paid|tax)/i;
  var TOTAL_KEY = /(grand\s*total|invoice\s*total|total\s*due|amount\s*due|balance\s*due|total\s*amount|please\s*pay|\btotal\b)/i;
  var NOT_TOTAL = /(sub\s*-?\s*total|parts\s*total|labor\s*total|labour\s*total|total\s*tax|tax\s*total|total\s*savings|total\s*discount)/i;
  var SKIP_ITEM = /(total|subtotal|tax|balance\s*(?:due|owed|forward)|previous\s*balance|amount|payment|change\s*due|cash|visa|master\s*card|mastercard|amex|discover|debit|credit|tip\b|deposit|tendered|phone|tel\b|fax|invoice\s*#|vin\b|license|plate)/i;
  var SHOP_HINT = /(auto|tire|tyre|lube|motor|repair|service|garage|oil|brake|transmission|diesel|truck|collision|dealer|ford|chevy|chevrolet|toyota|honda|dodge|ram|jiffy|valvoline|midas|napa|firestone|goodyear|inc\b|llc|co\.|center|shop|mechanic|performance|muffler)/i;

  function addMonths(iso, n){
    var p = iso.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1 + n, p[2]));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  function parse(raw){
    var text = fixDigits(String(raw || '').replace(/\r/g, ''));
    var lines = text.split('\n').map(function (l) { return l.replace(/\s+/g, ' ').trim(); });
    var res = { shop: null, date: null, mileage: null, title: null, items: [], total: null, nextDate: null, nextMileage: null, notes: null, address: null, phone: null, isOil: false, hints: {} };

    /* ---- dates ---- */
    var serviceCands = [], nextDateFound = null, i, j, ds;
    for (i = 0; i < lines.length; i++) {
      ds = findDates(lines[i]);
      var isNext = NEXT_KEY.test(lines[i]) && !NOT_NEXT.test(lines[i]);
      if (!ds.length && isNext && lines[i + 1]) { var nd = findDates(lines[i + 1]); if (nd.length && !NEXT_KEY.test(lines[i + 1])) { if (!nextDateFound) nextDateFound = nd[0].iso; } }
      if (!ds.length) continue;
      if (isNext) { if (!nextDateFound) nextDateFound = ds[ds.length - 1].iso; continue; }
      var pref = /(date|invoice|service|completed|opened|closed|performed|work\s*order|ro\b)/i.test(lines[i]) ? 0 : 1;
      serviceCands.push({ iso: ds[0].iso, pref: pref, line: i });
    }
    if (serviceCands.length) {
      serviceCands.sort(function (a, b) { return a.pref - b.pref || a.line - b.line; });
      res.date = serviceCands[0].iso;
    }
    res.nextDate = nextDateFound;

    /* ---- current mileage ---- */
    for (i = 0; i < lines.length && res.mileage === null; i++) {
      var ln = lines[i];
      if (!CUR_MILES.test(ln) || (NEXT_KEY.test(ln) && !/(miles?|mi\.?)\s*(in|out)/i.test(ln))) continue;
      var kw = ln.search(CUR_MILES);
      var body = stripMoney(stripDates(ln));
      var nums = findMiles(body).filter(function (n) { return n.index >= kw - 1; });
      if (!nums.length && lines[i + 1] && !NEXT_KEY.test(lines[i + 1])) nums = findMiles(stripMoney(stripDates(lines[i + 1])));
      if (!nums.length) nums = findMiles(body);
      if (nums.length) res.mileage = nums[0].value;
    }

    /* ---- next service mileage / relative hints ---- */
    for (i = 0; i < lines.length; i++) {
      var l2 = lines[i];
      if (!NEXT_KEY.test(l2) || NOT_NEXT.test(l2)) continue;
      var rel = /\b(?:in|every|within)\s+(\d{1,3}(?:,\d{3})+|\d{3,6})\s*(?:mi|miles?)\b/i.exec(l2);
      var relMo = /\b(?:in|every|within)\s+(\d{1,2})\s*(month|months|mo)\b/i.exec(l2);
      if (relMo && !res.nextDate && res.date) { res.nextDate = addMonths(res.date, +relMo[1]); res.hints.nextDate = 'Worked out from "' + relMo[0] + '"'; }
      if (res.nextMileage !== null) continue;
      if (rel) {
        var interval = parseInt(rel[1].replace(/,/g, ''), 10);
        if (res.mileage !== null) { res.nextMileage = res.mileage + interval; res.hints.nextMileage = 'Mileage plus ' + interval.toLocaleString() + ' (receipt says "' + rel[0].trim() + '")'; }
        else res.hints.nextMileage = 'Receipt says ' + interval.toLocaleString() + ' miles from now; enter the odometer reading to work it out';
        continue;
      }
      var seg = stripMoney(stripDates(l2));
      var cand = findMiles(seg);
      if (!cand.length && lines[i + 1] && !NEXT_KEY.test(lines[i + 1])) cand = findMiles(stripMoney(stripDates(lines[i + 1])));
      cand = cand.filter(function (c) { return res.mileage === null || c.value > res.mileage; });
      if (cand.length) res.nextMileage = cand[0].value;
    }
    if (res.mileage !== null && res.nextMileage !== null && res.nextMileage <= res.mileage) res.nextMileage = null;

    /* ---- total ---- */
    var totals = [];
    for (i = 0; i < lines.length; i++) {
      if (TOTAL_KEY.test(lines[i]) && !NOT_TOTAL.test(lines[i])) {
        var mm = findMoney(lines[i]);
        if (!mm.length && lines[i + 1]) mm = findMoney(lines[i + 1]);
        if (mm.length) totals.push(mm[mm.length - 1].value);
      }
    }
    if (totals.length) res.total = Math.max.apply(null, totals);
    else {
      var all = [];
      lines.forEach(function (l) { findMoney(l).forEach(function (m) { all.push(m.value); }); });
      if (all.length) { res.total = Math.max.apply(null, all); res.hints.total = 'No total line found. This is the largest amount on the receipt.'; }
    }

    /* ---- line items ---- */
    for (i = 0; i < lines.length; i++) {
      var li = lines[i];
      if (!li || SKIP_ITEM.test(li) || findDates(li).length) continue;
      var money = findMoney(li);
      if (!money.length) {
        var nxt = lines[i + 1];
        if (nxt && /^\$?\s*(\d{1,3}(,\d{3})+|\d+)\.\d{2}\s*[A-Za-z*]?$/.test(nxt) && letters(li) >= 3 && !SKIP_ITEM.test(nxt) && !findDates(nxt).length) {
          var d0 = clean(li).replace(/[\s.:\-]+$/, '');
          if (letters(d0) >= 3) { res.items.push({ description: d0, cost: findMoney(nxt)[0].value }); i++; }
        }
        continue;
      }
      var lastM = money[money.length - 1];
      if (li.slice(lastM.end).replace(/[\sTtXxNnFf*]/g, '') !== '') continue;           // amount must end the line
      var desc = clean(li.slice(0, money[0].index)).replace(/^[\d\s.x@]{1,6}(?=[A-Za-z])/, '').replace(/[\s.:\-]+$/, '');
      if (letters(desc) < 3) continue;
      res.items.push({ description: desc, cost: lastM.value });
    }

    /* ---- shop ---- */
    var firstLines = [];
    for (i = 0; i < lines.length && firstLines.length < 8; i++) if (lines[i]) firstLines.push(lines[i]);
    var okShop = function (s) {
      var c = clean(s), l = letters(c);
      return l >= 4 && l / c.replace(/\s/g, '').length >= 0.6 && !findDates(c).length && !/(invoice|receipt|estimate|work\s*order|customer|thank|www\.|\.com|@|phone|tel\b|fax)/i.test(c);
    };
    var shopLine = firstLines.filter(function (l) { return okShop(l) && SHOP_HINT.test(l); })[0] || firstLines.filter(okShop)[0];
    if (shopLine) { var sc = clean(shopLine); res.shop = sc === sc.toUpperCase() ? titleCase(sc) : sc; }

    /* ---- address and phone ---- */
    var STREET = /^\d{1,6}\s+[A-Za-z0-9 .'#-]+\b(st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|ln|lane|hwy|highway|way|ct|court|pkwy|parkway|pl|place|trl|trail|cir|circle)\b\.?/i;
    for (i = 0; i < lines.length; i++) {
      if (!lines[i] || !STREET.test(lines[i]) || findDates(lines[i]).length) continue;
      var addr = clean(lines[i]).replace(/[\s,]+$/, '');
      if (!/[A-Z]{2}\s+\d{5}/.test(addr) && lines[i + 1] && /^[A-Za-z .'-]+,?\s+[A-Z]{2}\.?\s+\d{5}(-\d{4})?\s*$/.test(clean(lines[i + 1]))) addr += ', ' + clean(lines[i + 1]);
      res.address = addr; break;
    }
    var PH = /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/;
    for (i = 0; i < lines.length && !res.phone; i++) {
      if (/(tel|phone|ph\b|call)/i.test(lines[i]) && PH.test(lines[i])) res.phone = PH.exec(lines[i])[0];
    }
    if (!res.phone) for (i = 0; i < lines.length; i++) { if (PH.test(lines[i]) && !/fax/i.test(lines[i])) { res.phone = PH.exec(lines[i])[0]; break; } }

    /* ---- oil change? ---- */
    res.isOil = /oil\s*(and|&|\+)?\s*(filter\s*)?(change|service)|oil\s*(and|&)\s*filter|\blube\b.*\boil|\boil\b.*\blube\b|(synthetic|diesel|engine|motor)\s+oil|oil\s+filter|\boil\s+chg/i.test(res.items.map(function (it) { return it.description; }).concat(lines.slice(0, 40)).join('\n'));

    /* ---- title ---- */
    if (res.items.length) {
      var names = res.items.slice(0, 2).map(function (it) { var d = it.description; return d === d.toUpperCase() ? titleCase(d) : d; });
      res.title = names.join(' and ').slice(0, 70);
    }
    return res;
  }

  var api = { parse: parse, findDates: findDates, findMoney: findMoney };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReceiptParser = api;
})(typeof window !== 'undefined' ? window : this);
