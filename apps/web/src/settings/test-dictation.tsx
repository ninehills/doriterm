import { Button, VOICE_ERROR_COPY, VoiceServerConsent, useT } from "@doriface/ui";
import { Mic, Square } from "lucide-react";
import type { DictationState } from "../voice/dictation.ts";
import { useDictation } from "../voice/use-dictation.ts";
import { languageName, recognitionLanguage } from "../voice/voice-settings.ts";
import { useVoiceSettings } from "../voice/voice-store.ts";
import { rowDetailClass } from "./settings-layout.tsx";

const lineClass = `px-(--settings-caption-inset) text-pretty ${rowDetailClass}`;

function Outcome({ state, language }: { readonly state: DictationState; readonly language: string }) {
  const tr = useT();
  switch (state.kind) {
    case "idle":
    case "consent":
    case "server-consent":
      return null;
    case "unavailable":
      return <p className={lineClass}>{tr("Dictation isn't available here.")}</p>;
    case "preparing":
      return <p className={lineClass}>{tr("Getting on-device recognition ready…")}</p>;
    case "listening":
      return <p className={lineClass}>{state.text === "" ? tr("Listening… say something.") : state.text}</p>;
    case "transcribing":
      return <p className={lineClass}>{tr("Transcribing…")}</p>;
    case "ready":
      return (
        <p
          data-test-transcript
          className="px-(--settings-caption-inset) text-(length:--settings-row-title) text-foreground"
        >
          {state.transcript}
        </p>
      );
    case "error": {
      const copy = VOICE_ERROR_COPY[state.reason];
      return (
        <p className={lineClass}>
          <span className="text-foreground">{copy.title(language)}.</span> {copy.body(language)}
        </p>
      );
    }
  }
}

/**
 * Test dictation: one short take through the engine chosen above, shown here instead of typed into a terminal. It
 * runs the dictation the terminals use, so the first take on the browser's service asks first there too.
 */
export function TestDictation() {
  const tr = useT();
  const { dictation, state } = useDictation();
  const language = languageName(recognitionLanguage(useVoiceSettings(), navigator.language));
  const busy = state.kind === "preparing" || state.kind === "transcribing";
  return (
    <section aria-label={tr("Test dictation")} className="flex flex-col gap-3">
      {state.kind === "server-consent" ? (
        <VoiceServerConsent
          language={language}
          onServer={() => dictation.useServer()}
          onSoniox={() => void dictation.chooseSoniox()}
          onCancel={() => dictation.close()}
        />
      ) : state.kind === "consent" ? (
        <div className="flex flex-col gap-3">
          <p className={lineClass}>
            {tr(
              "Use your browser's speech service? It may run outside this device. Settings above can change this later.",
            )}
          </p>
          <div className="flex gap-2">
            <Button variant="primary" className="flex-1" onClick={() => void dictation.allowService()}>
              {tr("Allow")}
            </Button>
            {state.device ? (
              <Button className="flex-1" onClick={() => void dictation.keepOnDevice()}>
                {tr("On device")}
              </Button>
            ) : null}
            <Button variant="ghost" className="flex-1" onClick={() => dictation.close()}>
              {tr("Not now")}
            </Button>
          </div>
        </div>
      ) : state.kind === "listening" ? (
        <Button size="lg" className="w-full rounded-full" onClick={() => dictation.stop()}>
          <Square aria-hidden />
          {tr("Stop")}
        </Button>
      ) : (
        <Button size="lg" className="w-full rounded-full" loading={busy} onClick={() => void dictation.start()}>
          <Mic aria-hidden />
          {tr("Test dictation")}
        </Button>
      )}
      <div role="status" aria-live="polite">
        <Outcome state={state} language={language} />
      </div>
    </section>
  );
}
