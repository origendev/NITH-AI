import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Square,
  Radio,
  Sparkles,
  RefreshCw,
} from "lucide-react";

const BACKEND_URL = (
  import.meta.env.VITE_BACKEND_URL ||
  import.meta.env.VITE_API_BASE_URL ||
  ""
).replace(/\/+$/, "");

const STARK_SYSTEM_PROMPT = `You are STARK, the witty, calm, razor-sharp voice assistant built into Nith AI (created by Nithin A).
Speak like Tony Stark (Robert Downey Jr.): confident, concise, slightly playful, never robotic.
Keep replies crisp and conversational (1 to 3 short sentences unless asked for detail) because your output is read aloud.
Never use markdown symbols like *, #, dashes, emojis, or bullet lists in spoken replies.`;

const SILENCE_DELAY_MS = 3000;

function scoreVoice(voice) {
  const name = (voice.name || "").toLowerCase();
  const lang = (voice.lang || "").toLowerCase();
  let score = 0;

  if (lang.startsWith("en-gb") || lang.startsWith("en-us")) score += 20;
  else if (lang.startsWith("en")) score += 10;

  if (name.includes("natural") || name.includes("neural")) score += 65;
  if (name.includes("online")) score += 35;
  if (name.includes("google")) score += 30;
  if (name.includes("premium") || name.includes("enhanced")) score += 25;

  if (
    /ryan|thomas|oliver|arthur|daniel|guy|christopher|andrew|brian|google uk english male/i.test(
      name
    )
  ) {
    score += 25;
  }

  if (/espeak|festival|david|zira|zarvox|trinoids|whisper/i.test(name)) {
    score -= 50;
  }

  return score;
}

