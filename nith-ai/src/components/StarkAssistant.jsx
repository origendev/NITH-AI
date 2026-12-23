import React, { useState, useRef, useEffect, useCallback } from "react";
import { Radio, Square, Sparkles, User } from "lucide-react";

const BACKEND_URL = (
  import.meta.env.VITE_BACKEND_URL ||
  import.meta.env.VITE_API_BASE_URL ||
  "https://nith-ai-backend.onrender.com"
).replace(/\/+$/, "");

const STARK_SYSTEM_PROMPT = `You are STARK, the witty, calm, razor-sharp voice assistant built into Nith AI (created by Nithin A).
Speak like Tony Stark (Robert Downey Jr.): confident, concise, slightly playful, never robotic.
Keep replies crisp and conversational (1 to 3 short sentences unless asked for detail) because your output is read aloud.
Never use markdown symbols like *, #, dashes, emojis, or bullet lists in spoken replies.`;

const SILENCE_DELAY_MS = 3000;
const MAX_HISTORY_TURNS = 10;

const STARK_CSS = `
.stark-stage { position: relative; width: min(58vw, 34vh, 270px); aspect-ratio: 1; margin: 4vh 0 3vh; transition: transform .6s ease; }
.stark-stage > span { position: absolute; inset: 0; border-radius: 50%; pointer-events: none; }
.stark-orb { overflow: hidden; -webkit-clip-path: circle(50%); clip-path: circle(50%); isolation: isolate; background: linear-gradient(135deg,#6366f1,#22d3ee); animation: stark-breathe 5s ease-in-out infinite; }
.stark-glow { background: conic-gradient(#f472b6,#818cf8,#22d3ee,#f472b6); filter: blur(34px); opacity: .3; transition: opacity .6s; animation: stark-spin 9s linear infinite; }
.stark-blob { position: absolute; width: 85%; height: 85%; border-radius: 45% 55% 60% 40%; filter: blur(18px); mix-blend-mode: screen; animation: stark-swirl var(--t) linear infinite; transform-origin: 65% 60%; }
.stark-blob.a { --t: 9s; top: -10%; left: -8%; background: #ec4899; }
.stark-blob.b { --t: 12s; bottom: -12%; right: -8%; background: #06b6d4; animation-direction: reverse; }
.stark-blob.c { --t: 7s; top: 18%; left: 22%; background: #a78bfa; }
.stark-shine { position: absolute; inset: 0; border-radius: 50%; background: radial-gradient(circle at 35% 28%,rgba(255,255,255,.85),transparent 45%); box-shadow: inset 0 0 30px rgba(255,255,255,.35); }

.stark[data-state="listening"] .stark-blob { animation-duration: calc(var(--t) / 2); }
.stark[data-state="thinking"] .stark-blob { animation-duration: calc(var(--t) / 5); }
.stark[data-state="thinking"] .stark-orb { animation-duration: 1.4s; }
.stark[data-state="speaking"] .stark-stage { transform: scale(1.08); }
.stark[data-state="speaking"] .stark-orb { animation: stark-talk 1.3s ease-in-out infinite; }
.stark[data-state="speaking"] .stark-blob { animation-duration: calc(var(--t) / 4); }
.stark[data-state="speaking"] .stark-glow { opacity: .75; animation-duration: 3s; }
.stark[data-state="error"] .stark-orb { filter: hue-rotate(140deg) saturate(.8); }

@keyframes stark-spin { to { transform: rotate(360deg); } }
@keyframes stark-swirl { 0% { transform: rotate(0) scale(1); } 50% { transform: rotate(180deg) scale(1.3); } 100% { transform: rotate(360deg) scale(1); } }
@keyframes stark-breathe { 50% { transform: scale(1.035); } }
@keyframes stark-talk { 0%,100% { transform: scale(1); } 18% { transform: scale(1.09,1.05); } 36% { transform: scale(.98,1.01); } 55% { transform: scale(1.06,1.1); } 78% { transform: scale(1.01,.98); } }
`;

