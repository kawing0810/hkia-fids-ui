(function () {
  const MAX_LINES_PER_PAGE = 28; // 一般螢幕上限 28 行
  const LAST_PANEL_MAX_LINES = 26; // 第 4 面保留底部藍底「現在時間」列
  const STORAGE_KEY = "hkia_fids_prefs_v1";
  let mode = "departures";
  let langMode = "en";
  let currentLang = "en";
  let page = 0;
  let isPortrait = true;
  let isMulti = false;
  let useLiveData = false;
  let controlsHidden = false;
  let arrivalHall = "Hall A";
  let liveCache = { departures: null, arrivals: null };

  const wall = document.getElementById("fids-wall");
  const previewBar = document.querySelector(".preview-bar");
  const nextPageBtn = document.getElementById("next-page");
  const hallBtn = document.getElementById("toggle-hall");
  const portraitBtn = document.getElementById("toggle-portrait");
  const multiBtn = document.getElementById("toggle-multi");
  const liveBtn = document.getElementById("toggle-live");
  const controlsBtn = document.getElementById("toggle-controls");

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        mode,
        langMode,
        isMulti,
        useLiveData,
        controlsHidden,
        arrivalHall
      }));
    } catch {}
  }

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (p.mode) mode = p.mode;
      if (p.langMode) {
        langMode = p.langMode;
        currentLang = langMode === "zh" ? "zh" : "en";
      }
      if (typeof p.isMulti === "boolean") isMulti = p.isMulti;
      if (typeof p.useLiveData === "boolean") useLiveData = p.useLiveData;
      if (typeof p.controlsHidden === "boolean") controlsHidden = p.controlsHidden;
      if (p.arrivalHall === "Hall A" || p.arrivalHall === "Hall B") arrivalHall = p.arrivalHall;
    } catch {}
  }

  loadPrefs();

  function classifyStatus(enText) {
    const s = (enText || "").toLowerCase();
    if (s.includes("cancel") || s.includes("final call") || s.includes("gate closed") || s.includes("gate change") || s.includes("delay")) {
      return "status-red";
    }
    if (s.startsWith("est") || s.startsWith("預計")) {
      return "status-est";
    }
    if (s.startsWith("at gate") || s.startsWith("landed") || s.startsWith("到閘口") || s.startsWith("降落於")) {
      return "status-yellow";
    }
    if (s.startsWith("dep")) {
      return "status-green";
    }
    return "status-white";
  }

  function formatStatus(enText, zhText, cls) {
    if (cls === "status-est") {
      const enMatch = (enText || "").match(/\d{2}:\d{2}/);
      const zhMatch = (zhText || "").match(/\d{2}:\d{2}/);
      const timeEn = enMatch ? enMatch[0] : "";
      const timeZh = zhMatch ? zhMatch[0] : timeEn;
      return {
        en: ["Est", timeEn],
        zh: ["預計", timeZh]
      };
    }
    const enLower = (enText || "").toLowerCase();
    if (enLower.startsWith("at gate") || enLower.startsWith("landed")) {
      const mEn = (enText || "").match(/^(.*?)\s+(\d{2}:\d{2})/);
      if (mEn) {
        const zhLabel = enLower.startsWith("at gate") ? "到閘口" : "降落於";
        return {
          split: true,
          en: [mEn[1].trim(), mEn[2]],
          zh: [zhLabel, mEn[2]]
        };
      }
    }
    return { en: enText || "", zh: zhText || "" };
  }

  function formatAisle(raw) {
    const s = (raw || "").trim();
    if (/^[A-Za-z]{2}$/.test(s)) {
      return `${s[0]},${s[1]}`;
    }
    return s;
  }

  function formatShortDate(isoDate) {
    if (!isoDate) return "";
    const parts = isoDate.split("-");
    if (parts.length !== 3) return isoDate;
    return `${parts[2]}/${parts[1]}`;
  }

  function mapFlightDay(enDays, zhDays, targetDate, isArrival, dayDateLabel) {
    const enDay = (Array.isArray(enDays) ? enDays : []).find(d => d.date === targetDate)
      || (Array.isArray(enDays) ? enDays[enDays.length - 1] : null);
    const zhDay = (Array.isArray(zhDays) ? zhDays : []).find(d => d.date === targetDate)
      || (Array.isArray(zhDays) ? zhDays[zhDays.length - 1] : null);
    if (!enDay || !Array.isArray(enDay.list)) return [];

    const zhList = (zhDay && Array.isArray(zhDay.list)) ? zhDay.list : [];
    return enDay.list.map((item, idx) => {
      const zhItem = zhList[idx] || {};
      const flights = (item.flight || []).map(f => f.no).filter(Boolean);
      const iataList = isArrival ? item.origin : item.destination;
      const codes = Array.isArray(iataList) && iataList.length > 0 ? iataList : ["---"];
      const cities = codes.map(code => (
        typeof IATA_CITIES !== "undefined" && IATA_CITIES[code]
          ? IATA_CITIES[code]
          : { en: code, zh: code }
      ));
      const statusClass = classifyStatus(item.status);
      return {
        time: item.time || "",
        dayDate: dayDateLabel || null,
        flights: flights.length ? flights : ["--"],
        city: cities[0],
        cities: cities.length > 1 ? cities : null,
        terminal: item.terminal || "",
        aisle: formatAisle(item.aisle),
        gate: isArrival ? (item.hall || "") : (item.gate || ""),
        statusClass,
        status: formatStatus(item.status, zhItem.status, statusClass)
      };
    });
  }

  function timeToMinutes(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec((hhmm || "").trim());
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  function shouldKeepTodayRow(row, nowTime, isArrival) {
    const nowMin = timeToMinutes(nowTime);
    const schedMin = timeToMinutes(row.time);
    const rawEn = (Array.isArray(row.status.en) ? row.status.en.join(" ") : (row.status.en || "")).toLowerCase();

    if (!isArrival) {
      // 已起飛航班不顯示
      if (rawEn.startsWith("dep")) return false;
      // 尚未到預定時間者保留
      if (schedMin !== null && nowMin !== null && schedMin >= nowMin) return true;
      // 已過預定時間但仍未起飛（延誤 Est、Boarding、Final Call、Gate Closed、Gate Change）：持續顯示
      if (row.statusClass === "status-est") {
        const estMin = timeToMinutes(Array.isArray(row.status.en) ? row.status.en[1] : "");
        return estMin === null || nowMin === null || estMin >= nowMin - 15;
      }
      if (rawEn.includes("board") || rawEn.includes("final") || rawEn.includes("gate") || rawEn.includes("delay")) {
        return true;
      }
      // 取消航班於預定時間後保留 30 分鐘
      if (rawEn.includes("cancel") && schedMin !== null && nowMin !== null) {
        return nowMin - schedMin <= 30;
      }
      return false;
    }

    // 抵港模式：預定時間未到、預計到達、或已泊位/著陸 30 分鐘內保留（排除昨日提前到站如 23:45）
    if (schedMin !== null && nowMin !== null && schedMin >= nowMin) return true;
    if (row.statusClass === "status-est") {
      const estMin = timeToMinutes(Array.isArray(row.status.en) ? row.status.en[1] : "");
      return estMin === null || nowMin === null || estMin >= nowMin - 15;
    }
    const actMatch = rawEn.match(/\d{2}:\d{2}/);
    const actMin = actMatch ? timeToMinutes(actMatch[0]) : schedMin;
    if (actMin !== null && nowMin !== null) {
      const diff = nowMin - actMin;
      return diff >= -5 && diff <= 30;
    }
    return false;
  }

  function shouldKeepYesterdayRow(row, nowTime, isArrival) {
    const nowMin = timeToMinutes(nowTime);
    if (nowMin === null || nowMin >= 180) return false; // 僅凌晨 00:00-02:59 保留前日跨午夜班次
    const rawEn = (Array.isArray(row.status.en) ? row.status.en.join(" ") : (row.status.en || "")).toLowerCase();

    if (!isArrival) {
      if (rawEn.startsWith("dep") || rawEn.includes("cancel")) return false;
      if (row.statusClass === "status-est") {
        const estMin = timeToMinutes(Array.isArray(row.status.en) ? row.status.en[1] : "");
        return estMin !== null && estMin < 180 && estMin >= nowMin - 15;
      }
      return rawEn.includes("board") || rawEn.includes("final") || rawEn.includes("gate") || rawEn.includes("delay");
    }

    if (row.statusClass === "status-est") {
      const estMin = timeToMinutes(Array.isArray(row.status.en) ? row.status.en[1] : "");
      return estMin !== null && estMin < 180 && estMin >= nowMin - 15;
    }
    const actMatch = rawEn.match(/\d{2}:\d{2}/);
    const actMin = actMatch ? timeToMinutes(actMatch[0]) : null;
    if (actMin !== null && actMin < 180) {
      const diff = nowMin - actMin;
      return diff >= -5 && diff <= 30;
    }
    return false;
  }

  function mapLiveResponse(payload, isArrival) {
    const prevRows = (payload.yesterday && Array.isArray(payload.enPrev) && payload.enPrev.length)
      ? mapFlightDay(payload.enPrev, payload.zhPrev, payload.yesterday, isArrival, null)
      : [];
    const todayRows = mapFlightDay(payload.en, payload.zh, payload.date, isArrival, null);
    const nextDateLabel = formatShortDate(payload.tomorrow);
    const nextRows = mapFlightDay(payload.enNext, payload.zhNext, payload.tomorrow, isArrival, nextDateLabel);
    const nowTime = getHktTime();

    const carryoverPrev = prevRows.filter(r => shouldKeepYesterdayRow(r, nowTime, isArrival));
    const upcomingToday = todayRows.filter(r => shouldKeepTodayRow(r, nowTime, isArrival));
    const combined = [...carryoverPrev, ...upcomingToday, ...nextRows];
    return combined.length > 0 ? combined : todayRows;
  }

  async function fetchLiveFlights() {
    if (!useLiveData) return;
    if (window.location.protocol === "file:") {
      liveBtn.textContent = "請改開 localhost:8787";
      liveBtn.classList.remove("active");
      useLiveData = false;
      return;
    }
    const isArrival = mode === "arrivals";
    const key = isArrival ? "arrivals" : "departures";
    try {
      liveBtn.textContent = "載入中...";
      const res = await fetch(`/api/flights?arrival=${isArrival}&_t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const payload = await res.json();
      liveCache[key] = mapLiveResponse(payload, isArrival);
      liveBtn.textContent = `HKIA 即時 (${getHktTime()})`;
      render();
    } catch (err) {
      console.error("HKIA Live fetch error:", err);
      liveBtn.textContent = "連線失敗(請確認start.bat)";
      liveBtn.classList.remove("active");
      useLiveData = false;
    }
  }

  function getHktTime() {
    const now = new Date();
    const hkt = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Hong_Kong" }));
    const hh = String(hkt.getHours()).padStart(2, "0");
    const mm = String(hkt.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function paginatePanels(rows, panelCount, overrideMode) {
    const activeMode = overrideMode || mode;
    const pages = [];
    let idx = 0;

    const hasBanner = activeMode === "t2-checkin" || activeMode === "departures-checkin";
    const maxLines = hasBanner ? 26 : MAX_LINES_PER_PAGE;
    if (!isMulti) {
      while (idx < rows.length) {
        const current = [];
        let lines = 0;
        while (idx < rows.length) {
          const rowLines = Math.max(
            Math.min(2, Math.max(1, rows[idx].flights.length)),
            Array.isArray(rows[idx].cities) && rows[idx].cities.length > 1 ? 2 : 1
          );
          if (lines + rowLines > maxLines && current.length > 0) break;
          current.push(rows[idx]);
          lines += rowLines;
          idx++;
        }
        pages.push(current);
      }
      return pages.length > 0 ? pages : [[]];
    }

    // 聯屏模式：前幾面各 28 行（報到區含橫幅為 26 行、接機大堂每塊 8 行），只有明確帶 timebar 的最後一面少 2 行
    if (overrideMode === "arrival-hall") {
      for (let p = 0; p < panelCount; p++) {
        const current = [];
        let lines = 0;
        while (idx < rows.length) {
          const rowLines = Math.max(
            Math.min(2, Math.max(1, rows[idx].flights.length)),
            Array.isArray(rows[idx].cities) && rows[idx].cities.length > 1 ? 2 : 1
          );
          if (lines + rowLines > 8 && current.length > 0) break;
          current.push(rows[idx]);
          lines += rowLines;
          idx++;
        }
        pages.push(current);
      }
      return pages;
    }

    const lastHasTimeBar = overrideMode !== "t1-4only" && overrideMode !== "t2-2only";
    for (let p = 0; p < panelCount; p++) {
      const limit = (p === panelCount - 1 && lastHasTimeBar) ? (hasBanner ? 24 : LAST_PANEL_MAX_LINES) : maxLines;
      const current = [];
      let lines = 0;
      while (idx < rows.length) {
        const rowLines = Math.min(2, Math.max(1, rows[idx].flights.length));
        if (lines + rowLines > limit && current.length > 0) break;
        current.push(rows[idx]);
        lines += rowLines;
        idx++;
      }
      pages.push(current);
    }
    return pages;
  }

  function biCell(enHtml, zhHtml) {
    return `<div class="bi-box"><span class="bi-layer bi-en">${enHtml}</span><span class="bi-layer bi-zh">${zhHtml}</span></div>`;
  }

  let wallMarkedNextDay = false;

  function buildPanelHtml(rows, maxLines, showTimeBar, panelMode) {
    const activeMode = panelMode || mode;
    const isT2 = activeMode === "t2-checkin";
    const isCheckin = activeMode === "departures-checkin" || isT2;
    const isDep = activeMode === "departures" || isCheckin;

    const headerHtml = isCheckin
      ? `
        <th class="col-time">${biCell("Time", "時間")}</th>
        <th class="col-flight">${biCell("Flight", "航班")}</th>
        <th class="col-aisle">${biCell("Aisle", isT2 ? "行段" : "段")}</th>
        <th class="col-city">${biCell("Destination", "目的地")}</th>
        <th class="col-gate">${biCell("Gate", "閘口")}</th>
        <th class="col-status">${biCell("Status", "現況")}</th>
      `
      : (isDep
        ? `
          <th class="col-time">${biCell("Time", "時間")}</th>
          <th class="col-flight">${biCell("Flight", "航班")}</th>
          <th class="col-city">${biCell("Destination", "目的地")}</th>
          <th class="col-gate">${biCell("Gate", "閘口")}</th>
          <th class="col-status">${biCell("Status", "現況")}</th>
        `
        : `
          <th class="col-time">${biCell("Time", "時間")}</th>
          <th class="col-flight">${biCell("Flight", "航班")}</th>
          <th class="col-city">${biCell("From", "出發地")}</th>
          <th class="col-gate">${biCell("Hall", "大堂")}</th>
          <th class="col-status">${biCell("Status", "現況")}</th>
        `);

    let usedLines = 0;
    const rowsHtml = rows.map(row => {
      const hasCodeshare = row.flights.length > 1;
      const aisleCellFirst = isCheckin
        ? `<td class="aisle-cell"><div class="gate-box"><span class="gate-text">${row.aisle || "&nbsp;"}</span></div></td>`
        : "";
      const aisleCellExtra = isCheckin
        ? `<td class="aisle-cell"><div class="gate-box"><span class="gate-text">&nbsp;</span></div></td>`
        : "";

      const hasMultiCity = Array.isArray(row.cities) && row.cities.length > 1;
      const lineCount = Math.max(
        Math.min(2, Math.max(1, row.flights.length)),
        hasMultiCity ? 2 : 1
      );
      const displayFlights = lineCount > 1
        ? [row.flights[0], row.flights[1] || ""]
        : [row.flights[0]];
      const extraCodeshares = row.flights.length > 2 ? row.flights.slice(1) : null;

      return displayFlights.map((flightCode, idx) => {
        usedLines++;
        const isFirst = idx === 0;
        const flightCls = hasCodeshare
          ? `flight ${isFirst ? "codeshare-first" : "codeshare-second"}`
          : "flight";
        const cityCls = hasMultiCity
          ? `city ${isFirst ? "multicity-first" : "multicity-second"}`
          : "city";

        let flightInnerHtml = `<span class="flight-code">${flightCode || "&nbsp;"}</span>`;
        if (!isFirst && extraCodeshares) {
          const trackItems = [...extraCodeshares, extraCodeshares[0]];
          flightInnerHtml = `
            <div class="codeshare-ticker" data-count="${extraCodeshares.length}">
              <div class="codeshare-track">
                ${trackItems.map(c => `<span class="flight-code">${c}</span>`).join("")}
              </div>
            </div>
          `;
        }

        let statusHtml = "";
        if (isFirst) {
          if ((row.statusClass === "status-est" || row.status.split) && Array.isArray(row.status.en)) {
            const [labelEn, tEn] = row.status.en;
            const [labelZh, tZh] = row.status.zh;
            const clsName = row.statusClass === "status-est" ? "status-est" : `status-est ${row.statusClass}`;
            statusHtml = biCell(
              `<div class="${clsName}"><span>${labelEn}</span><span>${tEn}</span></div>`,
              `<div class="${clsName}"><span>${labelZh}</span><span>${tZh}</span></div>`
            );
          } else {
            statusHtml = biCell(
              `<span class="${row.statusClass}">${row.status.en}</span>`,
              `<span class="${row.statusClass}">${row.status.zh}</span>`
            );
          }
        }

        let cityHtml = "";
        let isLongCity = false;
        if (hasMultiCity) {
          const cObj = row.cities[idx];
          if (cObj) {
            cityHtml = biCell(cObj.en, cObj.zh);
            isLongCity = (cObj.en || "").length >= 13 || (cObj.zh || "").length >= 6;
          }
        } else if (isFirst) {
          cityHtml = biCell(row.city.en, row.city.zh);
          isLongCity = (row.city.en || "").length >= 13 || (row.city.zh || "").length >= 6;
        }
        const finalCityCls = isLongCity ? `${cityCls} city-long` : cityCls;

        const showDayFlip = isFirst && row.dayDate && !wallMarkedNextDay;
        if (showDayFlip) wallMarkedNextDay = true;
        const timeHtml = !isFirst
          ? `<span class="time-text"></span>`
          : (showDayFlip
            ? `<div class="date-flip-box show-time"><span class="df-layer df-time">${row.time}</span><span class="df-layer df-date">${row.dayDate}</span></div>`
            : `<span class="time-text">${row.time}</span>`);

        return `
          <tr>
            <td class="time">${timeHtml}</td>
            <td class="${flightCls}">${flightInnerHtml}</td>
            ${isFirst ? aisleCellFirst : aisleCellExtra}
            <td class="${finalCityCls}">${cityHtml}</td>
            <td class="gate-cell"><div class="gate-box"><span class="gate-text">${isFirst && row.gate ? row.gate : "&nbsp;"}</span></div></td>
            <td class="status">${statusHtml}</td>
          </tr>
        `;
      }).join("");
    }).join("");

    const emptyAisle = isCheckin ? `<td class="aisle-cell"><div class="gate-box"><span class="gate-text">&nbsp;</span></div></td>` : "";
    let emptyHtml = "";
    for (let i = usedLines; i < maxLines; i++) {
      emptyHtml += `
        <tr>
          <td class="time"><span class="time-text">&nbsp;</span></td>
          <td class="flight"><span class="flight-code">&nbsp;</span></td>
          ${emptyAisle}
          <td class="city">&nbsp;</td>
          <td class="gate-cell"><div class="gate-box"><span class="gate-text">&nbsp;</span></div></td>
          <td class="status">&nbsp;</td>
        </tr>
      `;
    }

    const colSpan = isCheckin ? 6 : 5;
    const timeRowHtml = showTimeBar
      ? `
        <tr class="time-now-tr">
          <td colspan="${colSpan}" class="time-now-td">
            <div class="fids-time-bar ${currentLang}">
              ${biCell("Time Now", "現在時間")}
              <span class="time-digits">${getHktTime()}</span>
            </div>
          </td>
        </tr>
      `
      : "";

    const bannerHtml = isT2
      ? `<div class="checkin-banner ${currentLang}">${biCell("Terminal 2 Check-in", "二號客運大樓航班登記")}</div>`
      : (isCheckin
        ? `<div class="checkin-banner t1-banner ${currentLang}">${biCell("Terminal 1 Check-in", "一號客運大樓航班登記")}</div>`
        : "");
    const modeClass = isT2 ? " mode-t2" : (isCheckin ? " mode-checkin" : (activeMode === "arrivals" ? " mode-arrivals" : ""));
    const portraitClass = (isPortrait || isMulti) ? " portrait" : "";
    const t2SingleClass = (!isMulti && isT2) ? " t2-single" : "";

    return `
      <div class="fids-container${portraitClass}${t2SingleClass}">
        ${bannerHtml}
        <table class="fids-table ${currentLang}${modeClass}" cellspacing="0" cellpadding="0">
          <thead><tr>${headerHtml}</tr></thead>
          <tbody>${rowsHtml}${emptyHtml}${timeRowHtml}</tbody>
        </table>
      </div>
    `;
  }

  function isT2Flight(row) {
    if (row.terminal && row.terminal.toUpperCase() === "T2") return true;
    return /^[P-W]/i.test((row.aisle || "").trim());
  }

  function isGateClosed(row) {
    const en = (Array.isArray(row.status?.en) ? row.status.en.join(" ") : (row.status?.en || "")).toLowerCase();
    const zh = (Array.isArray(row.status?.zh) ? row.status.zh.join(" ") : (row.status?.zh || ""));
    return en.includes("gate closed") || zh.includes("閘口關閉");
  }

  function getActiveRows(targetMode) {
    const m = targetMode || mode;
    let rows = FIDS_DATA[m];
    if (useLiveData) {
      const key = m === "arrivals" ? "arrivals" : "departures";
      if (Array.isArray(liveCache[key]) && liveCache[key].length > 0) {
        if (m === "t2-checkin") {
          rows = liveCache[key].filter(isT2Flight);
        } else if (m === "departures-checkin") {
          rows = liveCache[key].filter(r => !isT2Flight(r));
        } else {
          rows = liveCache[key];
        }
      }
    }
    return m === "departures" ? rows.filter(r => !isGateClosed(r)) : rows;
  }

  function buildPosterHtml() {
    return `
      <div class="fids-container portrait poster-screen">
        <div class="poster-body">
          <div class="poster-mascot-wrap">
            <svg class="poster-mascot-svg" viewBox="0 0 80 80" aria-hidden="true">
              <circle cx="40" cy="36" r="24" fill="#1d6fe8"/>
              <ellipse cx="40" cy="40" rx="18" ry="15" fill="#7ec4ff"/>
              <circle cx="33" cy="34" r="3" fill="#002060"/>
              <circle cx="47" cy="34" r="3" fill="#002060"/>
              <path d="M36 42 Q40 46 44 42" stroke="#002060" stroke-width="2.5" fill="none" stroke-linecap="round"/>
              <rect x="26" y="56" width="28" height="14" rx="7" fill="#0044aa"/>
              <path d="M22 18 Q40 8 58 18" stroke="#ffffff" stroke-width="3" fill="none" stroke-linecap="round"/>
            </svg>
          </div>
          <div class="poster-hotline-box">
            <div class="poster-hotline-label">機場熱線<br/>Airport Hotline</div>
            <div class="poster-hotline-num">2181 8888</div>
          </div>
          <div class="poster-notice">
            <span class="poster-notice-wet-zh">如發現地面濕滑，</span><br/>請即通知員工處理。<br/>
            <span style="font-size:0.85em;opacity:0.95;">Inform the staff if the floor is wet.</span>
          </div>
        </div>
        <div class="fids-time-bar poster-time-bar ${currentLang}">
          ${biCell("Time Now", "現在時間")}
          <span class="time-digits">${getHktTime()}</span>
        </div>
      </div>
    `;
  }

  function buildArrivalEndcapHtml() {
    return `
      <div class="fids-container poster-screen arrival-endcap">
        <div class="poster-body arrival-belongings-poster">
          <div class="poster-hkia-mark" aria-hidden="true">
            <svg viewBox="0 0 80 32" width="100%" height="100%">
              <path d="M8 22 C24 8, 42 8, 56 18 C62 12, 68 10, 74 11 C64 15, 58 21, 52 25 C40 16, 25 16, 8 22 Z" fill="#ffffff" opacity="0.92"/>
              <path d="M16 14 C28 5, 42 5, 53 13 C42 9, 29 9, 16 14 Z" fill="#9fd0ff" opacity="0.85"/>
            </svg>
          </div>
          <div class="poster-belongings-zh">請小心看管<br/>您的財物</div>
          <div class="poster-belongings-en">Please take care of<br/>your belongings</div>
        </div>
        <div class="fids-time-bar poster-time-bar ${currentLang}">
          ${biCell("Time Now", "現在時間")}
          <span class="time-digits">${getHktTime()}</span>
        </div>
        <div class="arrival-hall-badge">${arrivalHall}</div>
      </div>
    `;
  }

  function render() {
    syncControlUI();
    wallMarkedNextDay = false;
    const isT1Multi8 = isMulti && mode === "departures-checkin";
    const isT2Multi4 = isMulti && mode === "t2-checkin";
    const isDepMulti5 = isMulti && mode === "departures";
    const isArrHall = isMulti && mode === "arrivals";
    wall.className = isMulti
      ? (isArrHall
        ? "fids-wall arrival-hall"
        : (isT1Multi8
          ? "fids-wall multi-8"
          : (isDepMulti5
            ? "fids-wall multi-5"
            : (isT2Multi4 ? "fids-wall multi-4 t2-frameless" : "fids-wall multi-4"))))
      : "fids-wall";

    if (isArrHall) {
      // 接機大堂大屏：7 欄 × 上下各 8 行（共 14 區塊）+ 最右側 Hall B 宣導直屏
      const blocks = paginatePanels(getActiveRows("arrivals"), 14, "arrival-hall");
      let colsHtml = "";
      for (let c = 0; c < 7; c++) {
        const topBlock = buildPanelHtml(blocks[c * 2] || [], 8, false, "arrivals")
          .replace('class="fids-container portrait"', 'class="arrival-block"')
          .replace('class="fids-container"', 'class="arrival-block"');
        const botBlock = buildPanelHtml(blocks[c * 2 + 1] || [], 8, false, "arrivals")
          .replace('class="fids-container portrait"', 'class="arrival-block"')
          .replace('class="fids-container"', 'class="arrival-block"');
        colsHtml += `<div class="arrival-col">${topBlock}${botBlock}</div>`;
      }
      wall.innerHTML = colsHtml + buildArrivalEndcapHtml();
      if (nextPageBtn) {
        nextPageBtn.style.display = "none";
      }
      return;
    }

    if (isT1Multi8) {
      // 最新 T1 報到區 8 屏聯屏：左宣導屏 + 4 面 T1（各 26 行）+ 2 面 T2（各 26 行）+ 右宣導屏
      const t1Panels = paginatePanels(getActiveRows("departures-checkin"), 4, "t1-4only");
      const t2Panels = paginatePanels(getActiveRows("t2-checkin"), 2, "t2-2only");
      const t1Html = t1Panels
        .map(panelRows => buildPanelHtml(panelRows, 26, false, "departures-checkin"))
        .join("");
      const t2Html = t2Panels
        .map(panelRows => buildPanelHtml(panelRows, 26, false, "t2-checkin"))
        .join("");
      wall.innerHTML = buildPosterHtml() + t1Html + t2Html + buildPosterHtml();
      if (nextPageBtn) {
        nextPageBtn.style.display = "none";
      }
      return;
    }

    const activeRows = getActiveRows();
    const hasBanner = mode === "t2-checkin" || mode === "departures-checkin";
    if (isMulti) {
      const panelCount = isDepMulti5 ? 5 : 4;
      const panels = paginatePanels(activeRows, panelCount);
      wall.innerHTML = panels
        .map((panelRows, i) => {
          const isLast = i === panelCount - 1;
          const panelMax = isLast ? (hasBanner ? 24 : LAST_PANEL_MAX_LINES) : (hasBanner ? 26 : MAX_LINES_PER_PAGE);
          return buildPanelHtml(panelRows, panelMax, isLast);
        })
        .join("");
      if (nextPageBtn) {
        nextPageBtn.style.display = "none";
      }
    } else {
      const pages = paginatePanels(activeRows, 1);
      if (page >= pages.length) page = 0;
      wall.innerHTML = buildPanelHtml(pages[page], hasBanner ? 26 : MAX_LINES_PER_PAGE, false);
      if (nextPageBtn) {
        nextPageBtn.style.display = "";
        nextPageBtn.textContent = `換頁 (${page + 1}/${pages.length})`;
      }
    }
  }

  function switchLanguage(nextLang) {
    if (currentLang === nextLang) return;
    currentLang = nextLang;
    const animClass = nextLang === "zh" ? "lang-to-zh" : "lang-to-en";

    const tables = wall.querySelectorAll(".fids-table");
    const timeBars = wall.querySelectorAll(".fids-time-bar");
    const banners = wall.querySelectorAll(".checkin-banner");

    tables.forEach(t => {
      const cls = t.classList.contains("mode-t2")
        ? " mode-t2"
        : (t.classList.contains("mode-checkin")
          ? " mode-checkin"
          : (t.classList.contains("mode-arrivals") ? " mode-arrivals" : ""));
      t.dataset.modeCls = cls;
      t.className = `fids-table ${currentLang}${cls}`;
    });
    timeBars.forEach(b => {
      const isPoster = b.classList.contains("poster-time-bar");
      b.dataset.isPoster = isPoster ? "1" : "";
      b.className = `fids-time-bar${isPoster ? " poster-time-bar" : ""} ${currentLang}`;
    });
    banners.forEach(b => {
      const isT1 = b.classList.contains("t1-banner");
      b.className = `checkin-banner${isT1 ? " t1-banner" : ""} ${currentLang}`;
    });

    void wall.offsetWidth;

    tables.forEach(t => {
      t.className = `fids-table ${currentLang}${t.dataset.modeCls || ""} ${animClass}`;
    });
    timeBars.forEach(b => {
      const isPoster = b.dataset.isPoster === "1" || b.classList.contains("poster-time-bar");
      b.className = `fids-time-bar${isPoster ? " poster-time-bar" : ""} ${currentLang} ${animClass}`;
    });
    banners.forEach(b => {
      const isT1 = b.classList.contains("t1-banner");
      b.className = `checkin-banner${isT1 ? " t1-banner" : ""} ${currentLang} ${animClass}`;
    });
  }

  function triggerPageWipe() {
    const tables = wall.querySelectorAll(".fids-table");
    tables.forEach(t => t.classList.remove("page-animating", "lang-to-zh", "lang-to-en"));
    void wall.offsetWidth;
    tables.forEach(t => t.classList.add("page-animating"));
  }

  function updateClockDigits() {
    const digits = wall.querySelectorAll(".time-digits");
    if (digits.length === 0) return;
    const t = getHktTime();
    digits.forEach(el => { el.textContent = t; });
  }

  function syncControlUI() {
    document.querySelectorAll("[data-mode]").forEach(b => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });
    document.querySelectorAll("[data-lang]").forEach(b => {
      b.classList.toggle("active", b.dataset.lang === langMode);
    });
    portraitBtn.classList.toggle("active", !isMulti);
    multiBtn.classList.toggle("active", isMulti);
    if (liveBtn) liveBtn.classList.toggle("active", useLiveData);
    if (hallBtn) {
      hallBtn.style.display = (isMulti && mode === "arrivals") ? "" : "none";
      hallBtn.textContent = arrivalHall;
    }
    if (previewBar) previewBar.classList.toggle("hidden", controlsHidden);
    document.body.classList.toggle("controls-hidden", controlsHidden);
  }

  function setControlsHidden(hidden) {
    controlsHidden = hidden;
    syncControlUI();
    savePrefs();
  }

  document.querySelectorAll("[data-mode]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-mode]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      mode = btn.dataset.mode;
      page = 0;
      savePrefs();
      render();
      if (useLiveData) fetchLiveFlights();
    });
  });

  document.querySelectorAll("[data-lang]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-lang]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      langMode = btn.dataset.lang;
      savePrefs();
      if (langMode !== "auto") {
        switchLanguage(langMode);
      }
    });
  });

  portraitBtn.addEventListener("click", () => {
    isMulti = false;
    isPortrait = true;
    portraitBtn.classList.add("active");
    multiBtn.classList.remove("active");
    savePrefs();
    render();
  });

  multiBtn.addEventListener("click", () => {
    isMulti = true;
    multiBtn.classList.add("active");
    portraitBtn.classList.remove("active");
    savePrefs();
    render();
  });

  if (liveBtn) {
    liveBtn.addEventListener("click", () => {
      useLiveData = !useLiveData;
      liveBtn.classList.toggle("active", useLiveData);
      savePrefs();
      if (useLiveData) {
        fetchLiveFlights();
      } else {
        liveBtn.textContent = "HKIA 即時數據";
        render();
      }
    });
  }

  if (controlsBtn) {
    controlsBtn.addEventListener("click", () => setControlsHidden(true));
  }

  if (hallBtn) {
    hallBtn.addEventListener("click", () => {
      arrivalHall = arrivalHall === "Hall A" ? "Hall B" : "Hall A";
      savePrefs();
      syncControlUI();
      render();
    });
  }

  wall.addEventListener("dblclick", () => {
    setControlsHidden(!controlsHidden);
  });

  document.addEventListener("keydown", e => {
    if (e.key === "h" || e.key === "H") {
      setControlsHidden(!controlsHidden);
    } else if (!isMulti && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      const pages = paginatePanels(getActiveRows(), 1);
      if (pages.length > 1) {
        page = e.key === "ArrowRight"
          ? (page + 1) % pages.length
          : (page - 1 + pages.length) % pages.length;
        render();
        triggerPageWipe();
      }
    }
  });

  if (nextPageBtn) {
    nextPageBtn.addEventListener("click", () => {
      const pages = paginatePanels(getActiveRows(), 1);
      page = (page + 1) % pages.length;
      render();
      triggerPageWipe();
    });
  }

  function stepCodeshareTickers() {
    const tickers = wall.querySelectorAll(".codeshare-ticker");
    tickers.forEach(ticker => {
      const count = parseInt(ticker.dataset.count, 10) || 0;
      if (count < 2) return;
      const track = ticker.querySelector(".codeshare-track");
      if (!track) return;

      const currentStep = parseInt(ticker.dataset.step || "0", 10);
      const nextStep = currentStep + 1;
      const pct = (100 / (count + 1)) * nextStep;

      track.style.transition = "transform 1300ms linear";
      track.style.transform = `translateY(-${pct}%)`;
      ticker.dataset.step = String(nextStep);

      if (nextStep >= count) {
        setTimeout(() => {
          track.style.transition = "none";
          track.style.transform = "translateY(0%)";
          ticker.dataset.step = "0";
        }, 1320);
      }
    });
  }

  let showingNextDayDate = false;
  function toggleNextDayDate() {
    const boxes = wall.querySelectorAll(".date-flip-box");
    if (boxes.length === 0) return;
    showingNextDayDate = !showingNextDayDate;
    const cls = showingNextDayDate ? "to-date" : "to-time";
    const staticCls = showingNextDayDate ? "show-date" : "show-time";

    boxes.forEach(b => { b.className = "date-flip-box"; });
    void wall.offsetWidth;
    boxes.forEach(b => { b.className = `date-flip-box ${staticCls} ${cls}`; });
  }

  syncControlUI();
  render();
  if (useLiveData) fetchLiveFlights();
  setInterval(updateClockDigits, 1000);
  setInterval(stepCodeshareTickers, 4000);
  setInterval(toggleNextDayDate, 5000);
  setInterval(() => {
    if (useLiveData) fetchLiveFlights();
  }, 60000);
  let lastPageWipeAt = 0;
  setInterval(() => {
    if (langMode === "auto" && Date.now() - lastPageWipeAt > 1600) {
      switchLanguage(currentLang === "zh" ? "en" : "zh");
    }
  }, 10000);
  setInterval(() => {
    if (!isMulti) {
      const pages = paginatePanels(getActiveRows(), 1);
      if (pages.length > 1) {
        page = (page + 1) % pages.length;
        lastPageWipeAt = Date.now();
        render();
        triggerPageWipe();
      }
    }
  }, 25000);
})();