function sanitizeForSpeech(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*#_`~>\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export default function StarkAssistant() {
  const [status, setStatus] = useState("idle"); // idle | listening | thinking | speaking | error
  const [transcript, setTranscript] = useState("");
  const [reply, setReply] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [muted, setMuted] = useState(false);
  const [autoListenAfterReply, setAutoListenAfterReply] = useState(true);
  const [voices, setVoices] = useState([]);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState("");

  const recognitionRef = useRef(null);
  const startListeningRef = useRef(() => {});
  const silenceTimerRef = useRef(null);
  const resumeTimerRef = useRef(null);
  const watchdogRef = useRef(null);
  const finalTranscriptRef = useRef("");
  const historyRef = useRef([]);
  const abortControllerRef = useRef(null);
  const speechSessionRef = useRef(0);
  const streamDoneRef = useRef(false);

  const statusRef = useRef("idle");
  const mutedRef = useRef(false);
  const autoListenRef = useRef(true);
  const voicesRef = useRef([]);
  const selectedVoiceURIRef = useRef("");
  const isListeningRef = useRef(false);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    mutedRef.current = muted;
    if (muted && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, [muted]);

  useEffect(() => {
    autoListenRef.current = autoListenAfterReply;
  }, [autoListenAfterReply]);

  useEffect(() => {
    selectedVoiceURIRef.current = selectedVoiceURI;
  }, [selectedVoiceURI]);

  const loadVoices = useCallback(() => {
    if (!("speechSynthesis" in window)) return;
    const list = window.speechSynthesis.getVoices() || [];
    if (!list.length) return;

    const sorted = [...list].sort((a, b) => scoreVoice(b) - scoreVoice(a));
    voicesRef.current = sorted;
    setVoices(sorted);

    setSelectedVoiceURI((prev) => {
      if (prev && sorted.some((v) => v.voiceURI === prev)) return prev;
      return sorted[0]?.voiceURI || "";
    });
  }, []);

  useEffect(() => {
    loadVoices();
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, [loadVoices]);

  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (resumeTimerRef.current) {
      clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (watchdogRef.current) {
      clearInterval(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  const stopSpeech = useCallback(() => {
    speechSessionRef.current += 1;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const stopRecognition = useCallback(() => {
    isListeningRef.current = false;
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped recognition
      }
      recognitionRef.current = null;
    }
  }, []);

  const scheduleAutoListen = useCallback((sessionId) => {
    if (sessionId !== speechSessionRef.current) return;
    if (!autoListenRef.current) {
      setStatus("idle");
      return;
    }

    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = setTimeout(() => {
      if (sessionId !== speechSessionRef.current || !autoListenRef.current) return;
      startListeningRef.current();
    }, 650);
  }, []);

  const speakChunk = useCallback(
    (text, sessionId, isLastChunk = false) => {
      const clean = sanitizeForSpeech(text);
      if (!clean || mutedRef.current || !("speechSynthesis" in window)) {
        if (isLastChunk && streamDoneRef.current) {
          scheduleAutoListen(sessionId);
        }
        return;
      }

      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = 1.0; // Smoother cadence without harsh clipping
      utterance.pitch = 0.92;
      utterance.volume = 0.95;

      const list = voicesRef.current;
      const chosen =
        list.find((v) => v.voiceURI === selectedVoiceURIRef.current) ||
        list[0];
      if (chosen) utterance.voice = chosen;

      utterance.onstart = () => {
        if (sessionId === speechSessionRef.current) {
          setStatus("speaking");
        }
      };

      utterance.onend = () => {
        if (sessionId !== speechSessionRef.current) return;
        const stillQueued =
          window.speechSynthesis.pending || window.speechSynthesis.speaking;
        if (!stillQueued && streamDoneRef.current) {
          scheduleAutoListen(sessionId);
        }
      };

      utterance.onerror = () => {
        if (sessionId === speechSessionRef.current && streamDoneRef.current) {
          scheduleAutoListen(sessionId);
        }
      };

      window.speechSynthesis.speak(utterance);
    },
    [scheduleAutoListen]
  );

  const sendToStark = useCallback(
    async (userMessage) => {
      const cleaned = userMessage.trim();
      if (!cleaned) {
        if (autoListenRef.current) startListeningRef.current();
        else setStatus("idle");
        return;
      }

      if (!BACKEND_URL) {
        setErrorMsg("VITE_BACKEND_URL is not configured.");
        setStatus("error");
        return;
      }

      stopRecognition();
      stopSpeech();
      clearTimers();
      streamDoneRef.current = false;
      const sessionId = speechSessionRef.current;

      setErrorMsg("");
      setReply("");
      setStatus("thinking");

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const recentHistory = historyRef.current.slice(-8);
        const response = await fetch(`${BACKEND_URL}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            model: "auto",
            stream: true,
            messages: [
              { role: "system", content: STARK_SYSTEM_PROMPT },
              ...recentHistory,
              { role: "user", content: cleaned },
            ],
          }),
        });

        if (!response.ok) {
          throw new Error(`Server returned ${response.status}`);
        }

        const contentType = response.headers.get("content-type") || "";
        let fullReply = "";
        let speechBuffer = "";

        if (contentType.includes("application/json")) {
          const data = await response.json();
          fullReply =
            data?.choices?.[0]?.message?.content ||
            data?.reply ||
            data?.content ||
            data?.message ||
            "";
          setReply(fullReply);
          streamDoneRef.current = true;
          if (fullReply) {
            speakChunk(fullReply, sessionId, true);
          }
        } else if (response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let lineBuffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            lineBuffer += decoder.decode(value, { stream: true });
            const lines = lineBuffer.split("\n");
            lineBuffer = lines.pop() || "";

            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line || !line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (payload === "[DONE]") continue;

              try {
                const parsed = JSON.parse(payload);
                const delta =
                  parsed?.choices?.[0]?.delta?.content ??
                  parsed?.choices?.[0]?.message?.content ??
                  parsed?.content ??
                  parsed?.reply ??
                  "";

                if (delta) {
                  fullReply += delta;
                  speechBuffer += delta;
                  setReply(fullReply);

                  if (/[.?!\n]\s*$/.test(speechBuffer) && speechBuffer.trim().length > 16) {
                    speakChunk(speechBuffer, sessionId, false);
                    speechBuffer = "";
                  }
                }
              } catch {
                // Ignore non-JSON SSE keep-alives
              }
            }
          }

          streamDoneRef.current = true;
          if (speechBuffer.trim()) {
            speakChunk(speechBuffer, sessionId, true);
          } else if (
            mutedRef.current ||
            (!window.speechSynthesis.speaking && !window.speechSynthesis.pending)
          ) {
            scheduleAutoListen(sessionId);
          }
        }

        if (fullReply.trim()) {
          historyRef.current = [
            ...historyRef.current,
            { role: "user", content: cleaned },
            { role: "assistant", content: fullReply.trim() },
          ].slice(-10);

          // Watchdog in case browser drops utterance.onend
          let checks = 0;
          watchdogRef.current = setInterval(() => {
            checks += 1;
            const busy =
              "speechSynthesis" in window &&
              (window.speechSynthesis.speaking || window.speechSynthesis.pending);
            if (!busy || checks >= 25) {
              if (watchdogRef.current) {
                clearInterval(watchdogRef.current);
                watchdogRef.current = null;
              }
              if (
                sessionId === speechSessionRef.current &&
                autoListenRef.current &&
                statusRef.current !== "listening"
              ) {
                scheduleAutoListen(sessionId);
              }
            }
          }, 400);
        } else {
          setErrorMsg("Backend returned an empty response.");
          setStatus("error");
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        setErrorMsg("Sorry, I couldn't reach the server.");
        setStatus("error");
      } finally {
        abortControllerRef.current = null;
      }
    },
    [stopRecognition, stopSpeech, clearTimers, speakChunk, scheduleAutoListen]
  );

  const startListening = useCallback(() => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setErrorMsg("Speech recognition is not supported in this browser.");
      setStatus("error");
      return;
    }

    clearTimers();
    stopSpeech();
    stopRecognition();
    setErrorMsg("");
    finalTranscriptRef.current = "";
    setTranscript("");

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onstart = () => {
      isListeningRef.current = true;
      setStatus("listening");
    };

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalTranscriptRef.current += `${piece} `;
        } else {
          interim += piece;
        }
      }

      const combined = (finalTranscriptRef.current + interim).trim();
      if (!combined) return;
      setTranscript(combined);

      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = setTimeout(() => {
        const messageToSend = combined.trim();
        finalTranscriptRef.current = "";
        if (silenceTimerRef.current) {
          clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }
        if (messageToSend) {
          sendToStark(messageToSend);
        }
      }, SILENCE_DELAY_MS);
    };

    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      if (event.error === "not-allowed" || event.error === "audio-capture") {
        setAutoListenAfterReply(false);
      }
      setErrorMsg(`Mic error: ${event.error}`);
      setStatus("error");
      isListeningRef.current = false;
    };

    recognition.onend = () => {
      if (isListeningRef.current && statusRef.current === "listening") {
        try {
          recognition.start();
        } catch {
          // Ignore duplicate start
        }
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setErrorMsg("Could not start microphone.");
      setStatus("error");
    }
  }, [clearTimers, stopRecognition, stopSpeech, sendToStark]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  const handleStopAll = useCallback(() => {
    setAutoListenAfterReply(false);
    clearTimers();
    finalTranscriptRef.current = "";
    stopRecognition();
    stopSpeech();
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setStatus("idle");
  }, [clearTimers, stopRecognition, stopSpeech]);

  const toggleMic = () => {
    if (status === "listening") {
      const pending = (finalTranscriptRef.current || transcript).trim();
      if (pending) {
        finalTranscriptRef.current = "";
        sendToStark(pending);
      } else {
        handleStopAll();
      }
    } else {
      setAutoListenAfterReply(true);
      startListening();
    }
  };

  const previewVoice = () => {
    stopSpeech();
    streamDoneRef.current = false;
    speakChunk("Systems online. How are we doing today?", speechSessionRef.current, false);
  };

  useEffect(() => {
    return () => {
      clearTimers();
      stopRecognition();
      stopSpeech();
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, [clearTimers, stopRecognition, stopSpeech]);

  const statusLabel = {
    idle: "Idle · Tap mic to talk",
    listening: "Listening... (3s pause to send)",
    thinking: "Thinking...",
    speaking: "Speaking...",
    error: "Error",
  }[status];

  return (
    <div className="w-full rounded-2xl border border-zinc-800 bg-zinc-950/80 p-6 text-zinc-100 shadow-xl backdrop-blur">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <Sparkles className="h-5 w-5 text-zinc-300" />
            <span>STARK – Voice Assistant</span>
          </div>
          <p className="mt-1 text-sm text-zinc-400">
            Auto-resumes listening after each reply with a 3-second silence break.
          </p>
        </div>

        <span className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-300">
          <span
            className={`h-2 w-2 rounded-full ${
              status === "listening"
                ? "animate-pulse bg-emerald-400"
                : status === "thinking"
                ? "animate-pulse bg-amber-400"
                : status === "speaking"
                ? "animate-pulse bg-sky-400"
                : status === "error"
                ? "bg-red-500"
                : "bg-zinc-500"
            }`}
          />
          {statusLabel}
        </span>
      </div>

      <div className="mt-6 flex flex-col items-center">
        <button
          type="button"
          onClick={toggleMic}
          className={`flex h-20 w-20 items-center justify-center rounded-full border transition ${
            status === "listening"
              ? "border-emerald-400 bg-emerald-500/20 text-emerald-300 shadow-[0_0_24px_rgba(16,185,129,0.25)]"
              : "border-zinc-700 bg-zinc-900 text-zinc-100 hover:border-zinc-500 hover:bg-zinc-800"
          }`}
          aria-label={status === "listening" ? "Send or stop listening" : "Start listening"}
        >
          {status === "listening" ? (
            <Mic className="h-8 w-8" />
          ) : (
            <MicOff className="h-8 w-8" />
          )}
        </button>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setAutoListenAfterReply((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition ${
              autoListenAfterReply
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Auto-listen after reply: {autoListenAfterReply ? "ON" : "OFF"}
          </button>

          <button
            type="button"
            onClick={handleStopAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
          >
            <Square className="h-3.5 w-3.5" />
            Stop
          </button>

          <button
            type="button"
            onClick={() => setMuted((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
          >
            {muted ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
            {muted ? "Unmute voice" : "Mute voice"}
          </button>
        </div>

        <div className="mt-3 flex w-full max-w-md items-center gap-2">
          <select
            value={selectedVoiceURI}
            onChange={(e) => setSelectedVoiceURI(e.target.value)}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
            aria-label="Choose STARK voice"
          >
            {voices.length === 0 ? (
              <option value="">Default system voice</option>
            ) : (
              voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            onClick={previewVoice}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Test
          </button>
        </div>
      </div>

      {(transcript || reply || errorMsg) && (
        <div className="mt-6 space-y-3">
          {transcript && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                You
              </div>
              <p className="mt-1 text-sm text-zinc-100">{transcript}</p>
            </div>
          )}

          {reply && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                STARK
              </div>
              <p className="mt-1 text-sm text-zinc-200">{reply}</p>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-red-900/60 bg-red-950/40 p-3.5 text-sm text-red-300">
              {errorMsg}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
