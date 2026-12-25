import { Input, useT } from "@doriface/ui";

export function FilesFilterField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
}) {
  const t = useT();
  return (
    <div className="shrink-0 px-2 pt-2 pb-1">
      <Input
        type="search"
        aria-label={t("Filter files")}
        placeholder={t("Filter files")}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value !== "") {
            event.preventDefault();
            onChange("");
          }
        }}
      />
    </div>
  );
}
