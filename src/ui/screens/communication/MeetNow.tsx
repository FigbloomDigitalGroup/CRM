"use client";

import { ChevronRight, LogOut, Mic, MicOff, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getMeetingRoomAction, saveTranscriptAction } from "@/app/o/[orgSlug]/video/actions";
import { daysUntilNextCode, periodMeetingCode } from "@/lib/meetingRooms";
import { Banner, Button } from "../../components/basics";
import { Input } from "../../components/forms";
import { useToast } from "../../components/toast";
import { useMember } from "../../data/member";

type JitsiApi = { addEventListener(event: string, fn: () => void): void; dispose(): void };
interface SpeechResultEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  start(): void;
  stop(): void;
}
declare global {
  interface Window {
    JitsiMeetExternalAPI?: new (domain: string, options: Record<string, unknown>) => JitsiApi;
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  }
}

interface Room {
  roomName: string;
  domain: string;
  magicCookie: string | null;
}

const AUTOSAVE_MS = 20_000;

/**
 * Meet now: an instant video room, the way the Figbloom HR platform does it. This period's company code is suggested (it changes every five
 * days); anyone in the organisation who types the same code lands in the same room, and nobody outside can, because the room is private to
 * the organisation (src/lib/meetingRooms.ts). The video itself is Jitsi, in an embedded frame. Nothing is recorded. If the person turns on
 * "Transcribe my voice", their own words are written down in their browser (speech recognition), saved every twenty seconds to their
 * transcripts (Transcripts tab) and can be summarised there.
 */
