"use strict";

/* =========================================================
   SASSIBRASS – kawaii uppgifts-app med haj & säl
   ========================================================= */

// Demoläge: öppna sidan med ?demo=1 i adressen för att visa upp appen utan
// att det syns i den riktiga rapporten eller stjäl push-prenumerationen.
const DEMO_MODE = new URLSearchParams(location.search).get("demo") === "1";
const STORAGE_KEY = DEMO_MODE ? "sassibrass_demo_state_v1" : "sassibrass_state_v1";
const BRAINDUMP_STORAGE_KEY = DEMO_MODE ? "sassibrass_demo_braindump_v1" : "sassibrass_braindump_v1";
const TODO_STORAGE_KEY = DEMO_MODE ? "sassibrass_demo_mytodos_v1" : "sassibrass_mytodos_v1";

/* ---------------------------------------------------------
   Push-notiser (Cloudflare Worker)
   --------------------------------------------------------- */
const PUSH_WORKER_URL = "https://sassibrass-push.bella-sassibrass.workers.dev";
const VAPID_PUBLIC_KEY = "BD3EfJvaUYdJgWzqt-OhSEPOIQcQKUkPjwqx1-gzD5iowBG6Lso6Zi591K3Xk8jd7MSOtdDtrxKaaF1dZTGa5fw";

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("sw.js");
  } catch (e) {
    return null;
  }
}

async function getPushSubscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function enablePushNotifications() {
  if (DEMO_MODE) return false;
  if (!("Notification" in window) || !("PushManager" in window)) {
    alert("Din webbläsare stödjer tyvärr inte push-notiser.");
    return false;
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return false;

  const reg = await navigator.serviceWorker.ready;
  const subscription = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
  });

  await fetch(PUSH_WORKER_URL + "/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(subscription)
  }).catch(() => {});

  return true;
}

async function disablePushNotifications() {
  const sub = await getPushSubscription();
  if (sub) {
    await sub.unsubscribe();
  }
  await fetch(PUSH_WORKER_URL + "/unsubscribe", { method: "POST" }).catch(() => {});
}

/* ---------------------------------------------------------
   Hela uppgiftslistan till föräldrapanelen. Räknas fyra veckor
   framåt, så både jämna och udda veckor och varannan dag syns.
   --------------------------------------------------------- */
const VECKODAG_KORT = ["sön", "mån", "tis", "ons", "tor", "fre", "lör"];

const rewardForPanel = (task) => (["food", "love", "both", "none"].includes(task.reward) ? task.reward : "love");

function scheduleSummary() {
  const start = new Date();
  const rader = [];
  TASK_SECTIONS.forEach((section) => {
    section.tasks.forEach((task) => {
      const traffar = {};
      let totalt = 0;
      for (let i = 0; i < 28; i++) {
        const d = new Date(start);
        d.setDate(d.getDate() + i);
        if (!isTaskActiveOnDate(task, d)) continue;
        traffar[d.getDay()] = (traffar[d.getDay()] || 0) + 1;
        totalt += 1;
      }
      if (!totalt) return; // t.ex. en engångsuppgift vars datum har passerat

      const dagar = Object.keys(traffar)
        .map(Number)
        .sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));

      let nar;
      if (task.date) nar = task.date;
      else if (dagar.length === 7 && totalt >= 26) nar = "varje dag";
      else if (dagar.length === 7) nar = "varannan dag";
      else {
        const varannanVecka = dagar.every((d) => traffar[d] <= 2);
        nar = dagar.map((d) => VECKODAG_KORT[d]).join(" ") + (varannanVecka ? " (varannan vecka)" : "");
      }

      rader.push({ section: section.title, text: task.text, when: nar, reward: rewardForPanel(task) });
    });
  });
  return rader;
}

function syncStateToWorker() {
  if (DEMO_MODE) return;
  const allDoneToday = Object.keys(state.completedToday).length >= totalTasksToday();
  const tasks = [];
  TASK_SECTIONS.forEach((section) => {
    activeTasksForSection(section).forEach((t) => {
      tasks.push({ id: t.id, text: t.text, done: isTaskDone(t.id) });
    });
  });
  fetch(PUSH_WORKER_URL + "/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      allDoneToday,
      tasks,
      hunger: state.hunger,
      happiness: state.happiness,
      level: state.level,
      xp: state.xp,
      xpToNext: xpToNext(state.level),
      streak: state.streak,
      petName: state.petName,
      schedule: scheduleSummary(),
      dead: !!state.dead,
      deadAfterDays: state.deadAfterDays || 0,
      julstadStars: state.julstadStars || 0
    })
  }).catch(() => {});
}

/* ---------------------------------------------------------
   Uppgifter, indelade i sektioner för hela dagen
   --------------------------------------------------------- */
// days: valfri lista med veckodagsnummer (0=söndag ... 6=lördag) uppgiften gäller.
// Ingen "days"-lista = uppgiften gäller varje dag.
const DAG_MAN = 1, DAG_TIS = 2, DAG_ONS = 3, DAG_TORS = 4, DAG_FRE = 5, DAG_LOR = 6, DAG_SON = 0;
const SKOLDAGAR = [DAG_MAN, DAG_TIS, DAG_ONS, DAG_TORS, DAG_FRE];

