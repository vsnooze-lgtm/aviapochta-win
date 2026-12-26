/* Разметка лицевой наклейки на конверт А4 (альбомный лист 297 × 210 мм).
 * Геометрия один в один перенесена из нативной версии для macOS (Layout.swift):
 * блок отправителя сверху слева, блок получателя снизу справа, трафарет
 * индекса Почты России внизу слева. Результат — SVG, поэтому предпросмотр
 * и печать/PDF строятся из одного и того же кода. */
(function (root) {
  "use strict";

  var PT_MM = 25.4 / 72;

  var G = {
    pageW: 297,
    pageH: 210,
    labelSize: 9.3,     // pt, подписи курсивом
    valueSize: 10.0,    // pt, значения
    indexSize: 22.0,    // pt, цифры индекса в рамке
    rulePitch: 4.9,     // мм, шаг линеек
    baselineAboveRule: 1.0,
    ruleWidthPt: 0.45,
    ruleGray: "rgb(158,158,158)",
    textBlack: "rgb(13,13,13)",
    sender: { left: 22.5, right: 121.5, rule1: 45.4, boxW: 41.1, alignRight: true },
    recip: { left: 161.0, right: 257.0, rule1: 165.2, boxW: 40.6, alignRight: false },
    boxH: 8.9,
    boxGap: 0.9,
    indexPad: 2.0,
    stencil: { x0: 29.0, barsY: 179.4, cellW: 5.8, cellH: 9.7, gap: 1.8, barH: 2.0, lift: 0.5 }
  };

  var SEGMENTS = {
    "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc",
    "5": "afgcd", "6": "afgecd", "7": "abc", "8": "abcdefg", "9": "abcdfg"
  };

  // ---------- измерение текста ----------
  var measureCtx = null;
  function ctx() {
    if (!measureCtx) {
      var cv = document.createElement("canvas");
      measureCtx = cv.getContext("2d");
    }
    return measureCtx;
  }

  function cssFont(sizePt, italic) {
    var px = sizePt * 96 / 72;
    return (italic ? "italic " : "") + px + "px Arial";
  }

  /** Ширина строки в миллиметрах. */
  function mmWidth(text, sizePt, italic) {
    var c = ctx();
    c.font = cssFont(sizePt, italic);
    return c.measureText(text).width * 25.4 / 96;
  }

  // ---------- перенос текста (как в Layout.swift) ----------
  function wrap(text, sizePt, italic, maxWidthMM) {
    var result = [];
    var paras = String(text == null ? "" : text).replace(/\r/g, "").split("\n");
    paras.forEach(function (para) {
      var words = para.split(/[ \t]+/).filter(function (w) { return w.length > 0; });
      if (!words.length) { result.push(""); return; }
      var line = "";
      words.forEach(function (word) {
        while (mmWidth(word, sizePt, italic) > maxWidthMM && word.length > 1) {
          if (line) { result.push(line); line = ""; }
          var cut = word.length;
          while (cut > 1 && mmWidth(word.slice(0, cut), sizePt, italic) > maxWidthMM) cut--;
          result.push(word.slice(0, cut));
          word = word.slice(cut);
        }
        var trial = line ? line + " " + word : word;
        if (mmWidth(trial, sizePt, italic) <= maxWidthMM) {
          line = trial;
        } else {
          if (line) result.push(line);
          line = word;
        }
      });
      if (line) result.push(line);
    });
    return result.length ? result : [""];
  }

  /** Первая строка уже (после подписи), остальные — во всю ширину. */
  function flow(text, sizePt, italic, firstW, restW, maxLines) {
    var lines = [];
    String(text == null ? "" : text).replace(/\r/g, "").split("\n").forEach(function (para) {
      var width = lines.length === 0 ? firstW : restW;
      lines = lines.concat(wrap(para, sizePt, italic, width));
    });
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      var last = lines[lines.length - 1];
      var w = (lines.length === 1 ? firstW : restW);
      while (last.length && mmWidth(last + "…", sizePt, italic) > w) last = last.slice(0, -1);
      lines[lines.length - 1] = last.replace(/\s+$/, "") + "…";
    }
    return lines;
  }

  // ---------- SVG-примитивы ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function n(v) { return (Math.round(v * 1000) / 1000).toString(); }

  function textEl(text, sizePt, italic, x, baselineY, anchor) {
    if (!text) return "";
    return '<text x="' + n(x) + '" y="' + n(baselineY) + '" font-family="Arial, Liberation Sans, sans-serif" ' +
      'font-size="' + n(sizePt * PT_MM) + '"' + (italic ? ' font-style="italic"' : "") +
      (anchor ? ' text-anchor="' + anchor + '"' : "") + ' fill="' + G.textBlack + '">' + esc(text) + "</text>";
  }

  function lineEl(x1, y1, x2, y2, width, color, cap) {
    return '<line x1="' + n(x1) + '" y1="' + n(y1) + '" x2="' + n(x2) + '" y2="' + n(y2) +
      '" stroke="' + color + '" stroke-width="' + n(width) + '"' +
      (cap ? ' stroke-linecap="' + cap + '"' : "") + "/>";
  }

  function rectEl(x, y, w, h, fill, stroke, strokeW) {
    return '<rect x="' + n(x) + '" y="' + n(y) + '" width="' + n(w) + '" height="' + n(h) +
      '" fill="' + (fill || "none") + '"' +
      (stroke ? ' stroke="' + stroke + '" stroke-width="' + n(strokeW) + '"' : "") + "/>";
  }

  // ---------- рамка с индексом ----------
  function indexBox(left, top, width, height, digits) {
    var out = [];
    out.push(rectEl(left, top, width, height, "none", G.textBlack, 0.7 * PT_MM));
    var chars = String(digits || "").slice(0, 6);
    if (!chars.length) return out.join("");
    var cell = (width - 2 * G.indexPad) / 6;
    var capMM = 0.716 * G.indexSize * PT_MM;
    var baseline = top + (height + capMM) / 2;
    for (var i = 0; i < chars.length; i++) {
      var cx = left + G.indexPad + cell * (i + 0.5);
      out.push(textEl(chars[i], G.indexSize, false, cx, baseline, "middle"));
    }
    return out.join("");
  }

  // ---------- адресный блок ----------
  function addressBlock(b, label1, name, label2, address, index) {
    var out = [];
    var spaceW = mmWidth(" ", G.valueSize, false);
    var lw1 = mmWidth(label1, G.labelSize, true) + spaceW;
    var lw2 = mmWidth(label2, G.labelSize, true) + spaceW;

    var nameLines = flow(name, G.valueSize, false, b.right - (b.left + lw1), b.right - b.left, 2);
    var addrLines = flow(address, G.valueSize, false, b.right - (b.left + lw2), b.right - b.left, 5);

    var used = nameLines.length + addrLines.length;
    var rulesN = Math.max(4, used + 1);
    var ruleYs = [];
    for (var i = 0; i < rulesN; i++) ruleYs.push(b.rule1 + i * G.rulePitch);

    ruleYs.forEach(function (ry) {
      out.push(lineEl(b.left, ry, b.right, ry, G.ruleWidthPt * PT_MM, G.ruleGray));
    });

    var items = [];
    nameLines.forEach(function (ln, idx) { items.push({ text: ln, label: idx === 0 ? label1 : null, lw: lw1 }); });
    addrLines.forEach(function (ln, idx) { items.push({ text: ln, label: idx === 0 ? label2 : null, lw: lw2 }); });

    items.forEach(function (it, idx) {
      if (idx >= ruleYs.length) return;
      var base = ruleYs[idx] - G.baselineAboveRule;
      if (it.label) out.push(textEl(it.label, G.labelSize, true, b.left, base));
      if (it.text) out.push(textEl(it.text, G.valueSize, false, b.left + (it.label ? it.lw : 0), base));
    });

    var boxTop = ruleYs[ruleYs.length - 1] + G.boxGap;
    var boxLeft = b.alignRight ? b.right - b.boxW : b.left;
    out.push(indexBox(boxLeft, boxTop, b.boxW, G.boxH, index));
    return out.join("");
  }

  // ---------- трафарет индекса ----------
  function dottedLine(p0, p1, step, r) {
    step = step || 0.72; r = r || 0.25;
    var dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    var len = Math.sqrt(dx * dx + dy * dy);
    var cnt = Math.max(1, Math.round(len / step));
    var out = [];
    for (var i = 0; i <= cnt; i++) {
      var k = i / cnt;
      out.push('<circle cx="' + n(p0[0] + dx * k) + '" cy="' + n(p0[1] + dy * k) + '" r="' + r + '" fill="rgb(115,115,115)"/>');
    }
    return out.join("");
  }

  function segmentPoints(ix0, iyTop, ix1, iyBot, t) {
    var mid = (iyTop + iyBot) / 2;
    return {
      a: [[ix0 + t, iyTop + t], [ix1 - t, iyTop + t]],
      b: [[ix1 - t, iyTop + t], [ix1 - t, mid]],
      c: [[ix1 - t, mid], [ix1 - t, iyBot - t]],
      d: [[ix0 + t, iyBot - t], [ix1 - t, iyBot - t]],
      e: [[ix0 + t, mid], [ix0 + t, iyBot - t]],
      f: [[ix0 + t, iyTop + t], [ix0 + t, mid]],
      g: [[ix0 + t + 0.45, mid], [ix1 - t - 0.45, mid]]
    };
  }

  function stencil(digits) {
    var st = G.stencil;
    var chars = String(digits || "").slice(0, 6);
    var out = [];

    // знак «=» перед трафаретом
    [0.2, 1.8].forEach(function (dy) {
      out.push(rectEl(st.x0 - 7.5, st.barsY + dy, 6.0, 1.0, G.textBlack));
    });

    var cellTop = st.barsY + st.barH + st.lift;
    for (var i = 0; i < 6; i++) {
      var cx0 = st.x0 + i * (st.cellW + st.gap);
      out.push(rectEl(cx0, st.barsY, st.cellW, st.barH, G.textBlack));

      var ix0 = cx0 + 1.0, ix1 = cx0 + st.cellW - 1.0;
      var iyTop = cellTop + 0.9, iyBot = cellTop + st.cellH - 0.9;
      var t = 0.78;
      var pts = segmentPoints(ix0, iyTop, ix1, iyBot, t);

      ["a", "b", "c", "d", "e", "f", "g"].forEach(function (s) {
        out.push(dottedLine(pts[s][0], pts[s][1]));
      });

      if (i < chars.length && SEGMENTS[chars[i]]) {
        var strokeW = 0.9 * PT_MM;   // как в Layout.swift: ctx.setLineWidth(0.9 * ptPerMM)
        if (chars[i] === "1") {
          var midY = (iyTop + iyBot) / 2;
          out.push(lineEl(ix1 - t, iyTop + t, ix0 + t, midY, strokeW, G.textBlack, "round"));
          out.push(lineEl(ix1 - t, iyTop + t, ix1 - t, iyBot - t, strokeW, G.textBlack, "round"));
        } else {
          SEGMENTS[chars[i]].split("").forEach(function (s) {
            out.push(lineEl(pts[s][0][0], pts[s][0][1], pts[s][1][0], pts[s][1][1], strokeW, G.textBlack, "round"));
          });
        }
      }
    }
    return out.join("");
  }

  /** Адрес контакта для печати: строки «улица, квартира» и «город».
   *  Поддерживает и структуру {city, street, unit}, и старую строку {address}. */
  function contactAddress(c) {
    c = c || {};
    if (c.city || c.street || c.unit) {
      var streetLine = String(c.street || "").trim();
      var u = String(c.unit || "").trim();
      if (u) streetLine = streetLine ? streetLine + ", " + u : u;
      var lines = [];
      if (streetLine) lines.push(streetLine);
      var city = String(c.city || "").trim();
      if (city) lines.push(city);
      return lines.join("\n");
    }
    return String(c.address || "");
  }

  /** SVG-разметка листа A4 (297 × 210 мм) со всеми элементами наклейки. */
  function buildLabelSvg(sender, recipient) {
    sender = sender || {};
    recipient = recipient || {};
    var parts = [];
    parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + G.pageW + 'mm" height="' + G.pageH + 'mm" ' +
      'viewBox="0 0 ' + G.pageW + " " + G.pageH + '" preserveAspectRatio="xMidYMid meet" shape-rendering="geometricPrecision">');
    parts.push(rectEl(0, 0, G.pageW, G.pageH, "#ffffff"));
    parts.push(addressBlock(G.sender, "От кого", sender.name, "Откуда", contactAddress(sender), sender.index));
    parts.push(addressBlock(G.recip, "Кому", recipient.name, "Куда", contactAddress(recipient), recipient.index));
    parts.push(stencil(recipient.index));
    parts.push("</svg>");
    return parts.join("");
  }

  /** Отдельный HTML-документ для печати/PDF: ровно один лист A4, поля 0. */
  function buildLabelHtml(sender, recipient) {
    return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Наклейка на конверт A4</title>' +
      "<style>@page{size:297mm 210mm;margin:0}html,body{margin:0;padding:0;background:#fff}" +
      "svg{display:block;width:297mm;height:210mm}" +
      "@media print{html,body{width:297mm;height:210mm;overflow:hidden}}</style></head><body>" +
      buildLabelSvg(sender, recipient) + "</body></html>";
  }

  root.LabelLayout = {
    GEOMETRY: G,
    buildLabelSvg: buildLabelSvg,
    buildLabelHtml: buildLabelHtml,
    mmWidth: mmWidth
  };
})(typeof window !== "undefined" ? window : this);
