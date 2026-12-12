function getHktDateString(offsetDays = 0) {
  const now = new Date();
  const hktMs = now.getTime() + 8 * 60 * 60 * 1000 + offsetDays * 86400 * 1000;
  return new Date(hktMs).toISOString().slice(0, 10);
}

async function fetchJsonSafe(url) {
  try {
    const bust = `${url}&_=${Date.now()}`;
    const resp = await fetch(bust, {
      cache: "no-store",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; HKIA-FIDS-UI/1.0)",
        "Accept": "application/json",
        "Cache-Control": "no-cache",
        "Pragma": "no-cache"
      }
    });
    if (!resp.ok) return [];
    return await resp.json();
  } catch {
    return [];
  }
}

module.exports = async function handler(req, res) {
  const arrival = req.query?.arrival === "true" ? "true" : "false";
  const hktHour = new Date(Date.now() + 8 * 3600 * 1000).getUTCHours();
  const isEarlyMorning = hktHour < 3;
  const yesterday = getHktDateString(-1);
  const today = getHktDateString(0);
  const tomorrow = getHktDateString(1);

  const base = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past";
  const urlEn = `${base}?date=${today}&lang=en&cargo=false&arrival=${arrival}`;
  const urlZh = `${base}?date=${today}&lang=zh_HK&cargo=false&arrival=${arrival}`;
  const urlEnNext = `${base}?date=${tomorrow}&lang=en&cargo=false&arrival=${arrival}`;
  const urlZhNext = `${base}?date=${tomorrow}&lang=zh_HK&cargo=false&arrival=${arrival}`;
  const urlEnPrev = `${base}?date=${yesterday}&lang=en&cargo=false&arrival=${arrival}`;
  const urlZhPrev = `${base}?date=${yesterday}&lang=zh_HK&cargo=false&arrival=${arrival}`;

  try {
    const [en, zh, enNext, zhNext, enPrev, zhPrev] = await Promise.all([
      fetchJsonSafe(urlEn),
      fetchJsonSafe(urlZh),
      fetchJsonSafe(urlEnNext),
      fetchJsonSafe(urlZhNext),
      isEarlyMorning ? fetchJsonSafe(urlEnPrev) : Promise.resolve([]),
      isEarlyMorning ? fetchJsonSafe(urlZhPrev) : Promise.resolve([])
    ]);

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(200).json({
      yesterday: isEarlyMorning ? yesterday : null,
      date: today,
      tomorrow,
      arrival: arrival === "true",
      en,
      zh,
      enNext,
      zhNext,
      enPrev,
      zhPrev
    });
  } catch (err) {
    res.status(502).json({ error: "Failed to fetch HKIA Open Data" });
  }
}
