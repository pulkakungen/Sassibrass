import { buildPushPayload } from "@block65/webcrypto-web-push";
import { handlePanelRequest, mergeSyncedTasks } from "./panel.js";
import { maybeSendDailySheet } from "./sheets.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
};

const SUBSCRIPTION_KEY = "subscription";
const STATE_KEY = "state";
const HISTORY_PREFIX = "history:";
const CURRENT_AFFIRMATION_KEY = "current_affirmation";
const EXTRA_PREFIX = "extra:"; // engångsuppgifter som föräldrapanelen lägger till
const JULSTAD_KEY = "julstad"; // delat städschema 22-24 dec, se /julstad

// Speglar uppgiftslistan i app.js, i samma ordning, så rapporten alltid
// får samma kolumnordning oavsett vilka uppgifter som var aktiva en viss dag.
const REPORT_COLUMNS = [
  { id: "vakna", label: "Vakna och sträck på dig" },
  { id: "sminka", label: "Sminka dig" },
  { id: "kladd", label: "Klä på dig" },
  { id: "har", label: "Fixa håret" },
  { id: "badda", label: "Bädda sängen" },
  { id: "affirmation-rutin", label: "Säg veckans affirmation" },
  { id: "at-frukost", label: "Ät frukost" },
  { id: "drick-vatten", label: "Drick vatten" },
  { id: "drick-kreatin", label: "Drick kreatin" },
  { id: "tander-morgon", label: "Borsta tänderna (morgon)" },
  { id: "matsack", label: "Packa snacks/bars/frukt" },
  { id: "padda-bocker", label: "Ta med padda och böcker" },
  { id: "schema", label: "Kolla schemat" },
  { id: "till-skolan", label: "Ta dig till skolan i tid" },
  { id: "matsopor", label: "Matsopor" },
  { id: "plastsopor", label: "Plastsopor" },
  { id: "metallglas", label: "Metall- och glassopor" },
  { id: "papperkartong", label: "Papper och kartong" },
  { id: "restavfall", label: "Restavfall" },
  { id: "mellanmal", label: "Mellanmål" },
  { id: "tvatten", label: "Gå ner med tvätten" },
  { id: "snygga-rum", label: "Snygga upp rummet" },
  { id: "dammsuga", label: "Dammsuga" },
  { id: "stada-badrum", label: "Städa badrummet" },
  { id: "nedanvaning", label: "Plocka undan grejer nedanvåningen" },
  { id: "laxa", label: "Gör läxan" },
  { id: "kompis", label: "Träffa/prata med kompis" },
  { id: "piano", label: "Piano 10 min" },
  { id: "cheerleading", label: "Cheerleading" },
  { id: "duscha", label: "Duscha" },
  { id: "tvatta-ansikte-kvall", label: "Tvätta ansiktet (kväll)" },
  { id: "tander-kvall", label: "Borsta tänderna (kväll)" },
  { id: "klader-imorgon", label: "Lägg fram kläder" },
  { id: "padda-laddning", label: "Padda på laddning" },
  { id: "tandborste-laddning", label: "Ladda eltandborste" },
  { id: "planera-veckan", label: "Planera kommande vecka" },
  { id: "meditera", label: "Meditera" },
  { id: "las-bok", label: "Läs bok" },
  { id: "lagga-sig", label: "Lägg dig i tid" }
];

const AWAKE_START_MIN = 8 * 60; // 08:00
const AWAKE_END_MIN = 21 * 60 + 30; // 21:30
const NAG_GAP_MS = 4 * 60 * 60 * 1000; // minsta tid mellan två "jag är hungrig"-nag
const HUNGER_DECAY_PER_HOUR = 6; // speglar samma takt som i app.js, för att uppskatta aktuell hungernivå
const HAPPINESS_DECAY_PER_HOUR = 3; // speglar samma takt som i app.js
const NAG_THRESHOLD = 50; // nagga bara när mat- eller kärleksnivån faktiskt är under halva

// Mobilfritt i skolan - "jag är hungrig"-naggandet ska aldrig skickas då,
// hon kan ju inte göra något åt det förrän hon får mobilen tillbaka.
// 1=måndag ... 5=fredag (samma nummerordning som Date.getDay()).
const SCHOOL_BLOCKS = {
  1: [8 * 60 + 30, 14 * 60 + 30], // måndag 08:30-14:30
  2: [8 * 60, 15 * 60], // tisdag 08:00-15:00
  3: [8 * 60, 16 * 60 + 30], // onsdag 08:00-16:30
  4: [8 * 60, 15 * 60 + 30], // torsdag 08:00-15:30
  5: [8 * 60, 13 * 60 + 55] // fredag 08:00-13:55
};

function inSchoolBlock(minutesOfDay, weekday) {
  const block = SCHOOL_BLOCKS[weekday];
  return !!block && minutesOfDay >= block[0] && minutesOfDay < block[1];
}