const VOICE_KEY = "stark-voice";

function savedVoice(voices) {
  try {
    const name = localStorage.getItem(VOICE_KEY);
    return voices.find((v) => v.name === name) || null;
  } catch {
    return null;
  }
}

function pickPermanentBrianVoice(voices) {
  if (!voices || !voices.length) return null;
  const byName = (pattern) => voices.find((v) => pattern.test(v.name || ""));
  const ua = navigator.userAgent;
  // Preferred defaults on phones; the Voice menu still overrides them.
  const phoneVoice = /iPhone|iPad|iPod/.test(ua)
    ? byName(/^daniel\b/i)
    : /Android/.test(ua)
    ? voices.find((v) => /^en[-_]us/i.test(v.lang || ""))
    : null;
  return (
    phoneVoice ||
    byName(/microsoft brian online \(natural\)/i) ||
    byName(/microsoft brian multilingual online \(natural\)/i) ||
    byName(/brian.*natural/i) ||
    byName(/natural.*en-us/i) ||
    // iPhone has no Brian: use a male English voice it does have.
    byName(/^(daniel|aaron|arthur)\b/i) ||
    voices.find((v) => v.default && /^en/i.test(v.lang || "")) ||
    voices.find((v) => /^samantha/i.test(v.name || "")) ||
    voices.find((v) => (v.lang || "").toLowerCase().startsWith("en")) ||
    voices[0]
  );
}

