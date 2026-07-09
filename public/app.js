/* Meeting Recorder — 100% local, offline, no AI/API.
   Record/upload audio (played back locally), type/paste/dictate a transcript,
   then extract a summary, action items, decisions, open questions and a
   follow-up email with deterministic text heuristics. */

"use strict";

/* ------------------------------------------------------------------ */
/*  Small DOM helpers                                                  */
/* ------------------------------------------------------------------ */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 2400);
}

/* ------------------------------------------------------------------ */
/*  Language data                                                      */
/* ------------------------------------------------------------------ */
const STOPWORDS = new Set(
  ("a an the and or but so if then than that this these those of to in on at for with about as by " +
    "is are was were be been being am do does did doing have has had having will would shall should " +
    "can could may might must i you he she it we they me him her us them my your his its our their " +
    "not no yes ok okay just really very quite kind sort like well um uh yeah gonna wanna " +
    "here there where when what which who whom how why all any some more most other into over " +
    "up down out off again once too also from get got go going say said says think th=ink know " +
    "right now today mean means let lets im ive youre were theyre thats dont cant wont hey hi")
    .split(/\s+/)
);

const ACTION_CUES =
  /\b(i'?ll|we'?ll|you'?ll|he'?ll|she'?ll|they'?ll|will|need(?:s)? to|needs?|have to|has to|going to|gonna|let'?s|please|make sure|follow[- ]?up|send|prepare|schedule|review|draft|create|build|update|finalize|finalise|investigate|fix|set up|reach out|circle back|complete|deliver|ship|write|email|call|share|assign|own(?:s)?|take(?:s)? on|action item|to[- ]?do|todo|by (?:eod|eow|tomorrow|monday|tuesday|wednesday|thursday|friday|next|end of))\b/i;

const DECISION_CUES =
  /\b(decid(?:e|ed|ing)|agreed?|we'?ll go with|going with|went with|conclusion|approv(?:e|ed)|final(?: decision)?|settl(?:e|ed) on|consensus|the plan is|resolv(?:e|ed)|chose|choos(?:e|ing)|select(?:ed)?|sign(?:ed)? off|greenlight)\b/i;

const QUESTION_CUES =
  /\b(unclear|blocker|blocked|risk|risky|tbd|to be determined|not sure|unsure|open question|figure out|question is|concern(?:ed)?|worried|depends on|waiting on|pending|follow up on|need(?:s)? clarification|who (?:will|owns)|what about)\b/i;

const DATE_RE = new RegExp(
  "\\b(?:by |before |due |on )?(?:" +
    "(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?|" +
    "today|tonight|tomorrow|this (?:week|month|morning|afternoon|evening)|next (?:week|month|quarter|monday|tuesday|wednesday|thursday|friday)|" +
    "end of (?:day|week|month|the (?:day|week|month))|eod|eow|" +
    "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?|" +
    "\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|" +
    "\\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*" +
    ")\\b",
  "i"
);

const HIGH_PRIORITY = /\b(urgent|urgently|asap|immediately|critical|blocker|high[- ]priority|top priority|right away|by eod|today)\b/i;
const LOW_PRIORITY = /\b(low[- ]priority|whenever|eventually|nice to have|no rush|someday|backlog|if time)\b/i;

const POSITIVE = /\b(great|good|excellent|awesome|love|nice|agree|agreed|thanks|thank you|progress|solved|win|wins|excited|happy|perfect|success|on track|shipped|done)\b/gi;
const NEGATIVE = /\b(concern|concerned|risk|risky|blocked|blocker|problem|issue|issues|delay|delayed|disagree|worried|frustrat|behind|slip|slipped|missed|fail|failed|stuck|escalat)\b/gi;

/* ------------------------------------------------------------------ */
/*  Text parsing                                                       */
/* ------------------------------------------------------------------ */
function parseTranscript(raw) {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const speakers = new Set();
  const entries = []; // { speaker, text }
  const speakerRe = /^([A-Z][\w .'’-]{0,28}?):\s*(.*)$/;

  for (const line of lines) {
    const m = line.match(speakerRe);
    if (m && m[2]) {
      const speaker = m[1].trim();
      speakers.add(speaker);
      entries.push({ speaker, text: m[2].trim() });
    } else {
      entries.push({ speaker: null, text: line });
    }
  }
  if (!entries.length) entries.push({ speaker: null, text: raw.trim() });

  // Sentence list, each tagged with its speaker.
  const sentences = [];
  for (const e of entries) {
    const parts = e.text
      .split(/(?<=[.!?])\s+(?=[A-Z0-9"'“])|(?<=[.!?])$/)
      .map((s) => s.trim())
      .filter((s) => s.length);
    for (const s of parts) sentences.push({ speaker: e.speaker, text: s });
    if (!parts.length && e.text.trim()) sentences.push({ speaker: e.speaker, text: e.text.trim() });
  }
  return { sentences, speakers: [...speakers] };
}

function words(text) {
  return (text.toLowerCase().match(/[a-z][a-z'’-]*/g) || []).filter(
    (w) => w.length > 2 && !STOPWORDS.has(w.replace(/[’']/g, ""))
  );
}

/* ---- Summary: frequency-weighted extractive ---------------------- */
function summarize(sentences, n) {
  const freq = new Map();
  for (const s of sentences) for (const w of words(s.text)) freq.set(w, (freq.get(w) || 0) + 1);

  const scored = sentences.map((s, i) => {
    const ws = words(s.text);
    if (!ws.length) return { i, score: 0, text: s.text };
    let score = ws.reduce((a, w) => a + (freq.get(w) || 0), 0) / ws.length;
    // Gentle boost for the opening of the meeting (agenda-setting).
    if (i < sentences.length * 0.2) score *= 1.12;
    // Penalise very short or filler sentences.
    if (ws.length < 4) score *= 0.6;
    return { i, score, text: s.text.replace(/\s+/g, " ").trim() };
  });

  const seen = new Set();
  const top = scored
    .filter((s) => {
      const key = s.text.toLowerCase().slice(0, 40);
      if (seen.has(key) || s.text.length < 12) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .sort((a, b) => a.i - b.i)
    .map((s) => s.text);

  return top;
}

/* ---- Owner / due / priority extraction --------------------------- */
function detectOwner(sentence, speakers) {
  const t = sentence.text;
  if (/\b(i'?ll|i will|i can|i'?ve|i am going to|i'?m going to|let me|on it)\b/i.test(t) && sentence.speaker) {
    return sentence.speaker;
  }
  // "<Name> will / to / should / is going to ..."
  const m = t.match(/\b([A-Z][a-z]+)\b\s+(?:will|to|should|can|is going to|'ll|needs? to|has to|owns?|takes?)/);
  if (m) return m[1];
  // "@name"
  const at = t.match(/@([A-Za-z][\w.-]+)/);
  if (at) return at[1];
  // A known speaker mentioned by name.
  for (const s of speakers) {
    const first = s.split(/\s+/)[0];
    if (first.length > 1 && new RegExp(`\\b${first}\\b`).test(t)) return first;
  }
  return sentence.speaker || "Unassigned";
}

function detectDue(text) {
  const m = text.match(DATE_RE);
  if (!m) return "Not specified";
  let due = m[0].replace(/^(by|before|due|on)\s+/i, "").trim();
  return due.charAt(0).toUpperCase() + due.slice(1);
}

function detectPriority(text) {
  if (HIGH_PRIORITY.test(text)) return "High";
  if (LOW_PRIORITY.test(text)) return "Low";
  return "Medium";
}

function cleanTask(text) {
  let t = text.replace(/\s+/g, " ").trim();
  t = t.replace(/^(so|and|but|then|also|ok(?:ay)?|well|um|uh|yeah|right)[,:\s]+/i, "");
  // Turn "I'll / we'll" into an imperative-ish phrasing for a task list.
  t = t.replace(/^(i'?ll|i will|i'?m going to|we'?ll|we will|we'?re going to)\s+/i, "");
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (!/[.!?]$/.test(t)) t += ".";
  return t;
}

function extractTasks(sentences, speakers) {
  const tasks = [];
  const seen = new Set();
  for (const s of sentences) {
    if (!ACTION_CUES.test(s.text)) continue;
    if (s.text.trim().endsWith("?")) continue; // a question, not a commitment
    const task = cleanTask(s.text);
    const key = task.toLowerCase().slice(0, 50);
    if (seen.has(key) || task.length < 12) continue;
    seen.add(key);
    tasks.push({
      task,
      owner: detectOwner(s, speakers),
      due: detectDue(s.text),
      priority: detectPriority(s.text),
      done: false,
    });
  }
  // Highest priority first, then keep order.
  const rank = { High: 0, Medium: 1, Low: 2 };
  return tasks.sort((a, b) => rank[a.priority] - rank[b.priority]).slice(0, 15);
}

function extractDecisions(sentences) {
  const out = [];
  const seen = new Set();
  for (const s of sentences) {
    if (!DECISION_CUES.test(s.text)) continue;
    const text = s.text.replace(/\s+/g, " ").trim();
    const key = text.toLowerCase().slice(0, 50);
    if (seen.has(key) || text.length < 12) continue;
    seen.add(key);
    let rationale = "Not stated";
    const rm = text.match(/\b(?:because|since|so that|due to|in order to|as)\b\s+(.+)/i);
    if (rm) rationale = rm[1].replace(/[.?!]+$/, "").trim();
    out.push({
      decision: text.replace(/[.?!]+$/, "").trim(),
      rationale,
      owner: s.speaker || "Group",
    });
  }
  return out.slice(0, 10);
}

function extractQuestions(sentences) {
  const out = [];
  const seen = new Set();
  for (const s of sentences) {
    const t = s.text.trim();
    const isQ = t.endsWith("?") || QUESTION_CUES.test(t);
    if (!isQ) continue;
    if (ACTION_CUES.test(t) && !t.endsWith("?")) continue; // already an action
    const clean = t.replace(/\s+/g, " ").trim();
    const key = clean.toLowerCase().slice(0, 50);
    if (seen.has(key) || clean.length < 8) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, 8);
}

function topTopics(sentences, n) {
  const freq = new Map();
  for (const s of sentences) for (const w of words(s.text)) freq.set(w, (freq.get(w) || 0) + 1);
  return [...freq.entries()]
    .filter(([w, c]) => c > 1 && w.length > 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([w]) => w.charAt(0).toUpperCase() + w.slice(1));
}

function detectSentiment(raw) {
  const pos = (raw.match(POSITIVE) || []).length;
  const neg = (raw.match(NEGATIVE) || []).length;
  if (pos === 0 && neg === 0) return "Neutral";
  if (pos >= neg * 2) return "Positive";
  if (neg >= pos * 2) return "Tense";
  return "Mixed";
}

function makeTitle(topics, sentences) {
  if (topics.length >= 2) return `${topics[0]} & ${topics[1]} sync`;
  if (topics.length === 1) return `${topics[0]} discussion`;
  const first = sentences[0]?.text.replace(/\s+/g, " ").trim() || "Meeting";
  return first.length > 48 ? first.slice(0, 45) + "…" : first;
}

/* ---- Top-level analysis ------------------------------------------ */
function analyze(raw) {
  const { sentences, speakers } = parseTranscript(raw);
  const topics = topTopics(sentences, 6);
  const summary = summarize(sentences, 5);
  return {
    title: makeTitle(topics, sentences),
    tldr: summary[0] || sentences[0]?.text || "",
    sentiment: detectSentiment(raw),
    topics,
    speakers,
    summary,
    tasks: extractTasks(sentences, speakers),
    decisions: extractDecisions(sentences),
    openQuestions: extractQuestions(sentences),
  };
}

/* ------------------------------------------------------------------ */
/*  Follow-up email (template, tone-adjustable, no AI)                 */
/* ------------------------------------------------------------------ */
const TONES = {
  Professional: { greet: "Hi team,", open: "Thanks for joining today. Here's a quick recap of what we covered and what happens next.", close: "Best,\n[Your name]" },
  Friendly: { greet: "Hey everyone,", open: "Great chatting today! Here's the rundown and who's doing what.", close: "Thanks!\n[Your name]" },
  Concise: { greet: "Team,", open: "Recap and action items below.", close: "— [Your name]" },
  Formal: { greet: "Dear all,", open: "Please find below a summary of our meeting and the agreed next steps.", close: "Kind regards,\n[Your name]" },
};

function buildEmail(a, tone) {
  const t = TONES[tone] || TONES.Professional;
  const L = [];
  L.push(t.greet, "", t.open, "");

  if (a.summary.length) {
    L.push("Summary");
    for (const s of a.summary) L.push(`• ${s}`);
    L.push("");
  }

  if (a.decisions.length) {
    L.push("Decisions");
    for (const d of a.decisions) L.push(`• ${d.decision}${d.rationale !== "Not stated" ? ` (rationale: ${d.rationale})` : ""}`);
    L.push("");
  }

  if (a.tasks.length) {
    L.push("Action items");
    const byOwner = new Map();
    for (const task of a.tasks) {
      if (!byOwner.has(task.owner)) byOwner.set(task.owner, []);
      byOwner.get(task.owner).push(task);
    }
    for (const [owner, list] of byOwner) {
      L.push(`${owner}:`);
      for (const task of list) {
        const bits = [];
        if (task.due !== "Not specified") bits.push(`due ${task.due}`);
        if (task.priority !== "Medium") bits.push(`${task.priority.toLowerCase()} priority`);
        L.push(`  • ${task.task}${bits.length ? ` [${bits.join(", ")}]` : ""}`);
      }
    }
    L.push("");
  }

  if (a.openQuestions.length) {
    L.push("Open questions");
    for (const q of a.openQuestions) L.push(`• ${q}`);
    L.push("");
  }

  L.push(t.close);
  const subject = tone === "Concise" ? `Recap & actions: ${a.title}` : `Follow-up: ${a.title}`;
  return { subject, body: L.join("\n") };
}

/* ------------------------------------------------------------------ */
/*  Markdown export                                                    */
/* ------------------------------------------------------------------ */
function toMarkdown(a) {
  const L = [`# ${a.title}`, "", `_${a.tldr}_`, "", `**Sentiment:** ${a.sentiment}`];
  if (a.topics.length) L.push(`**Topics:** ${a.topics.join(", ")}`);
  L.push("", "## Summary");
  a.summary.forEach((s) => L.push(`- ${s}`));
  L.push("", "## Action items");
  if (a.tasks.length) a.tasks.forEach((t) => L.push(`- [ ] **${t.owner}** — ${t.task} _(due: ${t.due}, ${t.priority})_`));
  else L.push("- _None detected_");
  L.push("", "## Decisions");
  if (a.decisions.length) a.decisions.forEach((d) => L.push(`- ${d.decision} — _${d.owner}_${d.rationale !== "Not stated" ? ` (${d.rationale})` : ""}`));
  else L.push("- _None detected_");
  L.push("", "## Open questions & risks");
  if (a.openQuestions.length) a.openQuestions.forEach((q) => L.push(`- ${q}`));
  else L.push("- _None detected_");
  return L.join("\n");
}

/* ------------------------------------------------------------------ */
/*  Rendering                                                          */
/* ------------------------------------------------------------------ */
let current = null;

function render(a) {
  current = a;
  $("resultsPanel").classList.remove("hidden");

  $("rTitle").textContent = a.title;
  $("rTldr").textContent = a.tldr;
  const chip = $("rSentiment");
  chip.textContent = a.sentiment;
  chip.className = "chip s-" + a.sentiment.toLowerCase();

  const topics = $("rTopics");
  topics.innerHTML = "";
  a.topics.forEach((t) => topics.appendChild(el("span", "tag", t)));

  const sum = $("rSummary");
  sum.innerHTML = "";
  if (a.summary.length) a.summary.forEach((s) => sum.appendChild(el("li", null, s)));
  else sum.appendChild(el("li", "empty", "Not enough text to summarize."));

  $("taskCount").textContent = a.tasks.length ? `(${a.tasks.length})` : "";
  const tasks = $("rTasks");
  tasks.innerHTML = "";
  if (a.tasks.length) {
    a.tasks.forEach((t, idx) => {
      const row = el("div", "task");
      const cb = el("input");
      cb.type = "checkbox";
      cb.addEventListener("change", () => {
        a.tasks[idx].done = cb.checked;
        row.classList.toggle("done", cb.checked);
      });
      const body = el("div", "task-body");
      body.appendChild(el("div", "task-text", t.task));
      const meta = el("div", "task-meta");
      meta.appendChild(el("span", "who", "👤 " + t.owner));
      if (t.due !== "Not specified") meta.appendChild(el("span", "due", "📅 " + t.due));
      meta.appendChild(el("span", "prio p-" + t.priority.toLowerCase(), t.priority));
      body.appendChild(meta);
      row.appendChild(cb);
      row.appendChild(body);
      tasks.appendChild(row);
    });
  } else {
    tasks.appendChild(el("div", "empty", "No action items detected."));
  }

  const dec = $("rDecisions");
  dec.innerHTML = "";
  if (a.decisions.length) {
    a.decisions.forEach((d) => {
      const row = el("div", "decision");
      row.appendChild(el("div", "dec-text", d.decision));
      const meta = el("div", "dec-meta");
      meta.appendChild(el("span", "who", "👤 " + d.owner));
      if (d.rationale !== "Not stated") meta.appendChild(el("span", "why", "💡 " + d.rationale));
      row.appendChild(meta);
      dec.appendChild(row);
    });
  } else {
    dec.appendChild(el("div", "empty", "No explicit decisions detected."));
  }

  const q = $("rQuestions");
  q.innerHTML = "";
  if (a.openQuestions.length) a.openQuestions.forEach((x) => q.appendChild(el("li", null, x)));
  else q.appendChild(el("li", "empty", "No open questions detected."));

  refreshEmail();
  $("resultsPanel").scrollIntoView({ behavior: "smooth", block: "start" });
}

function refreshEmail() {
  if (!current) return;
  const { subject, body } = buildEmail(current, $("toneSelect").value);
  $("emailSubject").value = subject;
  $("emailBody").value = body;
}

/* ------------------------------------------------------------------ */
/*  Recording + optional live dictation                               */
/* ------------------------------------------------------------------ */
let mediaRecorder = null;
let chunks = [];
let recognition = null;
let recording = false;

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

async function startRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    chunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mediaRecorder.onstop = () => {
      const blob = new Blob(chunks, { type: mediaRecorder.mimeType || "audio/webm" });
      const url = URL.createObjectURL(blob);
      const player = $("player");
      player.src = url;
      player.classList.remove("hidden");
      stream.getTracks().forEach((t) => t.stop());
    };
    mediaRecorder.start();

    // Optional live dictation via the browser's own engine (if present).
    if (SR) {
      recognition = new SR();
      recognition.continuous = true;
      recognition.interimResults = false;
      recognition.lang = "en-US";
      recognition.onresult = (e) => {
        const box = $("transcript");
        let text = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) text += e.results[i][0].transcript.trim() + ". ";
        }
        if (text) {
          box.value += (box.value && !box.value.endsWith("\n") ? " " : "") + text;
          updateCount();
        }
      };
      recognition.onerror = () => {};
      try {
        recognition.start();
        setStatus("● Recording — dictation on. Speak naturally; text appears below.");
      } catch {
        setStatus("● Recording — audio only (dictation unavailable). Type the transcript below.");
      }
    } else {
      setStatus("● Recording — your browser has no built-in dictation, so type the transcript below.");
    }

    recording = true;
    $("recordBtn").classList.add("recording");
    $("recordLabel").textContent = "Stop recording";
  } catch (err) {
    toast("Microphone access denied or unavailable.");
    setStatus("Couldn't start recording: " + err.message);
  }
}

function stopRecording() {
  recording = false;
  $("recordBtn").classList.remove("recording");
  $("recordLabel").textContent = "Record meeting";
  if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
  if (recognition) {
    try { recognition.stop(); } catch {}
    recognition = null;
  }
  setStatus("Recording saved below. Review the transcript, then Analyze.");
}

function setStatus(msg) {
  $("status").textContent = msg;
}

function updateCount() {
  const n = $("transcript").value.trim().length;
  $("charCount").textContent = n ? `${n.toLocaleString()} characters` : "";
}

/* ------------------------------------------------------------------ */
/*  Sample transcript                                                  */
/* ------------------------------------------------------------------ */
const SAMPLE = `Alice: Thanks everyone for joining the weekly product sync. Main topics today are the beta launch and the onboarding redesign.
Bob: Quick update — the payments integration is done and tested. We're in good shape there.
Alice: Great progress. So the big decision: do we launch the beta this Friday or wait a week?
Carol: I'm a little worried about the onboarding flow. It still has two confusing steps.
Bob: I agree it's rough, but I think we should launch Friday because we need real user feedback before the investor demo.
Alice: Okay, we've decided to launch the beta on Friday. Carol, can you own the onboarding fixes?
Carol: Yes. I'll simplify the two onboarding steps by Thursday. It's high priority since it blocks the launch.
Bob: I'll write the release notes and send the announcement email. I can have that ready by end of week.
Alice: Perfect. We also need someone to set up the analytics dashboard so we can track beta signups.
Carol: David isn't here, but he usually owns analytics. Can we assign that to him?
Alice: Sure, David will set up the analytics dashboard next week.
Bob: One open question — are we opening the beta to everyone or just the waitlist?
Alice: Good point, that's still unclear. Let's decide by tomorrow. I'll follow up with marketing on the waitlist size.
Carol: Also there's a risk the demo environment isn't stable. We should test it before Friday.
Alice: Agreed. Let's review the demo environment Thursday afternoon. Thanks all, great meeting.`;

/* ------------------------------------------------------------------ */
/*  Wiring                                                             */
/* ------------------------------------------------------------------ */
function init() {
  // Theme
  const saved = localStorage.getItem("mr-theme");
  if (saved) document.documentElement.dataset.theme = saved;
  $("themeToggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("mr-theme", next);
  });

  // Record
  $("recordBtn").addEventListener("click", () => (recording ? stopRecording() : startRecording()));

  // Upload
  $("uploadBtn").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const player = $("player");
    player.src = URL.createObjectURL(file);
    player.classList.remove("hidden");
    setStatus(`Loaded "${file.name}". Offline apps can't auto-transcribe audio — play it back and type the transcript below (or dictate with Record).`);
  });

  // Sample
  $("sampleBtn").addEventListener("click", () => {
    $("transcript").value = SAMPLE;
    updateCount();
    setStatus("Sample transcript loaded. Hit Analyze.");
  });

  // Count
  $("transcript").addEventListener("input", updateCount);

  // Analyze
  $("analyzeBtn").addEventListener("click", () => {
    const raw = $("transcript").value.trim();
    if (raw.length < 20) {
      toast("Add a transcript first (record, dictate, paste, or load the sample).");
      return;
    }
    try {
      render(analyze(raw));
    } catch (err) {
      console.error(err);
      toast("Something went wrong analyzing the transcript.");
    }
  });

  // Email tone
  $("toneSelect").addEventListener("change", refreshEmail);

  // Copy / mailto / download
  $("copyEmail").addEventListener("click", async () => {
    const text = `Subject: ${$("emailSubject").value}\n\n${$("emailBody").value}`;
    try {
      await navigator.clipboard.writeText(text);
      toast("Email copied to clipboard.");
    } catch {
      toast("Copy failed — select and copy manually.");
    }
  });

  $("mailtoBtn").addEventListener("click", () => {
    const url = `mailto:?subject=${encodeURIComponent($("emailSubject").value)}&body=${encodeURIComponent($("emailBody").value)}`;
    window.location.href = url;
  });

  $("downloadMd").addEventListener("click", () => {
    if (!current) return;
    const blob = new Blob([toMarkdown(current)], { type: "text/markdown" });
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = (current.title || "meeting-notes").replace(/[^\w-]+/g, "-").toLowerCase() + ".md";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Notes downloaded.");
  });

  updateCount();
}

document.addEventListener("DOMContentLoaded", init);