const FIXED_REMINDERS = [
  {
    id: "morgon",
    hour: 6,
    minute: 35,
    messages: [
      "God morgon! Dags att vakna, jag väntar på dig! ☀️🦈",
      "Rise and shine! En ny superdag börjar nu 🌊✨"
    ]
  },
  {
    id: "frukost",
    hour: 6,
    minute: 55,
    messages: [
      "Frukostdags! Kom och mata mig med något gott du också 🍳🦭",
      "Psst, dags för frukost innan skolan! 🥣💕"
    ],
    weekendMessages: [
      "Frukostdags! Kom och mata mig med något gott du också 🍳🦭",
      "Helgfrukost! Ta den i lugn och ro 🥣💕"
    ]
  },
  {
    id: "mamma-hej",
    hour: 7,
    minute: 45,
    messages: ["Ha en fin dag i skolan. Jag älskar dig ❤️ / mamma"],
    weekendMessages: ["Ha en fin dag idag. Jag älskar dig ❤️ / mamma"]
  },
  {
    id: "kvall",
    hour: 21,
    minute: 0,
    messages: [
      "Snart läggdags... har vi hunnit med kvällsrutinen? 🌙💤",
      "Dags att varva ner! Kolla av kvällens sista uppgifter 🌙🦈"
    ]
  },
  {
    id: "mamma-godnatt",
    hour: 21,
    minute: 30,
    messages: ["God natt, söta drömmar, jag älskar dig. Puss puss. Vi ses i morgon ❤️"]
  },
  {
    id: "affirmation",
    hour: 7,
    minute: 30,
    messages: [
      "🌟 Veckans affirmation: Jag gör mitt bästa, och mitt bästa är helt och hållet tillräckligt.",
      "🌟 Veckans affirmation: Jag har förmågan att lära mig svåra saker om jag bara ger det lite tid.",
      "🌟 Veckans affirmation: Nervositet betyder bara att jag bryr mig, och jag kan kanalisera den till energi.",
      "🌟 Veckans affirmation: Jag tar ett steg i taget och litar på min egen process och förmåga.",
      "🌟 Veckans affirmation: Utmaningar gör mig starkare och jag utvecklas varje gång jag försöker.",
      "🌟 Veckans affirmation: Jag firar mina framsteg, oavsett hur små eller stora de verkar vara.",
      "🌟 Veckans affirmation: Jag duger precis som jag är, oavsett vad andra tycker eller tänker om mig.",
      "🌟 Veckans affirmation: Min värdighet mäts inte i mina prestationer eller hur många rätt jag har på ett prov.",
      "🌟 Veckans affirmation: Jag är stolt över den jag är och jag har unika talanger att bidra med.",
      "🌟 Veckans affirmation: Jag tillåter mig själv att göra misstag, eftersom misstag hjälper mig att växa.",
      "🌟 Veckans affirmation: Jag väljer att vara snäll mot mig själv när saker känns svåra eller tunga.",
      "🌟 Veckans affirmation: Min röst och mina åsikter är viktiga, och jag har rätt att ta plats."
    ]
  }
];

const HUNGRY_NAG_MESSAGES = [
  "Psst... jag är lite hungrig 🥺🍤 Var är du?",
  "Magen kurrar, kan jag få lite mat? 🌊🍤"
];

const LONELY_NAG_MESSAGES = [
  "Har du glömt mig? Jag saknar dig! 🥹💕",
  "Hallå där! Jag längtar efter lite uppmärksamhet 🦭✨",
  "Jag sitter och väntar på dig, kompis 🥺 Kika in i appen!"
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function stockholmParts(date) {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    dateStr,
    minutesOfDay: parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10),
    weekday: new Date(dateStr + "T12:00:00Z").getUTCDay()
  };
}

// Nyckel som är identisk måndag-söndag och byts exakt på måndagar.
function mondayKeyFor(date) {
  const { dateStr } = stockholmParts(date);
  const d = new Date(dateStr + "T12:00:00Z");
  const day = d.getUTCDay(); // 0=söndag ... 6=lördag
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return d.toISOString().slice(0, 10);
}

// Samma affirmation hela veckan (måndag-söndag), ny slumpad varje måndag.
async function getWeeklyAffirmation(env, now) {
  const weekKey = mondayKeyFor(now);
  const raw = await env.PUSH_KV.get(CURRENT_AFFIRMATION_KEY);
  const stored = raw ? JSON.parse(raw) : null;
  if (stored && stored.weekKey === weekKey) return stored.text;

  const affirmationReminder = FIXED_REMINDERS.find((r) => r.id === "affirmation");
  const text = pick(affirmationReminder.messages);
  await env.PUSH_KV.put(CURRENT_AFFIRMATION_KEY, JSON.stringify({ weekKey, text }));
  return text;
}

// Allt under /admin och rapporten kräver nyckeln som sätts med
// `wrangler secret put ADMIN_TOKEN`. Appens egna anrop (/subscribe, /sync)
// är fortsatt öppna, de har ingen hemlighet att bära på.
function adminKeyOk(request, url, env) {
  if (!env.ADMIN_TOKEN) return true; // ingen nyckel satt än, lås inte ute någon
  const given = request.headers.get("X-Admin-Key") || url.searchParams.get("key") || "";
  return given === env.ADMIN_TOKEN;
}

function denied() {
  return new Response("Fel eller saknad nyckel. Lägg till ?key=... i adressen.", {
    status: 401,
    headers: { ...CORS_HEADERS, "Content-Type": "text/plain; charset=utf-8" }
  });
}

