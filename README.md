# 🎙️ Meeting Recorder — offline action items

Record or paste a meeting, get a **summary, action items, decisions, open questions, and a ready-to-send follow-up email** — computed entirely on your machine.

**No AI. No API. No API keys. No network calls. Nothing is uploaded.** Audio you record or upload is played back locally and never leaves the browser. All analysis is plain deterministic JavaScript.

## Run it

```bash
node server.js
# → http://localhost:3000
```

No `npm install` — there are **zero dependencies**. The server is a tiny built-in-Node static file server; the whole app is client-side. (You can turn your Wi-Fi off after loading the page and it keeps working.)

## How to use

1. **Record meeting** — captures mic audio and, if your browser has a built-in speech engine, live-dictates into the transcript box. Otherwise just type what was said.
2. **Upload audio** — plays a file back locally so you can transcribe it by ear. (Offline apps can't auto-transcribe audio without shipping an AI model, which this deliberately avoids.)
3. **Paste** an existing transcript, or **Load sample** to see it work instantly.
4. **Analyze meeting** → you get:
   - **Summary** — key points via frequency-weighted extractive summarization
   - **Action items** — with owner, due date, and priority parsed from the text; checkable
   - **Decisions** — with rationale and who drove them
   - **Open questions & risks**
   - **Follow-up email** — editable, tone-adjustable (Professional / Friendly / Concise / Formal), with copy, open-in-mail, and Markdown export

### Tip: speaker labels improve attribution
Prefix lines with a name to get per-person action items:

```
Alice: Let's ship the beta Friday.
Bob: I'll write the release notes by end of week.
```

## How the analysis works (no black box)

Everything is rule-based and inspectable in [`public/app.js`](public/app.js):

- **Summary** — word-frequency scoring per sentence, top sentences in original order.
- **Action items** — sentences matching action cues (`I'll`, `will`, `need to`, `follow up`, deadlines…), with owner/due/priority extracted by pattern.
- **Decisions** — sentences with decision cues (`decided`, `agreed`, `going with`…) plus a `because/so that` rationale clause.
- **Open questions** — sentences ending in `?` or flagging risk/blockers/TBD.
- **Sentiment** — positive vs. negative keyword balance.
- **Email** — assembled from the above with per-tone templates.

Because it's deterministic, the same transcript always yields the same result, and it runs with the network fully disconnected.
