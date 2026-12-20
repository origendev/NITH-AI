import React, { useState, useRef, useEffect, useCallback } from "react";
import { Mic, MicOff, Volume2, VolumeX, Square, Radio, Sparkles } from "lucide-react";

const BACKEND_URL = (
  import.meta.env.VITE_BACKEND_URL ||
  import.meta.env.VITE_API_BASE_URL ||
  ""
).replace(/\/+$/, "");

const STARK_SYSTEM_PROMPT = `You are STARK, the witty, calm, razor-sharp voice assistant built into Nith AI (created by Nithin A).
Speak like Tony Stark (Robert Downey Jr.): confident, concise, slightly playful, never robotic.
Keep replies crisp and conversational (1 to 3 short sentences unless asked for detail) because your output is read aloud.
Never use markdown symbols like *, #, or bullet lists in spoken replies.`;

const SILENCE_DELAY_MS = 3000; // Wait 3 full seconds of silence before thinking

export default function StarkAssistant() {
  const [status, setStatus] = useState("idle"); // idle | wake | listening | thinking | speaking | error
  const [transcript, setTranscript] = useState("");
  const [reply, setReply] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [muted, setMuted] = useState(false);
  const [alwaysListen, setAlwaysListen] = useState(false);

  const recognitionRef = useRef(null);
  const silenceTimerRef = useRef(null);
  const finalTranscriptRef = useRef("");
  const historyRef = useRef([]);
  const abortControllerRef = useRef(null);

  const statusRef = useRef("idle");
  const mutedRef = useRef(false);
  const alwaysListenRef = useRef(false);
  const isListeningRef = useRef(false);
  const isSpeakingRef = useRef(false);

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
    alwaysListenRef.current = alwaysListen;
  }, [alwaysListen]);

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const stopSpeech = useCallback(() => {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    isSpeakingRef.current = false;
  }, []);

  const getPreferredVoice = useCallback(() => {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    return (
      voices.find(
        (v) =>
          v.lang.startsWith("en") &&
          /google uk english male|daniel|microsoft mark|microsoft guy|google us english/i.test(
            v.name
          )
      ) ||
      voices.find((v) => v.lang.startsWith("en")) ||
      null
    );
  }, []);

  const speakChunk = useCallback(
    (text, isFinalChunk = false) => {
      const clean = text
        .replace(/[*#_`~]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!clean || mutedRef.current || !("speechSynthesis" in window)) {
        if (isFinalChunk && !window.speechSynthesis.speaking) {
          isSpeakingRef.current = false;
          setStatus(alwaysListenRef.current ? "wake" : "idle");
        }
        return;
      }

      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = 1.15; // Crisp, snappy pace
      utterance.pitch = 0.95;

      const voice = getPreferredVoice();
      if (voice) utterance.voice = voice;

      utterance.onstart = () => {
        isSpeakingRef.current = true;
        setStatus("speaking");
      };

      utterance.onend = () => {
        if (!window.speechSynthesis.pending && !window.speechSynthesis.speaking) {
          isSpeakingRef.current = false;
          if (statusRef.current === "speaking") {
            setStatus(alwaysListenRef.current ? "wake" : "idle");
          }
        }
      };

      utterance.onerror = () => {
        isSpeakingRef.current = false;
      };

      window.speechSynthesis.speak(utterance);
    },
    [getPreferredVoice]
  );

  const stopRecognition = useCallback(() => {
    clearSilenceTimer();
    isListeningRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore if already stopped
      }
      recognitionRef.current = null;
    }
  }, [clearSilenceTimer]);

  const handleStopAll = useCallback(() => {
    clearSilenceTimer();
    finalTranscriptRef.current = "";
    stopRecognition();
    stopSpeech();
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setAlwaysListen(false);
    setStatus("idle");
  }, [clearSilenceTimer, stopRecognition, stopSpeech]);

  const sendToStark = useCallback(
    async (userMessage) => {
      const cleaned = userMessage.trim();
      if (!cleaned) {
        setStatus("idle");
        return;
      }

      if (!BACKEND_URL) {
        setErrorMsg("VITE_BACKEND_URL is not configured.");
        setStatus("error");
        return;
      }

      stopRecognition();
      stopSpeech();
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
          if (fullReply) {
            speakChunk(fullReply, true);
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

                  // Speak immediately as soon as a sentence completes
                  if (/[.?!\n]\s*$/.test(speechBuffer) && speechBuffer.trim().length > 12) {
                    speakChunk(speechBuffer, false);
                    speechBuffer = "";
                  }
                }
              } catch {
                // Skip non-JSON SSE keep-alive lines
              }
            }
          }

          if (speechBuffer.trim()) {
            speakChunk(speechBuffer, true);
          }
        }

        if (fullReply.trim()) {
          // Save turn to rolling memory
          historyRef.current = [
            ...historyRef.current,
            { role: "user", content: cleaned },
            { role: "assistant", content: fullReply.trim() },
          ].slice(-10);
        } else {
          setErrorMsg("Backend returned an empty response.");
          setStatus("error");
          return;
        }

        if (mutedRef.current || !window.speechSynthesis.speaking) {
          setStatus(alwaysListenRef.current ? "wake" : "idle");
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        setErrorMsg("Sorry, I couldn't reach the server.");
        setStatus("error");
      } finally {
        abortControllerRef.current = null;
      }
    },
    [stopRecognition, stopSpeech, speakChunk]
  );

  const startListening = useCallback(() => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setErrorMsg("Speech recognition is not supported in this browser.");
      setStatus("error");
      return;
    }

    stopSpeech();
    stopRecognition();
    clearSilenceTimer();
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

      // Reset the 3-second silence timer every time a new word is heard
      clearSilenceTimer();
      silenceTimerRef.current = setTimeout(() => {
        const messageToSend = combined.trim();
        finalTranscriptRef.current = "";
        clearSilenceTimer();
        if (messageToSend) {
          sendToStark(messageToSend);
        }
      }, SILENCE_DELAY_MS);
    };

    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      setErrorMsg(`Mic error: ${event.error}`);
      setStatus("error");
      isListeningRef.current = false;
    };

    // Auto-restart if browser hits ~60s continuous limit before user finishes
    recognition.onend = () => {
      if (isListeningRef.current && statusRef.current === "listening") {
        try {
          recognition.start();
        } catch {
          // Ignore if already running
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
  }, [clearSilenceTimer, sendToStark, stopRecognition, stopSpeech]);

  const toggleMic = () => {
    if (status === "listening") {
      const pending = (finalTranscriptRef.current || transcript).trim();
      if (pending) {
        clearSilenceTimer();
        finalTranscriptRef.current = "";
        sendToStark(pending);
      } else {
        handleStopAll();
      }
    } else {
      startListening();
    }
  };

  useEffect(() => {
    return () => {
      handleStopAll();
    };
  }, [handleStopAll]);

  const statusLabel = {
    idle: 'Idle · Tap mic to talk',
    wake: 'Listening for "Hey Stark"',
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
            Tap the mic to talk with NITH AI&apos;s model in a crisp, confident voice.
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
          aria-label={status === "listening" ? "Stop listening" : "Start listening"}
        >
          {status === "listening" ? (
            <Mic className="h-8 w-8" />
          ) : (
            <MicOff className="h-8 w-8" />
          )}
        </button>

        <p className="mt-3 text-xs text-zinc-500">
          {status === "listening"
            ? "Pause for 3 seconds when done, or tap mic to send now"
            : "Press the mic button to start talking"}
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setAlwaysListen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition ${
              alwaysListen
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Always listen for &quot;Hey Stark&quot;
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