// Normaliserad lägesbild för föräldrapanelen. Samma form i alla appar, så
// panelen slipper veta hur varje enskild app är byggd inuti.
async function buildSummary(env, url, request) {
  const now = new Date();
  const { dateStr } = stockholmParts(now);
  const subRaw = await env.PUSH_KV.get(SUBSCRIPTION_KEY);
  const stateRaw = await env.PUSH_KV.get(STATE_KEY);
  const state = stateRaw ? JSON.parse(stateRaw) : null;
  const todayRaw = await env.PUSH_KV.get(HISTORY_PREFIX + dateStr);
  const today = todayRaw ? JSON.parse(todayRaw) : null;
  const sentRaw = await env.PUSH_KV.get(`reminders:${dateStr}`);
  const extras = await readExtrasWithCarry(env, dateStr);
  const tasks = today && Array.isArray(today.tasks) ? today.tasks : [];
  const dodNu = await readDeath(env, dateStr);

  // Appen sänker hunger och humör löpande i telefonen, men servern hör bara
  // av sig vid synk. Räkna fram var nivåerna ligger nu, med samma takt som
  // appen använder, annars visar panelen gamla siffror.
  const timmarSedanSynk = state && state.lastSyncAt ? (now - new Date(state.lastSyncAt)) / 3600000 : null;
  const uppskatta = (varde, takt) =>
    typeof varde === "number" && timmarSedanSynk !== null
      ? Math.max(10, Math.round(varde - timmarSedanSynk * takt))
      : null;

  const history = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const raw = await env.PUSH_KV.get(HISTORY_PREFIX + stockholmParts(d).dateStr);
    const rec = raw ? JSON.parse(raw) : null;
    const recTasks = rec && Array.isArray(rec.tasks) ? rec.tasks : [];
    history.push({
      date: stockholmParts(d).dateStr,
      done: recTasks.filter((t) => t.done).length,
      total: recTasks.length,
      allDone: !!(rec && rec.allDoneToday),
      tasks: recTasks.map((t) => ({ id: t.id, text: t.text, done: !!t.done }))
    });
  }

  // Länkar så att föräldrapanelen kan lägga en knapp rakt in i kortet.
  const key = (url ? url.searchParams.get("key") : null) || (request ? request.headers.get("X-Admin-Key") : null);
  const lank = (path) => (url ? url.origin + path + (key ? "?key=" + encodeURIComponent(key) : "") : null);

  return {
    app: "sassibrass",
    title: "Sassibrass",
    child: "Sassa",
    panelUrl: lank("/panel"),
    links: [
      { label: "Panel", url: lank("/panel") },
      { label: "Status", url: lank("/admin/status") },
      { label: "Rapport", url: lank("/report") }
    ],
    now: now.toISOString(),
    dateStr,
    notifications: !!subRaw,
    lastSyncAt: state ? state.lastSyncAt : null,
    lastNagAt: state ? state.lastNagAt : null,
    allDoneToday: tasks.length > 0 ? tasks.every((t) => t.done) : !!(state && state.allDoneToday),
    hunger: uppskatta(state && state.hunger, HUNGER_DECAY_PER_HOUR),
    happiness: uppskatta(state && state.happiness, HAPPINESS_DECAY_PER_HOUR),
    hungerAtSync: state && typeof state.hunger === "number" ? state.hunger : null,
    happinessAtSync: state && typeof state.happiness === "number" ? state.happiness : null,
    hoursSinceSync: timmarSedanSynk === null ? null : Math.round(timmarSedanSynk * 10) / 10,
    level: state && typeof state.level === "number" ? state.level : null,
    xp: state && typeof state.xp === "number" ? state.xp : null,
    xpToNext: state && typeof state.xpToNext === "number" ? state.xpToNext : null,
    streak: state && typeof state.streak === "number" ? state.streak : null,
    petName: state && state.petName ? state.petName : null,
    doneToday: tasks.filter((t) => t.done).length,
    totalToday: tasks.length,
    tasks,
    remindersSentToday: sentRaw ? JSON.parse(sentRaw) : [],
    dead: dodNu.dead,
    deadAfterDays: dodNu.deadAfterDays,
    schedule: state && Array.isArray(state.schedule) ? state.schedule : null,
    supportsExtra: true,
    supportsKill: true,
    extra: extras,
    affirmation: today && today.affirmationSent ? today.affirmationSent : null,
    history
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}

async function readExtras(env, dateStr) {
  const raw = await env.PUSH_KV.get(EXTRA_PREFIX + dateStr);
  const list = raw ? JSON.parse(raw) : [];
  return Array.isArray(list) ? list : [];
}

async function readJulstad(env) {
  const raw = await env.PUSH_KV.get(JULSTAD_KEY);
  const parsed = raw ? JSON.parse(raw) : {};
  return {
    done: parsed.done && typeof parsed.done === "object" ? parsed.done : {},
    rewarded: parsed.rewarded && typeof parsed.rewarded === "object" ? parsed.rewarded : {},
    stars: typeof parsed.stars === "number" ? parsed.stars : 0,
    updatedAt: parsed.updatedAt || null
  };
}

async function writeExtras(env, dateStr, list) {
  // sparas i två månader, sen städar KV bort dem av sig själv
  await env.PUSH_KV.put(EXTRA_PREFIX + dateStr, JSON.stringify(list), { expirationTtl: 60 * 60 * 24 * 60 });
}