function sanitizeForSpeech(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*#_`~>\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Browsers cut off long utterances, so speak in short pieces.
function splitForSpeech(text, max = 180) {
  const pieces = [];
  let current = "";
  for (const sentence of text.split(/(?<=[.!?;:])\s+/)) {
    for (const word of sentence.split(" ")) {
      if (current && current.length + word.length + 1 > max) {
        pieces.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current.length > 60) {
      pieces.push(current);
      current = "";
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

function extractText(obj) {
  if (!obj) return "";
  if (typeof obj === "string") return obj;
  if (typeof obj.delta === "string") return obj.delta;
  if (typeof obj.content === "string") return obj.content;
  if (typeof obj.token === "string") return obj.token;
  if (typeof obj.reply === "string") return obj.reply;
  if (typeof obj.response === "string") return obj.response;
  if (typeof obj.text === "string") return obj.text;
  if (typeof obj.answer === "string") return obj.answer;
  if (typeof obj.output === "string") return obj.output;
  if (obj.delta && typeof obj.delta.content === "string") {
    return obj.delta.content;
  }
  if (obj.message && typeof obj.message.content === "string") {
    return obj.message.content;
  }
  if (Array.isArray(obj.choices) && obj.choices[0]) {
    return (
      obj.choices[0].delta?.content ||
      obj.choices[0].message?.content ||
      obj.choices[0].text ||
      ""
    );
  }
  if (obj.data) return extractText(obj.data);
  return "";
}

function formatDetail(detail) {
  if (!detail) return "";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d) => {
        const path = Array.isArray(d.loc) ? d.loc.slice(1).join(".") : "";
        return path ? `${path}: ${d.msg}` : d.msg || JSON.stringify(d);
      })
      .join(" | ");
  }
  return JSON.stringify(detail);
}

export default function StarkAssistant() {
  const [status, setStatus] = useState("idle"); // idle | listening | thinking | speaking | error
  const [transcript, setTranscript] = useState("");
  const [reply, setReply] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [autoListenAfterReply, setAutoListenAfterReply] = useState(true);

  const [voices, setVoices] = useState([]);
  const [voiceName, setVoiceName] = useState("");

  const recognitionRef = useRef(null);
  const startListeningRef = useRef(() => {});
  const silenceTimerRef = useRef(null);
  const finalBufferRef = useRef("");
  const historyRef = useRef([]);
  const abortControllerRef = useRef(null);
  const brianVoiceRef = useRef(null);
  const isMountedRef = useRef(true);
  const autoListenRef = useRef(true);
  const speechIdRef = useRef(0); // changes whenever old speech is cancelled
  const utteranceRef = useRef(null); // keeps the browser from discarding it
  const micRetryRef = useRef(0);
  const restartTimerRef = useRef(null);
  const statusRef = useRef("idle");

  useEffect(() => {
    autoListenRef.current = autoListenAfterReply;
  }, [autoListenAfterReply]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const stopListening = useCallback(() => {
    clearTimeout(silenceTimerRef.current);
    clearTimeout(restartTimerRef.current);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (!recognition) return;
    recognition.onresult = recognition.onerror = recognition.onend = null;
    try {
      recognition.abort();
    } catch {}
  }, []);

  // iOS only allows speech after it has been started once from a tap.
  useEffect(() => {
    const unlock = () => {
      const synth = window.speechSynthesis;
      if (!synth) return;
      document.removeEventListener("click", unlock, true);
      if (synth.speaking) return;
      const silent = new SpeechSynthesisUtterance(" ");
      silent.volume = 0;
      synth.speak(silent);
    };
    document.addEventListener("click", unlock, true);
    return () => document.removeEventListener("click", unlock, true);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const loadVoices = () => {
      const voices = window.speechSynthesis?.getVoices() || [];
      setVoices(voices.filter((v) => /^en/i.test(v.lang)));
      setVoiceName(savedVoice(voices)?.name || "");
      const chosen = pickPermanentBrianVoice(voices);
      if (chosen) brianVoiceRef.current = chosen;
    };
    loadVoices();
    if (window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
    return () => {
      isMountedRef.current = false;
      speechIdRef.current += 1;
      if (abortControllerRef.current) abortControllerRef.current.abort();
      stopListening();
      try {
        window.speechSynthesis?.cancel();
      } catch {}
    };
  }, []);

  const stopAll = useCallback(() => {
    speechIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    stopListening();
    window.speechSynthesis?.cancel();
    finalBufferRef.current = "";
    setStatus("idle");
  }, [stopListening]);

  const speakText = useCallback(
    (text) => {
      stopListening(); // the mic stays off while STARK talks
      const id = ++speechIdRef.current;
      const synth = window.speechSynthesis;

      const finish = () => {
        if (!isMountedRef.current || id !== speechIdRef.current) return;
        setStatus("idle");
        if (autoListenRef.current) {
          // Wait for the speaker echo to die before opening the mic.
          restartTimerRef.current = setTimeout(
            () => startListeningRef.current(),
            800
          );
        }
      };

      if (!synth) return finish();
      synth.cancel();
      const pieces = splitForSpeech(sanitizeForSpeech(text));
      const all = synth.getVoices();
      const voice =
        savedVoice(all) || pickPermanentBrianVoice(all) || brianVoiceRef.current;
      setStatus("speaking");

      const speakPiece = (index) => {
        if (id !== speechIdRef.current) return;
        if (index >= pieces.length) return finish();
        const utterance = new SpeechSynthesisUtterance(pieces[index]);
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang || "en-US";
        }
        utterance.rate = 1.0;
        utterance.onend = utterance.onerror = () => speakPiece(index + 1);
        utteranceRef.current = utterance;
        synth.speak(utterance);
      };
      speakPiece(0);
    },
    [stopListening]
  );

  const sendToBackend = useCallback(
    async (userText, attempt = 0) => {
      const cleanUserText = userText.trim();
      if (!cleanUserText) return;
      stopListening();

      setStatus("thinking");
      setErrorMsg("");
      setReply("");

      const nextHistory = [
        ...historyRef.current.slice(-MAX_HISTORY_TURNS * 2),
        { role: "user", content: cleanUserText },
      ];

      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        // Single request matching standard chat APIs; update keys here if /docs differs
        const res = await fetch(`${BACKEND_URL}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            message: cleanUserText,
            system_prompt: STARK_SYSTEM_PROMPT,
            messages: [
              { role: "system", content: STARK_SYSTEM_PROMPT },
              ...nextHistory,
            ],
            stream: true,
            mode: "voice",
          }),
        });

        const contentType = res.headers.get("content-type") || "";
        let fullReply = "";

        if (!res.ok) {
          const errRaw = await res.text().catch(() => "");
          let detailMsg = errRaw;
          try {
            const parsedErr = JSON.parse(errRaw);
            detailMsg = formatDetail(parsedErr.detail) || errRaw;
          } catch {}
          throw new Error(
            `HTTP ${res.status}${detailMsg ? ` — ${detailMsg.slice(0, 220)}` : ""}`
          );
        }

        if (contentType.includes("text/event-stream") && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith("event:") || trimmed.startsWith(":")) {
                continue;
              }
              const payload = trimmed.startsWith("data:")
                ? trimmed.slice(5).trim()
                : trimmed;
              if (!payload || payload === "[DONE]") continue;

              try {
                const parsed = JSON.parse(payload);
                const chunk = extractText(parsed);
                if (chunk) {
                  fullReply += chunk;
                  if (isMountedRef.current) setReply(fullReply);
                }
              } catch {
                fullReply += payload;
                if (isMountedRef.current) setReply(fullReply);
              }
            }
          }
        } else {
          const rawText = await res.text();
          if (rawText.trim()) {
            try {
              const parsed = JSON.parse(rawText);
              fullReply = extractText(parsed);
            } catch {
              fullReply = rawText.trim();
            }
          }
          if (isMountedRef.current) setReply(fullReply);
        }

        if (!fullReply.trim()) {
          if (attempt === 0) return sendToBackend(cleanUserText, 1);
          throw new Error("I didn’t get an answer. Please ask again.");
        }

        historyRef.current = [
          ...nextHistory,
          { role: "assistant", content: fullReply },
        ];

        if (isMountedRef.current) {
          speakText(fullReply);
        }
      } catch (err) {
        if (err?.name === "AbortError") return;
        console.error("STARK error:", err);
        // fetch throws TypeError when the connection fails ("Load failed").
        const offline = err instanceof TypeError;
        if (offline && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (controller.signal.aborted) return;
          return sendToBackend(cleanUserText, 1);
        }
        if (isMountedRef.current) {
          setErrorMsg(
            offline
              ? "I couldn’t reach the server. Please try again in a moment."
              : err?.message || "Connection error"
          );
          setStatus("error");
        }
      }
    },
    [speakText, stopListening]
  );

  const startListening = useCallback(() => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setErrorMsg("Speech recognition is not supported in this browser.");
      setStatus("error");
      return;
    }

    speechIdRef.current += 1;
    window.speechSynthesis?.cancel();
    stopListening();

    finalBufferRef.current = "";
    setErrorMsg("");
    setStatus("listening");

    const recognition = new SpeechRecognition();
    recognition.lang = "en-US";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognitionRef.current = recognition;

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalBufferRef.current += piece + " ";
        } else {
          interim += piece;
        }
      }

      const combined = (finalBufferRef.current + interim).trim();
      setTranscript(combined);
      micRetryRef.current = 0;

      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      if (combined) {
        silenceTimerRef.current = setTimeout(() => {
          const toSend = (finalBufferRef.current || combined).trim();
          stopListening();
          if (toSend) {
            sendToBackend(toSend);
          }
        }, SILENCE_DELAY_MS);
      }
    };

    recognition.onstart = () => setErrorMsg("");

    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      // A network error is usually brief, so retry a few times quietly.
      if (event.error === "network" && micRetryRef.current < 3) {
        micRetryRef.current += 1;
        return;
      }
      recognition.onend = null;
      setErrorMsg(`Mic error: ${event.error}. Tap the orb to try again.`);
      setStatus("error");
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      restartTimerRef.current = setTimeout(() => {
        try {
          recognition.start();
        } catch {}
      }, 500);
    };

    try {
      recognition.start();
    } catch (e) {
      console.warn("Recognition start warning:", e);
    }
  }, [sendToBackend, stopListening]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (isMountedRef.current && autoListenRef.current) {
        startListeningRef.current();
      }
    }, 350);
    return () => clearTimeout(timer);
  }, []);

  const chooseVoice = (name) => {
    setVoiceName(name);
    try {
      localStorage.setItem(VOICE_KEY, name);
    } catch {}
    stopAll();
    const sample = new SpeechSynthesisUtterance("Hi, this is STARK.");
    const all = window.speechSynthesis.getVoices();
    const voice = savedVoice(all) || pickPermanentBrianVoice(all);
    if (voice) {
      sample.voice = voice;
      sample.lang = voice.lang;
    }
    window.speechSynthesis.speak(sample);
  };

  const isSpeaking = status === "speaking";
  const isListening = status === "listening";
  const isThinking = status === "thinking";

  const statusLabel = {
    idle: "Tap the orb to talk",
    listening: "Listening…",
    thinking: "Thinking…",
    speaking: "Speaking…",
    error: "Something went wrong",
  }[status];

  return (
    <div
      data-state={status}
      className="stark flex flex-col items-center w-full h-[calc(100dvh-5.5rem)] md:h-[calc(100dvh-7.5rem)] px-2 text-zinc-100 select-none overflow-hidden"
    >
      <style>{STARK_CSS}</style>

      <div className="flex items-center gap-2 text-xl font-semibold tracking-wide">
        <Sparkles className="w-5 h-5" strokeWidth={1.75} />
        STARK
      </div>

      <button
        type="button"
        onClick={() => {
          if (isSpeaking || isThinking) {
            stopAll();
          } else if (!isListening) {
            micRetryRef.current = 0;
            startListening();
          }
        }}
        aria-label="Toggle STARK voice assistant"
        className="stark-stage shrink-0 cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
      >
        <span className="stark-glow" />
        <span className="stark-orb">
          <span className="stark-blob a" />
          <span className="stark-blob b" />
          <span className="stark-blob c" />
          <span className="stark-shine" />
        </span>
      </button>

      <p aria-live="polite" className="text-sm text-zinc-400 mb-3">
        {statusLabel}
      </p>

      <div className="flex-1 min-h-0 w-full max-w-xl overflow-y-auto space-y-3 text-center">
        {transcript && (
          <p className="text-sm text-zinc-400 flex justify-center gap-2">
            <User className="w-4 h-4 mt-0.5 shrink-0" />
            {transcript}
          </p>
        )}
        {reply && <p className="text-base sm:text-lg leading-relaxed">{reply}</p>}
        {errorMsg && <p className="text-xs text-rose-400 break-words">{errorMsg}</p>}
      </div>

      {voices.length > 0 && (
        <label className="flex items-center gap-2 pt-3 text-xs text-zinc-400">
          Voice
          <select
            value={voiceName}
            onChange={(e) => chooseVoice(e.target.value)}
            className="max-w-[70vw] rounded-lg border border-white/10 bg-zinc-800 px-2 py-1.5 text-base sm:text-sm text-zinc-200"
          >
            <option value="">Automatic</option>
            {voices.map((v) => (
              <option key={v.voiceURI} value={v.name}>
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="flex items-center gap-3 pt-3 pb-[env(safe-area-inset-bottom)]">
        <button
          type="button"
          onClick={() => {
            const next = !autoListenAfterReply;
            setAutoListenAfterReply(next);
            if (next && status === "idle") startListening();
          }}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-full border text-sm font-medium transition-colors cursor-pointer ${
            autoListenAfterReply
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
              : "border-white/10 bg-white/5 text-zinc-400"
          }`}
        >
          <Radio className="w-4 h-4" />
          Auto-listen: {autoListenAfterReply ? "ON" : "OFF"}
        </button>
        <button
          type="button"
          onClick={stopAll}
          className="flex items-center gap-2 px-4 py-2.5 rounded-full border border-white/10 bg-white/5 hover:bg-white/10 text-sm font-medium transition-colors cursor-pointer"
        >
          <Square className="w-3.5 h-3.5" />
          Stop
        </button>
      </div>
    </div>
  );
}