export function MeetNow({ onOpenTranscripts }: { onOpenTranscripts?: () => void }) {
  const { orgSlug, userName } = useMember();
  const toast = useToast();
  const suggested = periodMeetingCode();
  const [name, setName] = useState(userName ?? "");
  const [code, setCode] = useState(suggested);
  const [room, setRoom] = useState<Room | null>(null);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [savedTranscript, setSavedTranscript] = useState(false);
  const holder = useRef<HTMLDivElement | null>(null);
  const text = useRef("");
  const savedLength = useRef(0);
  const transcriptId = useRef<string | undefined>(undefined);
  const recognition = useRef<Recognition | null>(null);
  const wanted = useRef(false);
  const supported = typeof window !== "undefined" && Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition);

  const save = useCallback(
    async (final: boolean) => {
      if (!text.current.trim() || text.current.length === savedLength.current) return;
      const length = text.current.length;
      const r = await saveTranscriptAction(orgSlug, { id: transcriptId.current, code, participantName: name.trim(), transcript: text.current });
      if (r.ok) {
        transcriptId.current = r.id;
        savedLength.current = length;
        if (final) setSavedTranscript(true);
      } else if (final) toast.show({ message: r.message, tone: "danger" });
    },
    [orgSlug, code, name, toast],
  );

  const stopListening = useCallback(() => {
    wanted.current = false;
    recognition.current?.stop();
    recognition.current = null;
    setTranscribing(false);
  }, []);

  function startListening() {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) return;
    if (!window.confirm("Write down your own words from this call?\n\nOnly what your microphone hears from you is turned into text, in your browser. It is saved to your transcripts, and you can summarise it afterwards. Tell the others you are doing it.")) return;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = false;
    r.lang = navigator.language || "en-GB";
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const part = e.results[i];
        if (part?.isFinal) text.current += `${name.trim() || "Me"}: ${part[0].transcript.trim()}\n`;
      }
    };
    // the browser stops listening after a pause: start again while the person still wants it
    r.onend = () => {
      if (wanted.current) {
        try {
          r.start();
        } catch {
          /* already started */
        }
      }
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        stopListening();
        toast.show({ message: "The browser did not allow the microphone for transcribing.", tone: "danger" });
      }
    };
    wanted.current = true;
    recognition.current = r;
    try {
      r.start();
      setTranscribing(true);
    } catch {
      stopListening();
    }
  }

  async function join() {
    setError(null);
    setSavedTranscript(false);
    if (!name.trim()) return setError("Enter your name so others can see who you are.");
    if (!code.trim()) return setError("Enter a meeting code, or use the suggested one.");
    setJoining(true);
    const result = await getMeetingRoomAction(orgSlug, code);
    if (result.ok) {
      text.current = "";
      savedLength.current = 0;
      transcriptId.current = undefined;
      setRoom({ roomName: result.roomName, domain: result.domain, magicCookie: result.magicCookie });
    } else setError(result.message);
    setJoining(false);
  }

  function leave() {
    stopListening();
    void save(true);
    setRoom(null);
  }

  // save what has been written down every twenty seconds while transcribing
  useEffect(() => {
    if (!transcribing) return;
    const timer = setInterval(() => void save(false), AUTOSAVE_MS);
    return () => clearInterval(timer);
  }, [transcribing, save]);

  // leaving the page ends listening
  useEffect(() => () => {
    wanted.current = false;
    recognition.current?.stop();
  }, []);

  useEffect(() => {
    if (!room || !holder.current) return;
    let api: JitsiApi | null = null;
    let cancelled = false;
    const script = document.createElement("script");
    script.src = `https://${room.domain}/external_api.js`;
    script.async = true;
    script.onload = () => {
      if (cancelled || !window.JitsiMeetExternalAPI || !holder.current) return;
      api = new window.JitsiMeetExternalAPI(room.domain, {
        roomName: room.magicCookie ? `${room.magicCookie}/${room.roomName}` : room.roomName,
        parentNode: holder.current,
        width: "100%",
        height: "100%",
        userInfo: { displayName: name.trim() },
        configOverwrite: { prejoinPageEnabled: false, startWithAudioMuted: true, startWithVideoMuted: false },
      });
      api.addEventListener("videoConferenceLeft", () => leave());
    };
    script.onerror = () => {
      setError("The video service could not be loaded. Check your connection and try again.");
      setRoom(null);
    };
    document.head.appendChild(script);
    return () => {
      cancelled = true;
      api?.dispose();
      script.remove();
    };
    // the room opens once; leave() and the name are read when it is used
  }, [room]);

  if (room) {
    return (
      <div className="fb-vid__room">
        <div className="fb-vid__roombar">
          <span><Video size={16} aria-hidden="true" /> In meeting: <strong>{code.trim()}</strong>{transcribing ? " · transcribing your voice" : ""}</span>
          <span className="fb-vid__roomactions">
            {supported ? (
              <Button variant="ghost" aria-pressed={transcribing} onClick={() => (transcribing ? stopListening() : startListening())}>
                {transcribing ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />} {transcribing ? "Stop transcribing" : "Transcribe my voice"}
              </Button>
            ) : null}
            <Button variant="danger" onClick={leave}><LogOut size={16} aria-hidden="true" /> Leave</Button>
          </span>
        </div>
        <div ref={holder} className="fb-vid__frame" aria-label="Video meeting" />
      </div>
    );
  }

  return (
    <div className="fb-vid__join">
      {savedTranscript ? (
        <Banner tone="success" title="Your transcript was saved." action={onOpenTranscripts ? <Button size="sm" onClick={onOpenTranscripts}>Open transcripts</Button> : undefined}>
          You can read it and write a summary in the Transcripts tab.
        </Banner>
      ) : null}
      <section className="fb-vid__suggest" aria-label="Recommended meeting code">
        <div className="fb-vid__suggesthead">
          <strong>Recommended meeting code</strong>
          <span>{daysUntilNextCode()} {daysUntilNextCode() === 1 ? "day" : "days"} left</span>
        </div>
        <div className="fb-vid__suggestrow">
          <code>{suggested}</code>
          <button type="button" className="fb-vid__use" onClick={() => setCode(suggested)}>Use this code <ChevronRight size={14} aria-hidden="true" /></button>
        </div>
        <p>Your organisation&rsquo;s meeting room: only people in your organisation can join it, and any code you type also opens a room just for your organisation. The suggested code changes every 5 days.</p>
      </section>
      {error ? <Banner tone="danger" title="Could not join">{error}</Banner> : null}
      <form className="fb-vid__form" onSubmit={(e) => { e.preventDefault(); void join(); }}>
        <Input label="Your name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter your name" />
        <Input label="Meeting code" required value={code} onChange={(e) => setCode(e.target.value)} maxLength={80} />
        <Button variant="primary" type="submit" disabledReason={joining ? "Joining." : undefined}>Join meeting</Button>
      </form>
      <p className="fb-comm__note">Use the suggested code or enter your own. Calls are not recorded. In the call you can choose to write down your own words as a transcript.</p>
    </div>
  );
}
