import { LOG_WARN_RECORDS, MAX_OPEN_RECORDS, MAX_RECORDS, MAX_STORED_RECORDS } from "@doriface/mesh";
import { t } from "@doriface/ui";

export function logFillingText(records: number | undefined): string | undefined {
  if (records === undefined || records <= LOG_WARN_RECORDS || records >= MAX_OPEN_RECORDS) return undefined;
  return t("It holds {records} of {max} records. Past {openMax}, only removing a machine still fits.", {
    records,
    max: MAX_RECORDS,
    openMax: MAX_OPEN_RECORDS,
  });
}

export const logFullText = (records: number): string =>
  records < MAX_STORED_RECORDS
    ? t("The mesh log is full ({records} records). Only removing a machine still fits.", { records })
    : t("The mesh log is full ({records} records). Nothing more fits, removals included.", { records });
