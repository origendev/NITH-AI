import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Square, Volume2, VolumeX, Sparkles, Radio } from 'lucide-react';

const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');

const WAKE_PHRASES = ['hey stark', 'hey start', 'hi stark', 'a stark'];
const STOP_PHRASES = ['stop', 'cancel', 'be quiet'];

// Connects NITH AI's actual model answers with a crisp, RDJ-inspired Stark persona
const SYSTEM_PROMPT =
  'You are STARK, the voice assistant inside NITH AI. Match the accuracy and substance of the NITH AI model, delivered with a calm, sharp, slightly witty Robert Downey Jr.-inspired cadence. Keep it very clear and concise: 1-3 short spoken sentences unless the user explicitly asks for detail. No markdown, no URLs, no code blocks.';

function sanitizeForSpeech(raw) {
  if (!raw) return '';
  let text = raw;

  text = text.replace(/```[\s\S]*?```/g, " I've put the details on screen. ");
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1');
  text = text.replace(/https?:\/\/\S+/g, " I've put the details on screen. ");
  text = text.replace(/^[#>\-*+]\s+/gm, '');
  text = text.replace(/\*{1,3}|_{1,3}|~~|#/g, '');
  text = text.replace(/\s+/g, ' ').trim();

  text = text.replace(
    /(I've put the details on screen\.\s*){2,}/gi,
    "I've put the details on screen. "
  );

  return text;
}

function pickBestVoice(voices) {
  if (!voices || voices.length === 0) return null;

  const maleHint =
    /(male|ravi|prabhat|madhav|daniel|george|oliver|david|mark|alex|aaron|guy|ryan|andrew)/i;
  const preferredLangs = ['en-GB', 'en-US', 'en-IN'];

  for (const lang of preferredLangs) {
    const match = voices.find(
      (v) => v.lang && v.lang.toLowerCase() === lang.toLowerCase() && maleHint.test(v.name)
    );
    if (match) return match;
  }

  for (const lang of preferredLangs) {
    const match = voices.find((v) => v.lang && v.lang.toLowerCase() === lang.toLowerCase());
    if (match) return match;
  }

  return voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('en')) || voices[0];
}

function extractSentences(buffer) {
  const sentences = [];
  const regex = /[^.!?]+[.!?]+(?=\s|$)/g;
  let lastIndex = 0;
  let match;

  while ((match = regex.exec(buffer)) !== null) {
    const chunk = match[0].trim();
    if (chunk) sentences.push(chunk);
    lastIndex = regex.lastIndex;
  }

  return {
    sentences,
    remainder: buffer.slice(lastIndex),
  };
}

const STATUS_META = {
  idle: { label: 'Idle · Waiting for "Hey Stark"', dot: 'bg-[#A0A0A0]' },
  listening: { label: 'Listening…', dot: 'bg-white' },
  thinking: { label: 'Thinking…', dot: 'bg-[#A0A0A0]' },
  speaking: { label: 'Speaking…', dot: 'bg-white' },
};

export default function StarkAssistant() {
  const SpeechRecognitionAPI =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;
  const isSupported = Boolean(
    SpeechRecognitionAPI && typeof window !== 'undefined' && 'speechSynthesis' in window
  );

  const [status, setStatus] = useState('idle');
  const [alwaysListen, setAlwaysListen] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [reply, setReply] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const statusRef = useRef('idle');
  const alwaysListenRef = useRef(false);
  const isMutedRef = useRef(false);
  const mountedRef = useRef(true);

  const recognitionRef = useRef(null);
  const restartTimerRef = useRef(null);
  const restartCountRef = useRef(0);
  const abortControllerRef = useRef(null);
  const slowTimerRef = useRef(null);

  const selectedVoiceRef = useRef(null);
  const speechQueueRef = useRef([]);
  const isSpeakingQueueRef = useRef(false);
  const streamDoneRef = useRef(false);
  const historyRef = useRef([]);

  const updateStatus = useCallback((next) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);

  useEffect(() => {
    alwaysListenRef.current = alwaysListen;
  }, [alwaysListen]);

  useEffect(() => {
    isMutedRef.current = isMuted;
    if (isMuted && typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
      speechQueueRef.current = [];
      isSpeakingQueueRef.current = false;
    }
  }, [isMuted]);

  useEffect(() => {
    if (!isSupported) return;

    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices() || [];
      if (list.length > 0) {
        selectedVoiceRef.current = pickBestVoice(list);
      }
    };

    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;

    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, [isSupported]);

  const stopRecognition = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }
  }, []);

  const startWakeListenerRef = useRef(() => {});

  const finishSpeakingTurn = useCallback(() => {
    if (!mountedRef.current) return;
    isSpeakingQueueRef.current = false;
    speechQueueRef.current = [];
    updateStatus('idle');

    if (alwaysListenRef.current) {
      restartTimerRef.current = setTimeout(() => {
        if (mountedRef.current && alwaysListenRef.current && statusRef.current === 'idle') {
          startWakeListenerRef.current();
        }
      }, 450);
    }
  }, [updateStatus]);

  const pumpSpeechQueue = useCallback(() => {
    if (!mountedRef.current) return;
    if (isMutedRef.current) {
      speechQueueRef.current = [];
      if (streamDoneRef.current) finishSpeakingTurn();
      return;
    }
    if (isSpeakingQueueRef.current) return;

    const nextText = speechQueueRef.current.shift();
    if (!nextText) {
      if (streamDoneRef.current) finishSpeakingTurn();
      return;
    }

    isSpeakingQueueRef.current = true;
    updateStatus('speaking');
    stopRecognition();

    const utterance = new SpeechSynthesisUtterance(nextText);
    if (selectedVoiceRef.current) utterance.voice = selectedVoiceRef.current;
    utterance.rate = 1.0;
    utterance.pitch = 0.92;

    utterance.onend = () => {
      isSpeakingQueueRef.current = false;
      pumpSpeechQueue();
    };
    utterance.onerror = () => {
      isSpeakingQueueRef.current = false;
      pumpSpeechQueue();
    };

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      isSpeakingQueueRef.current = false;
      pumpSpeechQueue();
    }
  }, [finishSpeakingTurn, stopRecognition, updateStatus]);

  const speakSentence = useCallback(
    (text) => {
      const clean = sanitizeForSpeech(text);
      if (!clean || isMutedRef.current) return;
      speechQueueRef.current.push(clean);
      pumpSpeechQueue();
    },
    [pumpSpeechQueue]
  );

  const speakImmediate = useCallback(
    (text, onDone) => {
      if (!isSupported || isMutedRef.current) {
        if (onDone) onDone();
        return;
      }
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
      stopRecognition();

      const utterance = new SpeechSynthesisUtterance(sanitizeForSpeech(text));
      if (selectedVoiceRef.current) utterance.voice = selectedVoiceRef.current;
      utterance.rate = 1.0;
      utterance.pitch = 0.92;

      let called = false;
      const done = () => {
        if (!called) {
          called = true;
          if (onDone) onDone();
        }
      };

      utterance.onend = done;
      utterance.onerror = done;

      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        done();
      }
    },
    [isSupported, stopRecognition]
  );

  const stopAll = useCallback(() => {
    if (slowTimerRef.current) {
      clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    speechQueueRef.current = [];
    isSpeakingQueueRef.current = false;
    streamDoneRef.current = true;

    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    stopRecognition();
    updateStatus('idle');

    if (alwaysListenRef.current && mountedRef.current) {
      restartTimerRef.current = setTimeout(() => {
        if (mountedRef.current && alwaysListenRef.current && statusRef.current === 'idle') {
          startWakeListenerRef.current();
        }
      }, 500);
    }
  }, [stopRecognition, updateStatus]);

  const askBackend = useCallback(
    async (question) => {
      const trimmed = question.trim();
      if (!trimmed) {
        updateStatus('idle');
        if (alwaysListenRef.current) startWakeListenerRef.current();
        return;
      }

      if (!BACKEND_URL) {
        setErrorMsg('VITE_BACKEND_URL is not configured.');
        speakImmediate("Sorry, I couldn't reach the server.", () => finishSpeakingTurn());
        return;
      }

      setErrorMsg('');
      setReply('');
      updateStatus('thinking');
      streamDoneRef.current = false;
      speechQueueRef.current = [];
      isSpeakingQueueRef.current = false;

      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      let gotFirstToken = false;
      slowTimerRef.current = setTimeout(() => {
        if (!gotFirstToken && mountedRef.current && statusRef.current === 'thinking') {
          speakSentence("One moment, I'm thinking.");
        }
      }, 5000);

      const messagesPayload = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...historyRef.current.slice(-10),
        { role: 'user', content: trimmed },
      ];

      let fullReply = '';
      let sentenceBuffer = '';
      let insideCodeBlock = false;
      let mentionedCodeBlock = false;

      try {
        const res = await fetch(`${BACKEND_URL}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'auto',
            messages: messagesPayload,
            stream: true,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let sseBuffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;

          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split(/\r?\n/);
          sseBuffer = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;

            const dataStr = line.slice(5).trim();
            if (dataStr === '[DONE]') continue;

            let parsed;
            try {
              parsed = JSON.parse(dataStr);
            } catch {
              continue;
            }

            const delta = parsed?.choices?.[0]?.delta?.content;
            if (!delta) continue;

            if (!gotFirstToken) {
              gotFirstToken = true;
              if (slowTimerRef.current) {
                clearTimeout(slowTimerRef.current);
                slowTimerRef.current = null;
              }
            }

            fullReply += delta;
            if (mountedRef.current) setReply(fullReply);

            const fenceMatches = delta.match(/```/g);
            if (fenceMatches) {
              for (let i = 0; i < fenceMatches.length; i += 1) {
                insideCodeBlock = !insideCodeBlock;
                if (insideCodeBlock && !mentionedCodeBlock) {
                  mentionedCodeBlock = true;
                  speakSentence("I've put the details on screen.");
                }
              }
              continue;
            }

            if (insideCodeBlock) continue;

            sentenceBuffer += delta;
            const { sentences, remainder } = extractSentences(sentenceBuffer);
            sentenceBuffer = remainder;

            for (const s of sentences) {
              speakSentence(s);
            }
          }
        }

        if (sentenceBuffer.trim() && !insideCodeBlock) {
          speakSentence(sentenceBuffer.trim());
        }

        if (fullReply.trim()) {
          historyRef.current = [
            ...historyRef.current.slice(-10),
            { role: 'user', content: trimmed },
            { role: 'assistant', content: fullReply.trim() },
          ];
        }

        streamDoneRef.current = true;
        if (!isSpeakingQueueRef.current && speechQueueRef.current.length === 0) {
          finishSpeakingTurn();
        }
      } catch (err) {
        if (err.name === 'AbortError') return;
        setErrorMsg("Sorry, I couldn't reach the server.");
        streamDoneRef.current = true;
        speakImmediate("Sorry, I couldn't reach the server.", () => finishSpeakingTurn());
      } finally {
        if (slowTimerRef.current) {
          clearTimeout(slowTimerRef.current);
          slowTimerRef.current = null;
        }
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [finishSpeakingTurn, speakImmediate, speakSentence, updateStatus]
  );

  const startQuestionListener = useCallback(() => {
    if (!isSupported || !mountedRef.current) return;
    stopRecognition();

    const rec = new SpeechRecognitionAPI();
    rec.lang = 'en-IN';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let finalQuestion = '';
    let silenceTimer = null;
    let submitted = false;

    const submitQuestion = () => {
      if (submitted) return;
      submitted = true;
      if (silenceTimer) clearTimeout(silenceTimer);
      stopRecognition();
      askBackend(finalQuestion);
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const chunk = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalQuestion += ` ${chunk}`;
        } else {
          interim += chunk;
        }
      }

      const combined = `${finalQuestion} ${interim}`.trim();
      if (mountedRef.current) setTranscript(combined);

      const lower = combined.toLowerCase();
      if (STOP_PHRASES.some((p) => lower === p || lower.endsWith(` ${p}`))) {
        submitted = true;
        if (silenceTimer) clearTimeout(silenceTimer);
        stopAll();
        return;
      }

      if (silenceTimer) clearTimeout(silenceTimer);
      silenceTimer = setTimeout(submitQuestion, 1400);
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed') {
        setErrorMsg('Microphone permission denied. Please allow mic access in your browser settings.');
        setAlwaysListen(false);
        updateStatus('idle');
      } else if (event.error === 'audio-capture') {
        setErrorMsg('No microphone detected. Check your audio input device.');
        updateStatus('idle');
      } else if (event.error === 'network') {
        setErrorMsg('Speech recognition network error. Check your connection.');
        updateStatus('idle');
      } else if (event.error === 'no-speech') {
        updateStatus('idle');
        if (alwaysListenRef.current) startWakeListenerRef.current();
      }
    };

    rec.onend = () => {
      if (!submitted && finalQuestion.trim()) {
        submitQuestion();
      } else if (!submitted && statusRef.current === 'listening') {
        updateStatus('idle');
        if (alwaysListenRef.current) {
          restartTimerRef.current = setTimeout(() => {
            if (mountedRef.current && alwaysListenRef.current && statusRef.current === 'idle') {
              startWakeListenerRef.current();
            }
          }, 400);
        }
      }
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      updateStatus('idle');
    }
  }, [SpeechRecognitionAPI, askBackend, isSupported, stopAll, stopRecognition, updateStatus]);

  const activateStark = useCallback(() => {
    if (!isSupported) return;
    setErrorMsg('');
    setTranscript('');
    updateStatus('listening');

    speakImmediate("Yes, I'm listening", () => {
      if (mountedRef.current && statusRef.current === 'listening') {
        startQuestionListener();
      }
    });
  }, [isSupported, speakImmediate, startQuestionListener, updateStatus]);

  const startWakeListener = useCallback(() => {
    if (!isSupported || !mountedRef.current || !alwaysListenRef.current) return;
    if (statusRef.current !== 'idle') return;

    stopRecognition();

    const rec = new SpeechRecognitionAPI();
    rec.lang = 'en-IN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      restartCountRef.current = 0;
      let live = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        live += ` ${event.results[i][0].transcript}`;
      }
      const lower = live.toLowerCase().trim();

      if (STOP_PHRASES.some((p) => lower.includes(p)) && statusRef.current === 'speaking') {
        stopAll();
        return;
      }

      if (WAKE_PHRASES.some((phrase) => lower.includes(phrase))) {
        stopRecognition();
        activateStark();
      }
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed') {
        setErrorMsg('Microphone permission denied. Please allow mic access to use "Hey Stark".');
        setAlwaysListen(false);
        stopRecognition();
      } else if (event.error === 'audio-capture') {
        setErrorMsg('No microphone found. Please connect a mic and try again.');
        setAlwaysListen(false);
        stopRecognition();
      } else if (event.error === 'network') {
        setErrorMsg('Speech recognition encountered a network error.');
      }
    };

    rec.onend = () => {
      recognitionRef.current = null;
      if (!mountedRef.current || !alwaysListenRef.current || statusRef.current !== 'idle') return;

      if (restartCountRef.current >= 10) {
        setErrorMsg('Voice listener paused after repeated restarts. Toggle it off and back on to retry.');
        setAlwaysListen(false);
        return;
      }

      restartCountRef.current += 1;
      restartTimerRef.current = setTimeout(() => {
        if (mountedRef.current && alwaysListenRef.current && statusRef.current === 'idle') {
          startWakeListenerRef.current();
        }
      }, 600);
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      // Ignore
    }
  }, [SpeechRecognitionAPI, activateStark, isSupported, stopAll, stopRecognition]);

  useEffect(() => {
    startWakeListenerRef.current = startWakeListener;
  }, [startWakeListener]);

  useEffect(() => {
    if (!isSupported) return;
    if (alwaysListen) {
      restartCountRef.current = 0;
      setErrorMsg('');
      if (statusRef.current === 'idle') startWakeListener();
    } else if (statusRef.current === 'idle') {
      stopRecognition();
    }
  }, [alwaysListen, isSupported, startWakeListener, stopRecognition]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      if (abortControllerRef.current) abortControllerRef.current.abort();
      stopRecognition();
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
      }
    };
  }, [stopRecognition]);

  const handleMicClick = () => {
    if (status === 'idle') {
      activateStark();
    } else {
      stopAll();
    }
  };

  if (!isSupported) {
    return (
      <section className="rounded-2xl border border-[#303030] bg-[#171717] p-6 text-white">
        <div className="flex items-center gap-2 mb-2">
          <Sparkles className="h-5 w-5 text-white"/>
          <h2 className="text-lg font-semibold">STARK – Voice Assistant</h2>
        </div>
        <p className="text-sm text-[#A0A0A0]">Voice works best in Chrome or Edge.</p>
      </section>
    );
  }

  const meta = STATUS_META[status];
  const isActive = status !== 'idle';

  return (
    <section
      aria-label="STARK Voice Assistant"
      className="rounded-2xl border border-[#303030] bg-[#171717] p-6 text-white"
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-white"/>
            <h2 className="text-xl font-semibold tracking-tight text-white">
              STARK – Voice Assistant
            </h2>
          </div>
          <p className="mt-1 text-sm text-[#A0A0A0]">
            Tap the mic or say <span className="text-white">&ldquo;Hey Stark&rdquo;</span> to talk
            with NITH AI&apos;s model in a crisp, confident voice.
          </p>
        </div>

        <div className="mt-3 inline-flex w-fit items-center gap-2 rounded-full border border-[#303030] bg-[#212121] px-3 py-1.5 text-xs text-[#A0A0A0] sm:mt-0">
          <span
            className={`h-2 w-2 rounded-full ${meta.dot} ${isActive ? 'animate-pulse' : ''}`}
          />
          <span>{meta.label}</span>
        </div>
      </div>

      <div className="my-8 flex flex-col items-center justify-center">
        <div className="relative flex items-center justify-center">
          {(isActive || alwaysListen) && (
            <span
              aria-hidden="true"
              className={`absolute h-28 w-28 rounded-full border ${
                isActive
                  ? 'animate-ping border-white/40'
                  : 'animate-pulse border-[#A0A0A0]/40'
              }`}
            />
          )}

          <button
            type="button"
            onClick={handleMicClick}
            aria-label={isActive ? 'Stop STARK' : 'Activate STARK voice assistant'}
            className={`relative z-10 flex h-24 w-24 items-center justify-center rounded-full border transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-white focus:ring-offset-2 focus:ring-offset-[#171717] ${
              isActive
                ? 'border-white bg-white text-[#171717] shadow-lg shadow-white/10'
                : 'border-[#303030] bg-[#303030] text-white hover:border-white hover:bg-[#212121]'
            }`}
          >
            {isActive ? <Mic className="h-9 w-9"/> : <MicOff className="h-9 w-9"/>}
          </button>
        </div>

        <p className="mt-4 text-xs text-[#A0A0A0]">
          {status === 'idle' && 'Press the mic button (or Space / Enter when focused) to start'}
          {status === 'listening' && 'Listening… say "stop" anytime to cancel'}
          {status === 'thinking' && 'Thinking…'}
          {status === 'speaking' && 'Speaking… click Stop or say "be quiet" to interrupt'}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={alwaysListen}
          aria-label="Always listen for Hey Stark"
          onClick={() => setAlwaysListen((prev) => !prev)}
          className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-white ${
            alwaysListen
              ? 'border-white bg-white text-[#171717]'
              : 'border-[#303030] bg-[#303030] text-white hover:border-[#A0A0A0]'
          }`}
        >
          <Radio className="h-4 w-4"/>
          <span>Always listen for &ldquo;Hey Stark&rdquo;</span>
        </button>

        <button
          type="button"
          aria-label="Stop speaking"
          onClick={stopAll}
          disabled={!isActive}
          className="inline-flex items-center gap-2 rounded-xl border border-[#303030] bg-[#303030] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:border-white disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-white"
        >
          <Square className="h-3.5 w-3.5 fill-current"/>
          <span>Stop</span>
        </button>

        <button
          type="button"
          aria-pressed={isMuted}
          aria-label={isMuted ? 'Unmute voice' : 'Mute voice'}
          onClick={() => setIsMuted((prev) => !prev)}
          className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-white ${
            isMuted
              ? 'border-white bg-[#212121] text-white'
              : 'border-[#303030] bg-[#303030] text-white hover:border-[#A0A0A0]'
          }`}
        >
          {isMuted ? <VolumeX className="h-4 w-4"/> : <Volume2 className="h-4 w-4"/>}
          <span>{isMuted ? 'Muted' : 'Mute voice'}</span>
        </button>
      </div>

      {(transcript || reply) && (
        <div className="mt-6 space-y-3 rounded-xl border border-[#303030] bg-[#212121] p-4">
          {transcript && (
            <div>
              <p className="text-[11px] uppercase tracking-wider text-[#A0A0A0]">You</p>
              <p className="mt-0.5 text-sm text-white">{transcript}</p>
            </div>
          )}
          {reply && (
            <div className={transcript ? 'border-t border-[#303030] pt-3' : ''}>
              <p className="text-[11px] uppercase tracking-wider text-[#A0A0A0]">STARK</p>
              <p className="mt-0.5 text-sm leading-relaxed text-white">{reply}</p>
            </div>
          )}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-[#A0A0A0]/40 bg-[#212121] px-4 py-2.5 text-xs text-white"
        >
          {errorMsg}
        </div>
      )}
    </section>
  );
}
