import { Button, Notice, useT } from "@doriface/ui";
import { useRef, useState } from "react";

interface ImportFileButtonProps {
  readonly id?: string;
  readonly children: string;
  readonly disabled: boolean;
  readonly onRead: (text: string) => void;
}

export function ImportFileButton({ id, children, disabled, onRead }: ImportFileButtonProps) {
  const tr = useT();
  const latest = useRef(0);
  const [failed, setFailed] = useState(false);
  const pick = (): void => {
    const input = document.createElement("input");
    input.type = "file";
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0];
        if (file === undefined) return;
        // A second selection can finish reading before the first one.
        const selection = ++latest.current;
        setFailed(false);
        void file.text().then(
          (text) => (selection === latest.current ? onRead(text) : undefined),
          () => (selection === latest.current ? setFailed(true) : undefined),
        );
      },
      { once: true },
    );
    input.click();
  };
  return (
    <>
      <Button id={id} size="sm" disabled={disabled} onClick={pick}>
        {children}
      </Button>
      {failed ? (
        <Notice tone="error" title={tr("Could not read the file")} className="basis-full">
          {tr("Check that you can open it, then choose it again.")}
        </Notice>
      ) : null}
    </>
  );
}
