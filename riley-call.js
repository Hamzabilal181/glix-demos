/* Riley demo call button, shared by every demo page.
   The page sets window.VAPI_PUBLIC_KEY (from /vapi-key.js), ASSISTANT_ID and VARS,
   and has a <button id="talkBtn"> and a <p id="callNote">. */
(function () {
  "use strict";
  var SDK_URLS = [
    "https://cdn.jsdelivr.net/npm/@vapi-ai/web@3.1.1/+esm",
    "https://esm.sh/@vapi-ai/web@3.1.1"
  ];
  var VOICES = {
    jessica: "cgSgspJ2msm6clMCkdW9",
    sarah: "EXAVITQu4vr4xnSDxMaL",
    matilda: "XrExE9yKIg1WjnnlVkGX"
  };
  var qs = new URLSearchParams(location.search);
  var voiceName = (window.RILEY_VOICE || qs.get("voice") || "jessica").toLowerCase();
  if (!VOICES[voiceName]) { voiceName = "jessica"; }
  var PLAYBACK_VOLUME = 0.5;

  function log() { try { console.log.apply(console, ["[riley]"].concat([].slice.call(arguments))); } catch (e) {} }

  /* ---------- overrides: faster replies, calmer voice, no dead air ---------- */
  function buildOverrides() {
    var base = JSON.parse(JSON.stringify(window.VARS || {}));
    if (base.model) {
      // gpt-4.1-mini tested no faster (477-525ms vs ~474ms), so keep the page's model; cap reply length
      base.model.maxTokens = 150;
    }
    base.voice = {
      provider: "11labs",
      voiceId: VOICES[voiceName],
      model: "eleven_flash_v2_5",
      stability: 0.45,
      similarityBoost: 0.75,
      style: 0,
      useSpeakerBoost: false,
      speed: 1.0
    };
    base.startSpeakingPlan = { waitSeconds: 0.2 };
    base.hooks = [{
      on: "customer.speech.timeout",
      options: { timeoutSeconds: 7, triggerMaxCount: 2, triggerResetMode: "onUserSpeech" },
      do: [{ type: "say", exact: ["Are you still there?", "Sorry, I didn't catch that. Are you still there?"] }]
    }];
    if (window.RILEY_TUNE) { Object.assign(base, window.RILEY_TUNE); }
    return base;
  }

  /* ---------- SDK loading (starts as soon as the page loads) ---------- */
  var sdkPromise = (function load(i) {
    if (i >= SDK_URLS.length) { return Promise.reject(new Error("sdk-load-failed")); }
    return import(SDK_URLS[i]).then(function (m) {
      var V = (m && m.default && m.default.default) || (m && m.default) || (m && m.Vapi);
      if (typeof V !== "function") { throw new Error("sdk-shape"); }
      return V;
    }).catch(function (e) { log("sdk load failed", SDK_URLS[i], e); return load(i + 1); });
  })(0);

  /* ---------- ringback tone (US style, 440+480 Hz, 2s on 4s off) ---------- */
  var ring = { ctx: null, timer: null, nodes: [] };
  function ringStart() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { return; }
      ring.ctx = ring.ctx || new AC();
      if (ring.ctx.state === "suspended") { ring.ctx.resume(); }
      var burst = function () {
        var c = ring.ctx, t = c.currentTime, g = c.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.06, t + 0.05);
        g.gain.setValueAtTime(0.06, t + 1.95);
        g.gain.linearRampToValueAtTime(0, t + 2.0);
        g.connect(c.destination);
        [440, 480].forEach(function (f) {
          var o = c.createOscillator(); o.type = "sine"; o.frequency.value = f;
          o.connect(g); o.start(t); o.stop(t + 2.05); ring.nodes.push(o);
        });
        ring.nodes.push(g);
      };
      burst();
      ring.timer = setInterval(burst, 6000);
    } catch (e) { log("ring failed", e); }
  }
  function ringStop() {
    clearInterval(ring.timer); ring.timer = null;
    ring.nodes.forEach(function (n) { try { if (n.stop) { n.stop(); } n.disconnect(); } catch (e) {} });
    ring.nodes = [];
  }

  /* ---------- UI ---------- */
  var css = document.createElement("style");
  css.textContent =
    "button.talk{transition:background .2s}" +
    "button.talk.calling{background:#2563eb!important}" +
    "button.talk.live{background:#dc2626!important}" +
    "button.talk[disabled]{opacity:.7;cursor:wait}" +
    ".rc-dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:#fff;margin-right:8px;vertical-align:middle;animation:rcpulse 1.2s infinite}" +
    "@keyframes rcpulse{0%{transform:scale(.7);opacity:.5}50%{transform:scale(1.15);opacity:1}100%{transform:scale(.7);opacity:.5}}" +
    "#callNote.rc-err{color:#b91c1c;font-weight:600}";
  document.head.appendChild(css);

  var btn = document.getElementById("talkBtn");
  var note = document.getElementById("callNote");
  if (!btn) { return; }
  var idleLabel = btn.textContent;
  var idleNote = note ? note.textContent : "";
  var state = "idle"; // idle | calling | live | ending
  var vapi = null, connectTimer = null, clickedAt = 0;

  function setNote(t, err) { if (note) { note.textContent = t; note.classList.toggle("rc-err", !!err); } }
  function show(s, extra) {
    state = s;
    btn.classList.remove("calling", "live");
    btn.disabled = false;
    if (s === "idle") {
      btn.textContent = idleLabel;
      if (extra !== undefined) { setNote(extra.text, extra.err); } else { setNote(idleNote); }
    } else if (s === "calling") {
      btn.classList.add("calling");
      btn.innerHTML = '<span class="rc-dot"></span>Calling… (press to cancel)';
      setNote("Ringing. Allow the microphone if your browser asks.");
    } else if (s === "live") {
      btn.classList.add("live");
      btn.innerHTML = '<span class="rc-dot"></span>Connected • Hang up';
      setNote("You're live with Riley. Talk like a customer would.");
    } else if (s === "ending") {
      btn.disabled = true;
      btn.textContent = "Hanging up…";
    }
  }

  function failMessage(e) {
    var s = "";
    try { s = JSON.stringify(e) || String(e); } catch (x) { s = String(e); }
    log("error", s);
    if (/NotAllowed|Permission|denied/i.test(s)) {
      return "Your browser blocked the microphone. Click the icon next to the web address, allow the microphone, then press the button again.";
    }
    if (/NotFound|no live microphone|Requested device not found/i.test(s)) {
      return "No microphone was found. Plug one in or use your phone, then press the button again.";
    }
    if (/sdk-/i.test(s)) {
      return "The call could not load. Please refresh the page and try again.";
    }
    return "The call could not start just now. Please try again in a minute.";
  }

  function endLocal(msg) {
    clearTimeout(connectTimer);
    ringStop();
    show("idle", msg ? { text: msg, err: true } : { text: "Call ended. Press the button to call again." });
  }

  function wire(v) {
    v.on("call-start", function () {
      log("call-start", Date.now() - clickedAt, "ms after click");
      clearTimeout(connectTimer);
      // keep the ring until Riley's first words, but never more than 2.5s more
      connectTimer = setTimeout(function () { ringStop(); if (state === "calling") { show("live"); } }, 2500);
    });
    v.on("speech-start", function () {
      if (state === "calling") { log("first speech", Date.now() - clickedAt, "ms after click"); }
      clearTimeout(connectTimer);
      ringStop();
      if (state === "calling") { show("live"); }
    });
    v.on("call-start-progress", function (e) { if (e && (e.status === "completed" || e.status === "failed")) { log("progress", e.stage, e.status, Date.now() - clickedAt, "ms"); } });
    v.on("call-end", function () { log("call-end"); if (state !== "idle") { endLocal(); } });
    v.on("error", function (e) { if (state === "calling" || state === "live") { try { v.stop(); } catch (x) {} endLocal(failMessage(e)); } else { log("error (idle)", e); } });
    v.on("call-start-failed", function (e) { endLocal(failMessage(e)); });
  }

  btn.onclick = function () {
    if (state === "calling" || state === "live") {
      // ignore double clicks: a second press within 1.5s of calling is not a cancel
      if (Date.now() - clickedAt < 1500) { return; }
      show("ending");
      ringStop();
      try { vapi && vapi.stop(); } catch (e) {}
      setTimeout(function () { if (state === "ending") { endLocal(); } }, 3000);
      return;
    }
    if (state !== "idle") { return; }
    if (!window.VAPI_PUBLIC_KEY) { show("idle", { text: "The demo isn't set up yet. Please try again later.", err: true }); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      show("idle", { text: "This browser can't use a microphone here. Try Chrome or Safari.", err: true }); return;
    }
    clickedAt = Date.now();
    show("calling");
    ringStart();
    // safety net: if nothing connects in 25s, give up cleanly
    connectTimer = setTimeout(function () {
      if (state === "calling") { try { vapi && vapi.stop(); } catch (e) {} endLocal("The call didn't connect. Please try again."); }
    }, 25000);
    sdkPromise.then(function (Vapi) {
      if (state !== "calling") { return; }
      if (!vapi) { vapi = new Vapi(window.VAPI_PUBLIC_KEY); wire(vapi); window.__rileyVapi = vapi; }
      try { vapi.setVolume && vapi.setVolume(PLAYBACK_VOLUME); } catch (e) {}
      return vapi.start(window.ASSISTANT_ID, buildOverrides(), undefined, undefined, undefined, { clientSideNoiseCancellationEnabled: false }).then(function (call) {
        log("start resolved", call && call.id, Date.now() - clickedAt, "ms");
        if (!call && state === "calling") { endLocal("The call could not start just now. Please try again in a minute."); }
      });
    }).catch(function (e) { if (state === "calling") { endLocal(failMessage(e)); } });
  };
  window.addEventListener("pagehide", function () { try { vapi && vapi.stop(); } catch (e) {} });
  log("ready, voice", voiceName);
})();
