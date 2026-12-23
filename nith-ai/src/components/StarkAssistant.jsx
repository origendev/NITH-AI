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

function pickPermanentBrianVoice(voices) {
  if (!voices || !voices.length) return null;
  const byName = (pattern) => voices.find((v) => pattern.test(v.name || ""));
  return (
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
      const voice =
        pickPermanentBrianVoice(synth.getVoices()) || brianVoiceRef.current;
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
        if (isMountedRef.current) {
          setErrorMsg(err?.message || "Connection error");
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

  const isSpeaking = status === "speaking";
  const isListening = status === "listening";
  const isThinking = status === "thinking";

  const statusLabel = isSpeaking
    ? "Speaking"
    : isListening
    ? "Listening"
    : isThinking
    ? "Thinking"
    : status === "error"
    ? "Error"
    : "Ready";

  const dotColor = isSpeaking
    ? "bg-sky-400"
    : isListening
    ? "bg-emerald-400"
    : isThinking
    ? "bg-pink-400"
    : status === "error"
    ? "bg-rose-400"
    : "bg-zinc-400";

  return (
    <div className="relative flex flex-col items-center justify-between w-full min-h-[calc(100vh-3.5rem)] px-6 py-10 text-zinc-100 select-none">
      <style>{`
        @keyframes starkBlobA {
          0%, 100% { transform: translate(-18%, -12%) scale(1); }
          33% { transform: translate(22%, -8%) scale(1.18); }
          66% { transform: translate(6%, 20%) scale(0.95); }
        }
        @keyframes starkBlobB {
          0%, 100% { transform: translate(20%, 14%) scale(1.05); }
          33% { transform: translate(-14%, 18%) scale(0.95); }
          66% { transform: translate(-20%, -14%) scale(1.2); }
        }
        @keyframes starkBlobC {
          0%, 100% { transform: translate(4%, -22%) scale(1.1); }
          50% { transform: translate(-10%, 16%) scale(0.92); }
        }
        .stark-orb-active-a { animation: starkBlobA 3.8s ease-in-out infinite; }
        .stark-orb-active-b { animation: starkBlobB 4.4s ease-in-out infinite; }
        .stark-orb-active-c { animation: starkBlobC 3.2s ease-in-out infinite; }
        .stark-orb-idle-a { animation: starkBlobA 11s ease-in-out infinite; }
        .stark-orb-idle-b { animation: starkBlobB 13s ease-in-out infinite; }
        .stark-orb-idle-c { animation: starkBlobC 10s ease-in-out infinite; }
      `}</style>

      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-white">
          <Sparkles className="w-5 h-5 text-zinc-200" strokeWidth={1.75} />
          <span>STARK</span>
        </div>
        <div className="flex items-center gap-2 px-3 py-1 rounded-full border border-white/10 bg-white/[0.04] text-xs font-medium text-zinc-300">
          <span
            className={`w-2 h-2 rounded-full ${dotColor} ${
              isSpeaking || isListening || isThinking ? "animate-pulse" : ""
            }`}
          />
          <span>{statusLabel}</span>
        </div>
      </div>

      <div className="flex flex-col items-center justify-center my-8">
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
          className="relative w-52 h-52 sm:w-60 sm:h-60 rounded-full focus:outline-none cursor-pointer transition-transform duration-500 ease-out"
          style={{
            transform: isSpeaking
              ? "scale(1.06)"
              : isListening
              ? "scale(1.02)"
              : "scale(1)",
          }}
        >
          <div
            className="absolute -inset-6 rounded-full pointer-events-none transition-opacity duration-500 blur-3xl"
            style={{
              opacity: isSpeaking ? 0.55 : isListening ? 0.35 : 0.25,
              background:
                "linear-gradient(125deg, #f472b6 0%, #c4b5fd 40%, #67e8f9 75%, #ffffff 100%)",
            }}
          />

          <div
            className="relative w-full h-full rounded-full overflow-hidden"
            style={{
              background:
                "linear-gradient(135deg, #f472b6 0%, #c084fc 38%, #67e8f9 72%, #f8fafc 100%)",
            }}
          >
            <div
              className={`absolute -inset-1/3 rounded-full blur-2xl opacity-90 ${
                isSpeaking || isThinking ? "stark-orb-active-a" : "stark-orb-idle-a"
              }`}
              style={{
                background:
                  "radial-gradient(circle at center, #ec4899 0%, #f472b6 40%, transparent 72%)",
              }}
            />
            <div
              className={`absolute -inset-1/3 rounded-full blur-2xl opacity-90 ${
                isSpeaking || isThinking ? "stark-orb-active-b" : "stark-orb-idle-b"
              }`}
              style={{
                background:
                  "radial-gradient(circle at center, #38bdf8 0%, #67e8f9 42%, transparent 74%)",
              }}
            />
            <div
              className={`absolute -inset-1/3 rounded-full blur-2xl opacity-85 ${
                isSpeaking || isThinking ? "stark-orb-active-c" : "stark-orb-idle-c"
              }`}
              style={{
                background:
                  "radial-gradient(circle at center, #ffffff 0%, #e9d5ff 38%, transparent 70%)",
              }}
            />
          </div>
        </button>

        <div className="mt-14 w-full max-w-xl space-y-6 px-2">
          {transcript && (
            <div className="flex items-start gap-3">
              <User
                className="w-5 h-5 mt-0.5 text-zinc-400 shrink-0"
                strokeWidth={1.6}
              />
              <div>
                <p className="text-xs font-medium text-zinc-400 mb-1">You</p>
                <p className="text-sm sm:text-base text-zinc-200 leading-relaxed">
                  {transcript}
                </p>
              </div>
            </div>
          )}

          {reply && (
            <div className="flex items-start gap-3">
              <Sparkles
                className="w-5 h-5 mt-0.5 text-zinc-300 shrink-0"
                strokeWidth={1.6}
              />
              <div>
                <p className="text-xs font-medium text-zinc-400 mb-1">STARK</p>
                <p className="text-sm sm:text-base text-zinc-100 leading-relaxed">
                  {reply}
                </p>
              </div>
            </div>
          )}

          {errorMsg && (
            <p className="text-center text-xs text-rose-400 break-words">
              {errorMsg}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => {
            const next = !autoListenAfterReply;
            setAutoListenAfterReply(next);
            if (next && status === "idle") startListening();
          }}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl border text-sm font-medium transition-colors cursor-pointer ${
            autoListenAfterReply
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
              : "border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Radio className="w-4 h-4" />
          <span>Auto-listen: {autoListenAfterReply ? "ON" : "OFF"}</span>
        </button>

        <button
          type="button"
          onClick={stopAll}
          className="flex items-center gap-2 px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-sm font-medium text-zinc-200 hover:bg-white/[0.08] transition-colors cursor-pointer"
        >
          <Square className="w-3.5 h-3.5" />
          <span>Stop</span>
        </button>
      </div>
    </div>
  );
}
