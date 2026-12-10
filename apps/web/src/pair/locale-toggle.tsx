import { Button, setLocalePreference, useLocale, useT } from "@doriface/ui";

/** Lightweight language toggle shown on unpaired / OAuth screens before the user reaches Settings. */
export function LocaleToggle() {
  const locale = useLocale();
  const t = useT();
  const next = locale === "zh-CN" ? "en" : "zh-CN";
  return (
    <div className="fixed top-4 right-4 z-30">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-locale-toggle
        aria-label={t("Switch language")}
        onClick={() => void setLocalePreference(next)}
      >
        <span className={locale === "zh-CN" ? "font-semibold text-foreground" : "text-muted-foreground"}>中文</span>
        <span aria-hidden className="text-muted-foreground">
          /
        </span>
        <span className={locale === "en" ? "font-semibold text-foreground" : "text-muted-foreground"}>EN</span>
      </Button>
    </div>
  );
}