const TASK_SECTIONS = [
  {
    id: "morgon",
    emoji: "🌅",
    title: "Morgonrutin",
    tasks: [
      { id: "vakna", emoji: "☀️", text: "Vakna och sträck på dig", reward: "love" },
      { id: "sminka", emoji: "💄", text: "Sminka dig", reward: "food" },
      { id: "kladd", emoji: "👕", text: "Klä på dig", reward: "love" },
      { id: "har", emoji: "💇‍♀️", text: "Fixa håret", reward: "food" },
      { id: "badda", emoji: "🛏️", text: "Bädda sängen", reward: "love" },
      { id: "affirmation-rutin", emoji: "🪞", text: "Säg veckans affirmation högt under dagen", reward: "food" }
    ]
  },
  {
    id: "frukost",
    emoji: "🍳",
    title: "Frukost",
    tasks: [
      { id: "at-frukost", emoji: "🥣", text: "Ät frukost", reward: "food" },
      { id: "drick-vatten", emoji: "💧", text: "Drick vatten", reward: "food" },
      { id: "drick-kreatin", emoji: "🥤", text: "Drick kreatin", reward: "food" },
      { id: "tander-morgon", emoji: "🪥", text: "Borsta tänderna", reward: "love" }
    ]
  },
  {
    id: "skola",
    emoji: "🎒",
    title: "Till skolan",
    tasks: [
      { id: "padda-bocker", emoji: "💻", text: "Ta med padda och böcker", days: SKOLDAGAR, schoolOnly: true, reward: "love" },
      { id: "schema", emoji: "🗓️", text: "Kolla schemat", days: [DAG_SON, DAG_MAN, DAG_TIS, DAG_ONS, DAG_TORS, DAG_FRE], schoolOnly: true, reward: "food" }
    ]
  },
  {
    id: "hemma",
    emoji: "🏠",
    title: "Hemma efter skolan",
    tasks: [
      {
        id: "matsopor", kvar: true,
        emoji: "🍂",
        text: "Gå ut med matsopor",
        reward: "love",
        schedule: [
          { day: DAG_MAN, weekParity: "even" },
          { day: DAG_ONS, weekParity: "odd" },
          { day: DAG_FRE },
          { day: DAG_LOR, weekParity: "odd" },
          { day: DAG_SON }
        ]
      },
      {
        id: "plastsopor", kvar: true,
        emoji: "♻️",
        text: "Gå ut med plastsopor",
        reward: "food",
        schedule: [
          { day: DAG_TIS, weekParity: "even" },
          { day: DAG_TORS, weekParity: "odd" },
          { day: DAG_SON }
        ]
      },
      {
        id: "metallglas", kvar: true,
        emoji: "🍾",
        text: "Gå ut med metall- och glassopor",
        reward: "love",
        schedule: [{ day: DAG_SON, weekParity: "odd" }]
      },
      {
        id: "papperkartong", kvar: true,
        emoji: "📦",
        text: "Gå ut med papper och kartong",
        reward: "food",
        schedule: [{ day: DAG_SON, weekParity: "odd" }]
      },
      {
        id: "restavfall", kvar: true,
        emoji: "🗑️",
        text: "Gå ut med restavfall",
        reward: "love",
        schedule: [{ day: DAG_SON, weekParity: "odd" }]
      },
      { id: "tvatten", kvar: true, emoji: "🧺", text: "Gå ner med tvätten", days: [DAG_TIS, DAG_LOR], reward: "love" },
      { id: "snygga-rum", emoji: "🧹", text: "Snygga upp rummet", reward: "food" },
      { id: "dammsuga", kvar: true, emoji: "🧺", text: "Dammsuga", days: [DAG_LOR], reward: "love" },
      { id: "stada-badrum", kvar: true, emoji: "🚽", text: "Städa badrummet", days: [DAG_LOR], reward: "food" },
      { id: "nedanvaning", emoji: "📥", text: "Plocka undan grejer från nedanvåningen", reward: "love" },
      { id: "stada-rosa-rummet-2026-09-18", emoji: "🧽", text: "Städa rosa rummet", date: "2026-09-18", reward: "both" },
      { id: "klader-vardagsrum-2026-09-18", emoji: "👚", text: "Ta upp alla kläder från vardagsrummet", date: "2026-09-18", reward: "food" }
    ]
  },
  {
    id: "socialt",
    emoji: "👭",
    title: "Socialt & läxor",
    tasks: [
      { id: "laxa", emoji: "📖", text: "Gör läxan", days: [DAG_MAN, DAG_TIS, DAG_ONS, DAG_TORS, DAG_SON], schoolOnly: true, reward: "food" },
      { id: "kompis", emoji: "💬", text: "Träffa eller prata med en kompis", reward: "love" },
      { id: "piano", emoji: "🎹", text: "Träna piano 10 minuter", days: [DAG_MAN, DAG_ONS], reward: "food" }
    ]
  },
  {
    id: "traning",
    emoji: "🤸‍♀️",
    title: "Cheerleading & träning",
    tasks: [
      { id: "cheerleading", emoji: "🤸‍♀️", text: "Gå på cheerleading", schedule: [{ day: DAG_TORS, weekParity: "odd" }], reward: "food" },
      { id: "duscha", emoji: "🚿", text: "Duscha", schedule: [{ day: DAG_TORS, weekParity: "odd" }], reward: "love" }
    ]
  },
  {
    id: "kvall",
    emoji: "🌙",
    title: "Kvällsrutin",
    tasks: [
      { id: "tvatta-ansikte-kvall", emoji: "💦", text: "Tvätta ansiktet", reward: "love" },
      { id: "tander-kvall", emoji: "🪥", text: "Borsta tänderna", reward: "food" },
      { id: "klader-imorgon", emoji: "🧦", text: "Lägg fram kläder till imorgon", reward: "love" },
      { id: "tandborste-laddning", emoji: "🪥", text: "Ladda eltandborsten", parity: "even", reward: "love" },
      { id: "planera-veckan", emoji: "🗒️", text: "Planera din kommande vecka", days: [DAG_SON], reward: "food" },
      { id: "meditera", emoji: "🧘‍♀️", text: "Meditera", reward: "love" },
      { id: "las-bok", emoji: "📚", text: "Läs bok", reward: "food" },
      { id: "lagga-sig", emoji: "😴", text: "Lägg dig i tid", reward: "food" }
    ]
  },
  {
    // Tillfälligt, se isJulstadActive - försvinner av sig själv efter julafton.
    // Indelat per rum: rooms styr ordning/lås/nedräknare, tasks är bara den
    // platta listan (alla rum sammanslagna) som resten av appen redan förstår
    // sig på (räkning, XP, synk till föräldrapanelen).
    id: "julstad",
    emoji: "🎄",
    title: "Julstäd",
    rooms: [
      {
        id: "vardagsrummet",
        title: "Vardagsrummet",
        emoji: "🛋️",
        tasks: [
          { id: "jul-plocka", emoji: "🧺", text: "Plocka undan", reward: "love" },
          { id: "jul-damma", emoji: "🕸️", text: "Damma, från taket och neråt", reward: "food" },
          { id: "jul-torka-ytor", emoji: "🧽", text: "Dammtorka och torka ytor", reward: "love" },
          { id: "jul-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "food" },
          { id: "jul-moppa", emoji: "🪣", text: "Moppa golvet", reward: "love" },
          { id: "jul-piffa", emoji: "🛋️", text: "Piffa (vik filtar, fluffa kuddar)", reward: "food" },
          { id: "jul-pynta", emoji: "🎄", text: "Pynta", reward: "love" }
        ]
      },
      {
        id: "rosa-rummet",
        title: "Rosa rummet",
        emoji: "🌸",
        tasks: [
          { id: "jul-rosa-plocka", emoji: "🧺", text: "Plocka undan", reward: "love" },
          { id: "jul-rosa-damma", emoji: "🕸️", text: "Damma, från taket och neråt", reward: "food" },
          { id: "jul-rosa-bokhyllor", emoji: "📚", text: "Damma och ställ i ordning bokhyllorna", reward: "love" },
          { id: "jul-rosa-torka-ytor", emoji: "🧽", text: "Dammtorka och torka ytor", reward: "food" },
          { id: "jul-rosa-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "love" },
          { id: "jul-rosa-moppa", emoji: "🪣", text: "Moppa golvet", reward: "food" },
          { id: "jul-rosa-piffa", emoji: "🛋️", text: "Piffa (vik filtar, fluffa kuddar)", reward: "love" },
          { id: "jul-rosa-pynta", emoji: "🎄", text: "Pynta", reward: "food" }
        ]
      },
      {
        id: "badrummet",
        title: "Badrummet",
        emoji: "🚿",
        tasks: [
          { id: "jul-bad-plocka", emoji: "🧺", text: "Plocka undan", reward: "love" },
          { id: "jul-bad-damma", emoji: "🕸️", text: "Damma", reward: "food" },
          { id: "jul-bad-silar", emoji: "🕳️", text: "Tömma silar", reward: "love" },
          { id: "jul-bad-matta-ut", emoji: "📤", text: "Ta ut mattan", reward: "love" },
          { id: "jul-bad-golv", emoji: "🧹", text: "Töm golvet", reward: "food" },
          { id: "jul-bad-spegel", emoji: "🪞", text: "Putsa spegel och duschdörr", reward: "love" },
          { id: "jul-bad-toalett", emoji: "🚽", text: "Toalett", reward: "food" },
          { id: "jul-bad-handfat", emoji: "🚰", text: "Handfat", reward: "love" },
          { id: "jul-bad-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "food" },
          { id: "jul-bad-moppa", emoji: "🪣", text: "Moppa", reward: "love" },
          { id: "jul-bad-pynta", emoji: "🎄", text: "Pynta", reward: "food" },
          { id: "jul-bad-tillbaka", emoji: "📥", text: "Tillbaka med saker och mattan", reward: "love" }
        ]
      },
      {
        id: "ytterhallen",
        title: "Ytterhallen",
        emoji: "🥾",
        tasks: [
          { id: "jul-ytter-ut", emoji: "👟", text: "Allt ut (utomhus)", reward: "love" },
          { id: "jul-ytter-damma", emoji: "🕸️", text: "Damma", reward: "food" },
          { id: "jul-ytter-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "love" },
          { id: "jul-ytter-moppa", emoji: "🪣", text: "Moppa", reward: "food" },
          { id: "jul-ytter-skor", emoji: "👞", text: "Skor och jackor i ordning", reward: "love" }
        ]
      },
      {
        id: "inre-hallen",
        title: "Inre hallen",
        emoji: "🚪",
        tasks: [
          { id: "jul-inre-plocka", emoji: "🧺", text: "Plocka undan", reward: "love" },
          { id: "jul-inre-damma", emoji: "🕸️", text: "Damma", reward: "food" },
          { id: "jul-inre-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "love" },
          { id: "jul-inre-moppa", emoji: "🪣", text: "Moppa", reward: "food" },
          { id: "jul-inre-skor", emoji: "👞", text: "Ställ skorna i ordning", reward: "love" }
        ]
      },
      {
        id: "trappan",
        title: "Trappan upp till andra våningen",
        emoji: "🪜",
        tasks: [
          { id: "jul-trappa-damma", emoji: "🕸️", text: "Damma", reward: "love" },
          { id: "jul-trappa-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "food" },
          { id: "jul-trappa-moppa", emoji: "🪣", text: "Moppa", reward: "love" }
        ]
      },
      {
        id: "koket",
        title: "Köket",
        emoji: "🍽️",
        tasks: [
          { id: "jul-kok-plocka", emoji: "🧺", text: "Plocka undan", reward: "love" },
          { id: "jul-kok-skap", emoji: "🚪", text: "Torka alla skåp", reward: "food" },
          { id: "jul-kok-kakel", emoji: "🧽", text: "Torka kakel och bänkar", reward: "love" },
          { id: "jul-kok-dammsuga", emoji: "🧹", text: "Dammsug", reward: "food" },
          { id: "jul-kok-moppa", emoji: "🪣", text: "Moppa", reward: "love" },
          { id: "jul-kok-pynta", emoji: "🎄", text: "Pynta", reward: "food" }
        ]
      },
      {
        id: "badrummet-uppe",
        title: "Badrummet där uppe",
        emoji: "🛁",
        tasks: [
          { id: "jul-baduppe-matta", emoji: "📤", text: "Ta ut mattan", reward: "love" },
          { id: "jul-baduppe-plocka", emoji: "🧺", text: "Plocka undan", reward: "food" },
          { id: "jul-baduppe-handfat", emoji: "🚰", text: "Handfat", reward: "love" },
          { id: "jul-baduppe-spegel", emoji: "🪞", text: "Spegel", reward: "food" },
          { id: "jul-baduppe-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "love" },
          { id: "jul-baduppe-moppa", emoji: "🪣", text: "Moppa", reward: "food" }
        ]
      },
      {
        // Tänds inte förrän sent på kvällen, se visibleFrom.
        id: "sassas-rum",
        title: "Sassas rum",
        emoji: "🛏️",
        visibleFrom: new Date(2026, 11, 22, 18, 0, 0),
        tasks: [
          { id: "jul-sassa-plocka", emoji: "🧺", text: "Plocka undan", reward: "love" },
          { id: "jul-sassa-damma", emoji: "🕸️", text: "Damma", reward: "food" },
          { id: "jul-sassa-dammsuga", emoji: "🧹", text: "Dammsuga", reward: "love" },
          { id: "jul-sassa-moppa", emoji: "🪣", text: "Moppa", reward: "food" }
        ]
      }
    ],
    get tasks() {
      return this.rooms.filter((r) => !r.visibleFrom || new Date() >= r.visibleFrom).flatMap((r) => r.tasks);
    }
  }
];

const WEEKDAY_NAMES = ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"];

function dayOfYear(date) {
  const start = new Date(date.getFullYear(), 0, 1);
  return Math.floor((date - start) / 86400000) + 1;
}

// Vanligt svenskt veckonummer (ISO 8601, vecka 1 är den med årets första torsdag).
function isoWeekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7; // måndag=1 ... söndag=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

function weekParityMatches(weekParity, date) {
  if (!weekParity) return true;
  const isEvenWeek = isoWeekNumber(date) % 2 === 0;
  return weekParity === "even" ? isEvenWeek : !isEvenWeek;
}

// Skollov: skolrelaterade uppgifter (task.schoolOnly) pausas under dessa
// datumintervall. Fylls på manuellt när hon har lov.
const SCHOOL_BREAKS = [
  { start: "2026-10-26", end: "2026-11-01" } // höstlov
];
function isSchoolBreak(date) {
  const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, "0"), d = String(date.getDate()).padStart(2, "0");
  const iso = `${y}-${m}-${d}`;
  return SCHOOL_BREAKS.some((b) => iso >= b.start && iso <= b.end);
}

// task.days: begränsar till vissa veckodagar. task.parity: "even"/"odd" ger "varannan dag"-uppgifter.
// task.schedule: lista med {day, weekParity} för uppgifter som varierar per dag OCH jämn/udda vecka
// (t.ex. sopsortering), används istället för days/parity när den finns.
function isTaskActiveOnDate(task, date) {
  if (task.date) {
    const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, "0"), d = String(date.getDate()).padStart(2, "0");
    return task.date === `${y}-${m}-${d}`;
  }
  if (task.schoolOnly && isSchoolBreak(date)) return false;
  if (task.schedule) {
    const today = date.getDay();
    return task.schedule.some((rule) => rule.day === today && weekParityMatches(rule.weekParity, date));
  }
  if (task.days && !task.days.includes(date.getDay())) return false;
  if (task.parity) {
    const isEven = dayOfYear(date) % 2 === 0;
    if (task.parity === "even" && !isEven) return false;
    if (task.parity === "odd" && isEven) return false;
  }
  return true;
}
function isTaskActiveToday(task) {
  return isTaskActiveOnDate(task, new Date());
}
/* Sysslor som ligger kvar (kvar: true), till exempel soporna, följer med
   till nästa dag tills de blir gjorda. Allt annat, som att gå upp eller
   ta sig till skolan, försvinner vid midnatt som vanligt.
   state.carried håller id och dagen sysslan först skulle ha gjorts. */
function carriedOn(task, d) {
  if (!task.kvar || !state.carried || !state.carried[task.id]) return false;
  if (extraDateKey(d) !== state.lastActiveDate) return false;
  return true;
}

function carriedSince(task) {
  if (!state.carried || !state.carried[task.id]) return "";
  if (isTaskActiveOnDate(task, new Date())) return "";
  const dag = new Date(state.carried[task.id] + "T12:00:00");
  return WEEKDAY_NAMES[dag.getDay()];
}

// Körs vid dagsbytet, innan dagens bockar nollas.
function carryOverChores(today) {
  const last = state.lastActiveDate;
  const carried = { ...(state.carried || {}) };
  const scheduled = (t, d) => isTaskActiveOnDate(t, d);
  const kvar = [];
  TASK_SECTIONS.forEach((sec) => sec.tasks.forEach((t) => t.kvar && kvar.push(t)));

  if (last) {
    const lastDate = new Date(last + "T12:00:00");
    kvar.forEach((t) => {
      if (state.completedToday[t.id]) delete carried[t.id];
      else if (!carried[t.id] && scheduled(t, lastDate)) carried[t.id] = last;
    });
    // dagar då appen inte öppnades alls
    const d = new Date(lastDate);
    d.setDate(d.getDate() + 1);
    for (let i = 0; i < 31 && extraDateKey(d) < today; i++, d.setDate(d.getDate() + 1)) {
      kvar.forEach((t) => {
        if (!carried[t.id] && scheduled(t, d)) carried[t.id] = extraDateKey(d);
      });
    }
  }
  state.carried = carried;
}

// Julstäd-uppgifter (id börjar på "jul-") lever i egna fält som inte nollas
// varje dygn, allt annat använder den vanliga dagsstatusen.
function isJulstadTaskId(id) {
  return id.startsWith("jul-");
}
function isTaskDone(taskId) {
  return isJulstadTaskId(taskId) ? !!state.julstadDone[taskId] : !!state.completedToday[taskId];
}

function activeTasksForSection(section, date) {
  const d = date === undefined ? new Date() : date;
  if (section.id === "julstad" && !isJulstadActive(d)) return [];
  return section.tasks.filter((t) => isTaskActiveOnDate(t, d) || carriedOn(t, d)).concat(extrasForSection(section.id, d));
}

// Tillfälligt segment, inte en återkommande säsong: aktivt 22 december 2026
// till och med julafton kl 17, sen försvinner det av sig själv.
const JULSTAD_FRAN = new Date(2026, 11, 22, 0, 0, 0);
const JULSTAD_TILL = new Date(2026, 11, 24, 17, 0, 0);
function isJulstadActive(date = new Date()) {
  return date >= JULSTAD_FRAN && date <= JULSTAD_TILL;
}
/* Extrauppgifter som läggs till från föräldrapanelen. Hämtas från workern och
   sparas lokalt, så de finns kvar även utan uppkoppling. */
const EXTRA_STORAGE = DEMO_MODE ? "sassibrass_demo_extra_v1" : "sassibrass_extra_v1";
let extraTasks = [];

function extraDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function loadExtras() {
  try {
    const raw = localStorage.getItem(EXTRA_STORAGE);
    const list = raw ? JSON.parse(raw) : [];
    extraTasks = Array.isArray(list) ? list : [];
  } catch (e) {
    extraTasks = [];
  }
}

async function fetchExtras() {
  if (DEMO_MODE) return;
  try {
    const res = await fetch(PUSH_WORKER_URL + "/extra?date=" + todayStr());
    if (!res.ok) return;
    const data = await res.json();
    if (!Array.isArray(data.tasks)) return;
    extraTasks = data.tasks;
    localStorage.setItem(EXTRA_STORAGE, JSON.stringify(extraTasks));

    // Workern räknar tysta dagar och vinner över telefonens egen räknare,
    // som nollställs så fort appen öppnas.
    if (data.dead && !state.dead) {
      state.dead = true;
      state.deadOn = todayStr();
      state.deadAfterDays = data.deadAfterDays || DEATH_AFTER_DAYS;
      saveState();
      showGraveScreen();
      return;
    }
    if (state.petType) {
      renderTaskSections();
      updateStatsUI();
    }
  } catch (e) {
    // ingen uppkoppling, de sparade extrauppgifterna får duga
  }
}

// Julstäd delas mellan Sassas, Olles och Emils appar (och föräldrapanelen),
// via Sassibrass egen worker som gemensam källa. fetchJulstad hämtar vad
// någon annan hunnit bocka av, syncJulstadToggle skickar ens egna ändringar.
async function fetchJulstad() {
  if (DEMO_MODE || !isJulstadActive()) return;
  try {
    const res = await fetch(PUSH_WORKER_URL + "/julstad");
    if (!res.ok) return;
    const data = await res.json();
    const serverDone = data.done || {};
    const localDone = state.julstadDone || {};
    // Union, inte en ren överskrivning, så en lokal avbockning som ännu
    // inte hunnit till servern (t.ex. gjord innan synken fanns) inte tappas.
    const missingOnServer = Object.keys(localDone).filter((id) => !serverDone[id]);

    state.julstadDone = { ...serverDone, ...localDone };
    state.julstadRewarded = { ...(data.rewarded || {}), ...(state.julstadRewarded || {}) };
    state.julstadStars = Math.max(typeof data.stars === "number" ? data.stars : 0, state.julstadStars || 0);
    saveState();
    if (state.petType) {
      renderTaskSections();
      updateStatsUI();
    }

    missingOnServer.forEach((taskId) => syncJulstadToggle(taskId, true));
  } catch (e) {
    // ingen uppkoppling, det lokalt sparade läget får duga tills vidare
  }
}

async function syncJulstadToggle(taskId, done) {
  if (DEMO_MODE) return;
  try {
    const res = await fetch(PUSH_WORKER_URL + "/julstad/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskId, done })
    });
    if (!res.ok) return;
    const data = await res.json();
    state.julstadDone = data.done || {};
    state.julstadRewarded = data.rewarded || {};
    state.julstadStars = typeof data.stars === "number" ? data.stars : state.julstadStars;
    saveState();
    renderTaskSections();
    updateStatsUI();
  } catch (e) {
    // ingen uppkoppling, den egna avbockningen står kvar lokalt tills vidare
  }
}

function extrasForSection(sectionId, date) {
  const key = extraDateKey(date);
  return extraTasks.filter((t) => (t.section || "hemma") === sectionId && t.date === key);
}

function totalTasksForDate(date) {
  // Julstäd räknas inte in i dagens vanliga uppgiftstotal - den lever i
  // egna fält över flera dagar, se isTaskDone.
  return TASK_SECTIONS.filter((sec) => sec.id !== "julstad").reduce(
    (s, sec) => s + activeTasksForSection(sec, date).length,
    0
  );
}
function totalTasksToday() {
  return totalTasksForDate(new Date());
}

const XP_PER_TASK = 5;
const FOOD_PER_TASK = 1;
const LOVE_PER_TASK = 1;
const MAX_FOOD = 4; // tak på lagret, så mat/kärlek måste tjänas in löpande istället för att hopa sig
const MAX_LOVE = 4;
const BATH_UNLOCK_LEVEL = 10; // nivå då hon får kunna bada sitt djur

function xpToNext(level) {
  return 350 + (level - 1) * 80;
}

/* ---------------------------------------------------------
   Peppiga meddelanden
   --------------------------------------------------------- */
const TASK_MESSAGES = [
  "Wow, du är helt fantastisk! 🦈✨",
  "Ja baby! Uppgift klarad – du krossar det idag! 💪🌊",
  "Din kompis gör en glädjedans för dig! 💃🌟",
  "Klappar med fenorna – du är bäst! 👏🐚",
  "Snyggt jobbat! Ett steg närmre en superdag 🌈",
  "Puts väck! Den uppgiften fanns knappt ens 😎",
  "Du är ostoppbar idag! 🚀",
  "Så himla proffsigt gjort! 🏆",
  "Ännu en vinst i kappsäcken! 🎒✨",
  "Fint jobbat, du tar hand om dig själv så bra 💖",
  "Simmar rakt mot målet, vilken stjärna! ⭐",
  "Det där gjorde du helt suveränt! 🥳",
  "Ditt djur är superstolt över dig just nu 🦭💕",
  "En till avklarad – du är helt magisk 🪄",
  "Woho! Small steps, big vibes 🌊✨",
  "Du visar verkligen vad du går för! 💪",
  "Superpepp-nivå: max! 🔥",
  "Det här är precis den energin vi vill ha! ⚡",
  "Bubblor av glädje överallt! 🫧",
  "Du är typ dagens huvudperson nu 🎬✨"
];

const SECTION_COMPLETE_MESSAGES = [
  "En hel sektion klar! Du är otrolig! 🎉",
  "Helt avklarat – ditt djur gör kullerbyttor av glädje! 🤸‍♀️",
  "Boom! Den kategorin är helt sopren! 🧹✨",
  "Snyggaste avklarade listan någonsin! 🏅",
  "Full pott på den här delen – legendariskt! 👑"
];

const ALL_DONE_MESSAGES = [
  "ALLA uppgifter klara idag?! Du är en LEGEND! 🏆🌊",
  "Perfekt dag uppnådd! Ditt djur simmar glädjevarv! 🦈🎊",
  "Wow wow wow – hela dagen avklarad, streak säkrad! 🔥✨",
  "Du är dagens superhjälte, punkt slut! 🦸‍♀️💖"
];

const LEVEL_UP_MESSAGES = [
  "LEVEL UP! Ditt djur känner sig starkare än någonsin! 🌟",
  "Ny nivå uppnåest – du gör verkligen ett strålande jobb! 🆙💫",
  "Level up! Bonusgodis regnar över er båda! 🍬✨"
];

const FOOD_MESSAGES = [
  "Mums! Precis vad jag behövde 🍤",
  "Så gott! Tack för maten! 😋",
  "Nu är magen glad och nöjd 🥰",
  "Slurp slurp, jättegott! 🌊"
];

const LOVE_MESSAGES = [
  "Åh vad varmt om hjärtat! 💕",
  "Jag älskar dig också! 🥹💖",
  "Kramar tillbaka så hårt jag kan! 🤗",
  "Bästa kompisar för alltid! 💞"
];

const BATH_MESSAGES = [
  "Plask plask, så skönt att bada! 🛁💦",
  "Bubbel bubbel, jag blir så fin och ren! 🫧",
  "Vattnet är perfekt, tack för badet! 💙",
  "Jag simmar av glädje! 🌊✨"
];

const MEDITATION_TIPS = [
  "Andas in genom näsan i 4 sekunder, håll andan i 4, andas sedan ut genom munnen i 4. Upprepa 5 gånger.",
  "Blunda och lyssna efter tre olika ljud du hör runt omkring dig.",
  "Lägg en hand på magen. Känn den gå upp när du andas in, och ner när du andas ut.",
  "Spänn axlarna upp mot öronen, håll i 3 sekunder, släpp och känn hur de blir tunga och avslappnade.",
  "Tänk på något som gjorde dig glad idag, och le lite extra åt det.",
  "Föreställ dig att du flyter lugnt i havet, precis som ditt djur."
];

const GREETING_MORNING = [
  "God morgon! Redo för en superdag? ☀️",
  "Vakna vakna! Idag blir grymt! 🌅"
];
const GREETING_AFTERNOON = [
  "Hallå där! Hur går dagen? 🌊",
  "Snyggt kämpat hittills idag! 💪"
];
const GREETING_EVENING = [
  "Kvällen är här, snart dags att varva ner 🌙",
  "Bra jobbat idag, dags för lite mys! ✨"
];

const LOW_HUNGER_BUBBLE = ["Psst... jag är lite hungrig 🥺🍤", "Magen kurrar lite... mat tack! 🙏"];
const LOW_HAPPINESS_BUBBLE = ["Jag skulle bli superglad av lite kärlek 💗", "Kan jag få en kram? 🥺"];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function isConsecutiveDay(prevStr, curStr) {
  if (!prevStr) return false;
  const prev = new Date(prevStr + "T00:00:00");
  const cur = new Date(curStr + "T00:00:00");
  const diffDays = Math.round((cur - prev) / 86400000);
  return diffDays === 1;
}

/* ---------------------------------------------------------
   State
   --------------------------------------------------------- */
function defaultState() {
  return {
    petType: null,
    petName: "",
    level: 1,
    xp: 0,
    food: 2,
    love: 2,
    hunger: 80,
    happiness: 80,
    lastStatDecayAt: null,
    hasBaby: false,
    babyName: "",
    nextBabyLevel: 30,
    streak: 0,
    lastActiveDate: null,
    completedToday: {},
    rewardedToday: {},
    // Julstäd lever över flera dagar (22-24 dec), så den rör sig i egna fält
    // som dagsåterställningen aldrig nollar. julstadStars räknas om till
    // skumtomtar, 5 stjärnor = 1 tomte.
    julstadDone: {},
    julstadRewarded: {},
    julstadStars: 0,
    totalCompleted: 0,
    sectionsCollapsed: {},
    levelResetV1Applied: false,
    levelBumpV2Applied: false,
    dead: false,
    deadOn: null,
    deadAfterDays: 0
  };
}

let state = loadState();
saveState(); // sparar direkt ifall engångsjusteringarna ovan just kördes

// Engångsjustering: för tillbaka nivån till 1 (siffran var för hög), men
// behåller XP-baren lika full som den redan var, så det bara är numret
// som ändras, inte hur nära hon känns till nästa nivå.
function applyLevelResetMigration(s) {
  if (!s.levelResetV1Applied && s.level > 1) {
    const fillRatio = clamp(s.xp / xpToNext(s.level), 0, 0.99);
    s.level = 1;
    s.xp = Math.floor(fillRatio * xpToNext(1));
  }
  s.levelResetV1Applied = true;
  return s;
}

// Engångsjustering nummer två: nivå 1 var för lågt, hon ska vara på 2.
// Samma princip - behåll hur full baren känns, flytta bara upp numret.
// totalCompleted > 0 skiljer ett riktigt, redan använt djur från ett
// helt nyskapat (som legitimt ska börja på nivå 1 utan att bumpas).
function applyLevelBumpMigration(s) {
  if (!s.levelBumpV2Applied && s.level === 1 && s.totalCompleted > 0) {
    const fillRatio = clamp(s.xp / xpToNext(1), 0, 0.99);
    s.level = 2;
    s.xp = Math.floor(fillRatio * xpToNext(2));
  }
  s.levelBumpV2Applied = true;
  return s;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const merged = applyLevelResetMigration(Object.assign(defaultState(), parsed));
    return applyLevelBumpMigration(merged);
  } catch (e) {
    return defaultState();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function handleDailyReset() {
  const today = todayStr();
  if (state.lastActiveDate === today) return;

  if (state.lastActiveDate) {
    const completedCount = Object.keys(state.completedToday).length;
    const lastActiveDateObj = new Date(state.lastActiveDate + "T00:00:00");
    const wasFullDay = completedCount >= totalTasksForDate(lastActiveDateObj);
    const consecutive = isConsecutiveDay(state.lastActiveDate, today);

    if (wasFullDay && (consecutive || state.streak === 0)) {
      state.streak += 1;
    } else if (!consecutive) {
      state.streak = 0;
    } else if (!wasFullDay) {
      state.streak = 0;
    }

  }

  carryOverChores(today);
  state.completedToday = {};
  state.rewardedToday = {};
  state.lastActiveDate = today;
  saveState();
}

const HUNGER_DECAY_PER_HOUR = 3;
const HAPPINESS_DECAY_PER_HOUR = 3;

// Sänker hunger/humör i takt med hur länge sen hon senast hade appen öppen,
// istället för en engångsminskning per dygn. Håller staplarna i synk med
// "jag är hungrig"-notiserna, som redan resonerar kring verklig förfluten tid.
function applyStatDecay() {
  const now = new Date();
  if (!state.lastStatDecayAt) {
    state.lastStatDecayAt = now.toISOString();
    saveState();
    return;
  }
  const hoursElapsed = (now - new Date(state.lastStatDecayAt)) / (60 * 60 * 1000);
  if (hoursElapsed < 0.1) return; // för kort tid för att vara värt att räkna

  state.hunger = Math.round(clamp(state.hunger - hoursElapsed * HUNGER_DECAY_PER_HOUR, 10, 100));
  state.happiness = Math.round(clamp(state.happiness - hoursElapsed * HAPPINESS_DECAY_PER_HOUR, 10, 100));
  state.lastStatDecayAt = now.toISOString();
  saveState();
}

/* ---------------------------------------------------------
   Pet-figurer (klistermärken) och pynt
   --------------------------------------------------------- */
// Pynt låses upp var tredje nivå och blir kvar (senaste två syns samtidigt,
// så det känns som en växande samling utan att bli rörigt).
const ACCESSORY_TIERS = [
  {
    level: 3,
    label: "Stjärnpannband",
    markup: `<g transform="translate(122,40) rotate(15)">
      <path d="M0 0 L6 -14 L12 0 Z" fill="#ffd93d"/>
      <circle cx="6" cy="-16" r="3" fill="#ffe98a"/>
    </g>`
  },
  {
    level: 6,
    label: "Krona",
    markup: `<g transform="translate(70,26)">
      <path d="M0 18 L6 2 L14 14 L20 -2 L26 14 L34 2 L40 18 Z" fill="#ffd93d" stroke="#e0a800" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="20" cy="4" r="3" fill="#ff6f9c"/>
    </g>`
  },
  {
    level: 9,
    label: "Halsband",
    markup: `<g>
      <path d="M70 110 Q100 134 130 110" stroke="#ffd93d" stroke-width="4" fill="none" stroke-linecap="round"/>
      <circle cx="100" cy="130" r="6.5" fill="#ff6f9c" stroke="#fff" stroke-width="2"/>
    </g>`
  },
  {
    level: 12,
    label: "Rosett",
    markup: `<g transform="translate(145,38) rotate(-10)">
      <path d="M0 0 Q-12 -8 -14 2 Q-12 10 0 4 Q12 10 14 2 Q12 -8 0 0 Z" fill="#ff9ecb" stroke="#ff6f9c" stroke-width="1.5"/>
      <circle cx="0" cy="2" r="2.5" fill="#fff"/>
    </g>`
  },
  {
    level: 15,
    label: "Handväska",
    markup: `<g transform="translate(150,118)">
      <path d="M-11 6 Q-11 -6 0 -6 Q11 -6 11 6 Z" fill="#c9a6f5" stroke="#a685e0" stroke-width="1.5"/>
      <path d="M-6 -6 Q-6 -14 0 -14 Q6 -14 6 -6" stroke="#a685e0" stroke-width="2" fill="none"/>
      <rect x="-4" y="0" width="8" height="4" rx="1.5" fill="#eee2ff"/>
    </g>`
  },
  {
    level: 18,
    label: "Solglasögon",
    markup: `<g transform="translate(102,78)">
      <ellipse cx="-20" cy="0" rx="11" ry="9" fill="#4a3f5c"/>
      <ellipse cx="20" cy="0" rx="11" ry="9" fill="#4a3f5c"/>
      <path d="M-9 -2 Q0 -9 9 -2" stroke="#4a3f5c" stroke-width="3" fill="none"/>
      <ellipse cx="-23" cy="-3" rx="3" ry="2" fill="#fff" opacity="0.5"/>
      <ellipse cx="17" cy="-3" rx="3" ry="2" fill="#fff" opacity="0.5"/>
    </g>`
  },
  {
    level: 21,
    label: "Gosedjur",
    markup: `<g transform="translate(35,128)">
      <circle cx="0" cy="6" r="9" fill="#e0b98a"/>
      <circle cx="-7" cy="-2" r="4" fill="#e0b98a"/>
      <circle cx="7" cy="-2" r="4" fill="#e0b98a"/>
      <circle cx="0" cy="16" r="7" fill="#e0b98a"/>
      <circle cx="-3" cy="5" r="1.2" fill="#3a2e45"/>
      <circle cx="3" cy="5" r="1.2" fill="#3a2e45"/>
      <path d="M-2 9 Q0 11 2 9" stroke="#3a2e45" stroke-width="1" fill="none" stroke-linecap="round"/>
    </g>`
  },
  {
    level: 24,
    label: "Kudde",
    markup: `<g transform="translate(148,140)">
      <rect x="-16" y="-8" width="32" height="20" rx="7" fill="#ffe0ea" stroke="#ff9ecb" stroke-width="1.5"/>
      <path d="M-9 -3 L9 -3 M-9 3 L9 3" stroke="#ff9ecb" stroke-width="1.2" stroke-linecap="round"/>
    </g>`
  },
  {
    level: 27,
    label: "Glitter",
    markup: `<g fill="#ffe98a">
      <path d="M50 30 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2 Z"/>
      <path d="M154 26 l1.5 4 4 1.5 -4 1.5 -1.5 4 -1.5 -4 -4 -1.5 4 -1.5 Z"/>
      <path d="M168 58 l1.5 4 4 1.5 -4 1.5 -1.5 4 -1.5 -4 -4 -1.5 4 -1.5 Z"/>
    </g>`
  }
];

function accessoryMarkup(level) {
  const earned = ACCESSORY_TIERS.filter((t) => level >= t.level);
  // visa bara de två senast upplåsta, annars blir det för rörigt på en liten yta
  return earned.slice(-2).map((t) => t.markup).join("");
}

function petSizeScale(level) {
  if (level >= 30) return 1.45;
  if (level >= 20) return 1.3;
  if (level >= 10) return 1.15;
  return 1;
}

const SEAL_STICKERS = {
  love: "icons/seal/love.png",
  yum: "icons/seal/yum.png",
  sad: "icons/seal/sad.png",
  happyPool: [
    "icons/seal/happy-1.png",
    "icons/seal/happy-2.png",
    "icons/seal/happy-3.png",
    "icons/seal/happy-4.png",
    "icons/seal/happy-5.png",
    "icons/seal/happy-6.png",
    "icons/seal/happy-7.png",
    "icons/seal/happy-8.png",
    "icons/seal/happy-9.png",
    "icons/seal/happy-10.png",
    "icons/seal/happy-11.png",
    "icons/seal/happy-12.png",
    "icons/seal/happy-14.png"
  ],
  // Snöbilden sparas till vintern (okt-feb) istället för att synas året runt.
  winterPool: ["icons/seal/happy-13.png", "icons/seal/hat-1.png"],
  // Mössa + halsduk, tar över från mössan ensam när snön kommer (5 dec - 31 dec).
  snowPool: ["icons/seal/scarf-1.png"],
  halloweenPool: ["icons/seal/halloween-1.png"],
  luciaPool: ["icons/seal/lucia-1.png"],
  tomtePool: ["icons/seal/tomte-1.png"],
  varPool: ["icons/seal/var-1.png"]
};

function isWinterMonth(month) {
  // 1=jan ... 12=dec. Vinter = okt-feb, dvs INTE mars-september.
  return month <= 2 || month >= 10;
}

// Halloween-skin: hela oktober t.o.m. 1 november, sen tillbaka till vanligt utseende.
function isHalloweenSeason() {
  const d = new Date();
  const month = d.getMonth() + 1;
  return month === 10 || (month === 11 && d.getDate() === 1);
}

/* ---------------------------------------------------------
   Advent & jul: ljusblå bakgrund från fredagen innan första
   advent, adventsljus som tänds ett i taget varje adventssöndag,
   och snöflingor som dalar från 5 december. Allt stänger av sig
   själv den 31 december.
   --------------------------------------------------------- */
function dateOnly(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// Fjärde advent = söndagen på eller närmast före jul. De andra räknas bakåt
// därifrån, en vecka i taget.
function adventSundays(year) {
  const fourth = new Date(year, 11, 25);
  while (fourth.getDay() !== 0) fourth.setDate(fourth.getDate() - 1);
  return [21, 14, 7, 0].map((offset) => {
    const d = new Date(fourth);
    d.setDate(d.getDate() - offset);
    return d;
  });
}

function fridayBeforeFirstAdvent(year) {
  const [first] = adventSundays(year);
  const fri = new Date(first);
  while (fri.getDay() !== 5) fri.setDate(fri.getDate() - 1);
  return fri;
}

function isAdventSeason(date = new Date()) {
  const today = dateOnly(date);
  const start = dateOnly(fridayBeforeFirstAdvent(today.getFullYear()));
  const end = new Date(today.getFullYear(), 11, 31);
  return today >= start && today <= end;
}

function adventCandlesLit(date = new Date()) {
  const today = dateOnly(date);
  return adventSundays(today.getFullYear()).filter((s) => today >= dateOnly(s)).length;
}

// Halsduken gäller från 5 december, genom hela januari, och februari
// till och med vecka 8 (ungefär när det börjar kännas som vårvinter).
function isSnowSeason(date = new Date()) {
  const today = dateOnly(date);
  const month = today.getMonth(); // 0-indexerat: 11 = dec, 0 = jan, 1 = feb
  if (month === 11) return today.getDate() >= 5;
  if (month === 0) return true;
  if (month === 1) return isoWeekNumber(today) <= 8;
  return false;
}

// Ett fönster som {manad, dag} i båda ändar, båda dagarna inräknade. Fönstret
// får gå över ett årsskifte (t.ex. tomteluvan), därför jämförelsen i två delar.
// Samma mönster och samma datum som i Olles app, så familjen hänger ihop.
function inomSasong(fran, till, date = new Date()) {
  const nu = (date.getMonth() + 1) * 100 + date.getDate();
  const a = fran.manad * 100 + fran.dag;
  const b = till.manad * 100 + till.dag;
  return a <= b ? nu >= a && nu <= b : nu >= a || nu <= b;
}

const LUCIA_FRAN = { manad: 12, dag: 10 };
const LUCIA_TILL = { manad: 12, dag: 14 };
function isLuciaSeason(date = new Date()) {
  return inomSasong(LUCIA_FRAN, LUCIA_TILL, date);
}

const TOMTE_FRAN = { manad: 12, dag: 16 };
const TOMTE_TILL = { manad: 1, dag: 6 };
function isTomteSeason(date = new Date()) {
  return inomSasong(TOMTE_FRAN, TOMTE_TILL, date);
}

const VAR_FRAN = { manad: 3, dag: 1 };
const VAR_TILL = { manad: 4, dag: 14 };
function isSpringSeason(date = new Date()) {
  return inomSasong(VAR_FRAN, VAR_TILL, date);
}

// Höst: orange bakgrund och löv, 24 oktober till och med 30 november. Slutar
// där adventets ljusblå tar vid (adventet kan börja innan 30:e, då vinner det).
const HOST_FRAN = { manad: 10, dag: 24 };
const HOST_TILL = { manad: 11, dag: 30 };
function isAutumnSeason(date = new Date()) {
  return inomSasong(HOST_FRAN, HOST_TILL, date) && !isAdventSeason(date);
}

let snowLayerBuilt = false;
let leafLayerBuilt = false;
function renderSeasonalTheme() {
  const stage = document.querySelector(".pet-stage");
  if (!stage) return;

  stage.classList.toggle("winter-theme", isAdventSeason());
  stage.classList.toggle("autumn-theme", isAutumnSeason());

  const leafLayer = document.getElementById("leaf-layer");
  if (leafLayer) {
    const shouldShowLeaves = isAutumnSeason();
    leafLayer.hidden = !shouldShowLeaves;
    if (shouldShowLeaves && !leafLayerBuilt) {
      const leaves = ["🍁", "🍂", "🍃"];
      leafLayer.innerHTML = Array.from({ length: 5 }, (_, i) => {
        const left = Math.round(Math.random() * 85) + 2;
        const top = Math.round(Math.random() * 80) + 4;
        const size = (0.9 + Math.random() * 0.6).toFixed(2);
        return `<span class="leaf" style="left:${left}%; top:${top}%; font-size:${size}rem;">${pick(leaves)}</span>`;
      }).join("");
      leafLayerBuilt = true;
    }
  }

  const candleWrap = document.getElementById("advent-candles");
  if (candleWrap) {
    const lit = isAdventSeason() ? adventCandlesLit() : 0;
    candleWrap.hidden = !isAdventSeason();
    [...candleWrap.children].forEach((el, i) => el.classList.toggle("lit", i < lit));
  }

  const snowLayer = document.getElementById("snow-layer");
  if (snowLayer) {
    const shouldSnow = isSnowSeason();
    snowLayer.hidden = !shouldSnow;
    if (shouldSnow && !snowLayerBuilt) {
      snowLayer.innerHTML = Array.from({ length: 7 }, (_, i) => {
        const left = Math.round(Math.random() * 90) + 2;
        const delay = (Math.random() * 6).toFixed(1);
        const duration = (7 + Math.random() * 5).toFixed(1);
        const size = (0.8 + Math.random() * 0.7).toFixed(2);
        return `<span class="snowflake" style="left:${left}%; animation-delay:${delay}s; animation-duration:${duration}s; font-size:${size}rem;">❄️</span>`;
      }).join("");
      snowLayerBuilt = true;
    }
  }
}

const SHARK_STICKERS = {
  love: "icons/shark/love.png",
  yum: "icons/shark/yum.png",
  sad: "icons/shark/sad.png",
  happyPool: Array.from({ length: 25 }, (_, i) => `icons/shark/happy-${i + 1}.png`),
  winterPool: [],
  snowPool: [],
  halloweenPool: ["icons/shark/halloween-1.png"],
  luciaPool: ["icons/shark/lucia-1.png"],
  tomtePool: ["icons/shark/tomte-1.png"],
  varPool: ["icons/shark/var-1.png"]
};

const ACCESSORY_EMOJI = {
  Stjärnpannband: "⭐",
  Krona: "👑",
  Halsband: "📿",
  Rosett: "🎀",
  Handväska: "👜",
  Solglasögon: "🕶️",
  Gosedjur: "🧸",
  Kudde: "🛋️",
  Glitter: "✨"
};

// Slumpas en gång per app-session, inte varje render, så bilden inte hoppar
// runt varje gång hon bockar av en uppgift.
let sealHappyPick = null;
// Prioritetsordning när flera säsonger krockar: halloween vinner alltid,
// sen lucia och tomteluva (bara ett fåtal dagar var), sen halsduken,
// sen mössan för resten av vintern, sen våren.
function seasonalPool(stickers) {
  if (isHalloweenSeason() && stickers.halloweenPool.length) return stickers.halloweenPool;
  if (isLuciaSeason() && stickers.luciaPool.length) return stickers.luciaPool;
  if (isTomteSeason() && stickers.tomtePool.length) return stickers.tomtePool;
  if (isSnowSeason() && stickers.snowPool.length) return stickers.snowPool;
  if (isWinterMonth(new Date().getMonth() + 1)) return stickers.happyPool.concat(stickers.winterPool);
  if (isSpringSeason() && stickers.varPool.length) return stickers.varPool;
  return stickers.happyPool;
}

function sealHappyImage() {
  if (!sealHappyPick) {
    sealHappyPick = pick(seasonalPool(SEAL_STICKERS));
  }
  return sealHappyPick;
}

let sharkHappyPick = null;
function sharkHappyImage() {
  if (!sharkHappyPick) {
    sharkHappyPick = pick(seasonalPool(SHARK_STICKERS));
  }
  return sharkHappyPick;
}

function renderAnimalSticker(stickers, happyImage, altText, prefix, mood, level) {
  let src;
  if (mood === "love") src = stickers.love;
  else if (mood === "yum") src = stickers.yum;
  else if (mood === "sad" || mood === "tired") src = stickers.sad;
  else src = happyImage();

  const earned = ACCESSORY_TIERS.filter((t) => level >= t.level);
  const badge = earned.length ? ACCESSORY_EMOJI[earned[earned.length - 1].label] || "" : "";

  return `
    <div class="${prefix}-sticker-wrap">
      <img src="${src}" alt="${altText}" class="${prefix}-sticker-img" />
      ${badge ? `<span class="${prefix}-accessory-badge">${badge}</span>` : ""}
    </div>
  `;
}

function renderSealSticker(mood, level) {
  return renderAnimalSticker(SEAL_STICKERS, sealHappyImage, "Säl", "seal", mood, level);
}

function renderSharkSticker(mood, level) {
  return renderAnimalSticker(SHARK_STICKERS, sharkHappyImage, "Haj", "shark", mood, level);
}

function petSVG(type, mood, level) {
  return type === "seal" ? renderSealSticker(mood, level) : renderSharkSticker(mood, level);
}

let currentMood = "happy";
function updatePetAvatars(mood) {
  currentMood = mood || currentMood;
  const svg = petSVG(state.petType, currentMood, state.level);
  const mini = document.getElementById("pet-avatar");
  const big = document.getElementById("pet-avatar-big");
  if (mini) mini.innerHTML = svg;
  if (big) big.innerHTML = svg;

  const sizeWrap = document.getElementById("pet-size-wrap");
  if (sizeWrap) sizeWrap.style.transform = `scale(${petSizeScale(state.level)})`;
}

function flashMood(mood, duration = 1400) {
  updatePetAvatars(mood);
  setTimeout(() => updatePetAvatars("happy"), duration);
}

/* ---------------------------------------------------------
   UI: toasts, confetti, floating emoji
   --------------------------------------------------------- */
function showToast(text, big) {
  const layer = document.getElementById("toast-layer");
  const el = document.createElement("div");
  el.className = "toast" + (big ? " big" : "");
  el.textContent = text;
  layer.appendChild(el);
  setTimeout(() => el.remove(), 2700);
}

const CONFETTI_COLORS = ["#ff9ecb", "#8fd8f7", "#c9a6f5", "#ffd93d", "#7fe0c4"];
function burstConfetti(count) {
  const layer = document.getElementById("confetti-layer");
  for (let i = 0; i < count; i++) {
    const el = document.createElement("div");
    el.className = "confetti-piece";
    const size = 6 + Math.random() * 6;
    el.style.left = Math.random() * 100 + "vw";
    el.style.width = size + "px";
    el.style.height = size * 0.6 + "px";
    el.style.background = pick(CONFETTI_COLORS);
    el.style.animationDuration = 1.6 + Math.random() * 1.2 + "s";
    el.style.opacity = String(0.8 + Math.random() * 0.2);
    layer.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }
}

function floatEmojiFromPet(emoji) {
  const stage = document.querySelector(".pet-stage");
  if (!stage) return;
  const el = document.createElement("div");
  el.className = "float-emoji";
  el.textContent = emoji;
  const rect = stage.getBoundingClientRect();
  el.style.left = rect.width / 2 - 12 + (Math.random() * 40 - 20) + "px";
  el.style.top = "50px";
  stage.appendChild(el);
  setTimeout(() => el.remove(), 1200);
}

/* ---------------------------------------------------------
   Rendering
   --------------------------------------------------------- */
function setBubble(text) {
  const el = document.getElementById("pet-bubble");
  if (el) el.textContent = text;
}

function greetingForNow() {
  const h = new Date().getHours();
  if (h < 10) return pick(GREETING_MORNING);
  if (h < 17) return pick(GREETING_AFTERNOON);
  return pick(GREETING_EVENING);
}

function updateStatsUI() {
  document.getElementById("pet-name-display").textContent = state.petName;
  document.getElementById("pet-level").textContent = "Lvl " + state.level;

  const xpPct = clamp((state.xp / xpToNext(state.level)) * 100, 0, 100);
  document.getElementById("xp-fill").style.width = xpPct + "%";
  document.getElementById("hunger-fill").style.width = state.hunger + "%";
  document.getElementById("happiness-fill").style.width = state.happiness + "%";

  document.getElementById("streak-count").textContent = state.streak;
  document.getElementById("food-count").textContent = state.food;
  document.getElementById("love-count").textContent = state.love;

  document.getElementById("feed-btn").disabled = state.food <= 0;
  document.getElementById("love-btn").disabled = state.love <= 0;
  document.getElementById("bath-btn").hidden = state.level < BATH_UNLOCK_LEVEL;

  const doneCount = Object.keys(state.completedToday).length;
  const totalToday = totalTasksToday();
  document.getElementById("daily-progress-text").textContent = `${doneCount} / ${totalToday}`;
  document.getElementById("daily-progress-fill").style.width = clamp((doneCount / totalToday) * 100, 0, 100) + "%";
  document.getElementById("daily-progress-weekday").textContent = WEEKDAY_NAMES[new Date().getDay()];

  if (state.hunger <= 25) setBubble(pick(LOW_HUNGER_BUBBLE));
  else if (state.happiness <= 25) setBubble(pick(LOW_HAPPINESS_BUBBLE));
}

function renderTaskSections() {
  const container = document.getElementById("task-sections");
  container.innerHTML = "";

  TASK_SECTIONS.forEach((section) => {
    const todaysTasks = activeTasksForSection(section);
    if (todaysTasks.length === 0) return;

    const doneInSection = todaysTasks.filter((t) => isTaskDone(t.id)).length;
    const collapsed = !!state.sectionsCollapsed[section.id];

    const sectionEl = document.createElement("div");
    sectionEl.className = "task-section" + (collapsed ? " collapsed" : "");
    sectionEl.innerHTML = `
      <div class="task-section-header" data-section="${section.id}">
        <span class="task-section-emoji">${section.emoji}</span>
        <span class="task-section-title">${section.title}</span>
        <span class="task-section-progress">${doneInSection}/${todaysTasks.length}</span>
        <span class="task-section-chevron">▾</span>
      </div>
      ${section.rooms ? renderRoomsHTML(section) : renderFlatTaskListHTML(section, todaysTasks)}
    `;
    container.appendChild(sectionEl);
  });
}

function renderFlatTaskListHTML(section, todaysTasks) {
  return `
    <ul class="task-list">
      ${todaysTasks
        .map((t) => {
          const done = !!state.completedToday[t.id];
          return `
          <li class="task-item${done ? " done" : ""}" data-task="${t.id}" data-section="${section.id}">
            <span class="task-checkbox">${done ? "✓" : ""}</span>
            <span class="task-emoji">${t.emoji}</span>
            <span class="task-label">${t.text}${carriedSince(t) ? ` <small class="task-carried">sedan ${carriedSince(t)}</small>` : ""}</span>
          </li>`;
        })
        .join("")}
    </ul>
  `;
}

// Rum med uppgifter i en bestämd ordning: nästa uppgift "tänds" först när
// den förra är avbockad, plus en nedräknare per rum.
function renderRoomsHTML(section) {
  const visibleRooms = section.rooms.filter((r) => !r.visibleFrom || new Date() >= r.visibleFrom);
  const stars = state.julstadStars || 0;
  const tomtar = Math.floor(stars / 5);
  const starsTillNext = stars % 5;
  return `
    <div class="julstad-stars">⭐ ${stars} stjärnor samlade, ${tomtar} skumtomtar intjänade (${starsTillNext}/5 till nästa)</div>
    <div class="julstad-rooms">
      ${visibleRooms
        .map((room) => {
          const doneInRoom = room.tasks.filter((t) => isTaskDone(t.id)).length;
          const kvar = room.tasks.length - doneInRoom;
          return `
          <div class="julstad-room">
            <div class="julstad-room-header">
              <span class="julstad-room-emoji">${room.emoji}</span>
              <span class="julstad-room-title">${room.title}</span>
              <span class="julstad-room-countdown">${kvar === 0 ? "Klart! 🎉" : kvar + " kvar"}</span>
            </div>
            <ul class="task-list">
              ${room.tasks
                .map((t, i) => {
                  const done = isTaskDone(t.id);
                  const locked = !done && room.tasks.slice(0, i).some((prev) => !isTaskDone(prev.id));
                  return `
                  <li class="task-item${done ? " done" : ""}${locked ? " locked" : ""}" data-task="${t.id}" data-section="${section.id}">
                    <span class="task-checkbox">${done ? "✓" : locked ? "🔒" : ""}</span>
                    <span class="task-emoji">${t.emoji}</span>
                    <span class="task-label">${t.text}</span>
                  </li>`;
                })
                .join("")}
            </ul>
          </div>`;
        })
        .join("")}
    </div>
  `;
}

function isEveningWindDown() {
  const now = new Date();
  return now.getHours() > 20 || (now.getHours() === 20 && now.getMinutes() >= 45);
}

function renderAll() {
  const restingMood = state.hunger <= 25 || state.happiness <= 25
    ? "sad"
    : isEveningWindDown()
    ? "tired"
    : "happy";
  updatePetAvatars(restingMood);
  updateStatsUI();
  renderTaskSections();
  renderBabyAvatar();
  renderSeasonalTheme();
  setBubble(greetingForNow().replace("!", `, ${state.petName || "vän"}!`));
  document.getElementById("demo-badge").hidden = !DEMO_MODE;
}

/* ---------------------------------------------------------
   Bebis: dyker upp vid nextBabyLevel, val en nivå senare
   --------------------------------------------------------- */
function renderBabyAvatar() {
  const wrap = document.getElementById("baby-avatar-wrap");
  if (!wrap) return;
  if (!state.hasBaby) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  document.getElementById("baby-avatar").innerHTML = petSVG(state.petType, "happy", 1);
  document.getElementById("baby-name-tag").textContent = state.babyName;
}

function showBabyChoiceModal() {
  const modal = document.getElementById("baby-choice-modal");
  document.getElementById("baby-choice-text").textContent =
    `${state.babyName} har vuxit och är redo för nästa steg. Vill du börja om helt från början med ${state.babyName} som ditt nya djur, eller låta ${state.babyName} flytta hemifrån och fortsätta som vanligt med ${state.petName}?`;
  modal.hidden = false;
}

function hideBabyChoiceModal() {
  document.getElementById("baby-choice-modal").hidden = true;
}

function checkBabyMilestones() {
  if (!state.hasBaby && state.level >= state.nextBabyLevel) {
    const input = prompt("En bebis har anlänt! Vad ska hon heta? 🍼", "");
    const name = (input || "Lillen").trim().slice(0, 16) || "Lillen";
    state.hasBaby = true;
    state.babyName = name;
    saveState();
    renderBabyAvatar();
    showToast(`En bebis har anlänt! Välkommen, ${name}! 🍼💕`, true);
    burstConfetti(30);
    return;
  }
  if (state.hasBaby && state.level >= state.nextBabyLevel + 1) {
    showBabyChoiceModal();
  }
}

/* ---------------------------------------------------------
   Logik: klara uppgift, mata, ge kärlek
   --------------------------------------------------------- */
// Körs efter varje XP-vinst, och som en säkerhetskontroll vid appstart, så
// att XP-baren aldrig kan fastna "full" utan att djuret faktiskt levlar upp.
function resolvePendingLevelUps() {
  const levelBefore = state.level;
  let leveledUp = false;
  while (state.xp >= xpToNext(state.level)) {
    state.xp -= xpToNext(state.level);
    state.level += 1;
    state.food = clamp(state.food + 2, 0, MAX_FOOD);
    state.love = clamp(state.love + 2, 0, MAX_LOVE);
    leveledUp = true;
  }

  if (leveledUp) {
    setTimeout(() => {
      showToast(pick(LEVEL_UP_MESSAGES), true);
      burstConfetti(30);
    }, 350);

    const newAccessory = ACCESSORY_TIERS.find((t) => t.level > levelBefore && t.level <= state.level);
    const newSizeTier = [10, 20, 30].find((l) => l > levelBefore && l <= state.level);
    let extraDelay = 900;
    if (newAccessory) {
      setTimeout(() => {
        showToast(`Nytt pynt upplåst: ${newAccessory.label}! ✨`, true);
        burstConfetti(24);
      }, extraDelay);
      extraDelay += 550;
    }
    if (newSizeTier) {
      setTimeout(() => {
        showToast("Djuret har växt sig större! 🌟🦈", true);
        burstConfetti(24);
      }, extraDelay);
    }

    checkBabyMilestones();
    saveState();
    updateStatsUI();
  }
  return leveledUp;
}

function completeTask(taskId, sectionId) {
  const julstad = isJulstadTaskId(taskId);
  const doneMap = julstad ? state.julstadDone : state.completedToday;
  const rewardedMap = julstad ? state.julstadRewarded : state.rewardedToday;
  const alreadyDone = !!doneMap[taskId];

  if (alreadyDone) {
    delete doneMap[taskId];
    if (julstad) syncJulstadToggle(taskId, false);
    saveState();
    renderTaskSections();
    updateStatsUI();
    return;
  }

  doneMap[taskId] = true;
  if (julstad) syncJulstadToggle(taskId, true);

  if (!rewardedMap[taskId]) {
    rewardedMap[taskId] = true;
    state.xp += XP_PER_TASK;

    const section = TASK_SECTIONS.find((s) => s.id === sectionId);
    const task = (section && section.tasks.find((t) => t.id === taskId)) || extraTasks.find((t) => t.id === taskId);
    const rewardType = task && ["food", "love", "both", "none"].includes(task.reward) ? task.reward : "love";
    if (rewardType === "food" || rewardType === "both") {
      state.food = clamp(state.food + FOOD_PER_TASK, 0, MAX_FOOD);
    }
    if (rewardType === "love" || rewardType === "both") {
      state.love = clamp(state.love + LOVE_PER_TASK, 0, MAX_LOVE);
    }
    state.totalCompleted += 1;
    if (julstad) {
      state.julstadStars = (state.julstadStars || 0) + 1;
    }

    showToast(julstad ? "Stjärna intjänad! ⭐" : pick(TASK_MESSAGES));
    burstConfetti(14);
    flashMood(rewardType === "food" ? "yum" : rewardType === "none" ? "happy" : "love", 900);
    if (rewardType === "both") {
      setTimeout(() => flashMood("yum", 900), 950);
    }

    const leveledUp = resolvePendingLevelUps();

    const sectionDone = activeTasksForSection(section).every((t) => isTaskDone(t.id));
    if (sectionDone) {
      setTimeout(() => showToast(pick(SECTION_COMPLETE_MESSAGES)), leveledUp ? 750 : 400);
      burstConfetti(20);
    }

    // Julstäd räknas inte med i "allt klart idag"-firandet, det är en egen
    // flerdagarsgrej vid sidan av den vanliga dagslistan.
    const allDone = !julstad && Object.keys(state.completedToday).length >= totalTasksToday();
    if (allDone) {
      setTimeout(() => {
        showToast(pick(ALL_DONE_MESSAGES), true);
        burstConfetti(50);
      }, sectionDone ? 1100 : 500);
    }
  }

  saveState();
  renderTaskSections();
  updateStatsUI();
  syncStateToWorker();
}

function feedPet() {
  if (state.food <= 0) return;
  state.food -= 1;
  state.hunger = clamp(state.hunger + 20, 0, 100);
  saveState();
  updateStatsUI();
  floatEmojiFromPet("🍤");
  setBubble(pick(FOOD_MESSAGES));
  flashMood("yum", 900);
  document.getElementById("pet-avatar-big").classList.add("pulse-once");
  setTimeout(() => document.getElementById("pet-avatar-big").classList.remove("pulse-once"), 500);
  syncStateToWorker();
}

function lovePet() {
  if (state.love <= 0) return;
  state.love -= 1;
  state.happiness = clamp(state.happiness + 20, 0, 100);
  saveState();
  updateStatsUI();
  floatEmojiFromPet("💕");
  setBubble(pick(LOVE_MESSAGES));
  flashMood("love", 900);
  document.getElementById("pet-avatar-big").classList.add("pulse-once");
  setTimeout(() => document.getElementById("pet-avatar-big").classList.remove("pulse-once"), 500);
  syncStateToWorker();
}

// Kosmetiskt lekmoment, upplåst vid BATH_UNLOCK_LEVEL. Ingen resurs att ta
// slut på (som mat/kärlek) - bara kul att kunna göra om och om igen.
function bathePet() {
  if (state.level < BATH_UNLOCK_LEVEL) return;
  const overlay = document.getElementById("bath-overlay");
  overlay.classList.add("active");
  setTimeout(() => overlay.classList.remove("active"), 2600);

  setBubble(pick(BATH_MESSAGES));
  flashMood("love", 1200);
  floatEmojiFromPet("💧");
  setTimeout(() => floatEmojiFromPet("🫧"), 250);
  setTimeout(() => floatEmojiFromPet("💦"), 500);
  document.getElementById("pet-avatar-big").classList.add("pulse-once");
  setTimeout(() => document.getElementById("pet-avatar-big").classList.remove("pulse-once"), 500);
}

/* ---------------------------------------------------------
   Meditera - öppnas när hon trycker på uppgiften, visar djuret
   lugnt, en andningsguide och ett slumpat tips. "Klart"-knappen
   bockar av uppgiften precis som vanligt.
   --------------------------------------------------------- */
let meditateBreathTimer = null;

function startBreathingGuide() {
  const circle = document.getElementById("meditate-breath-circle");
  const label = document.getElementById("meditate-breath-label");
  let breatheIn = true;
  const tick = () => {
    label.textContent = breatheIn ? "Andas in..." : "Andas ut...";
    circle.classList.toggle("breathe-in", breatheIn);
    circle.classList.toggle("breathe-out", !breatheIn);
    breatheIn = !breatheIn;
  };
  tick();
  meditateBreathTimer = setInterval(tick, 4000);
}
function stopBreathingGuide() {
  clearInterval(meditateBreathTimer);
  meditateBreathTimer = null;
}

function openMeditateModal() {
  document.getElementById("meditate-pet-avatar").innerHTML = petSVG(state.petType, "love", state.level);
  document.getElementById("meditate-tip").textContent = pick(MEDITATION_TIPS);
  document.getElementById("meditate-modal").hidden = false;
  startBreathingGuide();
}
function closeMeditateModal() {
  document.getElementById("meditate-modal").hidden = true;
  stopBreathingGuide();
}
function newMeditateTip() {
  document.getElementById("meditate-tip").textContent = pick(MEDITATION_TIPS);
}
function finishMeditation() {
  if (!state.completedToday["meditera"]) {
    completeTask("meditera", "kvall");
  }
  closeMeditateModal();
}

/* ---------------------------------------------------------
   Braindump - separata anteckningar, bara sparade lokalt, rör
   inte spelet. Bara dagar hon faktiskt skriver får ett datum,
   ingen tom dagboksruta för dagar hon hoppar över.
   --------------------------------------------------------- */
function loadBraindumpEntries() {
  try {
    const raw = localStorage.getItem(BRAINDUMP_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}
function saveBraindumpEntries(entries) {
  try {
    localStorage.setItem(BRAINDUMP_STORAGE_KEY, JSON.stringify(entries));
  } catch (e) {
    // t.ex. privat läge utan lagring - inget att göra åt det
  }
}
function braindumpDateLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const time = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  if (sameDay(d, today)) return "Idag " + time;
  if (sameDay(d, yesterday)) return "Igår " + time;
  return WEEKDAY_NAMES[d.getDay()] + " " + d.getDate() + "/" + (d.getMonth() + 1);
}
function renderBraindumpEntries() {
  const wrap = document.getElementById("braindump-entries");
  const entries = loadBraindumpEntries();
  if (!entries.length) {
    wrap.innerHTML = '<p class="braindump-empty">Inga anteckningar än.</p>';
    return;
  }
  const sorted = [...entries].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  wrap.innerHTML = "";
  sorted.forEach((entry) => {
    const card = document.createElement("div");
    card.className = "braindump-entry";
    const date = document.createElement("span");
    date.className = "braindump-entry-date";
    date.textContent = braindumpDateLabel(entry.createdAt);
    const text = document.createElement("p");
    text.className = "braindump-entry-text";
    text.textContent = entry.text;
    const del = document.createElement("button");
    del.className = "braindump-entry-delete";
    del.title = "Ta bort";
    del.textContent = "×";
    del.addEventListener("click", () => deleteBraindumpEntry(entry.id));
    card.append(date, text, del);
    wrap.append(card);
  });
}
function saveBraindumpEntry() {
  const textarea = document.getElementById("braindump-text");
  const text = textarea.value.trim();
  if (!text) return;
  const entries = loadBraindumpEntries();
  entries.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    createdAt: new Date().toISOString(),
    text
  });
  saveBraindumpEntries(entries);
  textarea.value = "";
  renderBraindumpEntries();
}
function deleteBraindumpEntry(id) {
  saveBraindumpEntries(loadBraindumpEntries().filter((e) => e.id !== id));
  renderBraindumpEntries();
}
function showBraindumpModal() {
  document.getElementById("braindump-text").value = "";
  renderBraindumpEntries();
  document.getElementById("braindump-modal").hidden = false;
}
function hideBraindumpModal() {
  document.getElementById("braindump-modal").hidden = true;
}

/* ---------------------------------------------------------
   Egna uppgifter - en lista hon styr helt själv, ger varken
   XP, mat eller kärlek. Bara sparad lokalt, rör inte spelet.
   --------------------------------------------------------- */
function loadTodos() {
  try {
    const raw = localStorage.getItem(TODO_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}
function saveTodos(todos) {
  try {
    localStorage.setItem(TODO_STORAGE_KEY, JSON.stringify(todos));
  } catch (e) {
    // t.ex. privat läge utan lagring - inget att göra åt det
  }
}
function renderTodos() {
  const wrap = document.getElementById("todo-list");
  const todos = loadTodos();
  if (!todos.length) {
    wrap.innerHTML = '<p class="todo-empty">Inga uppgifter än.</p>';
    return;
  }
  wrap.innerHTML = "";
  todos.forEach((todo) => {
    const item = document.createElement("div");
    item.className = "todo-item" + (todo.done ? " done" : "");
    const check = document.createElement("button");
    check.className = "todo-item-check";
    check.textContent = todo.done ? "✓" : "";
    check.title = todo.done ? "Markera som ej klar" : "Markera som klar";
    check.addEventListener("click", () => toggleTodo(todo.id));
    const text = document.createElement("span");
    text.className = "todo-item-text";
    text.textContent = todo.text;
    const del = document.createElement("button");
    del.className = "todo-item-delete";
    del.title = "Ta bort";
    del.textContent = "×";
    del.addEventListener("click", () => deleteTodo(todo.id));
    item.append(check, text, del);
    wrap.append(item);
  });
}
function addTodo() {
  const input = document.getElementById("todo-input");
  const text = input.value.trim();
  if (!text) return;
  const todos = loadTodos();
  todos.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, done: false });
  saveTodos(todos);
  input.value = "";
  renderTodos();
}
function toggleTodo(id) {
  const todos = loadTodos();
  const todo = todos.find((t) => t.id === id);
  if (todo) todo.done = !todo.done;
  saveTodos(todos);
  renderTodos();
}
function deleteTodo(id) {
  saveTodos(loadTodos().filter((t) => t.id !== id));
  renderTodos();
}
function showTodoModal() {
  renderTodos();
  document.getElementById("todo-modal").hidden = false;
}
function hideTodoModal() {
  document.getElementById("todo-modal").hidden = true;
}

/* ---------------------------------------------------------
   Start-skärm
   --------------------------------------------------------- */
function initStartScreen() {
  let chosenPet = null;
  const choices = document.querySelectorAll(".pet-choice");
  const nameInput = document.getElementById("pet-name-input");
  const startBtn = document.getElementById("start-btn");

  choices.forEach((btn) => {
    const previewEl = btn.querySelector(".pet-avatar-preview");
    previewEl.innerHTML = petSVG(btn.dataset.pet, "happy", 1);
    btn.addEventListener("click", () => {
      chosenPet = btn.dataset.pet;
      choices.forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
      validateStart();
    });
  });

  function validateStart() {
    startBtn.disabled = !(chosenPet && nameInput.value.trim().length > 0);
  }
  nameInput.addEventListener("input", validateStart);

  startBtn.addEventListener("click", () => {
    if (!chosenPet || !nameInput.value.trim()) return;
    state.petType = chosenPet;
    state.petName = nameInput.value.trim().slice(0, 16);
    state.lastActiveDate = todayStr();
    saveState();
    showAppScreen();
  });
}

async function showAppScreen() {
  document.getElementById("screen-start").classList.remove("active");
  document.getElementById("screen-app").classList.add("active");
  renderAll();
  checkBabyMilestones();

  const sub = await getPushSubscription();
  if (sub) document.getElementById("notif-btn").classList.add("active");
}

/* ---------------------------------------------------------
   Event delegation
   --------------------------------------------------------- */
function initAppEvents() {
  document.getElementById("task-sections").addEventListener("click", (e) => {
    const header = e.target.closest(".task-section-header");
    if (header) {
      const id = header.dataset.section;
      state.sectionsCollapsed[id] = !state.sectionsCollapsed[id];
      saveState();
      renderTaskSections();
      return;
    }
    const item = e.target.closest(".task-item");
    if (item) {
      if (item.classList.contains("locked")) return;
      if (item.dataset.task === "meditera" && !state.completedToday["meditera"]) {
        openMeditateModal();
        return;
      }
      completeTask(item.dataset.task, item.dataset.section);
    }
  });

  document.getElementById("feed-btn").addEventListener("click", feedPet);
  document.getElementById("love-btn").addEventListener("click", lovePet);
  document.getElementById("bath-btn").addEventListener("click", bathePet);
  document.getElementById("meditate-close-btn").addEventListener("click", closeMeditateModal);
  document.getElementById("meditate-newtip-btn").addEventListener("click", newMeditateTip);
  document.getElementById("meditate-done-btn").addEventListener("click", finishMeditation);

  document.getElementById("notif-btn").addEventListener("click", async () => {
    if (DEMO_MODE) {
      showToast("Notiser är avstängda i demoläget 🔕");
      return;
    }
    const btn = document.getElementById("notif-btn");
    const existing = await getPushSubscription();
    if (existing) {
      await disablePushNotifications();
      btn.classList.remove("active");
      showToast("Påminnelser avstängda 🔕");
    } else {
      const ok = await enablePushNotifications();
      if (ok) {
        btn.classList.add("active");
        showToast("Påminnelser på! Djuret hör av sig 🔔💕");
        syncStateToWorker();
      } else {
        showToast("Kunde inte slå på påminnelser 😢");
      }
    }
  });

  document.getElementById("reset-btn").addEventListener("click", () => {
    if (confirm("Vill du verkligen börja om helt? Allt sparat försvinner. 🥺")) {
      localStorage.removeItem(STORAGE_KEY);
      location.reload();
    }
  });

  document.getElementById("braindump-btn").addEventListener("click", showBraindumpModal);
  document.getElementById("braindump-save-btn").addEventListener("click", saveBraindumpEntry);
  document.getElementById("braindump-close-btn").addEventListener("click", hideBraindumpModal);

  document.getElementById("todo-btn").addEventListener("click", showTodoModal);
  document.getElementById("todo-add-btn").addEventListener("click", addTodo);
  document.getElementById("todo-close-btn").addEventListener("click", hideTodoModal);
  document.getElementById("todo-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addTodo();
  });

  document.getElementById("baby-restart-btn").addEventListener("click", () => {
    const babyName = state.babyName;
    state.petName = babyName;
    state.level = 1;
    state.xp = 0;
    state.food = 2;
    state.love = 2;
    state.hunger = 80;
    state.happiness = 80;
    state.lastStatDecayAt = new Date().toISOString();
    state.streak = 0;
    state.completedToday = {};
    state.rewardedToday = {};
    state.hasBaby = false;
    state.babyName = "";
    state.nextBabyLevel = 30;
    saveState();
    hideBabyChoiceModal();
    renderAll();
    showToast(`Ny resa påbörjad med ${babyName}! 🍼✨`, true);
    burstConfetti(30);
  });

  document.getElementById("baby-moveout-btn").addEventListener("click", () => {
    const babyName = state.babyName;
    state.hasBaby = false;
    state.babyName = "";
    state.nextBabyLevel += 30;
    saveState();
    hideBabyChoiceModal();
    renderAll();
    showToast(`${babyName} flyttade hemifrån, lycka till där ute! Hon finns alltid kvar i minnet 💕`, true);
  });
}

/* ---------------------------------------------------------
   Fjorton dagar utan ett enda besök och djuret dör. Gravstenen
   ligger kvar varje gång appen öppnas, tills man trycker på
   knappen och börjar om från början.
   --------------------------------------------------------- */
const DEATH_AFTER_DAYS = 14;

function daysBetweenDates(fromStr, toStr) {
  if (!fromStr || !toStr) return 0;
  return Math.round((new Date(toStr + "T00:00:00") - new Date(fromStr + "T00:00:00")) / 86400000);
}

function daysAway() {
  return daysBetweenDates(state.lastActiveDate, todayStr());
}

function checkPetDeath() {
  // Testväg för föräldern: ?demo=1&dead=1 visar gravstenen direkt, utan att
  // röra barnets riktiga sparning. Demoläget har en egen.
  if (DEMO_MODE && new URLSearchParams(location.search).get("dead") === "1") {
    state.dead = true;
    state.deadAfterDays = state.deadAfterDays || DEATH_AFTER_DAYS;
    return true;
  }
  if (state.dead) return true;
  if (!state.petType || !state.lastActiveDate) return false;
  if (daysAway() < DEATH_AFTER_DAYS) return false;
  state.dead = true;
  state.deadOn = todayStr();
  state.deadAfterDays = daysAway();
  saveState();
  return true;
}

function showGraveScreen() {
  document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
  document.getElementById("screen-grave").classList.add("active");
  document.getElementById("grave-name").textContent = state.petName || "ditt djur";

  const delar = [];
  if (state.level) delar.push("Nivå " + state.level);
  if (state.streak) delar.push("längsta streak " + state.streak);
  if (state.totalCompleted) delar.push(state.totalCompleted + " avbockade uppgifter");
  delar.push("ensam i " + state.deadAfterDays + " dagar");
  document.getElementById("grave-epitaph").textContent = delar.join(" · ");

  document.getElementById("grave-restart").addEventListener(
    "click",
    () => {
      localStorage.removeItem(STORAGE_KEY);
      // workern latchar dödsfallet, så den måste få veta att ett nytt liv börjar
      fetch(PUSH_WORKER_URL + "/revive", { method: "POST" })
        .catch(() => {})
        .finally(() => location.reload());
    },
    { once: true }
  );
}

/* ---------------------------------------------------------
   Init
   --------------------------------------------------------- */
function init() {
  loadExtras();
  if (checkPetDeath()) {
    showGraveScreen();
    registerServiceWorker();
    syncStateToWorker(); // så föräldrapanelen ser gravstenen också
    return;
  }
  handleDailyReset();
  applyStatDecay();
  initAppEvents();
  registerServiceWorker();
  fetchExtras();
  fetchJulstad();

  // hämta om när appen kommer fram igen, så nya extrauppgifter dyker upp,
  // och så Julstäd visar vad Olle/Emil hunnit bocka av medan appen låg still
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      fetchExtras();
      fetchJulstad();
    }
  });

  // pollar medan appen är öppen, så en avbockning i en annan app dyker upp
  // utan att man behöver byta flik och tillbaka
  setInterval(fetchJulstad, 20000);

  if (state.petType) {
    resolvePendingLevelUps(); // säkerhetskontroll: fångar upp om XP-baren blev "full" utan att levla
    showAppScreen();
    syncStateToWorker(); // så panelen ser dagens uppgiftslista direkt, inte bara efter en avbockning
  } else {
    document.getElementById("screen-start").classList.add("active");
    initStartScreen();
  }
}

document.addEventListener("DOMContentLoaded", init);