// Extrauppgifter som inte blev gjorda följer med till nästa dag, tills de
// bockas av eller tas bort i panelen. De ligger kvar under sitt ursprungliga
// datum i KV och får dagens datum när de lämnas ut, så apparna behöver
// inte veta om det. Bara dagens lista får med sig gamla, och bara de
// senaste EXTRA_CARRY_DAYS dagarna letas igenom.
const EXTRA_CARRY_DAYS = 14;

function extraAddDays(dateStr, n) {
  const d = new Date(dateStr + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// id ser ut som extra-2026-11-15-ab12cd, så ursprungsdagen går att läsa ut.
function extraDateFromId(id) {
  const m = /^extra-(\d{4}-\d{2}-\d{2})-/.exec(String(id || ""));
  return m ? m[1] : null;
}

async function readExtrasWithCarry(env, dateStr) {
  const today = stockholmParts(new Date()).dateStr;
  const own = await readExtras(env, dateStr);
  if (dateStr !== today) return own;

  const days = [];
  for (let i = EXTRA_CARRY_DAYS; i >= 1; i--) days.push(extraAddDays(today, -i));
  const lists = await Promise.all(days.map((d) => readExtras(env, d)));
  const pending = [];
  days.forEach((d, i) => lists[i].forEach((t) => pending.push({ ...t, date: d })));
  if (!pending.length) return own;

  // Gjord någon dag från ursprungsdagen till igår räknas som klar. Bockas
  // den av idag ska den ändå synas idag, avbockad.
  const first = pending[0].date;
  const historyDays = days.filter((d) => d >= first);
  const records = await Promise.all(
    historyDays.map(async (d) => {
      const raw = await env.PUSH_KV.get(HISTORY_PREFIX + d);
      return raw ? JSON.parse(raw) : null;
    })
  );
  const done = new Set();
  records.forEach((r) => ((r && r.tasks) || []).forEach((t) => t && t.done && done.add(t.id)));

  const ownIds = new Set(own.map((t) => t.id));
  const carried = pending
    .filter((t) => !done.has(t.id) && !ownIds.has(t.id))
    .map((t) => ({ ...t, fromDate: t.date, date: today }));
  return carried.concat(own);
}

async function mergeHistoryRecord(env, dateStr, patch) {
  const raw = await env.PUSH_KV.get(HISTORY_PREFIX + dateStr);
  const existing = raw ? JSON.parse(raw) : {};
  const merged = { ...existing, ...patch };
  await env.PUSH_KV.put(HISTORY_PREFIX + dateStr, JSON.stringify(merged));
  return merged;
}

async function sendPush(env, message, tag) {
  const subRaw = await env.PUSH_KV.get(SUBSCRIPTION_KEY);
  if (!subRaw) return false;

  try {
    const subscription = JSON.parse(subRaw);
    const vapid = {
      subject: env.VAPID_SUBJECT,
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY
    };

    const payload = await buildPushPayload(
      {
        data: JSON.stringify({ title: "Sassibrass", body: message, tag: tag || "sassibrass-reminder" }),
        options: { ttl: 3600 }
      },
      subscription,
      vapid
    );

    const res = await fetch(subscription.endpoint, payload);
    if (res.status === 404 || res.status === 410) {
      // prenumerationen är ogiltig, ta bort den
      await env.PUSH_KV.delete(SUBSCRIPTION_KEY);
    }
    if (!res.ok) {
      console.error("sendPush misslyckades", res.status, await res.text().catch(() => ""));
    }
    return res.ok;
  } catch (err) {
    // en trasig prenumeration eller VAPID-miss ska aldrig krascha hela schemat
    console.error("sendPush kastade fel", err && err.message);
    return false;
  }
}

const SCHOOL_END_MESSAGE =
  "Snart slut för idag! Glöm inte packa med dig böckerna hem, och kolla vad som står på listan 📚🎒";

async function handleScheduled(env) {
  try {
    await runScheduledChecks(env);
  } catch (err) {
    // ett enskilt fel ska aldrig tysta hela cron-körningen utan spår
    console.error("handleScheduled kastade fel", err && err.stack);
  }
}

async function runScheduledChecks(env) {
  const now = new Date();
  const { dateStr, minutesOfDay, weekday } = stockholmParts(now);

  // dagens rad till kalkylarket, strax före midnatt
  const stateForSheet = await env.PUSH_KV.get(STATE_KEY);
  await maybeSendDailySheet(env, {
    app: "sassibrass",
    title: "Sassibrass",
    dateStr,
    minutesOfDay,
    historyPrefix: HISTORY_PREFIX,
    streak: stateForSheet ? JSON.parse(stateForSheet).streak ?? null : null
  });

  const hasSub = !!(await env.PUSH_KV.get(SUBSCRIPTION_KEY));
  if (!hasSub) return;

  // Ett dött djur hör inte av sig. Gravstenen ligger kvar i appen tills
  // man börjar om, och då synkar appen igen med dead satt till false.
  const doodRaw = await env.PUSH_KV.get(STATE_KEY);
  if (doodRaw && JSON.parse(doodRaw).dead) return;

  // --- Fasta påminnelser ---
  const sentKey = `reminders:${dateStr}`;
  const sentRaw = await env.PUSH_KV.get(sentKey);
  const sent = sentRaw ? JSON.parse(sentRaw) : [];

  for (const reminder of FIXED_REMINDERS) {
    const slotStart = reminder.hour * 60 + reminder.minute;
    const withinWindow = minutesOfDay >= slotStart && minutesOfDay < slotStart + 15;
    if (withinWindow && !sent.includes(reminder.id)) {
      // Helgen har egna formuleringar där det behövs, så inget skolsnack på en söndag.
      const isWeekend = weekday === 0 || weekday === 6;
      const lines = isWeekend && reminder.weekendMessages ? reminder.weekendMessages : reminder.messages;
      const message = reminder.id === "affirmation" ? await getWeeklyAffirmation(env, now) : pick(lines);
      const delivered = await sendPush(env, message, reminder.id);
      if (delivered) {
        sent.push(reminder.id);
        await env.PUSH_KV.put(sentKey, JSON.stringify(sent), { expirationTtl: 60 * 60 * 48 });
        if (reminder.id === "affirmation") {
          await mergeHistoryRecord(env, dateStr, { affirmationSent: message });
        }
      }
    }
  }

  // --- "Snart slut för idag, glöm inte böckerna" - 30 min innan just den dagens skolslut ---
  const schoolBlock = SCHOOL_BLOCKS[weekday];
  if (schoolBlock) {
    const reminderStart = schoolBlock[1] - 30;
    const withinSchoolEndWindow = minutesOfDay >= reminderStart && minutesOfDay < reminderStart + 15;
    if (withinSchoolEndWindow && !sent.includes("skoldagslut")) {
      const delivered = await sendPush(env, SCHOOL_END_MESSAGE, "skoldagslut");
      if (delivered) {
        sent.push("skoldagslut");
        await env.PUSH_KV.put(sentKey, JSON.stringify(sent), { expirationTtl: 60 * 60 * 48 });
      }
    }
  }

  // --- "Jag är hungrig"-nagging om hon varit inaktiv länge ---
  if (minutesOfDay < AWAKE_START_MIN || minutesOfDay > AWAKE_END_MIN) return;
  if (inSchoolBlock(minutesOfDay, weekday)) return; // mobilfritt i skolan, inget nag då

  const stateRaw = await env.PUSH_KV.get(STATE_KEY);
  const state = stateRaw ? JSON.parse(stateRaw) : null;
  if (!state) return; // appen har aldrig synkat, inget att sakna ännu

  if (state.lastSyncDateStr === dateStr && state.allDoneToday) return; // klar för dagen, inget tjat

  const lastActivityMs = new Date(state.lastSyncAt).getTime();
  const hoursSinceActivity = (now.getTime() - lastActivityMs) / (60 * 60 * 1000);
  const lastKnownHunger = typeof state.hunger === "number" ? state.hunger : 80;
  const lastKnownHappiness = typeof state.happiness === "number" ? state.happiness : 80;
  const estimatedHunger = Math.max(10, lastKnownHunger - hoursSinceActivity * HUNGER_DECAY_PER_HOUR);
  const estimatedHappiness = Math.max(10, lastKnownHappiness - hoursSinceActivity * HAPPINESS_DECAY_PER_HOUR);

  const lastNagMs = state.lastNagAt ? new Date(state.lastNagAt).getTime() : 0;
  const gapSinceNag = now.getTime() - lastNagMs;

  const isHungry = estimatedHunger < NAG_THRESHOLD;
  const isLonely = estimatedHappiness < NAG_THRESHOLD;
  if ((isHungry || isLonely) && gapSinceNag > NAG_GAP_MS) {
    const message = isHungry ? pick(HUNGRY_NAG_MESSAGES) : pick(LONELY_NAG_MESSAGES);
    await sendPush(env, message, "nag");
    state.lastNagAt = now.toISOString();
    await env.PUSH_KV.put(STATE_KEY, JSON.stringify(state));
  }
}

function csvEscape(value) {
  const s = String(value);
  return /[,"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function buildReportCsv(env) {
  const records = {}; // dateStr -> { tasks, allDoneToday }
  let cursor;
  do {
    const page = await env.PUSH_KV.list({ prefix: HISTORY_PREFIX, cursor });
    for (const key of page.keys) {
      const raw = await env.PUSH_KV.get(key.name);
      if (raw) records[key.name.slice(HISTORY_PREFIX.length)] = JSON.parse(raw);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const dates = Object.keys(records).sort();
  const weekdayNames = ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"];

  const header = ["Datum", "Veckodag", ...REPORT_COLUMNS.map((c) => c.label), "Extrauppgifter", "Allt klart den dagen", "Veckans affirmation"];
  const rows = [header];

  for (const dateStr of dates) {
    const record = records[dateStr];
    const taskById = Object.fromEntries((record.tasks || []).map((t) => [t.id, t]));
    const weekday = weekdayNames[new Date(dateStr + "T12:00:00Z").getUTCDay()];
    const row = [dateStr, weekday];
    for (const col of REPORT_COLUMNS) {
      const t = taskById[col.id];
      row.push(t ? (t.done ? "Ja" : "Nej") : "–");
    }
    const extraTasks = (record.tasks || []).filter((t) => String(t.id).startsWith("extra-"));
    row.push(extraTasks.length ? `${extraTasks.filter((t) => t.done).length} av ${extraTasks.length}` : "");
    row.push(record.allDoneToday ? "Ja" : "Nej");
    row.push(record.affirmationSent ? record.affirmationSent.replace(/^🌟 Veckans affirmation: /, "") : "");
    rows.push(row);
  }

  const csv = "﻿" + rows.map((r) => r.map(csvEscape).join(",")).join("\r\n");

  return new Response(csv, {
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="sassibrass-rapport.csv"'
    }
  });
}

/* ---------------------------------------------------------
   Döden. Fjorton tysta dagar och djuret dör. Beslutet ligger
   här och inte i telefonen: en app som nollställt sin egen
   räknare ska inte kunna sudda bort ett dödsfall. Flaggan
   latchas och ligger kvar till appen säger att ett nytt liv
   har börjat.
   --------------------------------------------------------- */
const DEATH_AFTER_DAYS = 14;

function daysBetweenDateStrings(from, to) {
  if (!from || !to) return 0;
  return Math.round((new Date(to + "T00:00:00Z") - new Date(from + "T00:00:00Z")) / 86400000);
}

async function readDeath(env, dateStr) {
  const raw = await env.PUSH_KV.get(STATE_KEY);
  if (!raw) return { dead: false, deadAfterDays: 0 };
  const s = JSON.parse(raw);
  if (s.dead) return { dead: true, deadAfterDays: s.deadAfterDays || DEATH_AFTER_DAYS };
  const tystaDagar = daysBetweenDateStrings(s.lastSyncDateStr, dateStr);
  if (tystaDagar < DEATH_AFTER_DAYS) return { dead: false, deadAfterDays: 0 };
  s.dead = true;
  s.deadAfterDays = tystaDagar;
  await env.PUSH_KV.put(STATE_KEY, JSON.stringify(s));
  return { dead: true, deadAfterDays: tystaDagar };
}

async function clearDeath(env) {
  const raw = await env.PUSH_KV.get(STATE_KEY);
  if (!raw) return;
  const s = JSON.parse(raw);
  s.dead = false;
  s.deadAfterDays = 0;
  await env.PUSH_KV.put(STATE_KEY, JSON.stringify(s));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }

    // Julstäd är ett gemensamt städschema 22-24 dec som Sassa, Olle och Emil
    // delar, plus Bella i föräldrapanelen. Den här workern är den delade
    // källan: ingen admin-nyckel krävs, precis som /sync, så alla tre barns
    // appar (olika origin) kan läsa och skriva utan extra uppsättning.
    if (url.pathname === "/julstad" && request.method === "GET") {
      return json(await readJulstad(env));
    }

    if (url.pathname === "/julstad/toggle" && request.method === "POST") {
      const body = await request.json();
      if (typeof body.taskId !== "string") return json({ error: "taskId saknas" }, 400);
      const julstad = await readJulstad(env);
      if (body.done) {
        julstad.done[body.taskId] = true;
        if (!julstad.rewarded[body.taskId]) {
          julstad.rewarded[body.taskId] = true;
          julstad.stars += 1;
        }
      } else {
        delete julstad.done[body.taskId];
      }
      julstad.updatedAt = new Date().toISOString();
      await env.PUSH_KV.put(JULSTAD_KEY, JSON.stringify(julstad));
      return json(julstad);
    }

    if (url.pathname === "/subscribe" && request.method === "POST") {
      const subscription = await request.json();
      await env.PUSH_KV.put(SUBSCRIPTION_KEY, JSON.stringify(subscription));
      return json({ ok: true });
    }

    if (url.pathname === "/unsubscribe" && request.method === "POST") {
      await env.PUSH_KV.delete(SUBSCRIPTION_KEY);
      return json({ ok: true });
    }

    if (url.pathname === "/sync" && request.method === "POST") {
      const body = await request.json();
      const { dateStr } = stockholmParts(new Date());
      const state = {
        lastSyncAt: new Date().toISOString(),
        lastSyncDateStr: dateStr,
        allDoneToday: !!body.allDoneToday,
        hunger: typeof body.hunger === "number" ? body.hunger : 80,
        happiness: typeof body.happiness === "number" ? body.happiness : 80,
        level: typeof body.level === "number" ? body.level : null,
        xp: typeof body.xp === "number" ? body.xp : null,
        xpToNext: typeof body.xpToNext === "number" ? body.xpToNext : null,
        streak: typeof body.streak === "number" ? body.streak : null,
        petName: typeof body.petName === "string" ? body.petName : null,
        schedule: Array.isArray(body.schedule) ? body.schedule.slice(0, 120) : null,
        dead: false, // sätts strax nedan, efter att vi läst vad som redan gäller
        deadAfterDays: 0,
        lastNagAt: null
      };

      // Läs dödsläget innan vi skriver över, annars tappas det vid varje synk.
      const dodInnan = await readDeath(env, dateStr);
      state.dead = !!body.dead || dodInnan.dead;
      state.deadAfterDays = state.dead
        ? (typeof body.deadAfterDays === "number" && body.deadAfterDays) || dodInnan.deadAfterDays || DEATH_AFTER_DAYS
        : 0;
      // behåll lastNagAt om det redan finns, så vi inte nollställer tjat-spärren vid varje synk
      const existingRaw = await env.PUSH_KV.get(STATE_KEY);
      if (existingRaw) {
        const existing = JSON.parse(existingRaw);
        state.lastNagAt = existing.lastSyncDateStr === dateStr ? existing.lastNagAt : null;
      }
      await env.PUSH_KV.put(STATE_KEY, JSON.stringify(state));

      const tidigareRaw = await env.PUSH_KV.get(HISTORY_PREFIX + dateStr);
      const tidigare = tidigareRaw ? JSON.parse(tidigareRaw) : {};
      const tasks = mergeSyncedTasks(tidigare, Array.isArray(body.tasks) ? body.tasks : []);

      await mergeHistoryRecord(env, dateStr, {
        tasks,
        allDoneToday: tasks.length > 0 && tasks.every((t) => t.done),
        updatedAt: new Date().toISOString()
      });

      return json({ ok: true });
    }

    const panelRes = await handlePanelRequest(request, env, url, {
      title: "Sassibrass 🦈",
      historyPrefix: HISTORY_PREFIX,
      authorized: adminKeyOk,
      corsHeaders: CORS_HEADERS
    });
    if (panelRes) return panelRes;

    if (url.pathname.startsWith("/admin") || url.pathname === "/report") {
      if (!adminKeyOk(request, url, env)) return denied();
    }

    // Appen trycker på Börja om och säger till att ett nytt liv har börjat.
    // Öppen precis som /sync, det är barnets egen app som ringer.
    if (url.pathname === "/revive" && request.method === "POST") {
      await clearDeath(env);
      return json({ ok: true, dead: false });
    }

    // Barnets app frågar efter dagens extrauppgifter. Öppen, precis som /sync.
    if (url.pathname === "/extra" && request.method === "GET") {
      const dateStr = url.searchParams.get("date") || stockholmParts(new Date()).dateStr;
      return json({ date: dateStr, tasks: await readExtrasWithCarry(env, dateStr), ...(await readDeath(env, dateStr)) });
    }

    if (url.pathname === "/report" && request.method === "GET") {
      return buildReportCsv(env);
    }

    // Föräldrapanelen lägger till en engångsuppgift.
    if (url.pathname === "/admin/extra" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const text = (body.text || "").trim();
      if (!text) return json({ ok: false, error: "ingen text" }, 400);
      const dateStr = body.date || stockholmParts(new Date()).dateStr;
      const list = await readExtras(env, dateStr);
      const task = {
        id: "extra-" + dateStr + "-" + Math.random().toString(36).slice(2, 8),
        emoji: (body.emoji || "⭐").slice(0, 4),
        text: text.slice(0, 80),
        reward: ["food", "love", "both", "none"].includes(body.gives) ? body.gives : "both",
        section: body.section || "hemma",
        date: dateStr
      };
      list.push(task);
      await writeExtras(env, dateStr, list);
      return json({ ok: true, task, tasks: list });
    }

    if (url.pathname === "/admin/extra/delete" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const dateStr = extraDateFromId(body.id) || body.date || stockholmParts(new Date()).dateStr;
      const list = (await readExtras(env, dateStr)).filter((t) => t.id !== body.id);
      await writeExtras(env, dateStr, list);
      return json({ ok: true, tasks: list });
    }

    // Döda eller återuppliva djuret från föräldrapanelen, när räknaren
    // hunnit nollställas eller när man bara vill testa.
    // /admin/kill?dagar=22 och /admin/kill?revive=1
    if (url.pathname === "/admin/kill" && (request.method === "GET" || request.method === "POST")) {
      if (url.searchParams.get("revive") === "1") {
        await clearDeath(env);
        return json({ ok: true, dead: false });
      }
      const dagar = parseInt(url.searchParams.get("dagar") || "", 10);
      const raw = await env.PUSH_KV.get(STATE_KEY);
      const s = raw ? JSON.parse(raw) : { lastSyncAt: null, lastSyncDateStr: null };
      s.dead = true;
      s.deadAfterDays = Number.isFinite(dagar) && dagar > 0 ? dagar : DEATH_AFTER_DAYS;
      await env.PUSH_KV.put(STATE_KEY, JSON.stringify(s));
      return json({ ok: true, dead: true, deadAfterDays: s.deadAfterDays });
    }

    if (url.pathname === "/admin/summary" && request.method === "GET") {
      return json(await buildSummary(env, url, request));
    }

    // Fritt meddelande från föräldrapanelen.
    if (url.pathname === "/admin/send" && (request.method === "GET" || request.method === "POST")) {
      let text = url.searchParams.get("text");
      if (!text && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        text = body.text;
      }
      if (!text || !text.trim()) return json({ ok: false, error: "ingen text" }, 400);
      const ok = await sendPush(env, text.trim());
      return json({ ok });
    }

    if (url.pathname === "/admin/clear-history" && request.method === "GET") {
      let cleared = 0;
      let cursor;
      do {
        const page = await env.PUSH_KV.list({ prefix: HISTORY_PREFIX, cursor });
        for (const key of page.keys) {
          await env.PUSH_KV.delete(key.name);
          cleared++;
        }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
      return new Response(`Rensade ${cleared} dagar med historik. Klart! 🧹`, { headers: CORS_HEADERS });
    }

    if (url.pathname === "/admin/status" && request.method === "GET") {
      const subRaw = await env.PUSH_KV.get(SUBSCRIPTION_KEY);
      const stateRaw = await env.PUSH_KV.get(STATE_KEY);
      const { dateStr, minutesOfDay, weekday } = stockholmParts(new Date());
      const todayKey = `reminders:${dateStr}`;
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const yesterdayKey = `reminders:${stockholmParts(yesterday).dateStr}`;
      const sentToday = await env.PUSH_KV.get(todayKey);
      const sentYesterday = await env.PUSH_KV.get(yesterdayKey);

      const lines = [
        "=== Sassibrass push-status ===",
        "",
        `Push-prenumeration finns: ${subRaw ? "JA ✅" : "NEJ ❌ (klockan 🔔 är inte aktiverad på någon enhet just nu)"}`,
        "",
        `Workerns nuvarande tid (svensk lokaltid): ${String(Math.floor(minutesOfDay / 60)).padStart(2, "0")}:${String(minutesOfDay % 60).padStart(2, "0")}, veckodag ${weekday}`,
        "",
        `Notiser skickade idag (${dateStr}): ${sentToday || "inga än"}`,
        `Notiser skickade igår: ${sentYesterday || "inga"}`,
        "",
        `Sync-status (app-aktivitet): ${stateRaw || "appen har aldrig synkat"}`,
        "",
        `Djuret: ${
          (await readDeath(env, dateStr)).dead
            ? `DÖTT efter ${(await readDeath(env, dateStr)).deadAfterDays} tysta dagar`
            : "lever"
        }`,
        `Appen synkade senast: ${
          stateRaw ? JSON.parse(stateRaw).lastSyncDateStr || "okänt datum" : "aldrig"
        } (dör efter ${DEATH_AFTER_DAYS} tysta dagar)`
      ];
      return new Response(lines.join("\n"), { headers: { ...CORS_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
    }

    if (url.pathname === "/admin/send-mamma-hej" && request.method === "GET") {
      const ok = await sendPush(env, "Ha en fin dag i skolan. Jag älskar dig ❤️ / mamma", "mamma-hej");
      return new Response(
        ok ? "Skickad! 💕" : "Misslyckades, troligen finns ingen aktiv prenumeration just nu (klockan 🔔 inte påslagen).",
        { headers: CORS_HEADERS }
      );
    }

    // Skriver dagens rad till kalkylarket direkt, för att testa kopplingen.
    if (url.pathname === "/admin/sheet-now" && request.method === "GET") {
      const { dateStr, minutesOfDay } = stockholmParts(new Date());
      const stateRaw = await env.PUSH_KV.get(STATE_KEY);
      const res = await maybeSendDailySheet(env, {
        app: "sassibrass",
        title: "Sassibrass",
        dateStr,
        minutesOfDay,
        historyPrefix: HISTORY_PREFIX,
        streak: stateRaw ? JSON.parse(stateRaw).streak ?? null : null,
        force: true
      });
      return new Response(
        res.ok ? `Skrivet till arket \u2705\n${res.date}: ${res.done} av ${res.total} klara` : `Gick inte: ${res.reason}`,
        { headers: { ...CORS_HEADERS, "Content-Type": "text/plain; charset=utf-8" } }
      );
    }

    if (url.pathname === "/admin/send-test" && request.method === "GET") {
      const ok = await sendPush(env, "Testnotis från Sassibrass! Om du ser den här funkar allt precis som det ska 🦈✅", "test");
      return new Response(
        ok ? "Skickad! Kolla telefonen. 📬" : "Misslyckades, troligen finns ingen aktiv prenumeration just nu (klockan 🔔 inte påslagen).",
        { headers: CORS_HEADERS }
      );
    }

    if (url.pathname === "/admin/send-affirmation" && request.method === "GET") {
      const message = await getWeeklyAffirmation(env, new Date());
      const ok = await sendPush(env, message, "affirmation");
      if (ok) {
        const { dateStr } = stockholmParts(new Date());
        await mergeHistoryRecord(env, dateStr, { affirmationSent: message });
      }
      return new Response(
        ok ? `Skickad! 🌟\n\n${message}` : "Misslyckades, troligen finns ingen aktiv prenumeration just nu (klockan 🔔 inte påslagen).",
        { headers: CORS_HEADERS }
      );
    }

    if (url.pathname === "/admin/set-affirmation" && request.method === "GET") {
      const text = url.searchParams.get("text");
      if (!text) {
        return new Response("Lägg till ?text=... i webbadressen med affirmationen du vill låsa för veckan.", {
          status: 400,
          headers: CORS_HEADERS
        });
      }
      const full = text.startsWith("🌟") ? text : `🌟 Veckans affirmation: ${text}`;
      const weekKey = mondayKeyFor(new Date());
      await env.PUSH_KV.put(CURRENT_AFFIRMATION_KEY, JSON.stringify({ weekKey, text: full }));
      return new Response(`Veckans affirmation är nu låst till (gäller till nästa måndag):\n\n${full}`, {
        headers: CORS_HEADERS
      });
    }

    if (url.pathname === "/" || url.pathname === "") {
      return new Response("Sassibrass push worker is running 🦈", { headers: CORS_HEADERS });
    }

    return json({ error: "not found" }, 404);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  }
};
